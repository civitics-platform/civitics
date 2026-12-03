-- =============================================================================
-- FIX-1452 (cc-358 Item 7) — READ every measure a bill-details run named in
-- its failures since the re-read merge (04:49:34Z 12-01), and the read that
-- came after. Read-only; one statement, one jsonb_pretty row. --timeout 15s.
--
-- D6's clause (cc-358): "no re-read is failing on its latest try" — a measure
-- named in a run's failures passes when a later stamp or re-read of it
-- exists. For each such key: the runs that named it (id, start, why); its
-- stamp now (external_source_refs.metadata.detail: fetched_at, rereads,
-- reread_why, sponsor_outcome, cosponsor_count, not_found) and its
-- non-withdrawn cosponsor rows; whether the stamp is later than the last
-- failure; and the congress_bill_details run whose span holds the stamp.
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/fix1452-read-failed-keys.sql
-- =============================================================================
WITH runs AS (
  SELECT l.id, l.started_at, l.completed_at, l.metadata
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_bill_details' AND l.started_at >= '2026-12-01T04:49:34Z'
), named AS (
  SELECT f ->> 'key' AS k, r.id AS run_id, r.started_at, r.completed_at, f ->> 'why' AS why
    FROM runs r, jsonb_array_elements(COALESCE(r.metadata -> 'failures', '[]'::jsonb)) f
), keys AS (
  SELECT k, max(COALESCE(completed_at, started_at)) AS last_failed_run_end,
         jsonb_agg(jsonb_build_object('run', left(run_id::text, 8), 'started_at', started_at, 'why', why) ORDER BY started_at) AS failed_in
    FROM named GROUP BY k
), stamp AS (
  SELECT k.k, k.failed_in, k.last_failed_run_end, x.entity_id, x.metadata -> 'detail' AS d
    FROM keys k
    LEFT JOIN public.external_source_refs x
      ON x.source = 'congress_gov' AND x.entity_type = 'proposal' AND x.external_id = k.k
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'bill_details_runs_since_merge', (SELECT count(*) FROM runs),
  'failed_keys', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'key', s.k, 'failed_in', s.failed_in,
      'fetched_at', s.d ->> 'fetched_at', 'rereads', s.d -> 'rereads', 'reread_why', s.d -> 'reread_why',
      'sponsor_outcome', s.d ->> 'sponsor_outcome', 'cosponsor_count', s.d ->> 'cosponsor_count', 'not_found', s.d ->> 'not_found',
      'nonwithdrawn_rows', (SELECT count(*) FROM public.proposal_cosponsors pc WHERE pc.proposal_id = s.entity_id AND pc.date_withdrawn IS NULL),
      'stamp_after_last_failure', (s.d ->> 'fetched_at')::timestamptz > s.last_failed_run_end,
      'stamped_by_run', (SELECT jsonb_build_object('run', left(r.id::text, 8), 'started_at', r.started_at, 'completed_at', r.completed_at)
                           FROM runs r
                          WHERE (s.d ->> 'fetched_at')::timestamptz BETWEEN r.started_at AND COALESCE(r.completed_at, now())
                          ORDER BY r.started_at DESC LIMIT 1)
    ) ORDER BY s.k), '[]'::jsonb) FROM stamp s)
)) AS failed_keys;
