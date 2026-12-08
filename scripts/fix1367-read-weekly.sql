-- =============================================================================
-- FIX-1367 (cc-372 Item 1) — READ Tuesday's refresh-derived-mvs-weekly under
-- the census's pipeline and routine maps (20261203002000, D5 / E3): while the
-- weekly is live, does `dispatch_log.excluded` read the weekly `live`, the
-- daily `group busy: mvs` (not `live`), and each crawl's yield name the weekly?
-- Read-only; one statement, one jsonb_pretty row.
--
-- Written for Tuesday 12-08's weekly (`by 47 0 * * 2`). To re-run for a later
-- Tuesday: set the two literals at the top (`w.lo` / `w.hi`). Nothing else in
-- the file names a date.
--
--   registry      the refresh-derived-mvs-weekly and -daily registry rows whole
--   arm / reap    the weekly's first `armed` row in the window and the first
--                 `reaped` row after it, each whole (box abbreviated to its io
--                 object)
--   sync_rows     the data_sync_log rows of the weekly's pipeline started in the
--                 window: metadata.cadence, status, start, end, seconds
--   held_off      for every tick from the arm to the reap (or the window's end
--                 while unreaped), the `excluded` entries naming
--                 refresh-derived-mvs-weekly, refresh-derived-mvs-daily,
--                 ec-crawl or fe-crawl: grouped by job and the entry whole, with
--                 the count and the first and last tick of each
--   ticks         the ticks in that span, and the newest tick's reason
--
-- An excluded entry is `<why> (<job>)`; the job is the trailing parenthesis.
-- Every range is a literal-derived floor on an indexed column: data_sync_log
-- (pipeline, started_at DESC), dispatch_log (ticked_at DESC).
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/fix1367-read-weekly.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

WITH w AS (SELECT '2026-12-08T00:30:00Z'::timestamptz AS lo, '2026-12-08T04:30:00Z'::timestamptz AS hi),
reg AS (SELECT j.* FROM public.job_registry j WHERE j.job IN ('refresh-derived-mvs-weekly', 'refresh-derived-mvs-daily')),
l AS (SELECT x.* FROM public.dispatch_log x, w WHERE x.ticked_at >= w.lo AND x.ticked_at < w.hi),
arm AS (SELECT * FROM l WHERE job = 'refresh-derived-mvs-weekly' AND decision = 'armed' ORDER BY id LIMIT 1),
reap AS (SELECT l.* FROM l, arm WHERE l.job = 'refresh-derived-mvs-weekly' AND l.decision = 'reaped' AND l.id > arm.id
          ORDER BY l.id LIMIT 1),
span AS (SELECT l.* FROM l, arm
          WHERE l.id >= arm.id AND (NOT EXISTS (SELECT 1 FROM reap) OR l.id <= (SELECT id FROM reap))),
ex AS (SELECT span.id, span.ticked_at, e,
              substring(e FROM '\(([a-z0-9-]+)\)$') AS ex_job
         FROM span, unnest(span.excluded) e
        WHERE substring(e FROM '\(([a-z0-9-]+)\)$') IN ('refresh-derived-mvs-weekly', 'refresh-derived-mvs-daily',
                                                        'ec-crawl', 'fe-crawl')),
s AS (SELECT d.* FROM public.data_sync_log d, w
       WHERE d.pipeline = (SELECT pipeline FROM reg WHERE job = 'refresh-derived-mvs-weekly')
         AND d.started_at >= w.lo AND d.started_at < w.hi)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'registry', (SELECT jsonb_agg(to_jsonb(reg) ORDER BY reg.job) FROM reg),
  'arm', (SELECT (to_jsonb(arm) - 'box') || jsonb_build_object('box_io', arm.box->'io') FROM arm),
  'reap', (SELECT (to_jsonb(reap) - 'box') || jsonb_build_object('box_io', reap.box->'io') FROM reap),
  'arm_to_reap_s', (SELECT round(EXTRACT(epoch FROM (reap.ticked_at - arm.ticked_at))::numeric, 1) FROM arm, reap),
  'sync_rows', (SELECT jsonb_agg(jsonb_build_object('id', left(s.id::text, 8), 'cadence', s.metadata->>'cadence',
                                                    'status', s.status, 'started_at', s.started_at,
                                                    'completed_at', s.completed_at,
                                                    's', round(EXTRACT(epoch FROM (s.completed_at - s.started_at))::numeric, 1))
                                 ORDER BY s.started_at) FROM s),
  'span_ticks', (SELECT jsonb_build_object('n', count(*), 'distinct_ticks', count(DISTINCT ticked_at),
                                           'first', min(ticked_at), 'last', max(ticked_at),
                                           'by_decision', (SELECT jsonb_object_agg(d, c) FROM (
                                              SELECT decision AS d, count(*) AS c FROM span GROUP BY 1) t))
                   FROM span),
  'held_off', (SELECT jsonb_agg(jsonb_build_object('job', ex_job, 'entry', e, 'n', n, 'first', f, 'last', la)
                                ORDER BY ex_job, f) FROM (
       SELECT ex_job, e, count(*) AS n, min(ticked_at) AS f, max(ticked_at) AS la FROM ex GROUP BY ex_job, e) t),
  'span_rows', (SELECT jsonb_agg(jsonb_build_object('id', span.id, 'at', span.ticked_at, 'decision', span.decision,
                                                    'job', span.job, 'reason', span.reason, 'live_units', span.live_units)
                                 ORDER BY span.id) FROM span),
  'newest_tick', (SELECT jsonb_build_object('at', x.ticked_at, 'decision', x.decision, 'job', x.job, 'reason', x.reason,
                                            'excluded', x.excluded)
                    FROM l x ORDER BY x.ticked_at DESC, x.id DESC LIMIT 1)
)) AS weekly;
