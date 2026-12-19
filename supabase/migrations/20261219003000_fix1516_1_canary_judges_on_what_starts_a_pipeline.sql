-- =============================================================================
-- FIX-1516 (file 1 of 2, cc-440) — the canary judges a pipeline on what
-- starts it: a walker on its due instant, the nightly on its registry rule,
-- and a cadence the function had to guess gives no report.
--
-- A MIGRATION SINCE cc-442. Written by cc-440 (code only, no prod contact) as
-- supabase/held-fix1516/fix1516_1_canary_judges_on_what_starts_a_pipeline.sql
-- (not supabase/held/: fix1516-crs-watch-cadence.test.ts held no FIX-1516 file
-- there). cc-442 moved it here with one `git mv`, the SQL below this header
-- unchanged, and pushed it with file 2
-- (20261219004000_fix1516_2_fec_bulk_declared_crs_row_deleted.sql) as one
-- class-P push, this file first. A PIN MOVE: PIN_LINEAGE
-- (packages/data/src/__tests__/lib/migration-text.ts) carries
-- list_scheduled_rollup_pipelines b0cf44e0… → 93f5950c… from the same commit.
-- This file alone is a complete state: congress_crs_summaries keeps cc-420's
-- 72 h row and is read on the walker's clock.
--
-- Two bodies, each the clone's pg_get_functiondef (LF) plus its hunks and
-- nothing else; signature, LANGUAGE, volatility, SECURITY, proconfig and grants
-- restated as they stand:
--   check_rollup_freshness(text, integer)    49aaca4f6594264bca352ab124f9ff0b → d318b49e37d33aae7e9d8267f4bae92f
--   list_scheduled_rollup_pipelines(int)     b0cf44e02c85c128ac6a644b545a1277 → 93f5950ca08e747cbdd130455ef7ec25
-- check_rollup_freshness_batch is not touched (a CROSS JOIN LATERAL over the
-- first, so it passes the new keys through); its own guard (batch = loop) is
-- re-run below.
--
-- W1  A walker is a registry row, never a name: a job_registry row names the
--     pipeline with runner = 'github_actions' and a stale_after rule the
--     registry CTE's pattern reads. Both functions decide it that way.
-- W2  check_rollup_freshness judges a walker on its due instant: the latest of
--     the end of its newest complete or partial row, the next_due_at on that
--     same row (an ISO instant in the walkers' shape, capped at the row's end
--     + 14 days; any other shape is no stamp, never an error), and a later
--     `prod session held` skip as today. It is `missing` only with neither a
--     complete nor a partial row. The answer gains clock_at and clock_source
--     (complete | held_skip | walker_run | next_due_at) for every pipeline.
--     For a pipeline that is not a walker every existing key answers as today.
-- W3  list_scheduled_rollup_pipelines' registry CTE admits github_actions
--     rows: `by <cron>` reads as a pg_cron row's does (the nightly: 24 h); a
--     walker's stale_after reads GREATEST(its hours, v_walker_floor_h = 24).
--     `at …` still gives nothing. A walker reports 36 h past due and escalates
--     60 h past due.
-- W4  A walker's closure is a complete or a partial row (has_closures).
-- M1  report_after_hours is NULL wherever escalate_after_hours is NULL for lack
--     of a derived cadence: cadence_source 'default', or 'observed_median'
--     with support under v_min_support (4). The pipeline stays listed.
-- Nothing else moves: cron_cadence_hours, the correlation, the era boundary,
-- the 0.5 h floor, v_min_support, the orphan rule, an `at …` row, and a
-- next_due_at on a pipeline that is not a walker.
--
-- GUARD: each function's md5(prosrc) is the one cc-440 read on the clone
-- (above, left) or this file's own (right); RAISE otherwise. Idempotent: a
-- second run replaces each body with itself and the read-back moves nothing.
--
-- READ-BACK (in this transaction, FIX-1317's C6 shape): the list's answer
-- before and after, entry by entry. Each moved entry is a NOTICE with its keys
-- before and after; an entry that moved for a reason other than W1, W3, W4 or
-- M1 RAISEs. Then the batch's answer before and after over every listed
-- pipeline (the canary's own items: max(1, round(report_after_hours, else
-- 48))): for a pipeline that is not a walker every key but clock_at and
-- clock_source is equal, or RAISE; each walker's clock is a NOTICE. Then the
-- batch equals the loop over every listed pipeline (FIX-1148 / FIX-1177).
-- It needs one transaction (the migration runner's, or db-query's
-- --single-transaction): the answers before are a temp table and now() is the
-- transaction's.
--
-- ROLLBACK, in this order (after file 2, file 2's first):
--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-watch-rows.sql
--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-canary-clock.sql
--
-- CLASS: P. Two CREATE OR REPLACE, their grants, a read-back. No row written.
-- =============================================================================

-- ── 0. The guard, and the answers before ───────────────────────────────────
DO $$
DECLARE
  v_l text;
  v_f text;
  v_b text;
BEGIN
  SELECT md5(prosrc) INTO v_l FROM pg_proc
   WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace
     AND pg_get_function_identity_arguments(oid) = 'p_lookback_days integer';
  SELECT md5(prosrc) INTO v_f FROM pg_proc
   WHERE proname = 'check_rollup_freshness' AND pronamespace = 'public'::regnamespace
     AND pg_get_function_identity_arguments(oid) = 'p_pipeline text, p_max_age_hours integer';
  SELECT md5(prosrc) INTO v_b FROM pg_proc
   WHERE proname = 'check_rollup_freshness_batch' AND pronamespace = 'public'::regnamespace;
  IF v_l IS DISTINCT FROM 'b0cf44e02c85c128ac6a644b545a1277' AND v_l IS DISTINCT FROM '93f5950ca08e747cbdd130455ef7ec25' THEN
    RAISE EXCEPTION '[fix1516] list_scheduled_rollup_pipelines md5 % is neither FIX-1317''s b0cf44e02c85c128ac6a644b545a1277 nor this file''s 93f5950ca08e747cbdd130455ef7ec25 — the body moved; rebuild this file on the live body', v_l;
  END IF;
  IF v_f IS DISTINCT FROM '49aaca4f6594264bca352ab124f9ff0b' AND v_f IS DISTINCT FROM 'd318b49e37d33aae7e9d8267f4bae92f' THEN
    RAISE EXCEPTION '[fix1516] check_rollup_freshness md5 % is neither FIX-1177''s 49aaca4f6594264bca352ab124f9ff0b nor this file''s d318b49e37d33aae7e9d8267f4bae92f — the body moved; rebuild this file on the live body', v_f;
  END IF;
  RAISE NOTICE '[fix1516] guard: list_scheduled_rollup_pipelines %, check_rollup_freshness %, check_rollup_freshness_batch % (not touched)', v_l, v_f, v_b;
END $$;

DROP TABLE IF EXISTS pg_temp.fix1516_before;
CREATE TEMP TABLE fix1516_before AS
  SELECT l.r AS list, i.items, public.check_rollup_freshness_batch(i.items) AS batch
    FROM (SELECT public.list_scheduled_rollup_pipelines() AS r) l,
         LATERAL (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                           'pipeline', e->>'pipeline',
                           'cadence_hours', GREATEST(1, round(COALESCE((e->>'report_after_hours')::numeric, 48)))::int)
                         ORDER BY e->>'pipeline'), '[]'::jsonb) AS items
                    FROM jsonb_array_elements(l.r->'pipelines') e) i;

-- ── 1. check_rollup_freshness (W1, W2) ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.check_rollup_freshness(p_pipeline text DEFAULT 'donor_rollup_refresh'::text, p_max_age_hours integer DEFAULT 48)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  WITH last_good AS (
    SELECT started_at, completed_at, status, metadata
    FROM public.data_sync_log
    WHERE pipeline = p_pipeline AND status = 'complete'
    ORDER BY started_at DESC LIMIT 1
  ),
  last_any AS (
    SELECT started_at, completed_at, status, error_message, metadata
    FROM public.data_sync_log
    WHERE pipeline = p_pipeline
    ORDER BY started_at DESC LIMIT 1
  ),
  -- FIX-1172 — the newest FIX-950 stand-down SINCE the last complete. Bounded
  -- by that complete, so the (pipeline, started_at DESC) index walks only the
  -- rows after it.
  last_held_skip AS (
    SELECT max(l.started_at) AS started_at
    FROM public.data_sync_log l, last_good g
    WHERE l.pipeline = p_pipeline
      AND l.status = 'skipped'
      AND l.metadata->>'skip_reason' LIKE 'prod session held: %'
      AND l.started_at > g.completed_at
  ),
  -- FIX-1516 (W1) — a walker: a job_registry row names this pipeline with
  -- runner github_actions and a stale_after rule the registry CTE of
  -- list_scheduled_rollup_pipelines() reads. That function decides it the
  -- same way.
  walker AS (
    SELECT EXISTS (
      SELECT 1 FROM public.job_registry j
      WHERE j.pipeline = p_pipeline AND j.runner = 'github_actions'
        AND j.deadline_rule ~* '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'
    ) AS is_walker
  ),
  -- FIX-1516 (W2) — a walker's newest complete or partial row (the row the
  -- dispatcher anchors on, FIX-1330), and the next_due_at on that same row in
  -- the shape the walkers write it (toISOString(), or crs-summaries' to_char
  -- … "Z"), capped at the row's end + 14 days so a bad stamp cannot silence
  -- the watch for good. A stamp of any other shape is no stamp, never an error.
  walker_run AS (
    SELECT l.completed_at,
           CASE WHEN l.metadata->>'next_due_at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$'
                 AND pg_input_is_valid(l.metadata->>'next_due_at', 'timestamptz')
                THEN LEAST((l.metadata->>'next_due_at')::timestamptz, l.completed_at + interval '14 days')
           END AS due_at
    FROM public.data_sync_log l
    WHERE l.pipeline = p_pipeline AND l.status IN ('complete', 'partial')
      AND l.completed_at IS NOT NULL
      AND (SELECT is_walker FROM walker)
    ORDER BY l.completed_at DESC LIMIT 1
  ),
  -- FIX-1516 (W2) — a walker's clock is the latest of its newest run's end,
  -- that run's due instant and a later held skip. Every other pipeline's is
  -- FIX-1172's, unchanged.
  clock AS (
    SELECT CASE WHEN (SELECT is_walker FROM walker)
                THEN GREATEST((SELECT completed_at FROM walker_run),
                              (SELECT due_at       FROM walker_run),
                              (SELECT started_at   FROM last_held_skip))
                ELSE GREATEST((SELECT completed_at FROM last_good),
                              (SELECT started_at   FROM last_held_skip)) END AS at
    WHERE EXISTS (SELECT 1 FROM last_good) OR EXISTS (SELECT 1 FROM walker_run)
  ),
  -- FIX-1516 (W2) — which term the clock is.
  clock_src AS (
    SELECT CASE
             WHEN (SELECT at FROM clock) IS NULL THEN NULL
             WHEN NOT (SELECT is_walker FROM walker)
               THEN CASE WHEN (SELECT at FROM clock) = (SELECT completed_at FROM last_good)
                         THEN 'complete' ELSE 'held_skip' END
             WHEN (SELECT at FROM clock) = (SELECT due_at FROM walker_run)
                  AND (SELECT due_at FROM walker_run) > (SELECT completed_at FROM walker_run)
               THEN 'next_due_at'
             WHEN (SELECT at FROM clock) = (SELECT completed_at FROM walker_run) THEN 'walker_run'
             ELSE 'held_skip'
           END AS source
  ),
  -- FIX-1177 — the same declarations list_scheduled_rollup_pipelines() reads.
  ov AS (
    SELECT held_since, hold_reason, retired_at
    FROM public.rollup_watch_overrides
    WHERE pipeline = p_pipeline
  ),
  verdict AS (
    SELECT CASE
             WHEN (SELECT retired_at FROM ov) IS NOT NULL THEN 'retired'
             WHEN (SELECT held_since FROM ov) IS NOT NULL THEN 'held'
             WHEN NOT EXISTS (SELECT 1 FROM last_good)
                  AND NOT EXISTS (SELECT 1 FROM walker_run) THEN 'missing'
             WHEN (SELECT at FROM clock) < NOW() - make_interval(hours => p_max_age_hours)
                                                          THEN 'stale'
             ELSE 'fresh'
           END AS status
  )
  SELECT jsonb_build_object(
    'pipeline',            p_pipeline,
    'max_age_hours',       p_max_age_hours,
    'last_complete_at',    (SELECT completed_at FROM last_good),
    'hours_since_complete',
      ROUND(EXTRACT(epoch FROM (NOW() - (SELECT at FROM clock))) / 3600.0, 2),
    'stale',
      (SELECT status FROM verdict) IN ('missing', 'stale'),
    -- FIX-1177/1172 — the verdict as a word, the hold that produced it, and the
    -- un-restarted clock so a deliberate stand-down never hides data age.
    'status',              (SELECT status FROM verdict),
    'hold_reason',         (SELECT hold_reason FROM ov),
    'held_since',          (SELECT held_since  FROM ov),
    'hours_since_data',
      ROUND(EXTRACT(epoch FROM (NOW() - (SELECT completed_at FROM last_good))) / 3600.0, 2),
    'last_held_skip_at',   (SELECT started_at FROM last_held_skip),
    -- FIX-1516 (W2) — the instant the verdict is measured from, and which term
    -- it is: complete | held_skip | walker_run | next_due_at (NULL: missing).
    'clock_at',            (SELECT at FROM clock),
    'clock_source',        (SELECT source FROM clock_src),
    'last_status',         (SELECT status        FROM last_any),
    'last_started_at',     (SELECT started_at    FROM last_any),
    'last_error',          (SELECT error_message FROM last_any),
    'last_metadata',       (SELECT metadata      FROM last_any),
    -- A sweep parked mid-flight is NOT a failure — it is the FIX-944 partial
    -- path working. Surface it so "converging over N nights" is visible and
    -- distinguishable from "wedged".
    -- FIX-973 — derived from p_pipeline's OWN last row. Was a hard-wired read
    -- of pipeline_state.donor_rollup_watermark, which answered about the donor
    -- rollup no matter which pipeline was asked about, and which the bulk
    -- regime does not write a cursor into at all.
    'sweep_in_progress',
      COALESCE(
        (SELECT status = 'partial'
                AND COALESCE((metadata->>'resumable')::boolean, false)
           FROM last_any),
        false),
    'sweep_cursor',
      (SELECT COALESCE(metadata->>'resume_at_chunk',
                       metadata->>'sweep_cursor',
                       metadata->>'resume_cursor')
         FROM last_any)
  );
$function$;

REVOKE ALL ON FUNCTION public.check_rollup_freshness(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rollup_freshness(text, integer) TO service_role;

-- ── 2. list_scheduled_rollup_pipelines (W1, W3, W4, M1) ────────────────────
CREATE OR REPLACE FUNCTION public.list_scheduled_rollup_pipelines(p_lookback_days integer DEFAULT 90)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'cron', 'pg_catalog'
 SET enable_nestloop TO 'off'
AS $function$
DECLARE
  v_since   timestamptz := now() - make_interval(days => p_lookback_days);
  -- FIX-1221 — cron.job_run_details keeps 42 days (cron-job-run-details-retention,
  -- scheduled below). Correlation reads BOTH of its sides over the same window,
  -- so the two-sided support test compares like with like before and after a
  -- purge; the census, the closures and the cadence still read data_sync_log
  -- over the whole lookback.
  v_corr_since timestamptz := GREATEST(v_since, now() - make_interval(days => 42));
  -- A gap shorter than this is two rows from the SAME run, not two runs.
  -- Nothing on this instance is scheduled tighter than every 15 minutes, and
  -- the crawls' 15-minute rows are 'partial' and never counted as closures.
  v_same_run_floor_h numeric := 0.5;
  -- Minimum usable gaps before an OBSERVED median may be paged on.
  v_min_support      int     := 4;
  -- FIX-1516 (W3) — a walker's watch cadence is the longer of its rule and
  -- this. Under W2 a walker is judged on its due instant, so the cadence
  -- measures only how far past due it is; and a walker yields to the nightly
  -- and can sit through a landing night (the dispatcher's landing hold: the
  -- nightly's start + its budget while it runs, then 3 x its wall, capped at
  -- 12 h), so the dispatcher's own 2 h would page on a hold.
  v_walker_floor_h   numeric := 24;
  v_out     jsonb;
  v_orphans jsonb;
BEGIN
  IF to_regclass('cron.job_run_details') IS NULL OR to_regclass('cron.job') IS NULL THEN
    RETURN jsonb_build_object('available', false, 'pipelines', '[]'::jsonb, 'orphans', '[]'::jsonb);
  END IF;

  RETURN (
    WITH all_runs AS (
      SELECT l.pipeline, l.started_at, l.status, l.metadata
      FROM public.data_sync_log l
      WHERE l.started_at >= v_since
    ),
    -- FIX-1011 — the census no longer filters on source.
    census AS (SELECT DISTINCT pipeline FROM all_runs),
    last_row AS (SELECT pipeline, max(started_at) AS last_row_at FROM all_runs GROUP BY 1),
    -- FIX-1011 — driver from what the rows actually carry. GHA rows have no
    -- `source`; they carry github_workflow/github_run_id.
    drv AS (
      SELECT pipeline,
             CASE
               WHEN bool_or(metadata->>'source' LIKE 'pg_cron%') THEN 'pg_cron'
               WHEN bool_or(metadata ? 'github_workflow' OR metadata ? 'github_run_id') THEN 'github_actions'
               ELSE 'unknown'
             END AS driver
      FROM all_runs GROUP BY 1
    ),
    -- Correlation still sees ONLY pg_cron-sourced rows: a cron.job row cannot
    -- explain a firing it did not make. LIKE, not =, so 'pg_cron/backfill'
    -- (agency_staffing_rollup_refresh) is no longer silently dropped.
    runs AS (SELECT pipeline, started_at FROM all_runs WHERE metadata->>'source' LIKE 'pg_cron%'
               AND started_at >= v_corr_since),
    pipeline_counts AS (SELECT pipeline, count(*) AS n_pipeline FROM runs GROUP BY 1),
    job_counts AS (
      SELECT jobid, count(*) AS n_job FROM cron.job_run_details
      WHERE start_time >= v_corr_since GROUP BY 1
    ),
    by_name AS (
      SELECT c.pipeline, j.jobid
      FROM census c JOIN cron.job j ON replace(j.jobname, '-', '_') = c.pipeline
    ),
    -- FIX-1221 — the same match as before (a run inside a firing's
    -- [start - 90 s, end + 90 s]), found through the minute each could share.
    -- A range predicate alone can only nested-loop, and it did: every pg_cron
    -- run against every firing, 3.27M buffer hits and 35.7 s on prod
    -- (2026-09-25), past the canary's 8 s role timeout on every run since
    -- 09-08. A firing lists each minute its window touches; a run matches
    -- only through its own minute, so each (run, firing) pair meets at most
    -- once and the exact BETWEEN still decides.
    firings AS MATERIALIZED (
      SELECT d.jobid,
             d.start_time - interval '90 seconds'                       AS lo,
             COALESCE(d.end_time, d.start_time) + interval '90 seconds' AS hi
      FROM cron.job_run_details d
      WHERE d.start_time >= v_corr_since
    ),
    firing_minutes AS MATERIALIZED (
      SELECT f.jobid, f.lo, f.hi, m.minute
      FROM firings f
      CROSS JOIN LATERAL generate_series(date_trunc('minute', f.lo), date_trunc('minute', f.hi),
                                         interval '1 minute') AS m(minute)
    ),
    by_time AS (
      SELECT r.pipeline, d.jobid, count(*) AS n
      FROM runs r
      JOIN firing_minutes d
        ON d.minute = date_trunc('minute', r.started_at)
       AND r.started_at BETWEEN d.lo AND d.hi
      GROUP BY 1, 2
    ),
    -- FIX-977b's two-sided support test, unchanged.
    by_time_kept AS (
      SELECT t.pipeline, t.jobid
      FROM by_time t
      JOIN pipeline_counts pc ON pc.pipeline = t.pipeline
      JOIN job_counts      jc ON jc.jobid    = t.jobid
      WHERE t.n::numeric / GREATEST(pc.n_pipeline, 1) >= 0.15
        AND t.n::numeric / GREATEST(jc.n_job,      1) >= 0.25
    ),
    drivers AS (
      SELECT pipeline, jobid FROM by_name
      UNION
      SELECT t.pipeline, t.jobid FROM by_time_kept t
      WHERE NOT EXISTS (SELECT 1 FROM by_name n WHERE n.pipeline = t.pipeline)
    ),
    combined AS (
      SELECT d.pipeline,
             min(d.jobid)                                               AS jobid,
             string_agg(DISTINCT j.jobname,  ', ' ORDER BY j.jobname)   AS jobname,
             string_agg(DISTINCT j.schedule, ', ' ORDER BY j.schedule)  AS schedule,
             bool_or(j.active)                                          AS has_active_job,
             CASE
               WHEN count(*) FILTER (WHERE public.cron_cadence_hours(j.schedule) IS NULL) > 0
                 THEN NULL
               ELSE ROUND((1.0 / NULLIF(sum(1.0 / public.cron_cadence_hours(j.schedule)), 0))::numeric, 2)
             END                                                        AS declared_h
      FROM drivers d JOIN cron.job j ON j.jobid = d.jobid
      GROUP BY d.pipeline
    ),
    -- FIX-1317 — the registry's cadence. Over a pipeline's job_registry rows run
    -- by pg_cron: a `by <cron>` rule reads cron_cadence_hours() of its cron text,
    -- a `stale_after <n> <unit>` rule its interval in hours; several rows give
    -- the smallest. An `at …` or `dead_tuples …` rule, and a stale_after this
    -- pattern does not read, give nothing.
    -- FIX-1516 (W3) — github_actions rows too: a `by <cron>` rule reads as a
    -- pg_cron row's does (the nightly: 24 h), and a walker's stale_after reads
    -- GREATEST(its hours, v_walker_floor_h), so its 2-hour rule never pages on
    -- a correct rest (FIX-1460): check_rollup_freshness judges it on its due
    -- instant.
    -- Rounded as declared_h is, with the scale trimmed, so a whole number of
    -- hours prints as the override row printed it.
    registry AS (
      SELECT j.pipeline,
             trim_scale(ROUND(min(
               CASE
                 WHEN j.deadline_rule ~ '^by\s'
                   THEN public.cron_cadence_hours(substring(j.deadline_rule FROM '^by\s+(.+)$'))
                 WHEN j.deadline_rule ~* '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'
                      AND j.runner = 'github_actions'
                   THEN GREATEST(EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\s+(.+)$')::interval) / 3600.0,
                                 v_walker_floor_h)
                 WHEN j.deadline_rule ~* '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'
                   THEN EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\s+(.+)$')::interval) / 3600.0
               END)::numeric, 2)) AS registry_h
      FROM public.job_registry j
      WHERE j.runner IN ('pg_cron', 'github_actions') AND j.pipeline IS NOT NULL
      GROUP BY j.pipeline
    ),
    -- FIX-1516 (W1) — a walker: a github_actions row with a stale_after rule
    -- the pattern above reads. check_rollup_freshness() decides it the same way.
    walkers AS (
      SELECT DISTINCT j.pipeline
      FROM public.job_registry j
      WHERE j.runner = 'github_actions' AND j.pipeline IS NOT NULL
        AND j.deadline_rule ~* '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'
    ),
    -- FIX-1135(b) — the era boundary. Closures before the correlated ACTIVE
    -- job's first observed firing belong to a driver that no longer runs.
    -- FIX-1221 — the first sighting outlives the run rows: the earlier of the
    -- job's cron_job_first_seen row (FIX-1150, kept forever) and its oldest
    -- RETAINED firing. On 2026-09-25 every active registry driver had both, and
    -- the ledger was equal to or earlier than the first firing for every one,
    -- so the boundary is what it was; after a purge it no longer moves to the
    -- retention edge. A job with no ledger row (created since the canary last
    -- ran record_cron_jobs_seen) keeps its oldest retained firing.
    driver_start AS (
      SELECT d.pipeline,
             LEAST(min(fs.first_seen_at), min(rd.start_time)) AS first_firing
      FROM drivers d
      JOIN cron.job j ON j.jobid = d.jobid AND j.active
      LEFT JOIN public.cron_job_first_seen fs ON fs.jobname = j.jobname
      LEFT JOIN cron.job_run_details rd ON rd.jobid = d.jobid
      GROUP BY 1
    ),
    -- FIX-1135 — the cadence is measured over CYCLE CLOSURES, the same rows
    -- check_rollup_freshness judges. Unanchored count first, for report scope.
    -- FIX-1516 (W4) — a walker's closure is a complete or a partial row, so a
    -- walker with partial rows only is still judged.
    closures_any AS (
      SELECT pipeline, count(*) AS n_closures
      FROM all_runs
      WHERE status = 'complete'
         OR (status = 'partial' AND pipeline IN (SELECT w.pipeline FROM walkers w))
      GROUP BY 1
    ),
    closures AS (
      SELECT a.pipeline, a.started_at
      FROM all_runs a
      LEFT JOIN driver_start ds ON ds.pipeline = a.pipeline
      WHERE a.status = 'complete'
        AND (ds.first_firing IS NULL OR a.started_at >= ds.first_firing)
    ),
    gaps AS (
      SELECT pipeline,
             EXTRACT(epoch FROM (started_at - lag(started_at) OVER (PARTITION BY pipeline ORDER BY started_at))) / 3600.0 AS gap_h
      FROM closures
    ),
    observed AS (
      SELECT pipeline, count(*) AS n_gaps,
             ROUND(percentile_cont(0.5) WITHIN GROUP (ORDER BY gap_h)::numeric, 2) AS median_gap_h
      FROM gaps
      -- FIX-1135(a) — same-run rows are not a cadence.
      WHERE gap_h >= v_same_run_floor_h
      GROUP BY 1
    ),
    resolved AS (
      SELECT c.pipeline,
             dv.driver,
             k.jobid, k.jobname, k.schedule, k.has_active_job, k.declared_h,
             o.median_gap_h,
             COALESCE(o.n_gaps, 0)          AS cadence_support,
             COALESCE(ca.n_closures, 0) > 0 AS has_closures,
             lr.last_row_at,
             ov.cadence_hours               AS override_cadence_h,
             rg.registry_h                  AS registry_cadence_h,
             (ov.retired_at IS NOT NULL)    AS retired,
             (ov.held_since IS NOT NULL)    AS held,
             ov.hold_reason,
             (ov.pipeline IS NOT NULL)      AS has_override
      FROM census c
      JOIN      drv          dv ON dv.pipeline = c.pipeline
      LEFT JOIN combined     k  ON k.pipeline  = c.pipeline
      LEFT JOIN observed     o  ON o.pipeline  = c.pipeline
      LEFT JOIN closures_any ca ON ca.pipeline = c.pipeline
      LEFT JOIN last_row     lr ON lr.pipeline = c.pipeline
      LEFT JOIN public.rollup_watch_overrides ov ON ov.pipeline = c.pipeline
      LEFT JOIN registry     rg ON rg.pipeline = c.pipeline
    ),
    final AS (
      SELECT r.*,
             -- FIX-1317 — an override row's cadence first (a decision written
             -- there: the crawls' cycle, the sweeps' 744), then the registry's,
             -- then the cron schedule's, then the observed median.
             COALESCE(r.override_cadence_h, r.registry_cadence_h, r.declared_h, r.median_gap_h, 168.0) AS cadence_hours,
             CASE
               WHEN r.override_cadence_h IS NOT NULL THEN 'override'
               WHEN r.registry_cadence_h IS NOT NULL THEN 'registry'
               WHEN r.declared_h         IS NOT NULL THEN 'cron_schedule'
               WHEN r.median_gap_h       IS NOT NULL THEN 'observed_median'
               ELSE 'default'
             END AS cadence_source,
             -- FIX-1059 — the class that paged for six weeks: pg_cron rows, no
             -- ACTIVE job, nobody declared it. Reported, never escalated.
             -- Scoped to pg_cron because "no cron job" is not a defect for a
             -- GHA-driven pipeline.
             -- FIX-1317 — a pipeline the registry gives a cadence is declared
             -- there, with or without an override row: not an orphan.
             (r.driver = 'pg_cron'
              AND r.has_active_job IS NOT TRUE
              AND NOT r.has_override
              AND r.registry_cadence_h IS NULL) AS orphan
      FROM resolved r
    ),
    elems AS (
      SELECT jsonb_build_object(
               'pipeline',        pipeline,
               'driver',          driver,
               'jobid',           jobid,
               'jobname',         jobname,
               'schedule',        schedule,
               -- Kept for back-compat with readers of the FIX-977 shape.
               'active',          COALESCE(has_active_job, true),
               'has_active_job',  has_active_job,
               'orphan',          orphan,
               'retired',         retired IS TRUE,
               'held',            held IS TRUE,
               'hold_reason',     hold_reason,
               'has_closures',    has_closures,
               'cadence_hours',   cadence_hours,
               'cadence_source',  cadence_source,
               'cadence_support', cadence_support,
               -- No closure in the window => "hours since last complete" is
               -- undefined, so neither threshold means anything. The pipeline
               -- stays LISTED with has_closures=false rather than being dropped.
               'report_after_hours',
                 CASE WHEN retired IS TRUE OR held IS TRUE OR NOT has_closures THEN NULL
                      -- FIX-1516 (M1) — a cadence this function could not derive
                      -- gives no report threshold either, as it gives no escalation.
                      WHEN cadence_source = 'default'           THEN NULL
                      WHEN cadence_source = 'observed_median'
                           AND cadence_support < v_min_support  THEN NULL
                      ELSE ROUND(cadence_hours * 1.5, 1) END,
               'escalate_after_hours',
                 CASE
                   WHEN retired IS TRUE OR held IS TRUE      THEN NULL
                   WHEN NOT has_closures                     THEN NULL
                   WHEN cadence_source = 'default'           THEN NULL
                   WHEN cadence_source = 'observed_median'
                        AND cadence_support < v_min_support  THEN NULL
                   WHEN orphan                               THEN NULL
                   ELSE ROUND(cadence_hours * 2.5, 1)
                 END
             ) AS t,
             pipeline, orphan, jobid, jobname, schedule, last_row_at
      FROM final
    )
    SELECT jsonb_build_object(
      'available',      true,
      'lookback_days',  p_lookback_days,
      'pipeline_count', (SELECT count(*) FROM elems),
      'pipelines',      COALESCE((SELECT jsonb_agg(t ORDER BY pipeline) FROM elems), '[]'::jsonb),
      'orphans',        COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'pipeline',    pipeline,
                 'jobid',       jobid,
                 'jobname',     jobname,
                 'schedule',    schedule,
                 'last_row_at', last_row_at
               ) ORDER BY pipeline)
        FROM elems WHERE orphan), '[]'::jsonb)
    )
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.list_scheduled_rollup_pipelines(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_scheduled_rollup_pipelines(int) TO service_role;

-- ── 3. Read-back ───────────────────────────────────────────────────────────
DO $$
DECLARE
  c_stale_re   CONSTANT text    := '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$';
  c_floor_h    CONSTANT numeric := 24;   -- the list body's v_walker_floor_h
  c_min_supp   CONSTANT int     := 4;    -- the list body's v_min_support
  c_cad_keys   CONSTANT text[]  := ARRAY['cadence_hours', 'cadence_source', 'report_after_hours', 'escalate_after_hours', 'has_closures'];
  v_missing    text[] := '{}';
  v_moved      text[] := '{}';
  v_m          text;
  v_cfg        text;
  v_def        boolean;
  v_vol        "char";
  v_lang       name;
  v_ga         text[];
  v_walkers    text[];
  v_reg        jsonb;
  v_before     jsonb;
  v_after      jsonb;
  v_items      jsonb;
  v_bb         jsonb;
  v_ba         jsonb;
  v_one        jsonb;
  v_keys       text;
  v_why        text;
  v_c          numeric;
  v_r          numeric;
  v_x          numeric;
  v_p          text;
  v_w          int := 0;
  v_n          int;
  e            record;
  i            int;
BEGIN
  -- (a) the two bodies, as written, and their grants.
  SELECT md5(p.prosrc), array_to_string(p.proconfig, ','), p.prosecdef, p.provolatile, l.lanname
    INTO v_m, v_cfg, v_def, v_vol, v_lang
    FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
   WHERE p.proname = 'check_rollup_freshness' AND p.pronamespace = 'public'::regnamespace;
  IF v_m IS DISTINCT FROM 'd318b49e37d33aae7e9d8267f4bae92f' THEN
    v_missing := v_missing || format('check_rollup_freshness md5 %s, expected d318b49e37d33aae7e9d8267f4bae92f', v_m);
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public' OR v_def OR v_vol <> 's' OR v_lang <> 'sql' THEN
    v_missing := v_missing || format('check_rollup_freshness proconfig %s / security definer %s / volatility %s / language %s', v_cfg, v_def, v_vol, v_lang);
  END IF;
  SELECT md5(p.prosrc), array_to_string(p.proconfig, ','), p.prosecdef, p.provolatile, l.lanname
    INTO v_m, v_cfg, v_def, v_vol, v_lang
    FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
   WHERE p.proname = 'list_scheduled_rollup_pipelines' AND p.pronamespace = 'public'::regnamespace;
  IF v_m IS DISTINCT FROM '93f5950ca08e747cbdd130455ef7ec25' THEN
    v_missing := v_missing || format('list_scheduled_rollup_pipelines md5 %s, expected 93f5950ca08e747cbdd130455ef7ec25', v_m);
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public, cron, pg_catalog,enable_nestloop=off' OR NOT v_def OR v_vol <> 's' OR v_lang <> 'plpgsql' THEN
    v_missing := v_missing || format('list_scheduled_rollup_pipelines proconfig %s / security definer %s / volatility %s / language %s', v_cfg, v_def, v_vol, v_lang);
  END IF;
  IF NOT has_function_privilege('service_role', 'public.check_rollup_freshness(text, integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.check_rollup_freshness(text, integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.check_rollup_freshness(text, integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE') THEN
    v_missing := v_missing || 'grants: EXECUTE for service_role only, on both'::text;
  END IF;

  -- (b) W1 / W3 as the body reads them: the github_actions rows with a rule
  -- the registry CTE reads, the walkers among them, and each one's cadence.
  SELECT array_agg(DISTINCT j.pipeline ORDER BY j.pipeline),
         array_agg(DISTINCT j.pipeline ORDER BY j.pipeline) FILTER (WHERE j.deadline_rule ~* c_stale_re)
    INTO v_ga, v_walkers
    FROM public.job_registry j
   WHERE j.runner = 'github_actions' AND j.pipeline IS NOT NULL
     AND (j.deadline_rule ~ '^by\s' OR j.deadline_rule ~* c_stale_re);
  v_ga := COALESCE(v_ga, '{}');
  v_walkers := COALESCE(v_walkers, '{}');
  SELECT COALESCE(jsonb_object_agg(r.pipeline, r.registry_h), '{}'::jsonb) INTO v_reg
    FROM (SELECT j.pipeline,
                 trim_scale(ROUND(min(
                   CASE
                     WHEN j.deadline_rule ~ '^by\s'
                       THEN public.cron_cadence_hours(substring(j.deadline_rule FROM '^by\s+(.+)$'))
                     WHEN j.deadline_rule ~* c_stale_re AND j.runner = 'github_actions'
                       THEN GREATEST(EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\s+(.+)$')::interval) / 3600.0, c_floor_h)
                     WHEN j.deadline_rule ~* c_stale_re
                       THEN EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\s+(.+)$')::interval) / 3600.0
                   END)::numeric, 2)) AS registry_h
            FROM public.job_registry j
           WHERE j.runner IN ('pg_cron', 'github_actions') AND j.pipeline IS NOT NULL
           GROUP BY j.pipeline) r;

  -- (c) the list, before and after, entry by entry.
  SELECT b.list, b.items, b.batch INTO v_before, v_items, v_bb FROM pg_temp.fix1516_before b;
  v_after := public.list_scheduled_rollup_pipelines();
  IF (v_before->'orphans') IS DISTINCT FROM (v_after->'orphans') THEN
    v_missing := v_missing || format('orphans %s -> %s', v_before->'orphans', v_after->'orphans');
  END IF;
  FOR e IN
    SELECT COALESCE(b.el->>'pipeline', a.el->>'pipeline') AS pipeline, b.el AS was, a.el AS now
      FROM jsonb_array_elements(v_before->'pipelines') b(el)
      FULL JOIN jsonb_array_elements(v_after->'pipelines') a(el) ON a.el->>'pipeline' = b.el->>'pipeline'
     ORDER BY 1
  LOOP
    IF e.was IS NULL OR e.now IS NULL THEN
      v_missing := v_missing || format('%s listed %s', e.pipeline, CASE WHEN e.was IS NULL THEN 'after only' ELSE 'before only' END);
      CONTINUE;
    END IF;
    CONTINUE WHEN e.was = e.now;
    SELECT string_agg(format('%s %s -> %s', k, COALESCE(e.was->>k, 'null'), COALESCE(e.now->>k, 'null')), ', ' ORDER BY k)
      INTO v_keys
      FROM (SELECT jsonb_object_keys(e.was) UNION SELECT jsonb_object_keys(e.now)) ks(k)
     WHERE (e.was->k) IS DISTINCT FROM (e.now->k);
    IF e.pipeline = ANY (v_ga) THEN
      -- W3 (and W1 / W4 for a walker): only the cadence and its thresholds move,
      -- and has_closures only false -> true, only for a walker.
      v_why := CASE WHEN e.pipeline = ANY (v_walkers) THEN 'W3/W4, a walker' ELSE 'W3, a by rule' END;
      IF (e.was - c_cad_keys) IS DISTINCT FROM (e.now - c_cad_keys) THEN
        v_missing := v_missing || format('%s (%s) moved outside its cadence: %s', e.pipeline, v_why, v_keys);
      END IF;
      IF (e.was->'has_closures') IS DISTINCT FROM (e.now->'has_closures')
         AND NOT (e.pipeline = ANY (v_walkers) AND e.was->>'has_closures' = 'false' AND e.now->>'has_closures' = 'true') THEN
        v_missing := v_missing || format('%s (%s) has_closures %s -> %s', e.pipeline, v_why, e.was->>'has_closures', e.now->>'has_closures');
      END IF;
      IF e.now->>'cadence_source' NOT IN ('override', 'registry')
         OR (e.now->>'cadence_source' = 'registry' AND (e.now->>'cadence_hours')::numeric IS DISTINCT FROM (v_reg->>e.pipeline)::numeric) THEN
        v_missing := v_missing || format('%s (%s) reads %s h from %s, expected the registry''s %s', e.pipeline, v_why,
                                         e.now->>'cadence_hours', e.now->>'cadence_source', COALESCE(v_reg->>e.pipeline, 'none'));
      END IF;
      v_c := (e.now->>'cadence_hours')::numeric;
      IF (e.now->>'held')::boolean OR (e.now->>'retired')::boolean OR NOT (e.now->>'has_closures')::boolean THEN
        v_r := NULL; v_x := NULL;
      ELSE
        v_r := ROUND(v_c * 1.5, 1);
        v_x := CASE WHEN (e.now->>'orphan')::boolean THEN NULL ELSE ROUND(v_c * 2.5, 1) END;
      END IF;
      IF (e.now->>'report_after_hours')::numeric IS DISTINCT FROM v_r
         OR (e.now->>'escalate_after_hours')::numeric IS DISTINCT FROM v_x THEN
        v_missing := v_missing || format('%s (%s) thresholds %s / %s, expected %s / %s', e.pipeline, v_why,
                                         COALESCE(e.now->>'report_after_hours', 'NULL'), COALESCE(e.now->>'escalate_after_hours', 'NULL'),
                                         COALESCE(v_r::text, 'NULL'), COALESCE(v_x::text, 'NULL'));
      END IF;
    ELSIF e.was->>'cadence_source' = 'default'
          OR (e.was->>'cadence_source' = 'observed_median' AND (e.was->>'cadence_support')::int < c_min_supp) THEN
      -- M1: only report_after_hours moves, and only to NULL.
      v_why := 'M1, ' || (e.was->>'cadence_source') || ' support ' || (e.was->>'cadence_support');
      IF (e.was - 'report_after_hours') IS DISTINCT FROM (e.now - 'report_after_hours')
         OR (e.now->'report_after_hours') IS DISTINCT FROM 'null'::jsonb THEN
        v_missing := v_missing || format('%s (%s) moved outside M1: %s', e.pipeline, v_why, v_keys);
      END IF;
    ELSE
      v_missing := v_missing || format('%s moved for a reason that is not W1, W3, W4 or M1: %s', e.pipeline, v_keys);
      CONTINUE;
    END IF;
    v_moved := v_moved || e.pipeline;
    RAISE NOTICE '[fix1516] moved % (%): %', e.pipeline, v_why, v_keys;
  END LOOP;

  -- (d) the batch, before and after, over every listed pipeline.
  v_ba := public.check_rollup_freshness_batch(v_items);
  IF jsonb_array_length(v_ba) <> jsonb_array_length(v_bb) THEN
    v_missing := v_missing || format('batch answered %s elements after, %s before', jsonb_array_length(v_ba), jsonb_array_length(v_bb));
  ELSE
    FOR i IN 0 .. jsonb_array_length(v_bb) - 1 LOOP
      v_p := v_bb->i->>'pipeline';
      IF NOT ((v_ba->i) ? 'clock_at' AND (v_ba->i) ? 'clock_source') THEN
        v_missing := v_missing || format('%s: the answer carries no clock_at / clock_source', v_p);
      END IF;
      IF v_p = ANY (v_walkers) THEN
        v_w := v_w + 1;
        RAISE NOTICE '[fix1516] walker % at max age %: status % -> %, hours_since_complete % -> %, clock % (%)', v_p,
          v_items->i->>'cadence_hours', v_bb->i->>'status', v_ba->i->>'status',
          COALESCE(v_bb->i->>'hours_since_complete', 'NULL'), COALESCE(v_ba->i->>'hours_since_complete', 'NULL'),
          COALESCE(v_ba->i->>'clock_at', 'NULL'), COALESCE(v_ba->i->>'clock_source', 'NULL');
      ELSIF ((v_ba->i) - 'clock_at' - 'clock_source') IS DISTINCT FROM ((v_bb->i) - 'clock_at' - 'clock_source') THEN
        v_missing := v_missing || format('%s (not a walker) moved: %s -> %s', v_p,
                                         (v_bb->i) - 'clock_at' - 'clock_source', (v_ba->i) - 'clock_at' - 'clock_source');
      END IF;
    END LOOP;
  END IF;

  -- (e) FIX-1148 / FIX-1177's guard, re-run: the batch is the loop, element for
  -- element, over every listed pipeline. Clock readings move between two calls
  -- outside a transaction, so compare everything that is a verdict.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('pipeline', x->>'pipeline', 'cadence_hours', 48) ORDER BY x->>'pipeline'), '[]'::jsonb)
    INTO v_items FROM jsonb_array_elements(v_after->'pipelines') x;
  v_n := jsonb_array_length(v_items);
  v_ba := public.check_rollup_freshness_batch(v_items);
  IF jsonb_array_length(v_ba) <> v_n THEN
    v_missing := v_missing || format('batch returned %s elements for %s items', jsonb_array_length(v_ba), v_n);
  ELSE
    FOR i IN 0 .. v_n - 1 LOOP
      v_one := public.check_rollup_freshness(v_items->i->>'pipeline', 48);
      IF ((v_ba->i) - 'hours_since_complete' - 'hours_since_data') IS DISTINCT FROM (v_one - 'hours_since_complete' - 'hours_since_data') THEN
        v_missing := v_missing || format('batch and loop disagree for %s: %s vs %s', v_items->i->>'pipeline', v_ba->i, v_one);
      END IF;
    END LOOP;
  END IF;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1516] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1516] read-back ok: check_rollup_freshness d318b49e37d33aae7e9d8267f4bae92f, list_scheduled_rollup_pipelines 93f5950ca08e747cbdd130455ef7ec25; % pipelines listed, % moved (%), every other entry equal; batch: % walker(s) on their clock, every other pipeline equal but clock_at / clock_source; batch matches the loop on all % pipelines',
    jsonb_array_length(v_after->'pipelines'), cardinality(v_moved), array_to_string(v_moved, ', '), v_w, v_n;
END $$;

DROP TABLE pg_temp.fix1516_before;
