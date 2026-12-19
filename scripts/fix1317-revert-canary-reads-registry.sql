-- scripts/fix1317-revert-canary-reads-registry.sql — FIX-1317 (cc-371, rebuilt by cc-390) ROLLBACK of
-- supabase/migrations/20261211001000_fix1317_canary_reads_job_registry.sql
-- (held in supabase/held/ until cc-394): list_scheduled_rollup_pipelines() → 56287b117254af747145384038b4b2ea, FIX-1221's
-- body (20260920160000, its text verbatim), and the seventeen
-- rollup_watch_overrides rows back to their cadence_hours and note.
--   node scripts/db-query.mjs --local --file scripts/fix1317-revert-canary-reads-registry.sql
--
-- FIRST, when the sweeps file (supabase/migrations/20261211002000_fix1317_2_sweeps_take_registry_cadence.sql)
-- has run: scripts/fix1317-revert-sweeps-registry-cadence.sql. Until it has,
-- the five sweeps read NULL with that file's note, and this revert refuses.
-- Since cc-442 FIRST of all, FIX-1516's two (scripts/fix1516-revert-watch-rows.sql, then scripts/fix1516-revert-canary-clock.sql): the guard below admits b0cf44e0…, not FIX-1516's 93f5950c….
--
-- C4's ten (cc-390, R1): the inverse of the file's replacement, guarded the
-- same way, the note read in parts and never by its md5. The clause the file
-- wrote after the lead goes back to the mirrors clause, and the `Revert:`
-- pointer loses the file's revert. The rest of the note is the row's own,
-- byte for byte, so each database keeps the rate verdict it wrote, and
-- revert(apply(note)) = note on every row. C5's seven old notes are equal on
-- prod and the clone (cc-380's read) and are restored literally; each names
-- its writer.
-- Run this before any older revert: fix1316's and fix1321's guard on the
-- copy's cadence_hours (12, 24), which only this restores.
-- Idempotent: the guard admits either body; the rows statement accepts its rows
-- already back. A held row (a session's or a human's) is restored as it stands:
-- no guard reads held_since.

DO $$
DECLARE
  v_m text;
BEGIN
  SELECT md5(prosrc) INTO v_m FROM pg_proc
   WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace
     AND pg_get_function_identity_arguments(oid) = 'p_lookback_days integer';
  IF v_m IS DISTINCT FROM 'b0cf44e02c85c128ac6a644b545a1277' AND v_m IS DISTINCT FROM '56287b117254af747145384038b4b2ea' THEN
    RAISE EXCEPTION '[fix1317-revert] list_scheduled_rollup_pipelines md5 % is neither FIX-1317''s b0cf44e02c85c128ac6a644b545a1277 nor FIX-1221''s 56287b117254af747145384038b4b2ea', v_m;
  END IF;
  RAISE NOTICE '[fix1317-revert] guard: list_scheduled_rollup_pipelines %', v_m;
END $$;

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
    ),
    final AS (
      SELECT r.*,
             COALESCE(r.override_cadence_h, r.declared_h, r.median_gap_h, 168.0) AS cadence_hours,
             CASE
               WHEN r.override_cadence_h IS NOT NULL THEN 'override'
               WHEN r.declared_h         IS NOT NULL THEN 'cron_schedule'
               WHEN r.median_gap_h       IS NOT NULL THEN 'observed_median'
               ELSE 'default'
             END AS cadence_source,
             -- FIX-1059 — the class that paged for six weeks: pg_cron rows, no
             -- ACTIVE job, nobody declared it. Reported, never escalated.
             -- Scoped to pg_cron because "no cron job" is not a defect for a
             -- GHA-driven pipeline.
             (r.driver = 'pg_cron'
              AND r.has_active_job IS NOT TRUE
              AND NOT r.has_override) AS orphan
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
$function$;

REVOKE ALL ON FUNCTION public.list_scheduled_rollup_pipelines(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_scheduled_rollup_pipelines(int) TO service_role;

COMMENT ON FUNCTION public.list_scheduled_rollup_pipelines(int) IS
  'FIX-977/977b + FIX-1135/1059/1011 + FIX-1221/1223 — the DERIVED rollup watch registry. '
  'Census is every pipeline in data_sync_log over the lookback regardless of '
  'source; cadence is measured over cycle CLOSURES (status=complete) anchored '
  'to the correlated active job''s first sighting (the earlier of its cron_job_first_seen '
  'row and its oldest retained firing, so the 42-day cron.job_run_details retention '
  'does not move it), with a 0.5h same-run floor and '
  'a 4-gap support floor before an observed median may escalate. Correlation reads '
  'both sides over the 42-day retention and joins through a shared minute (enable_nestloop off). '
  'Retired/held (rollup_watch_overrides) and orphaned (pg_cron rows, no active job) '
  'pipelines stay LISTED with NULL thresholds. Consumed by canary-check.ts.';

-- ── The ten (C4): the inverse replacement, guarded as the file guards (cc-390) ──
-- (pipeline, the copy's cadence, the note's lead, the mirrors clause, the clause the file wrote, the revert the pointer names)
-- The same rows as the file's fix1317_c4. Each old note names its writer in its
-- `Revert:` pointer.
DROP TABLE IF EXISTS pg_temp.fix1317_c4;
CREATE TEMP TABLE fix1317_c4 (pipeline text PRIMARY KEY, was_hours numeric NOT NULL, lead text NOT NULL,
                              was_clause text NOT NULL, now_clause text NOT NULL, revert_to text NOT NULL);
INSERT INTO pg_temp.fix1317_c4 (pipeline, was_hours, lead, was_clause, now_clause, revert_to) VALUES
  ('agency_staffing_rollup_refresh', 168, 'FIX-1378 (cc-259) — agency-staffing-rollup-refresh ',
   'cadence row (168 h mirrors `by 5 0 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 5 0 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('contract_flow_rollups_rebuild', 168, 'FIX-1382 (cc-263) — contract-flow-rollups-refresh ',
   'cadence row (168 h mirrors `by 0 14 * * 4` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 14 * * 4` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1382-revert-convert-contract-flow-hold.sql'),
  ('donor_party_rollup_refresh', 168, 'FIX-1378 (cc-259) — donor-party-rollup-refresh ',
   'cadence row (168 h mirrors `by 0 15 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 15 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('donor_rollup_refresh', 12, 'FIX-1316 (cc-234) — donor-rollup-refresh RETURNED via job_registry (stale_after 12 hours)',
   '; cadence_hours mirrors the registry rule for the canary until it reads job_registry (FIX-1317)',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1316-revert-donor-rollup-return.sql'),
  ('financial_entity_inbound_rollup', 24, 'FIX-1321 (cc-235) — fe-inbound-rollup-refresh RETURNED via job_registry (by 13 2 * * *)',
   '; cadence_hours mirrors the registry rule for the canary until FIX-1317',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1321-revert-by-dailies.sql'),
  ('group_donor_rollup_refresh', 168, 'FIX-1380 (cc-255) — group-donor-rollup-refresh ',
   'cadence row (168 h mirrors `by 10 3 * * 3` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 10 3 * * 3` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1380-revert-convert-group-donor-hold.sql'),
  ('official_vote_stats_rebuild', 24, 'FIX-1321 (cc-235) — vote-stats-refresh RETURNED via job_registry (by 30 3 * * *)',
   '; cadence_hours mirrors the registry rule for the canary until FIX-1317',
   ', the cadence the canary reads since FIX-1317 (cc-371): cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1321-revert-by-dailies.sql'),
  ('treemap_individuals_global_refresh', 168, 'FIX-1378 (cc-259) — treemap-individuals-global-refresh ',
   'cadence row (168 h mirrors `by 0 14 * * 2` for the canary until it reads job_registry, FIX-1317)',
   'declaration row: its cadence is job_registry''s `by 0 14 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql'),
  ('refresh_derived_mvs', 24, 'FIX-1355 (cc-251) — refresh-derived-mvs-daily RETURNED via job_registry (by 0 6 * * *)',
   '; cadence_hours 24 mirrors the daily for the canary until it reads job_registry (FIX-1317)',
   '. Since FIX-1317 (cc-371) the canary reads its cadence from job_registry, the smaller of the daily''s 24 h and refresh-derived-mvs-weekly''s `by 47 0 * * 2` 168 h: cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1355-revert-return-refresh-derived-mvs-daily.sql'),
  ('run_rule_taggers', 24, 'FIX-1378 (cc-259) — rule-taggers-daily ',
   'cadence row (24 h mirrors `by 30 6 * * *` for the canary until it reads job_registry, FIX-1317); shared with rule-taggers-weekly (`by 0 16 * * 2`)',
   'declaration row: its cadence is job_registry''s, the smaller of rule-taggers-daily''s `by 30 6 * * *` (24 h) and rule-taggers-weekly''s `by 0 16 * * 2` (168 h), read by the canary since FIX-1317 (cc-371), so cadence_hours is NULL and the row stays for a hold or a retirement',
   'scripts/fix1378-revert-convert-cutover-holds.sql');
-- ── The seven (C5): their notes are equal on prod and the clone (cc-380) ──
-- (pipeline, cadence_hours now, md5 of the note FIX-1317 wrote, writer, the old cadence_hours, the old note)
DO $$
DECLARE
  v_bad  text;
  v_bad7 text;
  v_n10  int;
  v_n7   int;
BEGIN
  SELECT string_agg(format('%s (cadence %s, note %s)', w.pipeline,
                           CASE WHEN o.pipeline IS NULL THEN 'no row' ELSE COALESCE(o.cadence_hours::text, 'NULL') END,
                           CASE WHEN o.pipeline IS NULL THEN '-'
                                ELSE CASE WHEN starts_with(o.note, w.lead || w.now_clause) THEN 'registry clause'
                                          WHEN starts_with(o.note, w.lead || w.was_clause) THEN 'mirrors clause'
                                          ELSE 'neither clause' END
                                     || CASE WHEN cardinality(string_to_array(o.note, 'Revert: ')) <> 2
                                               THEN format(' / %s Revert: pointers', cardinality(string_to_array(o.note, 'Revert: ')) - 1)
                                             WHEN strpos(o.note, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) > 0 THEN ' / FIX-1317''s pointer'
                                             WHEN strpos(o.note, 'Revert: ' || w.revert_to) > 0 THEN ' / its pointer'
                                             ELSE ' / another pointer' END
                           END), '; ' ORDER BY w.pipeline)
    INTO v_bad
    FROM fix1317_c4 w
    LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
   WHERE o.pipeline IS NULL
      OR NOT ((o.cadence_hours IS NULL
               AND starts_with(o.note, w.lead || w.now_clause)
               AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
               AND strpos(o.note, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) > 0)
              OR (o.cadence_hours IS NOT DISTINCT FROM w.was_hours
               AND starts_with(o.note, w.lead || w.was_clause)
               AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
               AND strpos(o.note, 'Revert: ' || w.revert_to) > 0));

  WITH back(pipeline, now_hours, now_note_md5, writer, was_hours, was_note) AS (VALUES
    ('donation_edge_orphan_sweep', 744::numeric, '40f174e2defcc9699c5bd906285a51db', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep cadence row (744 h mirrors `by 30 11 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_party_rollup_orphan_sweep', 744::numeric, 'e93ca819c1ff84013c9e0d3c91e4361c', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep cadence row (744 h mirrors `by 0 13 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_rollup_orphan_sweep', 744::numeric, 'd82edf0ed193681d5856a28e9643dbad', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep cadence row (744 h mirrors `by 30 12 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connection_stats_orphan_sweep', 744::numeric, 'c5d2f38128796d37ae53e33dd621fba8', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep cadence row (744 h mirrors `by 30 13 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('financial_entity_totals_reconcile', 744::numeric, '7fc3804a9b60455d35926a39cab57ebc', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile cadence row (744 h mirrors `by 0 12 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connections_rebuild', 24::numeric, '5687dd0ac74456b0a283ae6ca1f3f25a', '20261018000000', 24::numeric,
     'FIX-1327 (cc-237) — ec-crawl RETURNED via job_registry (stale_after 10 minutes); cadence_hours mirrors the canary until FIX-1317 (it clocks on complete rows = ec cycle closes). Revert: scripts/fix1327-revert-crawls-return.sql'),
    ('financial_entity_totals_refresh', 24::numeric, '8225a9e6d3d2bfee156a0dc720206be1', '20261018000000', 24::numeric,
     'FIX-1327 (cc-237) — fe-crawl RETURNED via job_registry (stale_after 25 minutes); cadence_hours mirrors the canary until FIX-1317. Revert: scripts/fix1327-revert-crawls-return.sql')
  )
  SELECT string_agg(format('%s (cadence %s, note md5 %s)', b.pipeline,
                           CASE WHEN o.pipeline IS NULL THEN 'no row' ELSE COALESCE(o.cadence_hours::text, 'NULL') END,
                           COALESCE(left(md5(o.note), 8), '-')), '; ' ORDER BY b.pipeline)
    INTO v_bad7
    FROM back b
    LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = b.pipeline
   WHERE o.pipeline IS NULL
      OR NOT ((o.cadence_hours IS NOT DISTINCT FROM b.now_hours AND md5(o.note) = b.now_note_md5)
              OR (o.cadence_hours = b.was_hours AND o.note = b.was_note));
  v_bad := concat_ws('; ', v_bad, v_bad7);
  IF v_bad <> '' THEN
    RAISE EXCEPTION '[fix1317-revert] neither FIX-1317''s state nor the old one: % — if the five sweeps read NULL, scripts/fix1317-revert-sweeps-registry-cadence.sql runs first; otherwise resolve by hand', v_bad;
  END IF;

  -- The ten: the clause the file wrote goes back to the mirrors clause and the
  -- pointer loses the file's revert; the rest, the verdict included, is kept.
  UPDATE public.rollup_watch_overrides o
     SET cadence_hours = w.was_hours,
         note          = w.lead || w.was_clause
                         || replace(substr(o.note, length(w.lead || w.now_clause) + 1),
                                    'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to,
                                    'Revert: ' || w.revert_to),
         updated_at    = now()
    FROM fix1317_c4 w
   WHERE o.pipeline = w.pipeline
     AND o.cadence_hours IS NULL
     AND starts_with(o.note, w.lead || w.now_clause)
     AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
     AND strpos(o.note, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) > 0;
  GET DIAGNOSTICS v_n10 = ROW_COUNT;

  WITH back(pipeline, now_hours, now_note_md5, writer, was_hours, was_note) AS (VALUES
    ('donation_edge_orphan_sweep', 744::numeric, '40f174e2defcc9699c5bd906285a51db', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep cadence row (744 h mirrors `by 30 11 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_party_rollup_orphan_sweep', 744::numeric, 'e93ca819c1ff84013c9e0d3c91e4361c', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep cadence row (744 h mirrors `by 0 13 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_rollup_orphan_sweep', 744::numeric, 'd82edf0ed193681d5856a28e9643dbad', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep cadence row (744 h mirrors `by 30 12 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connection_stats_orphan_sweep', 744::numeric, 'c5d2f38128796d37ae53e33dd621fba8', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep cadence row (744 h mirrors `by 30 13 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('financial_entity_totals_reconcile', 744::numeric, '7fc3804a9b60455d35926a39cab57ebc', '20261107000000', 744::numeric,
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile cadence row (744 h mirrors `by 0 12 1 * *` for the canary until it reads job_registry, FIX-1317). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connections_rebuild', 24::numeric, '5687dd0ac74456b0a283ae6ca1f3f25a', '20261018000000', 24::numeric,
     'FIX-1327 (cc-237) — ec-crawl RETURNED via job_registry (stale_after 10 minutes); cadence_hours mirrors the canary until FIX-1317 (it clocks on complete rows = ec cycle closes). Revert: scripts/fix1327-revert-crawls-return.sql'),
    ('financial_entity_totals_refresh', 24::numeric, '8225a9e6d3d2bfee156a0dc720206be1', '20261018000000', 24::numeric,
     'FIX-1327 (cc-237) — fe-crawl RETURNED via job_registry (stale_after 25 minutes); cadence_hours mirrors the canary until FIX-1317. Revert: scripts/fix1327-revert-crawls-return.sql')
  )
  UPDATE public.rollup_watch_overrides o
     SET cadence_hours = b.was_hours,
         note          = b.was_note,
         updated_at    = now()
    FROM back b
   WHERE o.pipeline = b.pipeline
     AND o.cadence_hours IS NOT DISTINCT FROM b.now_hours
     AND md5(o.note) = b.now_note_md5;
  GET DIAGNOSTICS v_n7 = ROW_COUNT;

  IF NOT ((v_n10 = 0 AND v_n7 = 0) OR (v_n10 = 10 AND v_n7 = 7)) THEN
    RAISE EXCEPTION '[fix1317-revert] restored % of the ten and % of the seven, expected 10 and 7 (or 0 and 0 when all are already back)', v_n10, v_n7;
  END IF;
  RAISE NOTICE '[fix1317-revert] % of the seventeen rows restored', v_n10 + v_n7;
END $$;

DO $$
DECLARE
  v_m   text;
  v_n10 int;
  v_n7  int;
BEGIN
  SELECT md5(prosrc) INTO v_m FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace;
  SELECT count(*) INTO v_n10
    FROM fix1317_c4 w
    JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
   WHERE o.cadence_hours = w.was_hours
     AND starts_with(o.note, w.lead || w.was_clause)
     AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
     AND strpos(o.note, 'Revert: ' || w.revert_to) > 0;
  SELECT count(*) INTO v_n7 FROM public.rollup_watch_overrides
   WHERE (pipeline, cadence_hours, md5(note)) IN (('donation_edge_orphan_sweep', 744, '49591491b9efd4cdb4602ec76fbbcba7'),
                                                  ('donor_party_rollup_orphan_sweep', 744, '089c682eecb99302062b72b89786f0ca'),
                                                  ('donor_rollup_orphan_sweep', 744, '5441c577e14bbcdfd09b5cb7ad1aab7a'),
                                                  ('entity_connection_stats_orphan_sweep', 744, 'af5dbe5013cd891638c487f00f7d1a8b'),
                                                  ('financial_entity_totals_reconcile', 744, 'b3d68f7c3a9f7048998447ab4af768b0'),
                                                  ('entity_connections_rebuild', 24, '523d75aeca9f3d011fbddc93fe86ca7c'),
                                                  ('financial_entity_totals_refresh', 24, 'ed8f99d254867cee154c6c027c6ff23f'));
  IF v_m IS DISTINCT FROM '56287b117254af747145384038b4b2ea' OR v_n10 <> 10 OR v_n7 <> 7 THEN
    RAISE EXCEPTION '[fix1317-revert] read-back failed: md5 % (expected 56287b117254af747145384038b4b2ea), % of the ten and % of the seven back', v_m, v_n10, v_n7;
  END IF;
  RAISE NOTICE '[fix1317-revert] read-back ok: md5 %, 17 rows back', v_m;
END $$;

DROP TABLE pg_temp.fix1317_c4;
