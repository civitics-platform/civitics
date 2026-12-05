-- =============================================================================
-- FIX-1483 (cc-363, the B2 STOP row) — READ every stored Senate row the
-- vote-rolls walker named `stored_unreached`: a stored votes row on a roll
-- whose official no LIS id of the roll's file reaches. Read-only; one
-- statement, one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: fix1483-read-senate-casts-runs.sql counts stored_unreached
-- per run (32 official ids over four runs at cc-363's read) and
-- fix1483-read-senate-casts.sql prints only the last five runs' blocks. The
-- STOP row asks for each roll with its LIS ids, the stored row and the file's
-- entry. The file is not fetched again (no GET to senate.gov): the file's
-- entries the key could not resolve are on the roll's stamp
-- (casts_detail.unresolved: LIS id, the name and state as printed, the cast as
-- printed, why), and the run's per-roll line carries what the read planned.
--
-- Reads:
--   by_official   each official id a stamp names unreached: its officials row
--                 (name, role, tier, is_active, state, source_ids, created_at),
--                 the rolls (count, first, last), its stored casts on them.
--   rolls         each stamped roll with a non-empty stored_unreached: the
--                 roll's date and question, the stamp's in_file / stored /
--                 inserted / unresolved (the file's unresolved entries whole)
--                 and stored_unreached; for each unreached official its
--                 stored votes row (vote, created_at, updated_at, metadata);
--                 the votes rows the read inserted on that roll (created
--                 inside the run that stamped it) with their officials' names;
--                 the run (id, start) whose span holds the stamp.
--   run_blocks    each run since the merge whose casts block names
--                 stored_unreached: the block's array and the per-roll lines
--                 for those rolls.
--
-- Plan: vote_rolls (about 4,800 rows) whole; votes by its (roll_call_id,
-- official_id) unique index and votes_roll_call; officials by its key;
-- data_sync_log by idx_data_sync_log_pipeline from a literal floor.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1483-read-stored-unreached.sql
-- =============================================================================
WITH runs AS (
  SELECT l.id, l.started_at, COALESCE(l.completed_at, now()) AS ended_at, l.metadata -> 'casts' AS c
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_vote_rolls'
     AND l.started_at > '2026-12-03T05:12:45Z'
), st AS (
  SELECT vr.roll_call_id, vr.congress, vr.vote_date, vr.question, vr.casts_read_at, vr.casts_detail AS d
    FROM public.vote_rolls vr
   WHERE vr.chamber = 'Senate'
     AND jsonb_typeof(vr.casts_detail -> 'stored_unreached') = 'array'
     AND jsonb_array_length(vr.casts_detail -> 'stored_unreached') > 0
), pairs AS (
  SELECT st.roll_call_id, (x #>> '{}')::uuid AS official_id
    FROM st CROSS JOIN LATERAL jsonb_array_elements(st.d -> 'stored_unreached') x
), stamp_run AS (
  SELECT st.roll_call_id, r.id AS run_id, r.started_at, r.ended_at
    FROM st JOIN runs r ON st.casts_read_at >= r.started_at AND st.casts_read_at <= r.ended_at
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'stamps_with_unreached', (SELECT count(*) FROM st),
  'pairs', (SELECT count(*) FROM pairs),
  'by_official', (SELECT jsonb_agg(x ORDER BY x ->> 'rolls' DESC) FROM (
      SELECT jsonb_build_object(
               'official_id', p.official_id,
               'official', (SELECT jsonb_build_object('full_name', o.full_name, 'role_title', o.role_title, 'tier', o.tier, 'is_active', o.is_active,
                                                      'state', o.metadata ->> 'state', 'source_ids', o.source_ids, 'primary_source', o.primary_source,
                                                      'created_at', o.created_at, 'term_start', o.term_start, 'term_end', o.term_end)
                              FROM public.officials o WHERE o.id = p.official_id),
               'rolls', count(*),
               'first_roll', min(p.roll_call_id), 'last_roll', max(p.roll_call_id),
               'stored_casts', (SELECT jsonb_object_agg(v2.vote, v2.n) FROM (
                                  SELECT v.vote, count(*) AS n FROM pairs p2 JOIN public.votes v ON v.roll_call_id = p2.roll_call_id AND v.official_id = p2.official_id
                                   WHERE p2.official_id = p.official_id GROUP BY v.vote) v2)) AS x
        FROM pairs p GROUP BY p.official_id) bo),
  'rolls', (SELECT jsonb_agg(jsonb_build_object(
                'roll', st.roll_call_id, 'vote_date', st.vote_date, 'question', st.question, 'casts_read_at', st.casts_read_at,
                'run', (SELECT jsonb_build_object('id', left(sr.run_id::text, 8), 'started_at', sr.started_at) FROM stamp_run sr WHERE sr.roll_call_id = st.roll_call_id),
                'in_file', st.d -> 'in_file', 'stored', st.d -> 'stored', 'inserted', st.d -> 'inserted',
                'unresolved_in_file', st.d -> 'unresolved',
                'stored_unreached', (SELECT jsonb_agg(jsonb_build_object(
                                        'official_id', p.official_id,
                                        'name', (SELECT o.full_name || ' / ' || COALESCE(o.role_title, '?') || ' / ' || COALESCE(o.tier, '?') FROM public.officials o WHERE o.id = p.official_id),
                                        'stored_row', (SELECT jsonb_build_object('vote', v.vote, 'created_at', v.created_at, 'updated_at', v.updated_at, 'metadata', v.metadata)
                                                         FROM public.votes v WHERE v.roll_call_id = p.roll_call_id AND v.official_id = p.official_id)))
                                       FROM pairs p WHERE p.roll_call_id = st.roll_call_id),
                'inserted_rows', (SELECT jsonb_agg(jsonb_build_object('official_id', v.official_id, 'vote', v.vote, 'created_at', v.created_at,
                                                                      'name', (SELECT o.full_name || ' / ' || COALESCE(o.tier, '?') FROM public.officials o WHERE o.id = v.official_id)) ORDER BY v.created_at)
                                    FROM stamp_run sr JOIN public.votes v ON v.roll_call_id = sr.roll_call_id
                                   WHERE sr.roll_call_id = st.roll_call_id AND v.created_at >= sr.started_at AND v.created_at <= sr.ended_at))
              ORDER BY st.roll_call_id)
              FROM st),
  'run_blocks', (SELECT jsonb_agg(jsonb_build_object(
                    'run', left(r.id::text, 8), 'started_at', r.started_at, 'stored_unreached', r.c -> 'stored_unreached',
                    'lines', (SELECT jsonb_agg(ln) FROM jsonb_array_elements(COALESCE(r.c -> 'lines', '[]'::jsonb)) ln
                               WHERE jsonb_typeof(ln -> 'stored_unreached') = 'array' AND jsonb_array_length(ln -> 'stored_unreached') > 0))
                    ORDER BY r.started_at)
                   FROM runs r
                  WHERE jsonb_typeof(r.c -> 'stored_unreached') = 'array' AND jsonb_array_length(r.c -> 'stored_unreached') > 0)
)) AS stored_unreached;
