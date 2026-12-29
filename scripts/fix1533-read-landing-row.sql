-- =============================================================================
-- FIX-1533 (cc-515) — READ the fec_bulk runs of a landing weekend whole: what
-- the sync row says of the landing, and each slice's emit run beside it.
-- READ-ONLY; one statement, one jsonb_pretty row.
--
-- Why a new file: fix1472-read-fec-bulk-runs.sql prints a row's metadata KEYS,
-- and fec-landing-read.sql's F4 cuts the metadata at 1,500 characters, so
-- neither prints `aggregate_kept` and `landing_shadow` whole.
--
--   runs       every fec_bulk row since the floor, oldest first: start, end,
--              seconds, status, rows sent (rows_inserted) and refused
--              (rows_failed, every writer's sum), the error, and
--              metadata->'aggregate_kept' and ->'landing_shadow' whole.
--   emit_runs  every fec_emit_runs row started since the floor, oldest first:
--              cycle, source, keys, start, completion, seconds. The two
--              individual slices bound the donation writers' stages; the other
--              stages' seconds are in the fec job's log only.
--   state      the run state and the changed-only keys, null where absent. An
--              absent fec_bulk_run_state is a landing that finished.
--
-- To re-run: set the one floor, in `w`. Run from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1533-read-landing-row.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================
WITH w AS (SELECT '2026-12-19T00:00:00Z'::timestamptz AS lo)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'floor', (SELECT lo FROM w),
  'runs', (SELECT jsonb_agg(jsonb_build_object(
       'id', left(l.id::text, 8), 'started_at', l.started_at, 'completed_at', l.completed_at,
       'seconds', round(EXTRACT(epoch FROM (l.completed_at - l.started_at))::numeric, 1),
       'status', l.status, 'rows_sent', l.rows_inserted, 'rows_updated', l.rows_updated, 'rows_refused', l.rows_failed,
       'estimated_mb', l.estimated_mb, 'error', left(l.error_message, 300),
       'metadata_keys', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(COALESCE(l.metadata, '{}'::jsonb)) k),
       'aggregate_kept', l.metadata->'aggregate_kept',
       'landing_shadow', l.metadata->'landing_shadow') ORDER BY l.started_at)
             FROM public.data_sync_log l, w
            WHERE l.pipeline = 'fec_bulk' AND l.started_at >= w.lo),
  'emit_runs', (SELECT jsonb_agg(jsonb_build_object(
       'run', left(e.run_id::text, 8), 'cycle', e.cycle_year, 'source', e.source, 'keys', e.keys,
       'started_at', e.started_at, 'complete_at', e.complete_at,
       'seconds', round(EXTRACT(epoch FROM (e.complete_at - e.started_at))::numeric, 1)) ORDER BY e.started_at)
                  FROM public.fec_emit_runs e, w WHERE e.started_at >= w.lo),
  'state', (SELECT jsonb_object_agg(k.key, (SELECT p.value FROM public.pipeline_state p WHERE p.key = k.key))
              FROM unnest(ARRAY['fec_bulk_run_state', 'fec_landing_part_landed', 'fec_landing_changed_only']) AS k(key))
)) AS landing_row;
