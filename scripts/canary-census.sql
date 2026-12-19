-- =============================================================================
-- scripts/canary-census.sql — FIX-1516 (cc-438 N1 / N2): every pipeline the
-- canary lists, against what starts it, and whom the canary has judged since
-- 12-01. READ-ONLY; two statements, each one jsonb_pretty row. Printed, not
-- judged: no class is assigned and nothing here is built on (FIX-1516's design
-- is Cowork's).
--
--   N1  list_scheduled_rollup_pipelines() called ONCE (f, MATERIALIZED), at its
--       default lookback. One object a pipeline, all of them, by name:
--         - from the entry: driver, cadence_source, cadence_hours,
--           cadence_support, report_after_hours, escalate_after_hours, held,
--           retired, orphan, has_closures, jobname;
--         - its rollup_watch_overrides row (cadence_hours, held_since,
--           retired_at, md5(note)) or "none";
--         - every job_registry row whose `pipeline` is this one (job, runner,
--           deadline_rule, unit_call) or "none";
--         - the distinct metadata->>'github_workflow' values on its
--           data_sync_log rows of the last 30 days;
--         - those rows by status;
--         - its newest row: started_at, status, whether the metadata carries
--           next_due_at, the first 80 characters of metadata->>'skip_reason'
--           (data_sync_log has no skip_reason column; sync-log.ts writes it
--           into the metadata);
--         - over its `complete` rows in the function's lookback: n, and the
--           gaps start to start of 0.5 h or more (the function's own
--           same-run floor) as p25 / p50 / p75 / max, in hours.
--       Beside the list: every job_registry row with a `pipeline` the function
--       does not list; the function's md5(prosrc), its pipeline count, its
--       lookback and its orphans.
--   N2  every canary_check data_sync_log row from 2026-12-01T00:00:00Z: for each
--       condition key starting `rollup:`, the runs at report and at escalate,
--       with the first and last instant of each; the run count and how many
--       carried metadata `escalated` true.
--
-- Every data_sync_log range is a now()- or literal-derived floor on an indexed
-- column: (started_at DESC), (status, started_at DESC), (pipeline, started_at
-- DESC). N1 gives the function 30 s (C2 / C3's note in
-- scripts/canary-read-runs.sql: over 15 s on prod while
-- refresh-derived-mvs-weekly ran).
--
-- Run each statement alone, from the primary checkout (READ ONLY is enforced
-- by --prod); <s> is a scratch directory:
--   N1  awk '/^-- N1 /,/^-- N2 /' scripts/canary-census.sql > <s>/n1.sql && node scripts/db-query.mjs --prod --timeout 30s --file <s>/n1.sql
--   N2  awk '/^-- N2 /,0' scripts/canary-census.sql > <s>/n2.sql && node scripts/db-query.mjs --prod --timeout 30s --file <s>/n2.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

-- N1 every listed pipeline against what starts it ------------------------------
WITH f AS MATERIALIZED (SELECT public.list_scheduled_rollup_pipelines() AS a),
e AS MATERIALIZED (
  SELECT x->>'pipeline' AS pipeline, x
    FROM f, jsonb_array_elements(COALESCE(f.a->'pipelines', '[]'::jsonb)) x
),
lb AS (SELECT COALESCE((f.a->>'lookback_days')::int, 90) AS days FROM f),
d30 AS MATERIALIZED (
  SELECT l.pipeline, l.status, l.metadata->>'github_workflow' AS wf
    FROM public.data_sync_log l
   WHERE l.started_at >= now() - interval '30 days'
     AND l.pipeline IN (SELECT pipeline FROM e)
),
c AS MATERIALIZED (
  SELECT l.pipeline, l.started_at
    FROM public.data_sync_log l, lb
   WHERE l.status = 'complete'
     AND l.started_at >= now() - make_interval(days => lb.days)
     AND l.pipeline IN (SELECT pipeline FROM e)
),
g AS (
  SELECT c.pipeline,
         EXTRACT(epoch FROM (c.started_at - lag(c.started_at) OVER (PARTITION BY c.pipeline ORDER BY c.started_at))) / 3600.0 AS gap_h
    FROM c
),
gq AS (
  SELECT g.pipeline, count(*) AS n_gaps,
         round(percentile_cont(0.25) WITHIN GROUP (ORDER BY g.gap_h)::numeric, 2) AS p25,
         round(percentile_cont(0.50) WITHIN GROUP (ORDER BY g.gap_h)::numeric, 2) AS p50,
         round(percentile_cont(0.75) WITHIN GROUP (ORDER BY g.gap_h)::numeric, 2) AS p75,
         round(max(g.gap_h)::numeric, 2) AS max
    FROM g WHERE g.gap_h >= 0.5
   GROUP BY 1
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'fn_md5', (SELECT md5(p.prosrc) FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'list_scheduled_rollup_pipelines'),
  'pipeline_count', (SELECT f.a->'pipeline_count' FROM f),
  'lookback_days', (SELECT days FROM lb),
  'orphans', (SELECT f.a->'orphans' FROM f),
  'pipelines', (SELECT jsonb_agg(jsonb_build_object(
       'pipeline', e.pipeline,
       'entry', jsonb_build_object(
          'driver', e.x->'driver', 'cadence_source', e.x->'cadence_source',
          'cadence_hours', e.x->'cadence_hours', 'cadence_support', e.x->'cadence_support',
          'report_after_hours', e.x->'report_after_hours', 'escalate_after_hours', e.x->'escalate_after_hours',
          'held', e.x->'held', 'retired', e.x->'retired', 'orphan', e.x->'orphan',
          'has_closures', e.x->'has_closures', 'jobname', e.x->'jobname'),
       'override', COALESCE((SELECT jsonb_build_object('cadence_hours', o.cadence_hours, 'held_since', o.held_since,
                                                       'retired_at', o.retired_at, 'note_md5', md5(o.note))
                               FROM public.rollup_watch_overrides o WHERE o.pipeline = e.pipeline), '"none"'::jsonb),
       'registry', COALESCE((SELECT jsonb_agg(jsonb_build_object('job', j.job, 'runner', j.runner,
                                                                 'deadline_rule', j.deadline_rule, 'unit_call', j.unit_call)
                                              ORDER BY j.job)
                               FROM public.job_registry j WHERE j.pipeline = e.pipeline), '"none"'::jsonb),
       'workflows_30d', (SELECT jsonb_agg(DISTINCT d.wf) FROM d30 d WHERE d.pipeline = e.pipeline AND d.wf IS NOT NULL),
       'rows_30d_by_status', (SELECT jsonb_object_agg(s.status, s.n)
                                FROM (SELECT d.status, count(*) AS n FROM d30 d WHERE d.pipeline = e.pipeline
                                       GROUP BY 1) s),
       'newest', (SELECT jsonb_build_object('started_at', l.started_at, 'status', l.status,
                                            'has_next_due_at', COALESCE(l.metadata ? 'next_due_at', false),
                                            'skip_reason', left(l.metadata->>'skip_reason', 80))
                    FROM (SELECT d.started_at, d.status, d.metadata FROM public.data_sync_log d
                           WHERE d.pipeline = e.pipeline ORDER BY d.started_at DESC LIMIT 1) l),
       'complete_in_lookback', jsonb_build_object(
          'n', (SELECT count(*) FROM c WHERE c.pipeline = e.pipeline),
          'gaps_ge_0_5h', (SELECT jsonb_build_object('n', q.n_gaps, 'p25', q.p25, 'p50', q.p50, 'p75', q.p75, 'max', q.max)
                             FROM gq q WHERE q.pipeline = e.pipeline)))
     ORDER BY e.pipeline) FROM e),
  'registry_pipelines_not_listed', (SELECT jsonb_agg(jsonb_build_object('job', j.job, 'runner', j.runner, 'pipeline', j.pipeline,
                                                                        'deadline_rule', j.deadline_rule)
                                                     ORDER BY j.pipeline, j.job)
                                      FROM public.job_registry j
                                     WHERE j.pipeline IS NOT NULL
                                       AND j.pipeline NOT IN (SELECT pipeline FROM e))
)) AS n1_census;

-- N2 whom the canary has judged since 12-01 -------------------------------------
WITH w AS (SELECT '2026-12-01T00:00:00Z'::timestamptz AS lo),
r AS MATERIALIZED (
  SELECT l.id, l.started_at, l.metadata
    FROM public.data_sync_log l, w
   WHERE l.pipeline = 'canary_check' AND l.started_at >= w.lo
),
cond AS (
  SELECT r.id, r.started_at, c->>'key' AS key, c->>'tier' AS tier
    FROM r, jsonb_array_elements(COALESCE(r.metadata->'conditions', '[]'::jsonb)) c
   WHERE c->>'key' LIKE 'rollup:%'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'window', (SELECT jsonb_build_object('lo', lo) FROM w),
  'n_runs', (SELECT count(*) FROM r),
  'n_escalated', (SELECT count(*) FROM r WHERE (r.metadata->>'escalated')::boolean IS TRUE),
  'first_run', (SELECT min(started_at) FROM r),
  'last_run', (SELECT max(started_at) FROM r),
  'rollup_keys', (SELECT jsonb_agg(jsonb_build_object(
       'key', k.key,
       'report', (SELECT jsonb_build_object('runs', count(*), 'first', min(c.started_at), 'last', max(c.started_at))
                    FROM cond c WHERE c.key = k.key AND c.tier = 'report'),
       'escalate', (SELECT jsonb_build_object('runs', count(*), 'first', min(c.started_at), 'last', max(c.started_at))
                      FROM cond c WHERE c.key = k.key AND c.tier = 'escalate'),
       'other_tiers', (SELECT jsonb_object_agg(t.tier, t.n) FROM (SELECT c.tier, count(*) AS n FROM cond c
                                                                  WHERE c.key = k.key AND c.tier NOT IN ('report', 'escalate')
                                                                  GROUP BY 1) t))
     ORDER BY k.key) FROM (SELECT DISTINCT key FROM cond) k)
)) AS n2_judged;
