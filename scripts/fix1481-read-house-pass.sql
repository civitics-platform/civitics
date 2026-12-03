-- =============================================================================
-- FIX-1481 (cc-358 Item 1) — READ the former members' House pass
-- (`votes-reread.yml -f pass=former-members`). Read-only; one statement, one
-- jsonb_pretty row. --timeout 30s.
--
-- Reads:
--   runs            every congress_votes_reread row whose metadata->>'pass' is
--                   'former-members', whole but for metadata.done (status, both
--                   instants, rows_inserted, rows_failed, error_message, and
--                   the metadata: counts, stop, remaining, db_ms_per_roll,
--                   unmatched_distinct, unmatched_top, skipped,
--                   disagreement_rolls, failures, the host summaries).
--   done_by_year    the pass's cursor: the union of metadata.done over those
--                   rows, decoded (key `<prefix>#…`, value `a-b,c,…`; see
--                   encodeDone in votes-reread.ts), counted by the roll id's
--                   year and chamber.
--   per run         the votes rows of House rolls whose created_at falls in the
--                   run's span [started_at, completed_at or now()], by Congress
--                   and by whether the official carries
--                   metadata ? 'former_member_promotion'. The Congress is the
--                   roll id's year: (year - 1789) / 2 + 1.
--   top_officials   the 20 officials with the most such rows over every run of
--                   the pass (id, name, role, tier, promoted); top3_promoted
--                   the three promoted rows with the most, for Craig's look.
--   votes_stats     pg_stat_user_tables for votes.
--
-- The votes walk is votes_updated_at from a LITERAL floor (2026-12-03T00:00Z,
-- before the pass's first run; no prod row carried the pass before cc-358),
-- so the planner sees a small range past its histogram and never a sequential
-- scan of votes. updated_at has no upper bound, so a row touched since its
-- insert is still counted by its created_at. A run of this pass started
-- before the floor would be missed: there is none (cc-358 Item 4 reads it).
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1481-read-house-pass.sql
-- =============================================================================
WITH runs AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.rows_inserted, l.rows_failed, l.error_message, l.metadata
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_votes_reread' AND l.metadata ->> 'pass' = 'former-members'
), done_ids AS (
  SELECT DISTINCT d.key AS k, n
    FROM runs r
   CROSS JOIN LATERAL jsonb_each_text(COALESCE(r.metadata -> 'done', '{}'::jsonb)) d
   CROSS JOIN LATERAL unnest(string_to_array(d.value, ',')) part
   CROSS JOIN LATERAL generate_series(split_part(part, '-', 1)::int,
                                      COALESCE(NULLIF(split_part(part, '-', 2), ''), split_part(part, '-', 1))::int) n
), pv AS MATERIALIZED (
  SELECT v.official_id, v.roll_call_id, v.created_at
    FROM public.votes v
   WHERE v.updated_at >= '2026-12-03T00:00Z'
     AND v.chamber = 'House'
     AND v.roll_call_id ~ '^\d{4}-house-\d+$'
), pr AS (
  SELECT r.id AS run_id, pv.official_id,
         ((split_part(pv.roll_call_id, '-', 1)::int - 1789) / 2 + 1) AS congress,
         count(*) AS n, count(DISTINCT pv.roll_call_id) AS rolls
    FROM runs r
    JOIN pv ON pv.created_at >= r.started_at AND pv.created_at <= COALESCE(r.completed_at, now())
   GROUP BY 1, 2, 3
), pro AS (
  SELECT pr.*, (o.metadata ? 'former_member_promotion') AS promoted,
         o.full_name, o.role_title, o.tier, o.is_active
    FROM pr LEFT JOIN public.officials o ON o.id = pr.official_id
), per_off AS (
  SELECT official_id, full_name, role_title, tier, is_active, bool_or(promoted) AS promoted, sum(n) AS n
    FROM pro GROUP BY 1, 2, 3, 4, 5
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'runs', (SELECT jsonb_agg(jsonb_build_object('id', r.id, 'started_at', r.started_at, 'completed_at', r.completed_at,
                                               'status', r.status, 'rows_inserted', r.rows_inserted, 'rows_failed', r.rows_failed,
                                               'error_message', left(r.error_message, 300),
                                               'metadata', r.metadata - 'done') ORDER BY r.started_at)
             FROM runs r),
  'done_by_year', (SELECT jsonb_object_agg(y, c) FROM (SELECT split_part(k, '-', 1) || ' ' || split_part(k, '-', 2) AS y, count(*) AS c
                                                         FROM done_ids GROUP BY 1) x),
  'done_total', (SELECT count(*) FROM done_ids),
  'per_run', (SELECT jsonb_agg(jsonb_build_object('run_id', run_id, 'by_congress', bc, 'by_promoted', bp, 'rows', t, 'officials', o) ORDER BY run_id)
                FROM (SELECT run_id,
                             (SELECT jsonb_object_agg(c, s) FROM (SELECT congress::text AS c, sum(n) AS s FROM pro p2 WHERE p2.run_id = p1.run_id GROUP BY 1) a) AS bc,
                             (SELECT jsonb_object_agg(k, s) FROM (SELECT CASE WHEN promoted THEN 'promoted' WHEN promoted IS NULL THEN 'no officials row' ELSE 'other' END AS k,
                                                                         sum(n) AS s FROM pro p2 WHERE p2.run_id = p1.run_id GROUP BY 1) b) AS bp,
                             sum(n) AS t, count(DISTINCT official_id) AS o
                        FROM pro p1 GROUP BY run_id) q),
  'officials_gaining', (SELECT jsonb_build_object('promoted', count(*) FILTER (WHERE promoted),
                                                  'promoted_rows', COALESCE(sum(n) FILTER (WHERE promoted), 0),
                                                  'other', count(*) FILTER (WHERE NOT promoted OR promoted IS NULL),
                                                  'other_rows', COALESCE(sum(n) FILTER (WHERE NOT promoted OR promoted IS NULL), 0))
                          FROM per_off),
  'top_officials', (SELECT jsonb_agg(jsonb_build_object('id', official_id, 'name', full_name, 'role', role_title, 'tier', tier,
                                                        'is_active', is_active, 'promoted', promoted, 'rows', n) ORDER BY n DESC, official_id)
                      FROM (SELECT * FROM per_off ORDER BY n DESC, official_id LIMIT 20) t),
  'top3_promoted', (SELECT jsonb_agg(jsonb_build_object('id', official_id, 'name', full_name, 'rows', n,
                                                        'url', 'https://www.civitics.com/officials/' || official_id) ORDER BY n DESC, official_id)
                      FROM (SELECT * FROM per_off WHERE promoted ORDER BY n DESC, official_id LIMIT 3) t),
  'votes_stats', (SELECT jsonb_build_object('n_live_tup', n_live_tup, 'n_dead_tup', n_dead_tup, 'n_mod_since_analyze', n_mod_since_analyze,
                                            'n_ins_since_vacuum', n_ins_since_vacuum, 'last_autoanalyze', last_autoanalyze,
                                            'last_autovacuum', last_autovacuum, 'last_analyze', last_analyze, 'last_vacuum', last_vacuum)
                    FROM pg_stat_user_tables WHERE relid = 'public.votes'::regclass)
)) AS house_pass;
