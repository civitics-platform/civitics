-- =============================================================================
-- scripts/fix1527-read-claims.sql — FIX-1527 (cc-466) — what the box did inside
-- the two supervised claims of 2026-12-24: the switch row's and the applied
-- run's. READ-ONLY. ONE statement, one jsonb_pretty row.
--
--   node scripts/db-query.mjs --prod --raw --timeout 30s --file scripts/fix1527-read-claims.sql
--
-- For each claim: the data_sync_log rows that read 'skipped' inside it, the
-- dispatch_log ticks inside it, and the tick on either side. To re-run for other
-- claims, set the instants in `c` (from session:wait-for-gate's receipt line).
-- Nothing else in the file names a date.
-- =============================================================================
WITH c(claim, lo, hi) AS (VALUES
  ('the switch row',  '2026-12-24T07:47:37.688Z'::timestamptz, '2026-12-24T07:47:43.626Z'::timestamptz),
  ('the applied run', '2026-12-24T07:47:53.629Z'::timestamptz, '2026-12-24T07:50:06.687Z'::timestamptz)
)
SELECT jsonb_pretty(jsonb_build_object('read_at', now(), 'claims', (
  SELECT jsonb_agg(jsonb_build_object(
    'claim', c.claim, 'from', c.lo, 'to', c.hi,
    'skipped_rows', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                              'pipeline', d.pipeline, 'started_at', d.started_at,
                              'reason', left(COALESCE(d.metadata ->> 'skip_reason', d.error_message), 160))
                            ORDER BY d.started_at), '[]'::jsonb)
                       FROM public.data_sync_log d
                      WHERE d.status = 'skipped' AND d.started_at BETWEEN c.lo AND c.hi),
    'ticks_inside', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                              'id', l.id, 'ticked_at', l.ticked_at, 'decision', l.decision,
                              'job', l.job, 'reason', left(l.reason, 160)) ORDER BY l.id), '[]'::jsonb)
                       FROM public.dispatch_log l WHERE l.ticked_at BETWEEN c.lo AND c.hi),
    'tick_before', (SELECT jsonb_build_object('id', l.id, 'ticked_at', l.ticked_at, 'decision', l.decision, 'job', l.job)
                      FROM public.dispatch_log l WHERE l.ticked_at < c.lo ORDER BY l.ticked_at DESC LIMIT 1),
    'tick_after', (SELECT jsonb_build_object('id', l.id, 'ticked_at', l.ticked_at, 'decision', l.decision, 'job', l.job)
                     FROM public.dispatch_log l WHERE l.ticked_at > c.hi ORDER BY l.ticked_at LIMIT 1))
    ORDER BY c.lo) FROM c)));
