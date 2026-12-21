-- =============================================================================
-- scripts/prod-gate-read.sql — the gate statement (cc-447 P5). READ-ONLY. ONE
-- statement, one jsonb_pretty row. Read before each gated prod command (a
-- class-P push, a gated --call) beside `pnpm session:held`, the ring and the
-- census, and quoted with the instant it prints (read_at).
--
--   node scripts/db-query.mjs --prod  --timeout 15s --file scripts/prod-gate-read.sql
--   node scripts/db-query.mjs --local --timeout 15s --file scripts/prod-gate-read.sql
--
-- WHERE IT CAME FROM. cc-348's gate.sql (md5 f5682596…) plus one key, the
-- 60-minute startup-timeout list cc-436 added for PROMPT_TEMPLATE (d′); cc-436
-- and cc-439 ran it from a scratchpad as gate60j.sql (md5 7178a27d…). The
-- statement below is gate60j.sql's, byte for byte; this header is new.
--
-- THE KEYS.
--   read_at              now(), the reading's instant
--   head, head_n         the newest supabase_migrations version, and the count
--   dials                every public.platform_dials row (pause among them)
--   dispatcher_hold      the pipeline_state row whose value holds each hold's
--                        instant: a `stall` or `manual` hold with its
--                        instant ahead is a stop; a `landing` or `ramp` hold
--                        is printed and decides nothing for a class-P push
--   newest_tick          the newest dispatch_log row whole, its box with it
--   cron_runs_3h, cron_failed_3h
--                        cron.job_run_details in the last 3 hours, and failed
--   startup_timeouts_3h, startup_timeouts_30m
--                        'job startup timeout' rows in 3 h and 30 min
--   nightly_running      nightly_cron data_sync_log rows still 'running', with
--                        their metadata (the phase)
--   nightly_last         the newest nightly_cron row's status and instants
--   startup_timeouts_60m every 'job startup timeout' row of the last 60
--                        minutes, by start: jobname, start, status, the
--                        status_snapshot run its instant falls inside
--                        (fetched_at - query_time_ms → fetched_at), and
--                        pair_row: box-health-probe or dispatcher-tick at
--                        second 0 of :01 or :31. (d′) counts the rows that are
--                        not a named status pair (a pair_row inside a status
--                        run); 3 or more → no class-P push.
--
-- It reads cron.job (FIX-946: cron state is read from prod; locally it is the
-- clone's own history) and writes nothing.
-- =============================================================================

SELECT jsonb_pretty(to_jsonb(g)) AS gate FROM (
SELECT
  now() AS read_at,
  (SELECT max(version) FROM supabase_migrations.schema_migrations) AS head,
  (SELECT count(*) FROM supabase_migrations.schema_migrations) AS head_n,
  (SELECT jsonb_agg(to_jsonb(d)) FROM public.platform_dials d) AS dials,
  (SELECT to_jsonb(p) FROM public.pipeline_state p WHERE p.key = 'dispatcher_hold') AS dispatcher_hold,
  (SELECT to_jsonb(l) FROM (SELECT * FROM public.dispatch_log ORDER BY id DESC LIMIT 1) l) AS newest_tick,
  (SELECT count(*) FROM cron.job_run_details WHERE start_time > now() - interval '3 hours') AS cron_runs_3h,
  (SELECT count(*) FROM cron.job_run_details WHERE start_time > now() - interval '3 hours' AND status = 'failed') AS cron_failed_3h,
  (SELECT count(*) FROM cron.job_run_details WHERE start_time > now() - interval '3 hours' AND return_message ILIKE '%job startup timeout%') AS startup_timeouts_3h,
  (SELECT count(*) FROM cron.job_run_details WHERE start_time > now() - interval '30 minutes' AND return_message ILIKE '%job startup timeout%') AS startup_timeouts_30m,
  (SELECT jsonb_agg(jsonb_build_object('id', id, 'started_at', started_at, 'metadata', metadata)) FROM public.data_sync_log WHERE pipeline = 'nightly_cron' AND status = 'running') AS nightly_running,
  (SELECT jsonb_build_object('status', status, 'started_at', started_at, 'completed_at', completed_at) FROM (SELECT * FROM public.data_sync_log WHERE pipeline = 'nightly_cron' ORDER BY started_at DESC LIMIT 1) n) AS nightly_last,
  (SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'jobname', t.jobname, 'start', t.start_time, 'status', t.status,
             'status_run', t.ss_id,
             'pair_row', t.pair_row) ORDER BY t.start_time, t.jobname), '[]'::jsonb)
     FROM (SELECT j.jobname, d.start_time, d.status,
                  (SELECT s.id FROM public.status_snapshot s
                    WHERE d.start_time BETWEEN s.fetched_at - make_interval(secs => s.query_time_ms / 1000.0) AND s.fetched_at
                    ORDER BY s.fetched_at LIMIT 1) AS ss_id,
                  (j.jobname IN ('box-health-probe', 'dispatcher-tick')
                     AND extract(minute FROM d.start_time) IN (1, 31)
                     AND extract(second FROM d.start_time) < 1) AS pair_row
             FROM cron.job_run_details d
             LEFT JOIN cron.job j ON j.jobid = d.jobid
            WHERE d.start_time > now() - interval '60 minutes'
              AND d.return_message ILIKE '%job startup timeout%') t) AS startup_timeouts_60m
) g;
