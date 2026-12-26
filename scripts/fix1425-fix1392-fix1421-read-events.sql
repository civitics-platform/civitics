-- =============================================================================
-- FIX-1425 / FIX-1392 / FIX-1421 (cc-380 Item 1) — READ the three event lines
-- cc-334 and cc-335 left owed: each is a receipt only an event can give, and an
-- event that has not happened is NOT EXERCISED, never missed. Read-only; ONE
-- statement, one jsonb_pretty row.
--
-- Written for cc-380 (the window 2026-12-02 00:00Z → 2026-12-09 06:00Z). To
-- re-run: set the two literals in `w` (`lo` / `hi`). Nothing else in the file
-- names a date.
-- The nightly receipts run this statement over the last 24 h (cc-494, section 9):
-- packages/data/src/scripts/receipts-standing.ts puts parameters in place of the
-- two literals, so keep them side by side in `w`. A change here changes that read.
--
--   FIX-1425 (one cancel per backend, 20261202000000): the watchdog calls that
--      found a job budget AND a window budget due on one backend.
--      `same_call` — a cron_job_budget_action row and an ec_window_budget_action
--      row on one pid sharing an acted_at (one call is one transaction, so one
--      now()): both rows whole and `cancels_sent` (the job row's signaled plus
--      the window row's, when it is 'canceled'). After the file the pair reads
--      one cancel and a 'deferred_sibling_cancel' window row (D2).
--      `near` — the same pid on both tables within 600 s at different instants
--      (D3's shape: a window cancel, then a job budget coming due in a later
--      call; inside the 300 s grace the job loop writes NO row, past it one).
--      `deferred_sibling_cancel` — every such window row in the window.
--      `payload_latest` — pipeline_state.cron_watchdog_vercel, the Vercel call's
--      last payload (rewritten on every call): its `deferred` when it carries it.
--   FIX-1392 (a recorded io hold reads at any mirror age, 20261111003000):
--      every `box: io_throttled` skip, and the event — a skip whose tick read
--      the mirror older than 180 s (box.memory.age_seconds) with
--      box.io.throttle_until later than the tick. `skips` counts every
--      io_throttled skip with its first and last instant; `event` lists the
--      ones that read stale and held.
--   FIX-1421 (the reap closes a failed unit's running rows, 20261119000000):
--      every reap whose reason reads `; closed N running row(s)` with N > 0,
--      the closed data_sync_log rows (reaped_by dispatch_one_unit, the reap's
--      armed_jobname, reaped_at at the tick) each with its completed_at beside
--      the run's end (cron.job_run_details.end_time of the armed job, NULL for a
--      run the restart killed, which then ends at the postmaster's start).
--
-- Every range is a literal-derived floor on an indexed column:
-- cron_job_budget_action (acted_at DESC), ec_window_budget_action (acted_at
-- DESC), dispatch_log (ticked_at DESC), data_sync_log (started_at DESC), and
-- cron.job_run_details (runid, the pkey) above the smallest runid_floor a tick
-- in the window recorded.
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1425-fix1392-fix1421-read-events.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

WITH w AS (SELECT '2026-12-16T02:00:00Z'::timestamptz AS lo, '2026-12-23T14:30:00Z'::timestamptz AS hi),
j AS (
  SELECT a.* FROM public.cron_job_budget_action a, w
   WHERE a.acted_at >= w.lo AND a.acted_at < w.hi
),
ew AS (
  SELECT a.* FROM public.ec_window_budget_action a, w
   WHERE a.acted_at >= w.lo AND a.acted_at < w.hi
),
skips AS (
  SELECT d.id, d.ticked_at, d.source, d.reason,
         (d.box->'memory'->>'age_seconds')::numeric      AS mirror_age_s,
         (d.box->'io'->>'throttle_until')::timestamptz    AS throttle_until,
         d.box->'io'                                      AS io
    FROM public.dispatch_log d, w
   WHERE d.ticked_at >= w.lo AND d.ticked_at < w.hi
     AND d.decision = 'skipped' AND d.reason LIKE 'box: io_throttled%'
),
reaps AS (
  SELECT d.id, d.ticked_at, d.source, d.job, d.reason, d.armed_jobid, d.armed_jobname, d.armed_for, d.unit_ms,
         (substring(d.reason FROM '; closed ([0-9]+) running row\(s\)'))::int AS n_closed
    FROM public.dispatch_log d, w
   WHERE d.ticked_at >= w.lo AND d.ticked_at < w.hi
     AND d.decision = 'reaped' AND d.reason ~ '; closed [1-9][0-9]* running row\(s\)'
),
floor AS (
  SELECT min(d.runid_floor) AS runid_floor
    FROM public.dispatch_log d, w
   WHERE d.ticked_at >= w.lo AND d.ticked_at < w.hi AND d.runid_floor IS NOT NULL
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),

  'fix1425', jsonb_build_object(
    'job_rows',    (SELECT count(*) FROM j),
    'window_rows', (SELECT count(*) FROM ew),
    'window_rows_by_outcome', COALESCE((SELECT jsonb_object_agg(outcome, n) FROM (
                                SELECT COALESCE(outcome, 'null') AS outcome, count(*) AS n FROM ew GROUP BY 1) o), '{}'::jsonb),
    'same_call', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'acted_at',     jr.acted_at,
               'pid',          jr.job_pid,
               'job_row',      to_jsonb(jr),
               'window_row',   to_jsonb(wr),
               'cancels_sent', jr.signaled::int + (wr.signaled AND wr.outcome = 'canceled')::int)
             ORDER BY jr.acted_at)
        FROM j jr JOIN ew wr ON wr.backend_pid = jr.job_pid AND wr.acted_at = jr.acted_at), '[]'::jsonb),
    'near', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'pid',            jr.job_pid,
               'job_acted_at',   jr.acted_at,
               'job_signaled',   jr.signaled,
               'job_runid',      jr.runid,
               'job_name',       jr.jobname,
               'window_acted_at', wr.acted_at,
               'window_idx',     wr.window_idx,
               'window_outcome', wr.outcome,
               'window_signaled', wr.signaled,
               'seconds_apart',  round(EXTRACT(epoch FROM (jr.acted_at - wr.acted_at)), 1))
             ORDER BY jr.acted_at)
        FROM j jr JOIN ew wr ON wr.backend_pid = jr.job_pid
                            AND wr.acted_at <> jr.acted_at
                            AND abs(EXTRACT(epoch FROM (jr.acted_at - wr.acted_at))) <= 600), '[]'::jsonb),
    'deferred_sibling_cancel', COALESCE((
      SELECT jsonb_agg(to_jsonb(wr) ORDER BY wr.acted_at) FROM ew wr WHERE wr.outcome = 'deferred_sibling_cancel'), '[]'::jsonb),
    'payload_latest', (SELECT jsonb_build_object('at', value->'at', 'deferred', value->'deferred', 'updated_at', updated_at)
                         FROM public.pipeline_state WHERE key = 'cron_watchdog_vercel')),

  'fix1392', jsonb_build_object(
    'skips', (SELECT jsonb_build_object('n', count(*), 'first', min(ticked_at), 'last', max(ticked_at),
                                        'stale_mirror', count(*) FILTER (WHERE mirror_age_s > 180),
                                        'max_mirror_age_s', max(mirror_age_s))
                FROM skips),
    'event', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', id, 'ticked_at', ticked_at, 'source', source, 'reason', reason,
               'mirror_age_s', mirror_age_s, 'throttle_until', throttle_until,
               'held_for_s', round(EXTRACT(epoch FROM (throttle_until - ticked_at)), 1), 'io', io)
             ORDER BY ticked_at)
        FROM skips WHERE mirror_age_s > 180 AND throttle_until > ticked_at), '[]'::jsonb)),

  'fix1421', jsonb_build_object(
    'runid_floor', (SELECT runid_floor FROM floor),
    'reaps', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', r.id, 'ticked_at', r.ticked_at, 'source', r.source, 'job', r.job,
               'reason', r.reason, 'n_closed', r.n_closed,
               'armed_jobid', r.armed_jobid, 'armed_jobname', r.armed_jobname, 'armed_for', r.armed_for,
               'unit_ms', r.unit_ms,
               'run', (SELECT jsonb_build_object('runid', x.runid, 'status', x.status,
                                                 'start_time', x.start_time, 'end_time', x.end_time)
                         FROM cron.job_run_details x, floor f
                        WHERE x.runid >= f.runid_floor AND x.jobid = r.armed_jobid
                        ORDER BY x.runid DESC LIMIT 1),
               'closed_rows', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                          'id', l.id, 'pipeline', l.pipeline, 'started_at', l.started_at,
                          'completed_at', l.completed_at, 'status', l.status,
                          'reaped_at', l.metadata->>'reaped_at', 'error_message', left(l.error_message, 160))
                        ORDER BY l.started_at)
                   FROM public.data_sync_log l, w
                  WHERE l.started_at >= w.lo - interval '1 day' AND l.started_at < w.hi
                    AND l.status = 'reaped'
                    AND l.metadata->>'reaped_by' = 'dispatch_one_unit'
                    AND l.metadata->>'armed_jobname' = r.armed_jobname
                    AND abs(EXTRACT(epoch FROM ((l.metadata->>'reaped_at')::timestamptz - r.ticked_at))) <= 5), '[]'::jsonb))
             ORDER BY r.ticked_at)
        FROM reaps r), '[]'::jsonb))
)) AS events;
