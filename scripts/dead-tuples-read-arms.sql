-- =============================================================================
-- cc-453 A5 — READ every arm, reap and miss of the dispatcher's `dead_tuples`
-- jobs and of donor-rollup-refresh since one instant, each with its reason
-- whole. READ-ONLY. ONE statement, one jsonb_pretty row.
--
-- This is cc-448's spare 2, printed whole in
-- docs/audits/2026-12-11-swap-step.md §"Sunday's landing, uptime day 7
-- (cc-448)", moved to a file. Two keys are added: `live` and `close_arms`.
--
-- To re-run: set the one literal, `w.lo`. Nothing else in the file names a date.
--
--   node scripts/db-query.mjs --prod  --timeout 15s --file scripts/dead-tuples-read-arms.sql
--   node scripts/db-query.mjs --local --timeout 15s --file scripts/dead-tuples-read-arms.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
--
-- THE KEYS.
--   rows        every `armed` / `reaped` / `missed` row since w.lo of the jobs
--               whose deadline_rule starts `dead_tuples > ` and of
--               donor-rollup-refresh (the writer of the donor MVs): id, instant,
--               decision, job, the reason whole, unit_ms, armed_for
--   held_off    the held-off entries naming odr, fe, votes or the refresh, by
--               job and class, each with its count and first and last instant
--   close_arms  any two `armed` rows of ONE of these jobs under 10 minutes apart
--               (the odr loop's shape, cc-427): both instants, the seconds
--               between. [] = none.
--   errors      every `error` row since w.lo, whole ([] = none)
--   live        every dispatcher arm of the last 2 h not yet reaped, any job,
--               with its age: the live-unit STOP row is read on it
--
-- dispatch_log is read once from a literal-derived floor on ticked_at (indexed,
-- ticked_at DESC); `live` from now() − 2 hours.
-- =============================================================================
WITH w AS (SELECT '2026-12-21T23:36:00Z'::timestamptz AS lo),
j AS (SELECT r.job FROM public.job_registry r
       WHERE r.deadline_rule LIKE 'dead\_tuples > %' OR r.job = 'donor-rollup-refresh'),
l AS MATERIALIZED (SELECT d.id, d.ticked_at, d.source, d.decision, d.job, d.reason, d.unit_ms, d.armed_for, d.excluded
                     FROM public.dispatch_log d, w WHERE d.ticked_at >= w.lo),
ex AS (SELECT l.ticked_at, e,
              substring(e FROM '\(([a-z0-9-]+)\)$') AS job,
              CASE WHEN e LIKE 'live%' THEN 'live' ELSE substring(e FROM '^[a-z_ -]+') END AS cls
         FROM l, unnest(l.excluded) e),
a AS (SELECT l.job, l.id, l.ticked_at,
             lag(l.ticked_at) OVER (PARTITION BY l.job ORDER BY l.ticked_at, l.id) AS prev_at
        FROM l WHERE l.decision = 'armed' AND l.job IN (SELECT job FROM j))
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'since', (SELECT lo FROM w),
  'rows', (SELECT jsonb_agg(jsonb_build_object('id', l.id, 'ticked_at', l.ticked_at, 'decision', l.decision, 'job', l.job,
                                               'reason', l.reason, 'unit_ms', l.unit_ms, 'armed_for', l.armed_for)
                            ORDER BY l.ticked_at, l.id)
             FROM l WHERE l.job IN (SELECT job FROM j) AND l.decision IN ('armed', 'reaped', 'missed')),
  'held_off', (SELECT jsonb_agg(jsonb_build_object('job', q.job, 'class', q.cls, 'n', q.n, 'first', q.f, 'last', q.la) ORDER BY q.job, q.f)
                 FROM (SELECT ex.job, ex.cls, count(*) AS n, min(ex.ticked_at) AS f, max(ex.ticked_at) AS la
                         FROM ex WHERE ex.job IN ('odr-mv-vacuum-analyze', 'fe-vacuum-analyze', 'votes-vacuum-analyze', 'donor-rollup-refresh')
                        GROUP BY 1, 2) q),
  'close_arms', COALESCE((SELECT jsonb_agg(jsonb_build_object('job', a.job, 'id', a.id, 'prev_at', a.prev_at, 'ticked_at', a.ticked_at,
                                                              'seconds_apart', round(EXTRACT(epoch FROM a.ticked_at - a.prev_at)::numeric, 1))
                                           ORDER BY a.ticked_at)
                            FROM a WHERE a.ticked_at - a.prev_at < interval '10 minutes'), '[]'::jsonb),
  'errors', COALESCE((SELECT jsonb_agg(to_jsonb(l) ORDER BY l.ticked_at, l.id) FROM l WHERE l.decision = 'error'), '[]'::jsonb),
  'live', COALESCE((SELECT jsonb_agg(jsonb_build_object('job', b.job, 'ticked_at', b.ticked_at, 'armed_for', b.armed_for,
                                                        'since_arm_s', round(EXTRACT(epoch FROM clock_timestamp() - b.ticked_at)::numeric))
                                     ORDER BY b.ticked_at)
                      FROM public.dispatch_log b
                     WHERE b.ticked_at >= now() - interval '2 hours'
                       AND b.decision = 'armed' AND b.armed_jobid IS NOT NULL
                       AND NOT EXISTS (SELECT 1 FROM public.dispatch_log x
                                        WHERE x.armed_jobid = b.armed_jobid AND x.decision IN ('reaped', 'missed'))), '[]'::jsonb)
)) AS dead_tuples_arms;
