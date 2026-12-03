-- =============================================================================
-- FIX-1439 (cc-356) — READ the contracts arm on its merge body (cfbbd4d1…,
-- 20261122001000, pushed by cc-314 on 11-25). Read-only; four statements.
--
-- The question: since the merge was pushed, did the contracts arm RUN (neither
-- `(gated)` nor `(parked)`), how long, how many rows, and did a second run
-- follow at under half the first's seconds? And did irs990 land a grant —
-- the contracts fingerprint counts contract + grant rows — since the push?
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file scripts/fix1439-read-contracts-arm.sql
-- or one statement at a time (S3 first: S4's count runs only on an index scan;
-- without one, drop S4's `grant_count` key and read irs990's own counts).
-- The window's start is the one literal in each statement:
-- '2026-11-25T01:00:00Z' (S1, S4's count) and '2026-11-24T00:00:00Z' (S4's
-- irs990 rows). Rehearse with --local first: an empty result is a pass.
--
--   S1 (a)  every entity_connections_rebuild row whose units name the arm: the
--           row's instant, status, canceled, budget, the unit whole, the
--           arm's arm_timings entry, and cron_job_budget_action rows acted
--           inside the row's span; then the units counted by label
--   S2 (b)  pipeline_state ec_arm_source_fingerprints whole (the arm's stored
--           fp and the disabled_arms list), and the probe now — cc-302 read 8
--           shows the gated probe at 0.5–5.0 s (19 gated units, 11-12 → 11-20)
--   S3 (c)  EXPLAIN (no ANALYZE) of the grant count
--   S4 (c)  irs990's data_sync_log rows from 11-24 and the grant count
-- =============================================================================

-- S1 (a) ----------------------------------------------------------------------
WITH r AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.metadata
    FROM public.data_sync_log l
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= '2026-11-25T01:00:00Z'
),
u AS (
  SELECT r.id, r.started_at, r.completed_at, r.status, r.metadata, x.unit, x.ord
    FROM r, jsonb_array_elements(COALESCE(r.metadata->'units', '[]'::jsonb)) WITH ORDINALITY AS x(unit, ord)
   WHERE x.unit->>'unit' LIKE 'rebuild_entity_connections_contracts%'
),
lab AS (
  SELECT u.*,
         CASE WHEN u.unit->>'unit' LIKE '% (gated)'  THEN '(gated)'
              WHEN u.unit->>'unit' LIKE '% (parked)' THEN '(parked)'
              ELSE 'run' END AS label
    FROM u
)
SELECT jsonb_pretty(jsonb_build_object(
  'by_label', (SELECT jsonb_object_agg(label, n) FROM (SELECT label, count(*) AS n FROM lab GROUP BY 1) x),
  'first_gated', (SELECT min(started_at) FROM lab WHERE label = '(gated)'),
  'last_gated',  (SELECT max(started_at) FROM lab WHERE label = '(gated)'),
  'not_gated', (SELECT jsonb_agg(jsonb_build_object(
       'log_id', id, 'started_at', started_at, 'completed_at', completed_at, 'status', status,
       'canceled', metadata->'canceled', 'backoff_tripped', metadata->'backoff_tripped',
       'budget_seconds', metadata->'budget_seconds', 'units_run', metadata->'units_run',
       'cycle_started_at', metadata->'cycle_started_at', 'next_arm', metadata->'next_arm',
       'arm_timing_s', metadata->'arm_timings'->'rebuild_entity_connections_contracts',
       'unit_ord', ord, 'label', label, 'unit', unit,
       'budget_actions', (SELECT count(*) FROM public.cron_job_budget_action a
                           WHERE a.acted_at >= lab.started_at
                             AND a.acted_at <= COALESCE(lab.completed_at, lab.started_at) + interval '10 minutes'
                             AND a.jobname ILIKE '%ec-crawl%'))
       ORDER BY started_at) FROM lab WHERE label <> '(gated)'),
  'gated_seconds', (SELECT jsonb_build_object('n', count(*), 'min', min((unit->>'seconds')::numeric),
       'max', max((unit->>'seconds')::numeric)) FROM lab WHERE label = '(gated)')
)) AS contracts_arm;

-- S2 (b) ----------------------------------------------------------------------
SELECT jsonb_pretty(jsonb_build_object(
  'fingerprints_row', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                         FROM public.pipeline_state WHERE key = 'ec_arm_source_fingerprints'),
  'contracts_stored', (SELECT value->'arms'->'rebuild_entity_connections_contracts'
                         FROM public.pipeline_state WHERE key = 'ec_arm_source_fingerprints'),
  'contracts_now', public.ec_arm_source_fingerprint('rebuild_entity_connections_contracts'),
  'read_at', clock_timestamp()
)) AS contracts_fingerprint;

-- S3 (c) ----------------------------------------------------------------------
EXPLAIN
SELECT count(*), min(updated_at), max(updated_at)
  FROM public.financial_relationships
 WHERE relationship_type = 'grant'
   AND updated_at >= '2026-11-25T01:00:00Z';

-- S4 (c) ----------------------------------------------------------------------
SELECT jsonb_pretty(jsonb_build_object(
  'irs990_rows', (SELECT jsonb_agg(jsonb_build_object(
       'started_at', started_at, 'completed_at', completed_at, 'status', status,
       'rows_inserted', rows_inserted, 'rows_updated', rows_updated, 'rows_failed', rows_failed,
       'metadata', metadata) ORDER BY started_at)
     FROM public.data_sync_log
    WHERE pipeline = 'irs990' AND started_at >= '2026-11-24T00:00:00Z'),
  'grant_count', (SELECT jsonb_build_object('n', count(*), 'first', min(updated_at), 'last', max(updated_at))
     FROM public.financial_relationships
    WHERE relationship_type = 'grant'
      AND updated_at >= '2026-11-25T01:00:00Z'),
  'read_at', clock_timestamp()
)) AS irs990_and_grants;
