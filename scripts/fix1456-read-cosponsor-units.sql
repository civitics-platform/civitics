-- =============================================================================
-- FIX-1456 (cc-374 B9) — READ the cosponsor arm unit by unit: each cosponsor
-- unit of entity_connections_rebuild since 2026-12-01T04:00Z beside the
-- non-withdrawn proposal_cosponsors rows created before its start.
-- Read-only; one statement, one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: fix1456-read-cosponsor-arm.sql splits the rows only at the
-- last real unit, so an earlier unit is never read against the rows created
-- before it (cc-363: the two 12-03 units were not).
--
-- Reads, per unit (real or gated): the run's start and status, the unit's
-- name, seconds, rows, backoff_set, the run's backoff_tripped; and beside it
-- the rows created before the run's start that are non-withdrawn now, and
-- those withdrawn now (a withdrawal after a unit is FIX-1457's reading:
-- the fingerprint does not see it). Then co_sponsorship edges now beside the
-- non-withdrawn rows created before the newest real unit's start, and the
-- rows created since it.
--
-- A unit's `rows` is the set's size (edges_upserted), so a real unit's rows
-- should equal the non-withdrawn rows created before it, less any withdrawn
-- since.
--
-- Plan: data_sync_log by idx_data_sync_log_pipeline from a literal floor;
-- proposal_cosponsors (about 100k rows) once per unit by created_at;
-- entity_connections by its connection_type index (count).
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1456-read-cosponsor-units.sql
-- =============================================================================
WITH u AS (
  SELECT l.id AS log_id, l.started_at AS run_started, l.completed_at AS run_completed, l.status AS run_status,
         l.metadata ->> 'backoff_tripped' AS backoff_tripped, e AS unit
    FROM public.data_sync_log l, jsonb_array_elements(COALESCE(l.metadata -> 'units', '[]'::jsonb)) e
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= '2026-12-01T04:00Z'
     AND (e ->> 'unit') ILIKE '%cosponsor%'
), pc AS (
  SELECT created_at, date_withdrawn IS NULL AS nw FROM public.proposal_cosponsors
), newest AS (
  SELECT max(run_started) AS at FROM u WHERE unit ->> 'unit' NOT LIKE '% (%'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'units', (SELECT jsonb_agg(jsonb_build_object(
               'run_started', to_char(u.run_started AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS'), 'status', u.run_status,
               'unit', u.unit ->> 'unit', 'seconds', u.unit ->> 'seconds', 'rows', u.unit ->> 'rows',
               'backoff_set', u.unit ->> 'backoff_set', 'backoff_tripped', u.backoff_tripped,
               'nonwithdrawn_before', (SELECT count(*) FROM pc WHERE pc.nw AND pc.created_at < u.run_started),
               'withdrawn_now_before', (SELECT count(*) FROM pc WHERE NOT pc.nw AND pc.created_at < u.run_started))
             ORDER BY u.run_started)
              FROM u),
  'gated_n', (SELECT count(*) FROM u WHERE unit ->> 'unit' LIKE '% (%'),
  'real_units_by_utc_day', (SELECT jsonb_object_agg(d, n) FROM (SELECT (run_started AT TIME ZONE 'UTC')::date::text AS d, count(*) AS n FROM u WHERE unit ->> 'unit' NOT LIKE '% (%' GROUP BY 1) x),
  'newest_real_unit_start', (SELECT at FROM newest),
  'edges_now', (SELECT count(*) FROM public.entity_connections WHERE connection_type = 'co_sponsorship'),
  'nonwithdrawn_now', (SELECT count(*) FROM pc WHERE pc.nw),
  'nonwithdrawn_before_newest', (SELECT count(*) FROM pc WHERE pc.nw AND pc.created_at < (SELECT at FROM newest)),
  'rows_since_newest', (SELECT count(*) FROM pc WHERE pc.created_at >= (SELECT at FROM newest)),
  'withdrawn_now', (SELECT count(*) FROM pc WHERE NOT pc.nw)
)) AS b9;
