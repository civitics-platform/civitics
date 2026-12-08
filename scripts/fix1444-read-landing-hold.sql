-- =============================================================================
-- FIX-1444 (cc-321) — READ a landing hold whole: the landing, the hold, a
-- restart inside it, and the ramp after it. Read-only; four statements.
--
-- Written for Saturday 11-28's landing, the hold's first run in production
-- (cc-321). Monday's records re-run it for Sunday 11-29's landing: set the two
-- literals at the top of EACH statement (`w.lo` / `w.hi`; the same pair in all
-- four), e.g. '2026-11-29T20:00:00Z' and the read's instant. Nothing else in
-- the file names a date. Every instant the checks need is derived from the
-- rows inside the window:
--   the nightly's arm      the first `armed` row for job 'nightly'
--   its reap               the first `reaped` row for job 'nightly' after it
--   landing_until (lu)     the instant in the LAST `hold: landing until …` row
--                          (date_trunc'd to the second, as the body writes it)
--   the ramp               lu → lu + 60 min (ramp_minutes)
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file scripts/fix1444-read-landing-hold.sql
-- `--timeout` is SET LOCAL per transaction; each statement here is bounded by
-- it. Rehearse with --local first: an empty result is a pass, an error is not.
--
--   S1 (B2a) the landing's shape: nightly_cron rows and wall, dispatch_log
--            counts by decision and skip class, and the check 1 / 3 instants
--   S2 (B2b) the rows, labelled: the arm, the first hold, the last provisional,
--            the reap, the first hold after it, every arm / reap inside the
--            hold, the last hold, the three rows after it
--   S3 (B3)  a restart: the postmaster's start, restart / lost-connection
--            runs, the first three ticks after it, data_sync_log rows running
--            at it, `closed N running row(s)` reaps, startup timeouts / 15 min
--   S4 (B4)  after the hold: arms and reaps lu → lu + 90 min, the most units
--            live in the ramp, `(ramp)` held-off rows, the key, strike rows
--
-- `box` is abbreviated to io_time %, all-disk MB/s and load1 in S2: the whole
-- jsonb is ~2 KB a row. Every other column is printed.
-- =============================================================================

-- S1 (B2a) ---------------------------------------------------------------------
WITH w AS (SELECT '2026-12-06T20:00:00Z'::timestamptz AS lo, '2026-12-07T20:20:00Z'::timestamptz AS hi),
n AS (SELECT d.* FROM public.data_sync_log d, w
       WHERE d.pipeline = 'nightly_cron' AND d.started_at >= w.lo AND d.started_at < w.hi),
l AS (SELECT x.* FROM public.dispatch_log x, w WHERE x.ticked_at >= w.lo AND x.ticked_at < w.hi),
arm AS (SELECT * FROM l WHERE job = 'nightly' AND decision = 'armed' ORDER BY id LIMIT 1),
reap AS (SELECT l.* FROM l, arm WHERE l.job = 'nightly' AND l.decision = 'reaped' AND l.id > arm.id ORDER BY l.id LIMIT 1),
h AS (SELECT * FROM l WHERE decision = 'skipped' AND reason LIKE 'hold: landing until %'),
h1 AS (SELECT * FROM h ORDER BY id LIMIT 1),
hr AS (SELECT h.* FROM h, reap WHERE h.id > reap.id ORDER BY h.id LIMIT 1),
hn AS (SELECT * FROM h ORDER BY id DESC LIMIT 1),
lu AS (SELECT substring(hn.reason FROM 'until (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[+-]\d\d)')::timestamptz AS lu FROM hn),
f AS (SELECT min(started_at) AS first_start, max(completed_at) AS tail_done FROM n)
SELECT jsonb_pretty(jsonb_build_object(
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'nightly_rows', (SELECT jsonb_agg(jsonb_build_object('phase', metadata->>'phase', 'started_at', started_at,
                     'completed_at', completed_at, 'status', status,
                     's', round(EXTRACT(epoch FROM completed_at - started_at)::numeric, 1)) ORDER BY started_at) FROM n),
  'first_phase_start', (SELECT first_start FROM f),
  'tail_completed_at', (SELECT tail_done FROM f),
  'wall_s', (SELECT round(EXTRACT(epoch FROM tail_done - first_start)::numeric, 1) FROM f),
  'by_decision', (SELECT jsonb_object_agg(decision, c) FROM (SELECT decision, count(*) AS c FROM l GROUP BY 1) x),
  'skipped_by_class', (SELECT jsonb_object_agg(cls, c) FROM (
       SELECT CASE WHEN reason LIKE 'hold: landing until %(provisional:%' THEN 'hold: landing (provisional)'
                   WHEN reason LIKE 'hold: landing until %' THEN 'hold: landing'
                   WHEN reason LIKE 'hold: %' THEN substring(reason FROM '^hold: [a-z]+')
                   WHEN reason LIKE 'box: %' THEN substring(reason FROM '^box: [a-z_]+')
                   ELSE left(reason, 40) END AS cls, count(*) AS c
         FROM l WHERE decision = 'skipped' GROUP BY 1) x),
  'nightly_arms_in_window', (SELECT count(*) FROM l WHERE job = 'nightly' AND decision = 'armed'),
  'nightly_arm', (SELECT jsonb_build_object('id', id, 'ticked_at', ticked_at, 'armed_for', armed_for) FROM arm),
  'check1', (SELECT jsonb_build_object(
       'thirtieth_minute', COALESCE(f.first_start, arm.ticked_at) + interval '30 minutes',
       'first_hold_at', h1.ticked_at,
       'first_hold_minus_thirtieth_s', round(EXTRACT(epoch FROM h1.ticked_at - (COALESCE(f.first_start, arm.ticked_at) + interval '30 minutes'))::numeric, 1))
     FROM f, arm, h1),
  'check3', (SELECT jsonb_build_object(
       'reap_at', reap.ticked_at, 'reap_unit_ms', reap.unit_ms,
       'reap_plus_3x_unit_ms', reap.ticked_at + make_interval(secs => 3 * reap.unit_ms / 1000.0),
       'first_hold_after_reap_until', substring(hr.reason FROM 'until (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[+-]\d\d)')::timestamptz,
       'first_hold_after_reap_set_by', substring(hr.reason FROM '\((.*)\)$'),
       'last_hold_until', lu.lu,
       'lu_minus_reap_plus_3x_s', round(EXTRACT(epoch FROM lu.lu - (reap.ticked_at + make_interval(secs => 3 * reap.unit_ms / 1000.0)))::numeric, 1),
       'lu_minus_reap_h', round((EXTRACT(epoch FROM lu.lu - reap.ticked_at) / 3600)::numeric, 2))
     FROM reap LEFT JOIN hr ON true LEFT JOIN lu ON true)
));

-- S2 (B2b) ---------------------------------------------------------------------
WITH w AS (SELECT '2026-12-06T20:00:00Z'::timestamptz AS lo, '2026-12-07T20:20:00Z'::timestamptz AS hi),
l AS (SELECT x.* FROM public.dispatch_log x, w WHERE x.ticked_at >= w.lo AND x.ticked_at < w.hi),
arm AS (SELECT * FROM l WHERE job = 'nightly' AND decision = 'armed' ORDER BY id LIMIT 1),
reap AS (SELECT l.* FROM l, arm WHERE l.job = 'nightly' AND l.decision = 'reaped' AND l.id > arm.id ORDER BY l.id LIMIT 1),
h AS (SELECT * FROM l WHERE decision = 'skipped' AND reason LIKE 'hold: landing until %'),
h1 AS (SELECT * FROM h ORDER BY id LIMIT 1),
hp AS (SELECT * FROM h WHERE reason LIKE '%(provisional:%' ORDER BY id DESC LIMIT 1),
hr AS (SELECT h.* FROM h, reap WHERE h.id > reap.id ORDER BY h.id LIMIT 1),
hn AS (SELECT * FROM h ORDER BY id DESC LIMIT 1),
lu AS (SELECT substring(hn.reason FROM 'until (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[+-]\d\d)')::timestamptz AS lu FROM hn),
inside AS (SELECT l.* FROM l, h1, lu WHERE l.id > h1.id AND l.ticked_at < lu.lu AND l.decision IN ('armed', 'reaped')),
nxt AS (SELECT l.* FROM l, hn WHERE l.id > hn.id ORDER BY l.id LIMIT 3),
lab AS (
            SELECT 'a nightly arm' AS label, * FROM arm
  UNION ALL SELECT 'b first hold: landing', * FROM h1
  UNION ALL SELECT 'c last provisional hold', * FROM hp
  UNION ALL SELECT 'd nightly reap', * FROM reap
  UNION ALL SELECT 'e first hold after the reap', * FROM hr
  UNION ALL SELECT 'f inside the hold: ' || decision, * FROM inside
  UNION ALL SELECT 'g last hold', * FROM hn
  UNION ALL SELECT 'h after the last hold', * FROM nxt)
SELECT label, id, ticked_at, source, decision, job, reason, unit_ms, unit_rows, live_units, live_caps_mb,
       armed_jobid, armed_jobname, armed_for, runid_floor, excluded,
       box->'io'->>'io_time_pct' AS io_pct, box->'io'->>'all_mbps' AS all_mbps, box->'memory'->>'load1' AS load1
  FROM lab ORDER BY id, label;

-- S3 (B3) ----------------------------------------------------------------------
WITH w AS (SELECT '2026-12-06T20:00:00Z'::timestamptz AS lo, '2026-12-07T20:20:00Z'::timestamptz AS hi),
pm AS (SELECT pg_postmaster_start_time() AS pm),
fl AS (SELECT COALESCE(min(x.runid_floor), 0) AS runid_lo FROM public.dispatch_log x, w
        WHERE x.ticked_at >= w.lo AND x.runid_floor IS NOT NULL),
r AS (SELECT d.runid, d.jobid, j.jobname, d.start_time, d.end_time, d.status, d.return_message
        FROM cron.job_run_details d LEFT JOIN cron.job j USING (jobid), w, fl
       WHERE d.runid >= fl.runid_lo AND d.start_time >= w.lo AND d.start_time < w.hi)
SELECT jsonb_pretty(jsonb_build_object(
  'postmaster_start', (SELECT pm FROM pm),
  'restart_in_window', (SELECT pm.pm >= w.lo AND pm.pm < w.hi FROM pm, w),
  'runid_lo', (SELECT runid_lo FROM fl),
  'restart_or_lost_connection_runs', (SELECT jsonb_agg(jsonb_build_object('jobname', jobname, 'start', start_time, 'end', end_time,
         'status', status, 'message', left(return_message, 200)) ORDER BY start_time) FROM r
       WHERE return_message ILIKE '%restart%' OR return_message ILIKE '%lost connection%'
          OR return_message ILIKE '%server closed the connection%' OR return_message ILIKE '%terminating connection%'
          OR return_message ILIKE '%connection to server%'),
  'first_three_ticks_after_pm', (SELECT jsonb_agg(to_jsonb(t) - 'box' ORDER BY t.id) FROM (
         SELECT x.* FROM public.dispatch_log x, pm, w
          WHERE pm.pm >= w.lo AND pm.pm < w.hi AND x.ticked_at >= pm.pm ORDER BY x.id LIMIT 3) t),
  'sync_rows_running_at_pm', (SELECT jsonb_agg(jsonb_build_object('pipeline', s.pipeline, 'started_at', s.started_at,
         'completed_at', s.completed_at, 'status', s.status, 'reaped_by', s.metadata->>'reaped_by') ORDER BY s.started_at)
       FROM public.data_sync_log s, pm, w
      WHERE pm.pm >= w.lo AND pm.pm < w.hi AND s.started_at < pm.pm AND s.started_at >= w.lo
        AND (s.completed_at IS NULL OR s.completed_at >= pm.pm)),
  'closed_n_running_reaps', (SELECT jsonb_agg(jsonb_build_object('id', x.id, 'at', x.ticked_at, 'job', x.job, 'reason', x.reason) ORDER BY x.id)
       FROM public.dispatch_log x, w WHERE x.ticked_at >= w.lo AND x.ticked_at < w.hi AND x.reason ~ 'closed \d+ running row'),
  'startup_timeouts_by_15m', (SELECT jsonb_agg(jsonb_build_object('bucket', b, 'n', n, 'jobs', jobs) ORDER BY b) FROM (
         SELECT date_bin('15 minutes', start_time, '2000-01-01T00:00:00Z'::timestamptz) AS b, count(*) AS n,
                string_agg(DISTINCT jobname, ', ') AS jobs
           FROM r WHERE return_message ILIKE '%job startup timeout%' GROUP BY 1) x),
  'startup_timeouts_total', (SELECT count(*) FROM r WHERE return_message ILIKE '%job startup timeout%'),
  'runs_read', (SELECT count(*) FROM r)
));

-- S4 (B4) ----------------------------------------------------------------------
WITH w AS (SELECT '2026-12-06T20:00:00Z'::timestamptz AS lo, '2026-12-07T20:20:00Z'::timestamptz AS hi),
l AS (SELECT x.* FROM public.dispatch_log x, w WHERE x.ticked_at >= w.lo AND x.ticked_at < w.hi),
hn AS (SELECT * FROM l WHERE decision = 'skipped' AND reason LIKE 'hold: landing until %' ORDER BY id DESC LIMIT 1),
lu AS (SELECT substring(hn.reason FROM 'until (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d[+-]\d\d)')::timestamptz AS lu FROM hn),
post AS (SELECT l.* FROM l, lu WHERE l.ticked_at >= lu.lu AND l.ticked_at < lu.lu + interval '90 minutes'),
ramp AS (SELECT post.* FROM post, lu WHERE post.ticked_at < lu.lu + interval '60 minutes')
SELECT jsonb_pretty(jsonb_build_object(
  'landing_until', (SELECT lu FROM lu),
  'ramp_end', (SELECT lu + interval '60 minutes' FROM lu),
  'arms_and_reaps_90m', (SELECT jsonb_agg(jsonb_build_object('id', id, 'at', ticked_at, 'decision', decision, 'job', job,
         'armed_jobid', armed_jobid, 'reason', reason, 'unit_ms', unit_ms, 'live_units', live_units,
         'ramp_suffix', reason LIKE '%; ramp until %') ORDER BY id) FROM post WHERE decision IN ('armed', 'reaped')),
  'ramp_decisions', (SELECT jsonb_object_agg(decision, c) FROM (SELECT decision, count(*) AS c FROM ramp GROUP BY 1) x),
  'ramp_most_live', (SELECT max(COALESCE(live_units, 0) + CASE WHEN decision = 'armed' THEN 1 ELSE 0 END) FROM ramp),
  'ramp_arms_without_suffix', (SELECT count(*) FROM ramp WHERE decision = 'armed' AND reason NOT LIKE '%; ramp until %'),
  'ramp_suffix_instants', (SELECT jsonb_agg(DISTINCT substring(reason FROM '; ramp until (.*)$')) FROM ramp WHERE decision = 'armed'),
  'ramp_held_off_rows', (SELECT jsonb_agg(jsonb_build_object('id', id, 'at', ticked_at, 'decision', decision, 'reason', left(reason, 240)) ORDER BY id)
       FROM post WHERE reason LIKE '%(ramp)%'),
  'hold_key_now', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at) FROM public.pipeline_state WHERE key = 'dispatcher_hold'),
  'strike_rows', (SELECT jsonb_agg(jsonb_build_object('id', id, 'at', ticked_at, 'decision', decision, 'job', job, 'reason', left(reason, 240)) ORDER BY id)
       FROM l
      WHERE (decision = 'reaped' AND reason ILIKE 'failed%' AND lower(reason) ~ '(job startup timeout|canceling statement due to user request|transaction timeout|statement timeout|ssl connection has been closed unexpectedly|server closed the connection unexpectedly)')
         OR reason LIKE 'hold: stall%'
         OR (decision = 'skipped' AND (reason LIKE 'box: stale%' OR reason LIKE 'box: fork_failures%')))
));
