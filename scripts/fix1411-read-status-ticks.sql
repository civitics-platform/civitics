-- =============================================================================
-- FIX-1411 — READ the status half's ticks over a window. Read-only; three
-- statements, each one jsonb_pretty row.
--
-- cc-387's S2 and S6 (docs/audits/2026-12-09-fix1411-hourly-status-evidence.md
-- §"The ticks after the revert (cc-387)" → "The statements"), moved here by
-- cc-419 for their third run (cc-387 read 12-09, cc-389 read 12-10). To re-run:
-- set the two literals at the top of T1 and T2 (`w.lo` / `w.hi`, the same
-- pair in both). T3 has no window: it reads every row still kept. Its one
-- fixed instant is the 17:30Z 12-14 run cc-419 named (`run_1730z_1214`, NULL
-- once the table no longer keeps it). Nothing else in the file names a date
-- or a runid.
--
-- What moved from cc-387's text, and why:
--   - the floors. cc-387 hard-wired `fetched_at > 12-09 04:50:55Z` and
--     `runid > 328700` / `> 328826`. Here the window is w.lo / w.hi, and the
--     runid floor is the smallest dispatch_log.runid_floor stamped inside the
--     window (scripts/fix1444-read-landing-hold.sql S3's floor), so the
--     cron.job_run_details reads stay a PK range.
--   - the jobs by name. jobid 53 / 58 became `box-health-probe` /
--     `dispatcher-tick` through cron.job (prod's cron.job is the authority,
--     FIX-946).
--   - the probe and tick runs are read ONCE into a MATERIALIZED set and each
--     tick looks into it, instead of a PK range per tick per job: cc-387's
--     window held 41 ticks, this one holds ~240.
--   - each startup timeout carries the status row whose run holds its start
--     (started_at <= start_time <= fetched_at), so a pair is read off the row.
--   T1 (cc-387 S2) every status_snapshot row in the window: its start
--      (fetched_at - query_time_ms), the second past the minute it started,
--      its length, the gap from the previous row, the boundary (the first
--      minute boundary inside or after the run), whether it crossed it, and
--      the box-health-probe / dispatcher-tick runs launched at that boundary;
--      every `job startup timeout` in the window with the status row holding
--      it; the usage rows and the newest payload's keys (as cc-387 printed).
--   T2 (cc-387 S6) each platform_usage_snapshot row in the window with the
--      earliest and latest instant stamped inside its payload.
--   T3 (cc-422 H7) the status half's sections ranked, over every
--      status_snapshot row still kept (~42 h): each section_times key's n,
--      median, p95 and max in ms (percentile_disc, so each is a value some
--      run read; numeric values only), ranked by median; the three longest
--      runs' section_times whole; the 17:30Z 12-14 run's section_times whole
--      (cc-419's 758 MB sample) while it is kept; and the first 300
--      characters of `error` on every row that carries one.
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/fix1411-read-status-ticks.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

-- T1 (cc-387 S2) ----------------------------------------------------------------
WITH w AS (SELECT '2026-12-15T01:00:00Z'::timestamptz AS lo, '2026-12-16T03:00:00Z'::timestamptz AS hi),
fl AS (SELECT COALESCE(min(x.runid_floor), 0) AS runid_lo FROM public.dispatch_log x, w
        WHERE x.ticked_at >= w.lo - interval '10 minutes' AND x.ticked_at < w.hi AND x.runid_floor IS NOT NULL),
jobs AS (SELECT jobid, jobname FROM cron.job WHERE jobname IN ('box-health-probe', 'dispatcher-tick')),
runs AS MATERIALIZED (
  SELECT d.runid, d.jobid, jobs.jobname, d.start_time, d.end_time, d.status, d.return_message
    FROM cron.job_run_details d, fl, w, jobs
   WHERE d.runid >= fl.runid_lo AND d.jobid = jobs.jobid
     AND d.start_time >= w.lo AND d.start_time < w.hi + interval '2 minutes'
),
s AS (
  SELECT id, fetched_at, query_time_ms, error IS NOT NULL AS has_error,
         fetched_at - make_interval(secs => query_time_ms / 1000.0) AS started_at,
         round((extract(epoch FROM fetched_at - lag(fetched_at) OVER (ORDER BY fetched_at)) / 60)::numeric, 1) AS gap_min
  FROM public.status_snapshot, w
  WHERE fetched_at > w.lo - interval '90 minutes' AND fetched_at < w.hi
),
s2 AS (
  SELECT s.*, date_trunc('minute', started_at) + interval '1 minute' AS boundary
  FROM s, w WHERE fetched_at > w.lo
),
x AS (
  SELECT s2.*,
         round((extract(epoch FROM started_at) - 60 * floor(extract(epoch FROM started_at) / 60))::numeric, 1) AS start_s_past_min,
         (fetched_at > boundary) AS crossed,
         extract(minute FROM boundary)::int AS boundary_minute,
         p.start_time AS probe_start, p.status AS probe_status,
         round((extract(epoch FROM (p.end_time - p.start_time)) * 1000)::numeric, 1) AS probe_ms,
         t.start_time AS tick_start, t.status AS tick_status,
         round((extract(epoch FROM (t.end_time - t.start_time)) * 1000)::numeric, 1) AS tick_ms
  FROM s2
  LEFT JOIN LATERAL (
    SELECT r.start_time, r.end_time, r.status FROM runs r
     WHERE r.jobname = 'box-health-probe'
       AND r.start_time >= s2.boundary AND r.start_time < s2.boundary + interval '1 minute'
     ORDER BY r.start_time LIMIT 1) p ON true
  LEFT JOIN LATERAL (
    SELECT r.start_time, r.end_time, r.status FROM runs r
     WHERE r.jobname = 'dispatcher-tick'
       AND r.start_time >= s2.boundary AND r.start_time < s2.boundary + interval '2 minutes'
     ORDER BY r.start_time LIMIT 1) t ON true
),
to_rows AS (
  SELECT d.runid, d.jobid, j.jobname, d.start_time, d.end_time
    FROM cron.job_run_details d LEFT JOIN cron.job j ON j.jobid = d.jobid, fl, w
   WHERE d.runid >= fl.runid_lo AND d.start_time >= w.lo AND d.start_time < w.hi
     AND d.status = 'failed' AND d.return_message ILIKE '%startup timeout%'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'runid_lo', (SELECT runid_lo FROM fl),
  'ticks', (SELECT jsonb_agg(jsonb_build_object(
       'fetched_at', fetched_at, 'started_at', started_at, 'start_s_past_min', start_s_past_min,
       'query_time_ms', query_time_ms, 'gap_min', gap_min, 'error', has_error,
       'boundary', to_char(boundary AT TIME ZONE 'UTC', 'HH24:MI'), 'crossed', crossed,
       'probe', jsonb_build_object('start', probe_start, 'status', probe_status, 'ms', probe_ms),
       'tick',  jsonb_build_object('start', tick_start, 'status', tick_status, 'ms', tick_ms))
       ORDER BY fetched_at) FROM x),
  'startup_timeouts',
    (SELECT coalesce(jsonb_agg(jsonb_build_object('runid', o.runid, 'jobid', o.jobid, 'jobname', o.jobname,
            'start_time', o.start_time, 'end_time', o.end_time,
            'status_row_holding', (SELECT jsonb_build_object('id', ss.id, 'started_at', ss.fetched_at - make_interval(secs => ss.query_time_ms / 1000.0),
                                                             'fetched_at', ss.fetched_at, 'query_time_ms', ss.query_time_ms)
                                     FROM public.status_snapshot ss
                                    WHERE ss.fetched_at >= o.start_time
                                      AND ss.fetched_at - make_interval(secs => ss.query_time_ms / 1000.0) <= o.start_time
                                      AND ss.fetched_at < o.start_time + interval '10 minutes'
                                    ORDER BY ss.fetched_at LIMIT 1))
            ORDER BY o.runid), '[]'::jsonb)
     FROM to_rows o),
  'usage_rows',
    (SELECT jsonb_agg(jsonb_build_object('fetched_at', fetched_at, 'error', error IS NOT NULL) ORDER BY fetched_at)
     FROM public.platform_usage_snapshot, w WHERE fetched_at > w.lo AND fetched_at < w.hi),
  'usage_payload_keys',
    (SELECT jsonb_object_agg(k, jsonb_typeof(u.payload->k))
     FROM (SELECT payload FROM public.platform_usage_snapshot ORDER BY fetched_at DESC LIMIT 1) u,
          jsonb_object_keys(u.payload) k)
)) AS t1_ticks;

-- T2 (cc-387 S6) ----------------------------------------------------------------
WITH w AS (SELECT '2026-12-15T01:00:00Z'::timestamptz AS lo, '2026-12-16T03:00:00Z'::timestamptz AS hi)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'rows', (SELECT jsonb_agg(jsonb_build_object(
      'fetched_at', u.fetched_at,
      'payload_timestamp', u.payload->>'timestamp',
      'inner_min', (SELECT min((p->>'value')::timestamptz) FROM jsonb_path_query(u.payload,
                     'lax $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(recorded_at|verified_at|fetched_at|checked_at)$")') p
                    WHERE jsonb_typeof(p->'value') = 'string' AND (p->>'value') ~ '^\d{4}-\d\d-\d\dT'
                      AND (p->>'value')::timestamptz > u.fetched_at - interval '5 minutes'),
      'inner_max', (SELECT max((p->>'value')::timestamptz) FROM jsonb_path_query(u.payload,
                     'lax $.** ? (@.type() == "object").keyvalue() ? (@.key like_regex "^(recorded_at|verified_at|fetched_at|checked_at)$")') p
                    WHERE jsonb_typeof(p->'value') = 'string' AND (p->>'value') ~ '^\d{4}-\d\d-\d\dT'
                      AND (p->>'value')::timestamptz <= u.fetched_at + interval '5 minutes'))
      ORDER BY u.fetched_at)
    FROM public.platform_usage_snapshot u, w
   WHERE u.fetched_at > w.lo AND u.fetched_at < w.hi)
)) AS t2_usage;

-- T3 (cc-422 H7) ----------------------------------------------------------------
WITH k AS (
  SELECT s.id, e.key, (e.value)::text::numeric AS ms
    FROM public.status_snapshot s, jsonb_each(COALESCE(s.section_times, '{}'::jsonb)) e
   WHERE jsonb_typeof(e.value) = 'number'
),
agg AS (
  SELECT key, count(*) AS n,
         percentile_disc(0.5)  WITHIN GROUP (ORDER BY ms) AS median_ms,
         percentile_disc(0.95) WITHIN GROUP (ORDER BY ms) AS p95_ms,
         max(ms) AS max_ms
    FROM k GROUP BY key
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'kept', (SELECT jsonb_build_object('n', count(*), 'first', min(fetched_at), 'last', max(fetched_at),
                                     'with_section_times', count(*) FILTER (WHERE section_times IS NOT NULL),
                                     'with_error', count(*) FILTER (WHERE error IS NOT NULL),
                                     'query_time_ms_median', percentile_disc(0.5) WITHIN GROUP (ORDER BY query_time_ms))
             FROM public.status_snapshot),
  'sections_ranked', (SELECT jsonb_agg(jsonb_build_object('key', key, 'n', n, 'median_ms', median_ms,
                                                          'p95_ms', p95_ms, 'max_ms', max_ms)
                                       ORDER BY median_ms DESC, key) FROM agg),
  'longest3', (SELECT jsonb_agg(jsonb_build_object('id', s.id,
                                                   'started_at', s.fetched_at - make_interval(secs => s.query_time_ms / 1000.0),
                                                   'fetched_at', s.fetched_at, 'query_time_ms', s.query_time_ms,
                                                   'section_times', s.section_times) ORDER BY s.query_time_ms DESC)
                 FROM (SELECT * FROM public.status_snapshot ORDER BY query_time_ms DESC LIMIT 3) s),
  'run_1730z_1214', (SELECT jsonb_agg(jsonb_build_object('id', s.id,
                                                         'started_at', s.fetched_at - make_interval(secs => s.query_time_ms / 1000.0),
                                                         'fetched_at', s.fetched_at, 'query_time_ms', s.query_time_ms,
                                                         'section_times', s.section_times) ORDER BY s.fetched_at)
                       FROM public.status_snapshot s
                      WHERE s.fetched_at >= '2026-12-14T17:30:00Z' AND s.fetched_at < '2026-12-14T17:32:00Z'),
  'errors', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'fetched_at', s.fetched_at,
                                                          'query_time_ms', s.query_time_ms, 'error', left(s.error, 300))
                                       ORDER BY s.fetched_at)
                        FROM public.status_snapshot s WHERE s.error IS NOT NULL), '[]'::jsonb)
)) AS t3_sections;
