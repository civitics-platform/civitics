-- =============================================================================
-- FIX-1466 (cc-353 B4) — READ whether the entity-connections vote arm has
-- taken Write 2's rows. Read-only; one statement, one jsonb_pretty row.
--
-- From: cc-348's b7a (the units of `entity_connections_rebuild`, one entry a
-- unit in metadata.units), with the unit filter on the votes arm
-- (`rebuild_entity_connections_votes`, and ` (gated)` for a gated arm).
-- Added for cc-353: each vote unit since 2026-11-28T08:30Z with its run's
-- start, status, cycle, backoff and cancel fields; gated runs counted; the last
-- ten runs carrying a vote unit with their gated_arms and cancel_detail; the
-- arm's watermark (pipeline_state 'entity_connections_votes', read by the arm
-- as value->>'last_indexed_at'); the votes rows with updated_at above it, by
-- votes_updated_at; and the votes re-read runs since 2026-11-28T08:30Z (Write 1
-- and Write 2) with the votes rows whose updated_at falls in each run's span,
-- by the same index.
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1466-read-vote-arm.sql
-- =============================================================================
WITH u AS (
  SELECT l.id AS log_id, l.started_at AS run_started, l.completed_at AS run_completed, l.status AS run_status,
         l.metadata ->> 'cycle_started_at' AS cycle_started, l.metadata ->> 'backoff_tripped' AS backoff_tripped,
         l.metadata -> 'canceled' AS canceled, l.metadata -> 'cancel_detail' AS cancel_detail,
         l.metadata -> 'gated_arms' AS gated_arms, l.metadata ->> 'budget_exhausted' AS budget_exhausted, e AS unit
    FROM public.data_sync_log l, jsonb_array_elements(COALESCE(l.metadata -> 'units', '[]'::jsonb)) e
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= '2026-11-28T08:30Z'
     AND (e ->> 'unit') LIKE 'rebuild_entity_connections_votes%'
), wm AS (
  SELECT (value ->> 'last_indexed_at')::timestamptz AS at, value, updated_at
    FROM public.pipeline_state WHERE key = 'entity_connections_votes'
), rr AS (
  SELECT id, started_at, completed_at, status, rows_inserted, metadata ->> 'pass' AS pass,
         metadata ->> 'stop' AS stop, metadata ->> 'github_run_id' AS gha
    FROM public.data_sync_log
   WHERE pipeline = 'congress_votes_reread' AND started_at >= '2026-11-28T08:30Z'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'by_unit_name', (SELECT jsonb_object_agg(n, c) FROM (SELECT unit ->> 'unit' AS n, count(*) AS c FROM u GROUP BY 1) x),
  'real_units', (SELECT jsonb_agg(jsonb_build_object('run_started', run_started, 'run_completed', run_completed, 'status', run_status,
                                                     'cycle', cycle_started, 'seconds', (unit ->> 'seconds')::numeric, 'rows', (unit ->> 'rows')::bigint,
                                                     'rate', unit ->> 'rate', 'backoff_set', unit ->> 'backoff_set', 'backoff_tripped', backoff_tripped,
                                                     'canceled', canceled, 'cancel_detail', cancel_detail, 'budget_exhausted', budget_exhausted) ORDER BY run_started)
                   FROM u WHERE unit ->> 'unit' NOT LIKE '% (%'),
  'gated_runs', (SELECT jsonb_build_array(count(*), min(run_started), max(run_started)) FROM u WHERE unit ->> 'unit' LIKE '% (gated)'),
  'last_ten_vote_runs', (SELECT jsonb_agg(jsonb_build_object('run_started', run_started, 'status', run_status, 'unit', unit ->> 'unit',
                                                             'gated_arms', gated_arms, 'backoff_tripped', backoff_tripped, 'canceled', canceled,
                                                             'cancel_detail', cancel_detail) ORDER BY run_started DESC)
                           FROM (SELECT * FROM u ORDER BY run_started DESC LIMIT 10) t),
  'watermark', (SELECT jsonb_build_object('last_indexed_at', at, 'row_updated_at', updated_at) FROM wm),
  'votes_above_watermark', (SELECT jsonb_build_object('n', count(*), 'min', min(v.updated_at), 'max', max(v.updated_at))
                              FROM public.votes v WHERE v.updated_at > (SELECT at FROM wm)),
  'vote_edge_stale_pairs', (SELECT jsonb_build_object('n', count(*), 'min', min(captured_at), 'max', max(captured_at)) FROM public.vote_edge_stale_pairs),
  'reread_runs', (SELECT jsonb_agg(jsonb_build_object('id', left(rr.id::text, 8), 'started_at', rr.started_at, 'completed_at', rr.completed_at,
                                                      'status', rr.status, 'inserted', rr.rows_inserted, 'pass', rr.pass, 'stop', rr.stop, 'gha', rr.gha,
                                                      'votes_updated_in_span', (SELECT count(*) FROM public.votes v
                                                                                 WHERE v.updated_at >= rr.started_at AND v.updated_at <= rr.completed_at),
                                                      'span_at_or_below_watermark', rr.completed_at <= (SELECT at FROM wm)) ORDER BY rr.started_at)
                    FROM rr)
)) AS b4;
