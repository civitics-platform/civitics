-- =============================================================================
-- FIX-1456 / FIX-1452 (cc-353 B9) — READ the cosponsor arm since the
-- re-reads began, and its edges beside the rows. Read-only; one statement,
-- one jsonb_pretty row.
--
-- From: cc-348's b7a (the cosponsor units of `entity_connections_rebuild`)
-- and b7b (co_sponsorship edges beside the non-withdrawn proposal_cosponsors
-- rows created before and since the last unit). Changed for cc-353: units
-- from 2026-12-01T04:00Z, and the last real unit's start is READ from those
-- units (b7b typed it as a literal); the gated count; the ring's cosponsor
-- entries; rows created by UTC day since 2026-12-01T04:00Z. b7b's unresolved
-- bioguide counts moved to B8 (fix1452-read-fill.sql) and are not repeated.
-- If no real unit ran since 04:00Z, the before / since split is taken at the
-- newest real unit on record.
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1456-read-cosponsor-arm.sql
-- =============================================================================
WITH u AS (
  SELECT l.id AS log_id, l.started_at AS run_started, l.completed_at AS run_completed, l.status AS run_status,
         l.metadata ->> 'cycle_started_at' AS cycle_started, l.metadata ->> 'backoff_tripped' AS backoff_tripped, e AS unit
    FROM public.data_sync_log l, jsonb_array_elements(COALESCE(l.metadata -> 'units', '[]'::jsonb)) e
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= '2026-12-01T04:00Z'
     AND (e ->> 'unit') ILIKE '%cosponsor%'
), last_real AS (
  SELECT coalesce(
           (SELECT max(run_started) FROM u WHERE unit ->> 'unit' NOT LIKE '% (%'),
           (SELECT max(l.started_at) FROM public.data_sync_log l, jsonb_array_elements(COALESCE(l.metadata -> 'units', '[]'::jsonb)) e
             WHERE l.pipeline = 'entity_connections_rebuild' AND (e ->> 'unit') = 'rebuild_entity_connections_cosponsors')
         ) AS at
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'by_unit_name', (SELECT jsonb_object_agg(n, c) FROM (SELECT unit ->> 'unit' AS n, count(*) AS c FROM u GROUP BY 1) x),
  'real_units', (SELECT jsonb_agg(jsonb_build_object('run_started', to_char(run_started AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS'), 'run_completed', to_char(run_completed AT TIME ZONE 'UTC', 'HH24:MI:SS'),
                                                     'status', run_status, 'cycle', cycle_started, 'backoff_tripped', backoff_tripped, 'seconds', unit ->> 'seconds',
                                                     'rows', unit ->> 'rows', 'rate', unit ->> 'rate', 'backoff_set', unit ->> 'backoff_set') ORDER BY run_started)
                   FROM u WHERE unit ->> 'unit' NOT LIKE '% (%'),
  'gated_runs', (SELECT jsonb_build_array(count(*), min(run_started), max(run_started)) FROM u WHERE unit ->> 'unit' LIKE '% (gated)'),
  'last_real_unit_start', (SELECT at FROM last_real),
  'ring_cosponsor_entries', (SELECT jsonb_agg(e ORDER BY e ->> 'at') FROM public.pipeline_state p, jsonb_array_elements(p.value -> 'recent_units') e WHERE p.key = 'ec_crawl' AND (e ->> 'unit') ILIKE '%cosponsor%'),
  'edges', (SELECT count(*) FROM public.entity_connections WHERE connection_type = 'co_sponsorship'),
  'nonwithdrawn_rows', (SELECT count(*) FROM public.proposal_cosponsors WHERE date_withdrawn IS NULL),
  'nonwithdrawn_before_last_unit', (SELECT count(*) FROM public.proposal_cosponsors WHERE date_withdrawn IS NULL AND created_at < (SELECT at FROM last_real)),
  'nonwithdrawn_since_last_unit', (SELECT count(*) FROM public.proposal_cosponsors WHERE date_withdrawn IS NULL AND created_at >= (SELECT at FROM last_real)),
  'withdrawn_rows', (SELECT count(*) FROM public.proposal_cosponsors WHERE date_withdrawn IS NOT NULL),
  'rows_created_by_day_since', (SELECT jsonb_object_agg(d, n) FROM (SELECT (created_at AT TIME ZONE 'UTC')::date::text AS d, count(*) AS n FROM public.proposal_cosponsors WHERE created_at >= '2026-12-01T04:00Z' GROUP BY 1) x)
)) AS b9;
