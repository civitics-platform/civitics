-- scripts/fix1516-revert-canary-clock.sql — FIX-1516 (cc-440) ROLLBACK of file 1
-- (supabase/held-fix1516/fix1516_1_canary_judges_on_what_starts_a_pipeline.sql,
-- a migration once a later ops prompt moves it): both bodies back, character
-- for character, from the clone's pg_get_functiondef as cc-440 read it:
--   check_rollup_freshness(text, integer)    d318b49e37d33aae7e9d8267f4bae92f → 49aaca4f6594264bca352ab124f9ff0b
--     (20261004010000_fix1177_1172_freshness_honours_holds.sql's body)
--   list_scheduled_rollup_pipelines(int)     93f5950ca08e747cbdd130455ef7ec25 → b0cf44e02c85c128ac6a644b545a1277
--     (20261211001000_fix1317_canary_reads_job_registry.sql's body)
-- with their grants restated (EXECUTE to service_role only).
-- The SECOND of the two reverts: run scripts/fix1516-revert-watch-rows.sql
-- first. This one refuses while file 2's fec_bulk row stands.
--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-watch-rows.sql
--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-canary-clock.sql
-- Locally: node scripts/db-query.mjs --local --file scripts/fix1516-revert-canary-clock.sql
--
-- Guarded: each body is file 1's or the old one; both old is a NOTICE and
-- writes nothing. READ-BACK: both md5s the old ones, each header and its
-- grants as they stood; the list's answer before and after, entry by entry,
-- moves only where file 1 moved it (a github_actions registry pipeline's
-- cadence and thresholds, a walker's has_closures true -> false, and M1's
-- report_after_hours back from NULL on a default or thin-median entry), and
-- the orphans are equal; the batch's answer over every listed pipeline is
-- equal for every pipeline that is not a walker but clock_at / clock_source,
-- which no element carries after.
-- One DO block: --call drops --single-transaction, and the block is still one
-- statement, so a RAISE writes nothing.

DO $revert$
DECLARE
  c_fresh_old CONSTANT text    := '49aaca4f6594264bca352ab124f9ff0b';
  c_fresh_new CONSTANT text    := 'd318b49e37d33aae7e9d8267f4bae92f';
  c_list_old  CONSTANT text    := 'b0cf44e02c85c128ac6a644b545a1277';
  c_list_new  CONSTANT text    := '93f5950ca08e747cbdd130455ef7ec25';
  c_fec_note  CONSTANT text    := 'FIX-1516 (cc-440) — fec_bulk declaration row: 168 h, so the canary reports past 252 h and escalates past 420 h. What starts fec_bulk is a code gate, not a schedule: the nightly''s fec phase runs it when shouldRunFecBulk holds (the nominal Sunday, a resume state, a drop pending; packages/data/src/pipelines/fec-hold.ts:58-65). Its complete rows come in a Saturday-then-Sunday pair, so the observed median read 24.22 h at 10:51Z 2026-12-18 and 83.11 h at 05:00Z 2026-12-19 with no new row between. A declaration, not a stop-gap: nothing in the database names a code gate''s cadence. Revert: scripts/fix1516-revert-watch-rows.sql';
  c_stale_re  CONSTANT text    := '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$';
  c_min_supp  CONSTANT int     := 4;
  c_cad_keys  CONSTANT text[]  := ARRAY['cadence_hours', 'cadence_source', 'report_after_hours', 'escalate_after_hours', 'has_closures'];
  v_l         text;
  v_f         text;
  v_m         text;
  v_cfg       text;
  v_def       boolean;
  v_vol       "char";
  v_lang      name;
  v_ga        text[];
  v_walkers   text[];
  v_before    jsonb;
  v_after     jsonb;
  v_items     jsonb;
  v_bb        jsonb;
  v_ba        jsonb;
  v_p         text;
  v_keys      text;
  v_moved     text[] := '{}';
  v_missing   text[] := '{}';
  e           record;
  i           int;
BEGIN
  SELECT md5(prosrc) INTO v_l FROM pg_proc
   WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_f FROM pg_proc
   WHERE proname = 'check_rollup_freshness' AND pronamespace = 'public'::regnamespace;
  IF v_l IS DISTINCT FROM c_list_new AND v_l IS DISTINCT FROM c_list_old THEN
    RAISE EXCEPTION '[fix1516-revert-canary-clock] list_scheduled_rollup_pipelines md5 % is neither file 1''s % nor %; nothing written', v_l, c_list_new, c_list_old;
  END IF;
  IF v_f IS DISTINCT FROM c_fresh_new AND v_f IS DISTINCT FROM c_fresh_old THEN
    RAISE EXCEPTION '[fix1516-revert-canary-clock] check_rollup_freshness md5 % is neither file 1''s % nor %; nothing written', v_f, c_fresh_new, c_fresh_old;
  END IF;
  IF v_l = c_list_old AND v_f = c_fresh_old THEN
    RAISE NOTICE '[fix1516-revert-canary-clock] nothing to revert: both bodies are the old ones (%, %); nothing written', v_f, v_l;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.rollup_watch_overrides WHERE pipeline = 'fec_bulk' AND note = c_fec_note) THEN
    RAISE EXCEPTION '[fix1516-revert-canary-clock] file 2''s fec_bulk row stands — run scripts/fix1516-revert-watch-rows.sql first; nothing written';
  END IF;

  SELECT array_agg(DISTINCT j.pipeline ORDER BY j.pipeline),
         array_agg(DISTINCT j.pipeline ORDER BY j.pipeline) FILTER (WHERE j.deadline_rule ~* c_stale_re)
    INTO v_ga, v_walkers
    FROM public.job_registry j
   WHERE j.runner = 'github_actions' AND j.pipeline IS NOT NULL
     AND (j.deadline_rule ~ '^by\s' OR j.deadline_rule ~* c_stale_re);
  v_ga := COALESCE(v_ga, '{}');
  v_walkers := COALESCE(v_walkers, '{}');

  v_before := public.list_scheduled_rollup_pipelines();
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'pipeline', x->>'pipeline',
           'cadence_hours', GREATEST(1, round(COALESCE((x->>'report_after_hours')::numeric, 48)))::int)
         ORDER BY x->>'pipeline'), '[]'::jsonb)
    INTO v_items FROM jsonb_array_elements(v_before->'pipelines') x;
  v_bb := public.check_rollup_freshness_batch(v_items);

  -- The two bodies, back.
  EXECUTE $fresh$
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
  clock AS (
    SELECT GREATEST((SELECT completed_at FROM last_good),
                    (SELECT started_at   FROM last_held_skip)) AS at
    WHERE EXISTS (SELECT 1 FROM last_good)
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
             WHEN NOT EXISTS (SELECT 1 FROM last_good)    THEN 'missing'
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
$function$
$fresh$;
  EXECUTE $list$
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
    -- the smallest. An `at …` or `dead_tuples …` rule, a stale_after this
    -- pattern does not read, and every github_actions row give nothing: a
    -- request-gated walker rests on next_due_at by design (FIX-1460), and a
    -- cadence derived from its 2-hour rule would page on a correct rest.
    -- Rounded as declared_h is, with the scale trimmed, so a whole number of
    -- hours prints as the override row printed it.
    registry AS (
      SELECT j.pipeline,
             trim_scale(ROUND(min(
               CASE
                 WHEN j.deadline_rule ~ '^by\s'
                   THEN public.cron_cadence_hours(substring(j.deadline_rule FROM '^by\s+(.+)$'))
                 WHEN j.deadline_rule ~* '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'
                   THEN EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\s+(.+)$')::interval) / 3600.0
               END)::numeric, 2)) AS registry_h
      FROM public.job_registry j
      WHERE j.runner = 'pg_cron' AND j.pipeline IS NOT NULL
      GROUP BY j.pipeline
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
    closures_any AS (
      SELECT pipeline, count(*) AS n_closures
      FROM all_runs WHERE status = 'complete' GROUP BY 1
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
$function$
$list$;
  REVOKE ALL ON FUNCTION public.check_rollup_freshness(text, integer) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.check_rollup_freshness(text, integer) TO service_role;
  REVOKE ALL ON FUNCTION public.list_scheduled_rollup_pipelines(int) FROM PUBLIC, anon, authenticated;
  GRANT EXECUTE ON FUNCTION public.list_scheduled_rollup_pipelines(int) TO service_role;

  -- The read-back: the bodies, their headers and grants.
  SELECT md5(p.prosrc), array_to_string(p.proconfig, ','), p.prosecdef, p.provolatile, l.lanname
    INTO v_m, v_cfg, v_def, v_vol, v_lang
    FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
   WHERE p.proname = 'check_rollup_freshness' AND p.pronamespace = 'public'::regnamespace;
  IF v_m IS DISTINCT FROM c_fresh_old OR v_cfg IS DISTINCT FROM 'search_path=public' OR v_def OR v_vol <> 's' OR v_lang <> 'sql' THEN
    v_missing := v_missing || format('check_rollup_freshness md5 %s / proconfig %s / security definer %s / volatility %s / language %s', v_m, v_cfg, v_def, v_vol, v_lang);
  END IF;
  SELECT md5(p.prosrc), array_to_string(p.proconfig, ','), p.prosecdef, p.provolatile, l.lanname
    INTO v_m, v_cfg, v_def, v_vol, v_lang
    FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
   WHERE p.proname = 'list_scheduled_rollup_pipelines' AND p.pronamespace = 'public'::regnamespace;
  IF v_m IS DISTINCT FROM c_list_old OR v_cfg IS DISTINCT FROM 'search_path=public, cron, pg_catalog,enable_nestloop=off' OR NOT v_def OR v_vol <> 's' OR v_lang <> 'plpgsql' THEN
    v_missing := v_missing || format('list_scheduled_rollup_pipelines md5 %s / proconfig %s / security definer %s / volatility %s / language %s', v_m, v_cfg, v_def, v_vol, v_lang);
  END IF;
  IF NOT has_function_privilege('service_role', 'public.check_rollup_freshness(text, integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.check_rollup_freshness(text, integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.check_rollup_freshness(text, integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE') THEN
    v_missing := v_missing || 'grants: EXECUTE for service_role only, on both'::text;
  END IF;

  -- The list, entry by entry: only file 1's moves, back.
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
      IF (e.was - c_cad_keys) IS DISTINCT FROM (e.now - c_cad_keys)
         OR ((e.was->'has_closures') IS DISTINCT FROM (e.now->'has_closures')
             AND NOT (e.pipeline = ANY (v_walkers) AND e.was->>'has_closures' = 'true' AND e.now->>'has_closures' = 'false')) THEN
        v_missing := v_missing || format('%s moved outside its cadence: %s', e.pipeline, v_keys);
      END IF;
    ELSIF (e.now->>'cadence_source' = 'default'
           OR (e.now->>'cadence_source' = 'observed_median' AND (e.now->>'cadence_support')::int < c_min_supp))
          AND (e.was - 'report_after_hours') = (e.now - 'report_after_hours')
          AND (e.was->'report_after_hours') = 'null'::jsonb THEN
      NULL;  -- M1, back
    ELSE
      v_missing := v_missing || format('%s moved for a reason file 1 does not give: %s', e.pipeline, v_keys);
      CONTINUE;
    END IF;
    v_moved := v_moved || e.pipeline;
    RAISE NOTICE '[fix1516-revert-canary-clock] moved back %: %', e.pipeline, v_keys;
  END LOOP;

  -- The batch, before and after: every pipeline that is not a walker equal but
  -- the two keys file 1 added, which no element carries after.
  v_ba := public.check_rollup_freshness_batch(v_items);
  IF jsonb_array_length(v_ba) <> jsonb_array_length(v_bb) THEN
    v_missing := v_missing || format('batch answered %s elements after, %s before', jsonb_array_length(v_ba), jsonb_array_length(v_bb));
  ELSE
    FOR i IN 0 .. jsonb_array_length(v_bb) - 1 LOOP
      v_p := v_bb->i->>'pipeline';
      IF (v_ba->i) ? 'clock_at' OR (v_ba->i) ? 'clock_source' THEN
        v_missing := v_missing || format('%s still carries clock_at / clock_source', v_p);
      END IF;
      IF NOT (v_p = ANY (v_walkers)) AND (v_ba->i) IS DISTINCT FROM ((v_bb->i) - 'clock_at' - 'clock_source') THEN
        v_missing := v_missing || format('%s (not a walker) moved: %s -> %s', v_p, (v_bb->i) - 'clock_at' - 'clock_source', v_ba->i);
      END IF;
    END LOOP;
  END IF;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1516-revert-canary-clock] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1516-revert-canary-clock] read-back ok: check_rollup_freshness %, list_scheduled_rollup_pipelines %; % pipelines listed, % moved back (%), every other entry equal; the batch equal for every pipeline that is not a walker',
    c_fresh_old, c_list_old, jsonb_array_length(v_after->'pipelines'), cardinality(v_moved), array_to_string(v_moved, ', ');
END $revert$;
