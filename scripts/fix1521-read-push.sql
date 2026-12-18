-- =============================================================================
-- scripts/fix1521-read-push.sql — FIX-1521 (cc-435 R1): the push of
-- 20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql and
-- 20261218002000_fix1521_2_odr_row_index_cleanup_on.sql, read before it and
-- after it, and the first ticks and reaps on dispatch_one_unit e5fa4a40….
-- READ-ONLY. ONE statement, one jsonb_pretty row. No literal instant: every
-- window is relative to now(), so it re-runs as it stands.
--
--   node scripts/db-query.mjs --prod --timeout 15s --file scripts/fix1521-read-push.sql
--   node scripts/db-query.mjs --local --file scripts/fix1521-read-push.sql
--
-- The keys:
--   md5          md5(prosrc) of the six pinned bodies (dispatch_one_unit,
--                crawl_gate, run_entity_connections_rebuild, get_dispatcher_status,
--                box_is_saturated, prod_op_gate)
--   head         supabase_migrations.schema_migrations: max(version), count(*)
--   odr_row      odr-mv-vacuum-analyze's job_registry row, whole
--   vacuum_left  every pipeline_state key LIKE 'vacuum\_left:%', whole (value, updated_at)
--   pause        platform_dials.pause
--   dispatcher_hold  pipeline_state dispatcher_hold, whole, or null
--   ticks_15m    every dispatch_log row of the last 15 minutes, oldest first:
--                id, ticked_at, decision, job, the reason's first 200 characters
--   unreaped     every armed one-shot with no reaped / missed row (step 3's own
--                predicate): id, ticked_at, job, armed_jobname, armed_for
--   odr_armed / odr_reaped  odr's newest `armed` and `reaped` dispatch_log rows, whole
--   odr_runs     the newest three cron.job_run_details rows of odr's one-shots
--                (its newest three arms): jobid, runid, command, status, start, end
--   status       get_dispatcher_status()'s last tick (decision, job, reason,
--                excluded, at). The status call carries no per-row lines (its
--                registry is counts), so …
--   dead_tuples  … each dead_tuples registry row's lines as step 6's branch
--                reads them (20261218001000): vac_rel, n_dead_tup, trigger (the
--                branch's v_trigger expression), pct, line, over_now (n_dead_tup
--                >= line), lastvac (GREATEST(last_vacuum, last_autovacuum, the
--                newest reaped succeeded one-shot)), floor, floor_due_at
--                (lastvac + floor; a phase_lock row's is phase_due_at + floor),
--                its vacuum_left key's over / at, held (G2: the key's over, its
--                at not null, lastvac not later than at, and a floor or now <
--                at + 24 h), pct_due (over_now and not held), its request's
--                requested_at, relpages, relallvisible. Ordered by floor_due_at.
-- =============================================================================

WITH reg AS (
  SELECT j.job, j.deadline_rule, j.unit_call, j.phase_lock, j.phase_due_at,
         CASE WHEN j.unit_shape = 'bare'
              THEN to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))
         END AS vac_rel,
         regexp_match(j.deadline_rule,
           '^dead_tuples > ([0-9]+(?:\.[0-9]+)?)% of trigger(?:\s*\+\s*floor\s+(.+))?$') AS m
    FROM public.job_registry j
   WHERE j.deadline_rule LIKE 'dead_tuples > %'
), lastreap AS (
  SELECT x.job, max(x.ticked_at) AS at
    FROM public.dispatch_log x
   WHERE x.armed_jobid IS NOT NULL AND x.decision = 'reaped' AND x.reason LIKE 'succeeded%'
     AND x.job IN (SELECT job FROM reg)
   GROUP BY x.job
), lines AS (
  SELECT r.job, r.deadline_rule, r.phase_lock, r.phase_due_at, r.vac_rel::text AS vac_rel,
         s.n_dead_tup, c.relpages, c.relallvisible,
         COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(c.reloptions) o
                    WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_threshold'),
                  current_setting('autovacuum_vacuum_threshold')::numeric)
         + COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(c.reloptions) o
                      WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_scale_factor'),
                    current_setting('autovacuum_vacuum_scale_factor')::numeric)
           * GREATEST(c.reltuples, 0)::numeric AS trigger,
         r.m[1]::numeric AS pct,
         r.m[2] AS floor,
         GREATEST(s.last_vacuum, s.last_autovacuum, lr.at) AS lastvac,
         ps.value AS left_key,
         rq.value->>'requested_at' AS requested_at
    FROM reg r
    LEFT JOIN pg_class c ON c.oid = r.vac_rel
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    LEFT JOIN lastreap lr ON lr.job = r.job
    LEFT JOIN public.pipeline_state ps
           ON ps.key = 'vacuum_left:' || r.job AND jsonb_typeof(ps.value) = 'object'
    LEFT JOIN public.pipeline_state rq ON rq.key = 'vacuum_request:' || r.job
), held AS (
  SELECT l.*,
         round(l.trigger * l.pct / 100, 2) AS line,
         l.n_dead_tup >= l.trigger * l.pct / 100 AS over_now,
         CASE WHEN l.floor IS NULL THEN NULL
              WHEN l.phase_lock THEN l.phase_due_at + l.floor::interval
              ELSE l.lastvac + l.floor::interval END AS floor_due_at,
         (l.left_key->>'over')::boolean AS key_over,
         (l.left_key->>'at')::timestamptz AS key_at,
         COALESCE((l.left_key->>'over')::boolean, false)
           AND (l.left_key->>'at') IS NOT NULL
           AND COALESCE(l.lastvac <= (l.left_key->>'at')::timestamptz, true)
           AND (l.floor IS NOT NULL OR now() < (l.left_key->>'at')::timestamptz + interval '24 hours') AS held
    FROM lines l
), odr_arms AS (
  SELECT a.armed_jobid, a.runid_floor
    FROM public.dispatch_log a
   WHERE a.job = 'odr-mv-vacuum-analyze' AND a.decision = 'armed' AND a.armed_jobid IS NOT NULL
   ORDER BY a.id DESC
   LIMIT 3
), st AS (
  SELECT public.get_dispatcher_status() AS s
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
            FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('dispatch_one_unit', 'crawl_gate', 'run_entity_connections_rebuild',
                               'get_dispatcher_status', 'box_is_saturated', 'prod_op_gate')),
  'head', (SELECT jsonb_build_object('version', max(version), 'count', count(*))
             FROM supabase_migrations.schema_migrations),
  'odr_row', (SELECT to_jsonb(j) FROM public.job_registry j WHERE j.job = 'odr-mv-vacuum-analyze'),
  'vacuum_left', (SELECT jsonb_agg(jsonb_build_object('key', key, 'value', value, 'updated_at', updated_at) ORDER BY key)
                    FROM public.pipeline_state WHERE key LIKE 'vacuum\_left:%'),
  'pause', (SELECT pause FROM public.platform_dials LIMIT 1),
  'dispatcher_hold', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                        FROM public.pipeline_state WHERE key = 'dispatcher_hold'),
  'ticks_15m', (SELECT jsonb_agg(jsonb_build_object('id', d.id, 'at', d.ticked_at, 'decision', d.decision,
                                                    'job', d.job, 'reason', left(d.reason, 200)) ORDER BY d.id)
                  FROM public.dispatch_log d
                 WHERE d.ticked_at > now() - interval '15 minutes'),
  'unreaped', (SELECT jsonb_agg(jsonb_build_object('id', a.id, 'at', a.ticked_at, 'job', a.job,
                                                   'armed_jobname', a.armed_jobname, 'armed_for', a.armed_for) ORDER BY a.id)
                 FROM public.dispatch_log a
                WHERE a.armed_jobid IS NOT NULL AND a.decision = 'armed'
                  AND NOT EXISTS (SELECT 1 FROM public.dispatch_log x
                                   WHERE x.armed_jobid = a.armed_jobid
                                     AND x.decision IN ('reaped', 'missed'))),
  'odr_armed', (SELECT to_jsonb(d) FROM public.dispatch_log d
                 WHERE d.job = 'odr-mv-vacuum-analyze' AND d.decision = 'armed' ORDER BY d.id DESC LIMIT 1),
  'odr_reaped', (SELECT to_jsonb(d) FROM public.dispatch_log d
                  WHERE d.job = 'odr-mv-vacuum-analyze' AND d.decision = 'reaped' ORDER BY d.id DESC LIMIT 1),
  'odr_runs', (SELECT jsonb_agg(x ORDER BY x.runid DESC) FROM (
                 SELECT d.jobid, d.runid, d.command, d.status, d.start_time, d.end_time
                   FROM odr_arms a
                   JOIN cron.job_run_details d ON d.runid > COALESCE(a.runid_floor, 0) AND d.jobid = a.armed_jobid
                  ORDER BY d.runid DESC
                  LIMIT 3) x),
  'status', (SELECT jsonb_build_object('at', s->'last_tick_at', 'decision', s->'last_decision', 'job', s->'last_job',
                                       'reason', s->'last_reason', 'excluded', s->'last_excluded') FROM st),
  'dead_tuples', (SELECT jsonb_agg(jsonb_build_object(
                     'job', h.job, 'rule', h.deadline_rule, 'vac_rel', h.vac_rel, 'n_dead_tup', h.n_dead_tup,
                     'trigger', round(h.trigger, 1), 'pct', h.pct, 'line', h.line, 'over_now', h.over_now,
                     'lastvac', h.lastvac, 'floor', h.floor, 'floor_due_at', h.floor_due_at,
                     'key_over', h.key_over, 'key_at', h.key_at, 'held', h.held,
                     'pct_due', h.over_now AND NOT h.held, 'requested_at', h.requested_at,
                     'relpages', h.relpages, 'relallvisible', h.relallvisible)
                   ORDER BY h.floor_due_at NULLS LAST, h.job)
                    FROM held h)
)) AS fix1521_read_push;
