-- supabase/migrations/20261211001000_fix1317_canary_reads_job_registry.sql — FIX-1317 (cc-371, rebuilt by cc-390)
--
-- File 1 of two, its own transaction. Held in supabase/held/ from cc-371 to
-- cc-394, which moved it here by `git mv` (no statement changed) for one class-P
-- push with 20261211002000_fix1317_2_sweeps_take_registry_cadence.sql, the
-- sweeps file, above it. This file alone is a complete state: the five sweeps
-- stay at 744 until that one runs.
--
-- The canary's pipeline list, list_scheduled_rollup_pipelines(), takes a
-- returned job's cadence from job_registry, so a dial move is one write, not two
-- (FIX-1317, filed by cc-234). Until now each returned job carried a
-- rollup_watch_overrides row whose cadence_hours copied the registry rule.
--
-- C1 — cadence_hours is the first that exists of: the override row's
--      cadence_hours; the registry's (C2); the cron schedule's; the observed
--      median; 168. cadence_source gains the value 'registry'.
-- C2 — over a pipeline's job_registry rows with runner = 'pg_cron': `by <cron>`
--      reads cron_cadence_hours() of the cron text, `stale_after <interval>`
--      the interval in hours; several rows give the smallest. `at …`,
--      `dead_tuples …` and every github_actions row give nothing (a walker
--      rests on next_due_at by design, FIX-1460).
-- C3 — a pipeline C2 gives a cadence is not an orphan, with or without an
--      override row. A new returned job needs no row.
-- C4 — the ten rows whose cadence_hours equals C2's give it up: NULL, and the
--      note says the registry is the source. Each row stays (it is where a hold
--      or a retirement is written). Guarded on each row's cadence, on C2's
--      value equal to it, and on the note's parts (below); exactly ten rows.
-- C5 — seven rows keep their number, and their note stops calling it a copy:
--      the two crawls (24 h is the cycle's cadence; the registry's rule is the
--      unit's) and the five monthly sweeps (744 h; C2 reads 730 h, which would
--      move report 1,116 → 1,095 h and escalate 1,860 → 1,825 h — they stay at
--      744 here; supabase/migrations/20261211002000_fix1317_2_sweeps_take_registry_cadence.sql
--      moves them).
--
-- Rebuilt by cc-390 (R1, R3). cc-371's C4 guarded each note on its md5 and
-- wrote a literal new note. Five of the ten notes (contract_flow_rollups_rebuild,
-- donor_party_rollup_refresh, group_donor_rollup_refresh, run_rule_taggers,
-- treemap_individuals_global_refresh) end in a rate verdict that their
-- conversion file (FIX-1378 / 1380 / 1382) computed in SQL on the database it
-- ran on, so prod's verdicts are not the clone's, and cc-380's push stopped on
-- this file's own guard. C4 now reads a note in parts, never by its md5:
--   lead        the "FIX-NNNN (cc-NNN) — " prefix and what follows it up to
--               the clause: kept byte for byte;
--   was_clause  the mirrors clause: replaced by now_clause;
--   Revert:     the note's one `Revert: <revert_to>` pointer: this file's
--               revert goes in front of revert_to.
-- What lies between the clause and the pointer (the verdict included) and what
-- follows the pointer are kept byte for byte, so each database keeps its own
-- verdict. The new note is
--   lead || now_clause || replace(<the rest>, 'Revert: ' || revert_to,
--     'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || revert_to)
-- and the revert applies the inverse, so revert(apply(note)) = note on every
-- row. On the clone it writes, byte for byte, the ten notes cc-371's literals
-- carried. C5 still guards on md5: its seven notes are equal on prod and the
-- clone (cc-380's read). C5 also admits the five sweeps in the state the
-- sweeps file leaves (NULL, that file's note) and touches none of them then,
-- so this file after that one is a NOTICE and writes no row.
-- C6 — nothing moves on the day it lands: for every pipeline the function
--      lists, each key but cadence_source is equal before and after, and
--      cadence_source moves from 'override' to 'registry' on C4's ten only. The
--      read-back below compares the two answers in this transaction and RAISEs.
--
-- Every note keeps its "FIX-NNNN (cc-NNN) — " prefix byte for byte: the older
-- reverts (fix1378 / 1380 / 1382 / 1383 / 1355 / 1327) find their row by it.
-- fix1316's and fix1321's reverts also guard on the copy's cadence_hours (12,
-- 24), so after this file they match nothing until scripts/fix1317-revert-canary-reads-registry.sql
-- has run: that revert goes FIRST, after scripts/fix1317-revert-sweeps-registry-cadence.sql
-- when the sweeps file has run.
--
-- A gated push runs under the gate's session hold (cc-253): every guarded
-- pipeline's row reads held_since / 'prod session held: …'. No guard here reads
-- held_since or hold_reason, and the C6 read-back compares like with like (a
-- held element's thresholds are NULL before and after).
--
-- Signature, STABLE, SECURITY DEFINER, both SETs, the grants: restated from
-- 20260920160000 (FIX-1221, md5 56287b117254af747145384038b4b2ea). The body is that one
-- with the registry CTE, its join, the COALESCE / CASE / orphan lines.
-- Idempotent: the guard admits either body; C4 and C5 accept their rows already
-- in the new state, and C5 the five sweeps in the sweeps file's state.
-- Revert: scripts/fix1317-revert-canary-reads-registry.sql.

-- ── 0. The guard, and the answer before ────────────────────────────────────
DO $$
DECLARE
  v_m text;
BEGIN
  SELECT md5(prosrc) INTO v_m FROM pg_proc
   WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace
     AND pg_get_function_identity_arguments(oid) = 'p_lookback_days integer';
  IF v_m IS DISTINCT FROM '56287b117254af747145384038b4b2ea' AND v_m IS DISTINCT FROM 'b0cf44e02c85c128ac6a644b545a1277' THEN
    RAISE EXCEPTION '[fix1317] list_scheduled_rollup_pipelines md5 % is neither FIX-1221''s 56287b117254af747145384038b4b2ea nor this file''s b0cf44e02c85c128ac6a644b545a1277 — the body moved; rebuild this file on the live body', v_m;
  END IF;
  RAISE NOTICE '[fix1317] guard: list_scheduled_rollup_pipelines %', v_m;
END $$;

DROP TABLE IF EXISTS pg_temp.fix1317_before;
CREATE TEMP TABLE fix1317_before AS SELECT public.list_scheduled_rollup_pipelines() AS r;

-- ── 1. The function (C1, C2, C3) ───────────────────────────────────────────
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
$function$;

REVOKE ALL ON FUNCTION public.list_scheduled_rollup_pipelines(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_scheduled_rollup_pipelines(int) TO service_role;

COMMENT ON FUNCTION public.list_scheduled_rollup_pipelines(int) IS
  'FIX-977/977b + FIX-1135/1059/1011 + FIX-1221/1223 + FIX-1317 — the DERIVED rollup watch registry. '
  'Census is every pipeline in data_sync_log over the lookback regardless of '
  'source; cadence is the first of: the rollup_watch_overrides row''s cadence_hours; '
  'job_registry''s (FIX-1317: the pg_cron rows'' by / stale_after rules, the smallest); '
  'the correlated cron schedule''s; the median gap between cycle CLOSURES (status=complete) anchored '
  'to the correlated active job''s first sighting (the earlier of its cron_job_first_seen '
  'row and its oldest retained firing, so the 42-day cron.job_run_details retention '
  'does not move it), with a 0.5h same-run floor and '
  'a 4-gap support floor before an observed median may escalate; else 168. Correlation reads '
  'both sides over the 42-day retention and joins through a shared minute (enable_nestloop off). '
  'Retired/held (rollup_watch_overrides) and orphaned (pg_cron rows, no active job, no override row, '
  'no registry cadence) pipelines stay LISTED with NULL thresholds. Consumed by canary-check.ts.';

-- ── 2. C4: the ten copies give up their cadence ────────────────────────────
-- The note is read in parts (cc-390, R1): the lead and the clause from its
-- start, and its one `Revert: ` pointer. No md5 of a note is read here.
-- (pipeline, the copy's cadence, the note's lead, the mirrors clause, the clause it gets, the revert the pointer names)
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
DO $$
DECLARE
  v_bad text;
  v_n   int;
BEGIN
  WITH registry AS (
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
  )
  SELECT string_agg(format('%s (cadence %s, note %s, registry %s%s)', w.pipeline,
                           CASE WHEN o.pipeline IS NULL THEN 'no row' ELSE COALESCE(o.cadence_hours::text, 'NULL') END,
                           CASE WHEN o.pipeline IS NULL THEN '-'
                                ELSE CASE WHEN starts_with(o.note, w.lead || w.was_clause) THEN 'mirrors clause'
                                          WHEN starts_with(o.note, w.lead || w.now_clause) THEN 'registry clause'
                                          ELSE 'neither clause' END
                                     || CASE WHEN cardinality(string_to_array(o.note, 'Revert: ')) <> 2
                                               THEN format(' / %s Revert: pointers', cardinality(string_to_array(o.note, 'Revert: ')) - 1)
                                             WHEN strpos(o.note, 'Revert: ' || w.revert_to) > 0 THEN ' / its pointer'
                                             WHEN strpos(o.note, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) > 0 THEN ' / this file''s pointer'
                                             ELSE ' / another pointer' END
                           END,
                           COALESCE(rg.registry_h::text, 'none'),
                           CASE WHEN o.retired_at IS NOT NULL THEN ', retired' ELSE '' END), '; ' ORDER BY w.pipeline)
    INTO v_bad
    FROM fix1317_c4 w
    LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
    LEFT JOIN registry rg ON rg.pipeline = w.pipeline
   WHERE rg.registry_h IS DISTINCT FROM w.was_hours
      OR o.pipeline IS NULL
      OR o.retired_at IS NOT NULL
      OR NOT ((o.cadence_hours IS NOT DISTINCT FROM w.was_hours
               AND starts_with(o.note, w.lead || w.was_clause)
               AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
               AND strpos(o.note, 'Revert: ' || w.revert_to) > 0)
              OR (o.cadence_hours IS NULL
               AND starts_with(o.note, w.lead || w.now_clause)
               AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
               AND strpos(o.note, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) > 0));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '[fix1317] C4: neither the copy this file was built on nor its own state: % — read the rows and the registry, then rebuild', v_bad;
  END IF;

  -- The clause and the pointer are replaced; the rest of the note, the verdict
  -- included, is the row's own, byte for byte.
  UPDATE public.rollup_watch_overrides o
     SET cadence_hours = NULL,
         note          = w.lead || w.now_clause
                         || replace(substr(o.note, length(w.lead || w.was_clause) + 1),
                                    'Revert: ' || w.revert_to,
                                    'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to),
         updated_at    = now()
    FROM fix1317_c4 w
   WHERE o.pipeline = w.pipeline
     AND o.cadence_hours = w.was_hours
     AND starts_with(o.note, w.lead || w.was_clause)
     AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
     AND strpos(o.note, 'Revert: ' || w.revert_to) > 0
     AND o.retired_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n NOT IN (0, 10) THEN
    RAISE EXCEPTION '[fix1317] C4 touched % of the ten override rows, expected 10 (or 0 when all ten already read the registry)', v_n;
  END IF;
  RAISE NOTICE '[fix1317] C4: % of the ten override rows gave up their cadence', v_n;
END $$;

-- ── 3. C5: seven rows keep their number; the note stops calling it a copy ──
-- cc-390, R3: the guard also admits each of the five sweeps at NULL with the
-- note supabase/migrations/20261211002000_fix1317_2_sweeps_take_registry_cadence.sql writes
-- (sweeps_note), and the UPDATE touches none of them then, so this file after
-- that one writes no row.
DO $$
DECLARE
  v_bad text;
  v_n   int;
BEGIN
  WITH want(pipeline, hours, was_note_md5, note, sweeps_note) AS (VALUES
    ('donation_edge_orphan_sweep', 744::numeric, '49591491b9efd4cdb4602ec76fbbcba7',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 11 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep declaration row: its cadence is job_registry''s `by 30 11 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_party_rollup_orphan_sweep', 744::numeric, '089c682eecb99302062b72b89786f0ca',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep declaration row: its cadence is job_registry''s `by 0 13 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_rollup_orphan_sweep', 744::numeric, '5441c577e14bbcdfd09b5cb7ad1aab7a',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep declaration row: its cadence is job_registry''s `by 30 12 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connection_stats_orphan_sweep', 744::numeric, 'af5dbe5013cd891638c487f00f7d1a8b',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep declaration row: its cadence is job_registry''s `by 30 13 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('financial_entity_totals_reconcile', 744::numeric, 'b3d68f7c3a9f7048998447ab4af768b0',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile declaration row: its cadence is job_registry''s `by 0 12 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connections_rebuild', 24::numeric, '523d75aeca9f3d011fbddc93fe86ca7c',
     'FIX-1327 (cc-237) — ec-crawl RETURNED via job_registry (stale_after 10 minutes then, 4 minutes since FIX-1484). cadence_hours 24 is the CYCLE''s cadence: the canary clocks on complete rows, which are cycle closes. The registry''s rule is the unit''s, not a copy of this, so FIX-1317 (cc-371) keeps 24. Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1327-revert-crawls-return.sql', NULL::text),
    ('financial_entity_totals_refresh', 24::numeric, 'ed8f99d254867cee154c6c027c6ff23f',
     'FIX-1327 (cc-237) — fe-crawl RETURNED via job_registry (stale_after 25 minutes). cadence_hours 24 is the CYCLE''s cadence: the canary clocks on complete rows, which are cycle closes. The registry''s rule is the unit''s, not a copy of this, so FIX-1317 (cc-371) keeps 24. Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1327-revert-crawls-return.sql', NULL::text)
  )
  SELECT string_agg(format('%s (cadence %s, note md5 %s%s)', w.pipeline,
                           CASE WHEN o.pipeline IS NULL THEN 'no row' ELSE COALESCE(o.cadence_hours::text, 'NULL') END,
                           COALESCE(left(md5(o.note), 8), '-'),
                           CASE WHEN o.retired_at IS NOT NULL THEN ', retired' ELSE '' END), '; ' ORDER BY w.pipeline)
    INTO v_bad
    FROM want w
    LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
   WHERE o.pipeline IS NULL
      OR o.retired_at IS NOT NULL
      OR NOT ((o.cadence_hours IS NOT DISTINCT FROM w.hours AND (md5(o.note) = w.was_note_md5 OR o.note = w.note))
              OR (w.sweeps_note IS NOT NULL AND o.cadence_hours IS NULL AND o.note = w.sweeps_note));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '[fix1317] C5: neither the row this file was built on nor its own state: % — read the rows, then rebuild', v_bad;
  END IF;

  WITH want(pipeline, hours, was_note_md5, note) AS (VALUES
    ('donation_edge_orphan_sweep', 744::numeric, '49591491b9efd4cdb4602ec76fbbcba7',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 11 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_party_rollup_orphan_sweep', 744::numeric, '089c682eecb99302062b72b89786f0ca',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_rollup_orphan_sweep', 744::numeric, '5441c577e14bbcdfd09b5cb7ad1aab7a',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connection_stats_orphan_sweep', 744::numeric, 'af5dbe5013cd891638c487f00f7d1a8b',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('financial_entity_totals_reconcile', 744::numeric, 'b3d68f7c3a9f7048998447ab4af768b0',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connections_rebuild', 24::numeric, '523d75aeca9f3d011fbddc93fe86ca7c',
     'FIX-1327 (cc-237) — ec-crawl RETURNED via job_registry (stale_after 10 minutes then, 4 minutes since FIX-1484). cadence_hours 24 is the CYCLE''s cadence: the canary clocks on complete rows, which are cycle closes. The registry''s rule is the unit''s, not a copy of this, so FIX-1317 (cc-371) keeps 24. Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1327-revert-crawls-return.sql'),
    ('financial_entity_totals_refresh', 24::numeric, 'ed8f99d254867cee154c6c027c6ff23f',
     'FIX-1327 (cc-237) — fe-crawl RETURNED via job_registry (stale_after 25 minutes). cadence_hours 24 is the CYCLE''s cadence: the canary clocks on complete rows, which are cycle closes. The registry''s rule is the unit''s, not a copy of this, so FIX-1317 (cc-371) keeps 24. Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1327-revert-crawls-return.sql')
  )
  UPDATE public.rollup_watch_overrides o
     SET note       = w.note,
         updated_at = now()
    FROM want w
   WHERE o.pipeline = w.pipeline
     AND o.cadence_hours = w.hours
     AND md5(o.note) = w.was_note_md5
     AND o.retired_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n NOT IN (0, 7) THEN
    RAISE EXCEPTION '[fix1317] C5 touched % of the seven override rows, expected 7 (or 0 when all seven already carry the new note)', v_n;
  END IF;
  RAISE NOTICE '[fix1317] C5: % of the seven override rows re-noted, cadence kept', v_n;
END $$;

-- ── 4. Read-back (C6 included) ─────────────────────────────────────────────
DO $$
DECLARE
  c_ten     CONSTANT text[] := ARRAY['agency_staffing_rollup_refresh', 'contract_flow_rollups_rebuild', 'donor_party_rollup_refresh', 'donor_rollup_refresh', 'financial_entity_inbound_rollup', 'group_donor_rollup_refresh', 'official_vote_stats_rebuild', 'treemap_individuals_global_refresh', 'refresh_derived_mvs', 'run_rule_taggers'];
  v_missing text[] := '{}';
  v_m       text;
  v_cfg     text;
  v_def     boolean;
  v_vol     "char";
  v_before  jsonb;
  v_after   jsonb;
  v_moved   text[] := '{}';
  e         record;
  v_n       int;
BEGIN
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile INTO v_m, v_cfg, v_def, v_vol
    FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace;
  IF v_m IS DISTINCT FROM 'b0cf44e02c85c128ac6a644b545a1277' THEN
    v_missing := v_missing || format('md5 %s, expected b0cf44e02c85c128ac6a644b545a1277', v_m);
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public, cron, pg_catalog,enable_nestloop=off' OR NOT v_def OR v_vol <> 's' THEN
    v_missing := v_missing || format('proconfig %s / security definer %s / volatility %s', v_cfg, v_def, v_vol);
  END IF;
  IF NOT has_function_privilege('service_role', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.list_scheduled_rollup_pipelines(int)', 'EXECUTE') THEN
    v_missing := v_missing || 'grants: EXECUTE for service_role only'::text;
  END IF;

  -- C4's ten by their parts (cc-390): NULL, the clause this file writes after
  -- the lead, and one pointer that names this file's revert first.
  SELECT count(*) INTO v_n
    FROM fix1317_c4 w
    JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
   WHERE w.pipeline = ANY (c_ten)
     AND o.cadence_hours IS NULL
     AND starts_with(o.note, w.lead || w.now_clause)
     AND cardinality(string_to_array(o.note, 'Revert: ')) = 2
     AND strpos(o.note, 'Revert: scripts/fix1317-revert-canary-reads-registry.sql, then ' || w.revert_to) > 0;
  IF v_n <> 10 THEN v_missing := v_missing || format('C4: %s of the ten rows read NULL with the new clause and pointer', v_n); END IF;
  -- C5's seven (R3: or the five sweeps at NULL with the sweeps file's note).
  SELECT count(*) INTO v_n FROM public.rollup_watch_overrides
   WHERE (pipeline, cadence_hours, md5(note)) IN (('donation_edge_orphan_sweep', 744, '40f174e2defcc9699c5bd906285a51db'), ('donor_party_rollup_orphan_sweep', 744, 'e93ca819c1ff84013c9e0d3c91e4361c'), ('donor_rollup_orphan_sweep', 744, 'd82edf0ed193681d5856a28e9643dbad'), ('entity_connection_stats_orphan_sweep', 744, 'c5d2f38128796d37ae53e33dd621fba8'), ('financial_entity_totals_reconcile', 744, '7fc3804a9b60455d35926a39cab57ebc'), ('entity_connections_rebuild', 24, '5687dd0ac74456b0a283ae6ca1f3f25a'), ('financial_entity_totals_refresh', 24, '8225a9e6d3d2bfee156a0dc720206be1'))
      OR (cadence_hours IS NULL AND (pipeline, md5(note)) IN (('donation_edge_orphan_sweep', '7a2a7e752308b2507e8d9ea670e3f992'), ('donor_party_rollup_orphan_sweep', 'a4fa9d45bcdcb6a1f5e376babe7bb115'), ('donor_rollup_orphan_sweep', '923fd5115875113ffb099d7c73fd34de'), ('entity_connection_stats_orphan_sweep', 'a2c6e4a79fed16b5bf7d50392d27e322'), ('financial_entity_totals_reconcile', 'e3326893dd46b440bb61ff48b2266fdd')));
  IF v_n <> 7 THEN v_missing := v_missing || format('C5: %s of the seven rows keep their cadence with the new note (or the sweeps file''s state)', v_n); END IF;

  -- C6: every listed pipeline, every key but cadence_source equal; cadence_source
  -- 'override' -> 'registry' on the ten and nowhere else.
  SELECT r INTO v_before FROM pg_temp.fix1317_before;
  v_after := public.list_scheduled_rollup_pipelines();
  IF (v_before->'orphans') IS DISTINCT FROM (v_after->'orphans') THEN
    v_missing := v_missing || format('orphans %s -> %s', v_before->'orphans', v_after->'orphans');
  END IF;
  FOR e IN
    SELECT COALESCE(b.el->>'pipeline', a.el->>'pipeline') AS pipeline, b.el AS was, a.el AS now
      FROM jsonb_array_elements(v_before->'pipelines') b(el)
      FULL JOIN jsonb_array_elements(v_after->'pipelines') a(el) ON a.el->>'pipeline' = b.el->>'pipeline'
  LOOP
    IF e.was IS NULL OR e.now IS NULL THEN
      v_missing := v_missing || format('%s listed %s', e.pipeline, CASE WHEN e.was IS NULL THEN 'after only' ELSE 'before only' END);
    ELSIF (e.was - 'cadence_source') IS DISTINCT FROM (e.now - 'cadence_source') THEN
      v_missing := v_missing || format('%s moved: %s -> %s', e.pipeline, e.was - 'cadence_source', e.now - 'cadence_source');
    ELSIF (e.was->>'cadence_source') IS DISTINCT FROM (e.now->>'cadence_source') THEN
      IF e.pipeline = ANY (c_ten) AND e.was->>'cadence_source' = 'override' AND e.now->>'cadence_source' = 'registry' THEN
        v_moved := v_moved || e.pipeline;
      ELSE
        v_missing := v_missing || format('%s cadence_source %s -> %s', e.pipeline, e.was->>'cadence_source', e.now->>'cadence_source');
      END IF;
    END IF;
  END LOOP;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1317] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1317] read-back ok: md5 b0cf44e02c85c128ac6a644b545a1277; % pipelines listed, none moved; cadence_source override -> registry on % (%)',
    jsonb_array_length(v_after->'pipelines'), cardinality(v_moved), array_to_string(v_moved, ', ');
END $$;

DROP TABLE pg_temp.fix1317_c4;
DROP TABLE pg_temp.fix1317_before;
