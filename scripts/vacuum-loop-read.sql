-- =============================================================================
-- cc-427 — READ the odr vacuum loop: why `VACUUM (ANALYZE)
-- public.official_donor_rollup_mv` leaves ~27,000 dead tuples counted, so the
-- dispatcher's dead_tuples term re-arms it every tick (since 19:55Z 12-14,
-- cc-422 spare 2). Read-only; six statements, each one jsonb_pretty row
-- (D2 added by cc-430 W4, around its one INDEX_CLEANUP ON statement).
-- Nothing here cancels, terminates, drops, rolls back or vacuums anything; a
-- holder is NAMED, with the statement that would end it as text, not run.
--
--   X1 the xmin horizon's candidates: every pg_stat_activity row (not this
--      read's own pid) with a backend_xmin or backend_xid, or idle in
--      transaction, or a transaction over 10 minutes old (oldest first by the
--      greater of the two ages; the first 300 characters of `query`); every
--      replication slot whole with age(xmin) and age(catalog_xmin) (a
--      catalog_xmin holds catalog tables only and is printed apart); every
--      prepared transaction with age(transaction); every standby's
--      backend_xmin and its age; the frame (now, the postmaster's start, this
--      snapshot's xmin / xmax, pg_read_all_stats membership, six settings);
--      `holder` = the candidate with the greatest age, `explains_loop` true
--      only for a backend whose xact_start (else backend_start) or a prepared
--      transaction whose `prepared` is before 2026-12-14T19:55:00Z, the
--      statement that would end it as text (NOT RUN). `live` is every
--      dispatcher arm not yet reaped, for the live-unit STOP row.
--   X2 the MV across one arm (run it TWICE, >= 5 minutes apart, after
--      vacuum_count has grown): pg_stat_user_tables' row whole; pg_class's
--      reltuples / relpages / relallvisible / reloptions; now() and this
--      snapshot's xmin / xmax; the 15 pg_stat_statements rows by calls whose
--      query names official_donor_rollup_mv (queryid, calls, rows,
--      total_exec_time, the first 160 characters); the odr dispatch_log rows
--      of the last 15 minutes (the loop-stopped STOP row); `live`.
--   X3 every job_registry row whose deadline_rule starts `dead_tuples > `,
--      against its line: the table by the dispatcher's own vac_rel
--      expression, reltuples, reloptions, the threshold and scale factor the
--      dispatcher uses, the trigger, the line (the rule's percentage of it),
--      n_dead_tup, dead as a percentage of the trigger, over the line or not
--      (the dispatcher's own >=), last_vacuum, last_autovacuum, the newest
--      `reaped` / `succeeded` dispatch_log row's instant, relallvisible /
--      relpages, and the count of `armed` rows in the last 24 h and since
--      2026-12-14T19:55:00Z.
--   X4 every pg_stat_user_tables row (any schema) whose later of last_vacuum
--      and last_autovacuum is after 2026-12-14T19:55:00Z: how many, how many
--      read n_dead_tup 0, and the 30 with the most dead tuples (n_live_tup,
--      n_dead_tup, the vacuum's instant and kind, seconds since it,
--      n_mod_since_analyze, the two analyze instants, relallvisible /
--      relpages, and `under_10min` when read under 10 minutes after the
--      vacuum). Printed, not judged.
--   D1 the onset: every dispatch_log row of odr-mv-vacuum-analyze from
--      07:00:00Z to 20:10:00Z 12-14 whole; every `armed` row of any job from
--      07:47:10Z to 19:55:01Z that day (job, instant, armed_for, the reason's
--      first 160 characters); every data_sync_log row started in that span
--      (pipeline, start, end, status, rows) — the writers a dispatcher arm
--      does not show.
--   D2 the loop around cc-430's statement (W4): every dispatch_log row of
--      odr-mv-vacuum-analyze from the literal w.lo to the read, whole (the
--      reason whole; cc-430 set w.lo 03:17Z 12-17, 60 minutes before the
--      statement's planned start; cc-434 L1 sets 04:00Z 12-17, so the first
--      day after the statement reads on the clock, the floor's arm due at
--      04:23Z 12-18 among it; cc-438 K3 sets 04:00Z 12-18, so the read holds
--      the last floor arm on the old text (04:23:01Z, reaped 04:27:00Z 12-18),
--      every row on the new body since the push (06:47:09Z 12-18) and the
--      first floor arm on the new text near 04:27Z 12-19, and the rows from
--      04:27:01Z 12-18 on are cc-430's line; cc-444 K1 sets 04:00Z 12-19, so
--      the read holds 12-19's floor arm on the new text (04:29:01Z, reaped
--      04:33:00Z), 12-20's floor and the first arm after a refresh that wrote
--      the MV); the count of its `armed` rows by UTC hour from
--      2026-12-14T19:00Z to the read; its newest `armed` row and its newest
--      `reaped` row, whole. The row's ttd and term NOW are not printed: no
--      committed read computes them (dispatch_one_unit keeps v_ttd / v_term
--      in its own variables; an `armed` row's reason prints `<rule> → <ttd>`
--      at the arm, never the term), and nothing is derived here by hand.
--
-- X3's trigger is copied from dispatch_one_unit's dead_tuples branch at pin
-- e5fa4a400dffff3b0eb0a0a4c63d68b7 (supabase/migrations/
-- 20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql:982-989,
-- vac_rel at :865-867, the line's >= at :994), with v_relopts -> c.reloptions
-- and v_reltuples -> c.reltuples. It is not re-derived. The pin moved at
-- cc-435 (FIX-1521, 2026-12-18 06:47:08Z) from af6f430d… (20261203002000
-- :893-900 / :776-778 / :905); these lines are byte-identical in both. X3
-- reads no vacuum_left:<job> key, so a row FIX-1521's hold (G2, :996-1021)
-- keeps off its pct term still prints its line here as it stands.
--
-- Every dispatch_log / data_sync_log range is a literal- or now()-derived
-- floor on an indexed column (dispatch_log ticked_at DESC, data_sync_log
-- started_at DESC). X1, X3 and X4 name no window; D1's two windows are
-- literals (12-14, the onset) and do not move on a re-run. D2's w.lo and its
-- by-hour floor are literals; its upper bound is the read.
--
-- Run each statement alone, from the primary checkout (READ ONLY is enforced
-- by --prod); <s> is a scratch directory:
--   X1  awk '/^-- X1 /,/^-- X2 /' scripts/vacuum-loop-read.sql > <s>/x1.sql && node scripts/db-query.mjs --prod --timeout 15s --file <s>/x1.sql
--   X2  awk '/^-- X2 /,/^-- X3 /' scripts/vacuum-loop-read.sql > <s>/x2.sql && node scripts/db-query.mjs --prod --timeout 15s --file <s>/x2.sql
--   X3  awk '/^-- X3 /,/^-- X4 /' scripts/vacuum-loop-read.sql > <s>/x3.sql && node scripts/db-query.mjs --prod --timeout 15s --file <s>/x3.sql
--   X4  awk '/^-- X4 /,/^-- D1 /' scripts/vacuum-loop-read.sql > <s>/x4.sql && node scripts/db-query.mjs --prod --timeout 15s --file <s>/x4.sql
--   D1  awk '/^-- D1 /,/^-- D2 /' scripts/vacuum-loop-read.sql > <s>/d1.sql && node scripts/db-query.mjs --prod --timeout 15s --file <s>/d1.sql
--   D2  awk '/^-- D2 /,0' scripts/vacuum-loop-read.sql > <s>/d2.sql && node scripts/db-query.mjs --prod --timeout 15s --file <s>/d2.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

-- X1 the xmin horizon's candidates ----------------------------------------------
WITH b AS (
  SELECT a.*, GREATEST(age(a.backend_xmin), age(a.backend_xid)) AS xage
    FROM pg_stat_activity a
   WHERE a.pid <> pg_backend_pid()
     AND (a.backend_xmin IS NOT NULL OR a.backend_xid IS NOT NULL
          OR a.state LIKE 'idle in transaction%'
          OR a.xact_start < now() - interval '10 minutes')
),
cand AS (
  SELECT 'backend' AS kind, b.pid::text AS id, b.xage,
         COALESCE(b.xact_start, b.backend_start) AS since,
         format('SELECT pg_terminate_backend(%s);', b.pid) AS would_end
    FROM b WHERE b.xage IS NOT NULL
  UNION ALL
  SELECT 'slot', s.slot_name::text, age(s.xmin), NULL::timestamptz,
         format('SELECT pg_drop_replication_slot(%L);', s.slot_name)
    FROM pg_replication_slots s WHERE s.xmin IS NOT NULL
  UNION ALL
  SELECT 'prepared', p.gid, age(p.transaction), p.prepared,
         format('ROLLBACK PREPARED %L;', p.gid)
    FROM pg_prepared_xacts p
  UNION ALL
  SELECT 'standby', COALESCE(r.application_name, r.pid::text), age(r.backend_xmin), NULL::timestamptz,
         'no single statement: the standby''s own hot_standby_feedback'
    FROM pg_stat_replication r WHERE r.backend_xmin IS NOT NULL
),
top AS (SELECT * FROM cand ORDER BY xage DESC NULLS LAST, kind, id LIMIT 1)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'frame', jsonb_build_object(
      'now', now(), 'postmaster_start', pg_postmaster_start_time(),
      'snapshot_xmin', pg_snapshot_xmin(pg_current_snapshot())::text,
      'snapshot_xmax', pg_snapshot_xmax(pg_current_snapshot())::text,
      'current_user', current_user,
      'pg_read_all_stats', pg_has_role(current_user, 'pg_read_all_stats', 'member'),
      'settings', (SELECT jsonb_object_agg(n, current_setting(n, true))
                     FROM unnest(ARRAY['idle_in_transaction_session_timeout', 'idle_session_timeout',
                                       'transaction_timeout', 'hot_standby_feedback',
                                       'track_commit_timestamp', 'max_prepared_transactions']) AS n)),
  'n_backends_all', (SELECT count(*) FROM pg_stat_activity),
  'backends', (SELECT jsonb_agg(jsonb_build_object(
       'pid', b.pid, 'backend_type', b.backend_type, 'usename', b.usename,
       'application_name', b.application_name, 'client_addr', b.client_addr::text,
       'state', b.state, 'wait_event_type', b.wait_event_type, 'wait_event', b.wait_event,
       'backend_start', b.backend_start, 'xact_start', b.xact_start,
       'state_change', b.state_change, 'query_start', b.query_start,
       'backend_xmin', b.backend_xmin::text, 'age_backend_xmin', age(b.backend_xmin),
       'backend_xid', b.backend_xid::text, 'age_backend_xid', age(b.backend_xid),
       'query', left(b.query, 300)) ORDER BY b.xage DESC NULLS LAST, b.pid) FROM b),
  'slots', (SELECT jsonb_agg(to_jsonb(s) || jsonb_build_object('age_xmin', age(s.xmin)) ORDER BY s.slot_name)
              FROM pg_replication_slots s),
  'slot_catalog_xmin', (SELECT jsonb_agg(jsonb_build_object('slot_name', s.slot_name, 'catalog_xmin', s.catalog_xmin::text,
                                                            'age_catalog_xmin', age(s.catalog_xmin)) ORDER BY s.slot_name)
                          FROM pg_replication_slots s WHERE s.catalog_xmin IS NOT NULL),
  'prepared', (SELECT jsonb_agg(to_jsonb(p) || jsonb_build_object('age', age(p.transaction)) ORDER BY p.prepared)
                 FROM pg_prepared_xacts p),
  'standbys', (SELECT jsonb_agg(jsonb_build_object('application_name', r.application_name, 'state', r.state,
                                                   'backend_xmin', r.backend_xmin::text, 'age', age(r.backend_xmin)))
                 FROM pg_stat_replication r),
  'holder', (SELECT jsonb_build_object(
       'kind', t.kind, 'id', t.id, 'age', t.xage, 'since', t.since,
       'explains_loop', CASE WHEN t.kind IN ('backend', 'prepared')
                             THEN t.since < '2026-12-14T19:55:00Z'::timestamptz END,
       'would_end_NOT_RUN', t.would_end) FROM top t),
  'live', (SELECT jsonb_agg(jsonb_build_object('job', a.job, 'ticked_at', a.ticked_at, 'armed_for', a.armed_for,
                                               'since_arm_s', round(EXTRACT(epoch FROM clock_timestamp() - a.ticked_at)::numeric))
                            ORDER BY a.ticked_at)
             FROM public.dispatch_log a
            WHERE a.ticked_at >= now() - interval '2 hours'
              AND a.decision = 'armed' AND a.armed_jobid IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM public.dispatch_log x
                               WHERE x.armed_jobid = a.armed_jobid AND x.decision IN ('reaped', 'missed')))
)) AS x1_horizon;

-- X2 the MV across one arm --------------------------------------------------------
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'now', now(),
  'snapshot_xmin', pg_snapshot_xmin(pg_current_snapshot())::text,
  'snapshot_xmax', pg_snapshot_xmax(pg_current_snapshot())::text,
  'stats', (SELECT to_jsonb(s) FROM pg_stat_user_tables s
             WHERE s.relid = 'public.official_donor_rollup_mv'::regclass),
  'class', (SELECT jsonb_build_object('relkind', c.relkind, 'reltuples', c.reltuples, 'relpages', c.relpages,
                                      'relallvisible', c.relallvisible,
                                      'not_allvisible', c.relpages - c.relallvisible,
                                      'allvisible_frac', round(c.relallvisible::numeric / NULLIF(c.relpages, 0), 4),
                                      'reloptions', c.reloptions)
              FROM pg_class c WHERE c.oid = 'public.official_donor_rollup_mv'::regclass),
  'pgss', (SELECT jsonb_agg(jsonb_build_object('queryid', q.queryid::text, 'calls', q.calls, 'rows', q.rows,
                                               'total_exec_time', round(q.total_exec_time::numeric, 1),
                                               'query', q.query) ORDER BY q.calls DESC, q.queryid)
             FROM (SELECT p.queryid, p.calls, p.rows, p.total_exec_time, left(p.query, 160) AS query
                     FROM extensions.pg_stat_statements p
                    WHERE p.query ILIKE '%official_donor_rollup_mv%'
                    ORDER BY p.calls DESC, p.queryid
                    LIMIT 15) q),
  'odr_rows_15m', (SELECT jsonb_agg(jsonb_build_object('id', d.id, 'ticked_at', d.ticked_at, 'decision', d.decision,
                                                       'reason', left(d.reason, 160), 'armed_for', d.armed_for,
                                                       'unit_ms', d.unit_ms) ORDER BY d.ticked_at, d.id)
                     FROM public.dispatch_log d
                    WHERE d.ticked_at >= now() - interval '15 minutes'
                      AND d.job = 'odr-mv-vacuum-analyze' AND d.decision IN ('armed', 'reaped', 'missed')),
  'live', (SELECT jsonb_agg(jsonb_build_object('job', a.job, 'ticked_at', a.ticked_at, 'armed_for', a.armed_for,
                                               'since_arm_s', round(EXTRACT(epoch FROM clock_timestamp() - a.ticked_at)::numeric))
                            ORDER BY a.ticked_at)
             FROM public.dispatch_log a
            WHERE a.ticked_at >= now() - interval '2 hours'
              AND a.decision = 'armed' AND a.armed_jobid IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM public.dispatch_log x
                               WHERE x.armed_jobid = a.armed_jobid AND x.decision IN ('reaped', 'missed')))
)) AS x2_mv;

-- X3 every dead_tuples row against its line ---------------------------------------
WITH reg AS (
  SELECT j.job, j.deadline_rule, j.unit_call,
         CASE WHEN j.unit_shape = 'bare'
              THEN to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))
         END AS vac_rel,
         regexp_match(j.deadline_rule,
           '^dead_tuples > ([0-9]+(?:\.[0-9]+)?)% of trigger(?:\s*\+\s*floor\s+(.+))?$') AS m
    FROM public.job_registry j
   WHERE j.deadline_rule LIKE 'dead_tuples > %'
),
t AS (
  SELECT r.job, r.deadline_rule, r.vac_rel, r.m,
         c.reltuples, c.reloptions, c.relpages, c.relallvisible,
         s.n_dead_tup, s.last_vacuum, s.last_autovacuum,
         COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(c.reloptions) o
                    WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_threshold'),
                  current_setting('autovacuum_vacuum_threshold')::numeric) AS threshold,
         COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(c.reloptions) o
                    WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_scale_factor'),
                  current_setting('autovacuum_vacuum_scale_factor')::numeric) AS scale_factor,
         -- dispatch_one_unit's v_trigger, copied (20261203002000:893-900)
         COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(c.reloptions) o
                    WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_threshold'),
                  current_setting('autovacuum_vacuum_threshold')::numeric)
         + COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(c.reloptions) o
                      WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_scale_factor'),
                    current_setting('autovacuum_vacuum_scale_factor')::numeric)
           * GREATEST(c.reltuples, 0)::numeric AS trig
    FROM reg r
    LEFT JOIN pg_class c ON c.oid = r.vac_rel
    LEFT JOIN pg_stat_user_tables s ON s.relid = r.vac_rel
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'n_rows', (SELECT count(*) FROM t),
  'rows', (SELECT jsonb_agg(jsonb_build_object(
       'job', t.job, 'rule', t.deadline_rule, 'table', t.vac_rel::text,
       'reltuples', t.reltuples, 'reloptions', t.reloptions,
       'threshold', t.threshold, 'scale_factor', t.scale_factor,
       'trigger', round(t.trig, 1),
       'line', round(t.trig * (t.m)[1]::numeric / 100, 1),
       'n_dead_tup', t.n_dead_tup,
       'dead_pct_of_trigger', round(100 * t.n_dead_tup / NULLIF(t.trig, 0), 1),
       'over_line', t.n_dead_tup >= t.trig * (t.m)[1]::numeric / 100,
       'last_vacuum', t.last_vacuum, 'last_autovacuum', t.last_autovacuum,
       'last_reaped_succeeded', (SELECT max(x.ticked_at) FROM public.dispatch_log x
                                  WHERE x.armed_jobid IS NOT NULL AND x.job = t.job
                                    AND x.decision = 'reaped' AND x.reason LIKE 'succeeded%'),
       'relpages', t.relpages, 'relallvisible', t.relallvisible,
       'allvisible_frac', round(t.relallvisible::numeric / NULLIF(t.relpages, 0), 4),
       'armed_24h', (SELECT count(*) FROM public.dispatch_log x
                      WHERE x.ticked_at >= now() - interval '24 hours'
                        AND x.job = t.job AND x.decision = 'armed'),
       'armed_since_onset', (SELECT count(*) FROM public.dispatch_log x
                              WHERE x.ticked_at >= '2026-12-14T19:55:00Z'::timestamptz
                                AND x.job = t.job AND x.decision = 'armed'))
     ORDER BY (t.n_dead_tup >= t.trig * (t.m)[1]::numeric / 100) DESC NULLS LAST, t.job) FROM t)
)) AS x3_lines;

-- X4 what the vacuums since the onset left -----------------------------------------
WITH v AS (
  SELECT s.schemaname, s.relname, s.relid, s.n_live_tup, s.n_dead_tup, s.n_mod_since_analyze,
         s.last_vacuum, s.last_autovacuum, s.last_analyze, s.last_autoanalyze,
         GREATEST(s.last_vacuum, s.last_autovacuum) AS vac_at,
         CASE WHEN s.last_autovacuum IS NULL OR s.last_vacuum >= s.last_autovacuum THEN 'vacuum' ELSE 'autovacuum' END AS vac_kind
    FROM pg_stat_user_tables s
   WHERE GREATEST(s.last_vacuum, s.last_autovacuum) > '2026-12-14T19:55:00Z'::timestamptz
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'n_vacuumed_since_onset', (SELECT count(*) FROM v),
  'n_zero_dead', (SELECT count(*) FROM v WHERE v.n_dead_tup = 0),
  'top30', (SELECT jsonb_agg(jsonb_build_object(
       'table', x.schemaname || '.' || x.relname, 'n_live_tup', x.n_live_tup, 'n_dead_tup', x.n_dead_tup,
       'vac_at', x.vac_at, 'vac_kind', x.vac_kind,
       's_since_vac', round(EXTRACT(epoch FROM clock_timestamp() - x.vac_at)::numeric),
       'under_10min', clock_timestamp() - x.vac_at < interval '10 minutes',
       'n_mod_since_analyze', x.n_mod_since_analyze,
       'last_analyze', x.last_analyze, 'last_autoanalyze', x.last_autoanalyze,
       'relallvisible', c.relallvisible, 'relpages', c.relpages,
       'allvisible_frac', round(c.relallvisible::numeric / NULLIF(c.relpages, 0), 4))
     ORDER BY x.n_dead_tup DESC, x.relname)
     FROM (SELECT * FROM v ORDER BY v.n_dead_tup DESC, v.relname LIMIT 30) x
     JOIN pg_class c ON c.oid = x.relid)
)) AS x4_left;

-- D1 the onset -------------------------------------------------------------------
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'odr_rows', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.ticked_at, d.id)
                 FROM public.dispatch_log d
                WHERE d.ticked_at >= '2026-12-14T07:00:00Z'::timestamptz
                  AND d.ticked_at <  '2026-12-14T20:10:00Z'::timestamptz
                  AND d.job = 'odr-mv-vacuum-analyze'),
  'armed_any', (SELECT jsonb_agg(jsonb_build_object('job', d.job, 'ticked_at', d.ticked_at, 'armed_for', d.armed_for,
                                                    'reason', left(d.reason, 160)) ORDER BY d.ticked_at, d.id)
                  FROM public.dispatch_log d
                 WHERE d.ticked_at >= '2026-12-14T07:47:10Z'::timestamptz
                   AND d.ticked_at <  '2026-12-14T19:55:01Z'::timestamptz
                   AND d.decision = 'armed'),
  'sync_rows', (SELECT jsonb_agg(jsonb_build_object('pipeline', l.pipeline, 'started_at', l.started_at,
                                                    'completed_at', l.completed_at, 'status', l.status,
                                                    'rows_inserted', l.rows_inserted, 'rows_updated', l.rows_updated)
                                 ORDER BY l.started_at, l.id)
                  FROM public.data_sync_log l
                 WHERE l.started_at >= '2026-12-14T07:47:10Z'::timestamptz
                   AND l.started_at <  '2026-12-14T19:55:01Z'::timestamptz)
)) AS d1_onset;

-- D2 the loop around cc-430's statement --------------------------------------------
WITH w AS (SELECT '2026-12-20T04:00:00Z'::timestamptz AS lo, '2026-12-14T19:00:00Z'::timestamptz AS hours_lo),
odr AS MATERIALIZED (
  SELECT d.*
    FROM public.dispatch_log d, w
   WHERE d.ticked_at >= w.hours_lo
     AND d.job = 'odr-mv-vacuum-analyze'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hours_lo', hours_lo) FROM w),
  'rows_since_lo', (SELECT jsonb_agg(to_jsonb(o) ORDER BY o.ticked_at, o.id)
                      FROM odr o, w WHERE o.ticked_at >= w.lo),
  'armed_by_hour', (SELECT jsonb_agg(jsonb_build_object('hour', h.hour, 'armed', h.n) ORDER BY h.hour)
                      FROM (SELECT date_trunc('hour', o.ticked_at) AS hour, count(*) AS n
                              FROM odr o WHERE o.decision = 'armed' GROUP BY 1) h),
  'armed_total', (SELECT count(*) FROM odr o WHERE o.decision = 'armed'),
  'newest_armed', (SELECT to_jsonb(o) FROM odr o WHERE o.decision = 'armed' ORDER BY o.ticked_at DESC, o.id DESC LIMIT 1),
  'newest_reaped', (SELECT to_jsonb(o) FROM odr o WHERE o.decision = 'reaped' ORDER BY o.ticked_at DESC, o.id DESC LIMIT 1)
)) AS d2_loop;
