-- =============================================================================
-- scripts/fix1516-read-first-runs.sql — FIX-1516 (cc-444 W1, E1): the
-- walkers' first landing night on 20261219003000's clock, and the EDGAR
-- daily's first quiet day on E1 (bacda537). READ-ONLY; two statements, each
-- one jsonb_pretty row. Nothing here builds or changes anything.
--
-- To re-run: set W1's two literals (`w.lo` / `w.hi`) and E1's one (`w.lo`).
-- Nothing else in the file names a date.
--
--   W1  the walkers. A walker is taken by the migration's W1
--       (20261219003000:138-147), never by name: a job_registry row with
--       runner = 'github_actions' and a deadline_rule the registry pattern
--       reads as `stale_after <n> <unit>`. For each, oldest first:
--       - every data_sync_log row of its pipeline started in the window:
--         id, started_at, completed_at, status, rows_inserted / rows_updated /
--         rows_failed, the metadata's `written` and `requests`, and
--         metadata->>'next_due_at' as written;
--       - beside each row, derived: the clock it started against, the later
--         of the previous complete or partial row's end and that row's
--         next_due_at (W2's shape and its 14-day cap, 20261219003000:153-163;
--         a held skip, W2's third term, is NOT read here), which of the two
--         it is, and the hours from that clock to this start (positive =
--         past due);
--       - for a row that started past its clock, what the dispatcher wrote
--         between the clock and the start: every tick counted by decision,
--         the skipped ticks by class (S1's classes) and the `excluded`
--         entries naming the job by class (P4's classes), each with its
--         first and last instant;
--       - every dispatch_log row in the window that arms or reaps the job:
--         id, ticked_at, decision, the reason whole, armed_for, unit_ms;
--       - the window's held-off ticks for the job, read from `excluded` as
--         P4 reads it (scripts/fix1484-read-pass.sql), by class, first, last.
--   E1  every data_sync_log row of edgar_daily started at or after w.lo:
--       started_at, completed_at, seconds, status, rows_inserted /
--       rows_updated, and from the metadata no_filings, index_file,
--       skip_reason, rows_13dg and the names of its other keys.
--
-- Every range is a literal-derived floor on an indexed column: data_sync_log
-- (pipeline, started_at), dispatch_log (ticked_at DESC). The previous-row
-- lookup is one row a run, by pipeline, on completed_at.
--
-- Run each statement alone, from the primary checkout (READ ONLY is enforced
-- by --prod); <s> is a scratch directory:
--   W1  awk '/^-- W1 /,/^-- E1 /' scripts/fix1516-read-first-runs.sql > <s>/w1.sql
--       node scripts/db-query.mjs --prod --timeout 15s --file <s>/w1.sql
--   E1  awk '/^-- E1 /,0' scripts/fix1516-read-first-runs.sql > <s>/e1.sql
--       node scripts/db-query.mjs --prod --timeout 15s --file <s>/e1.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

-- W1 the walkers' runs, clocks, arms and holds -----------------------------------
WITH w AS (SELECT '2026-12-20T20:00:00Z'::timestamptz AS lo, '2026-12-22T03:00:00Z'::timestamptz AS hi),
wk AS MATERIALIZED (
  SELECT j.job, j.pipeline, j.deadline_rule
    FROM public.job_registry j
   WHERE j.pipeline IS NOT NULL AND j.runner = 'github_actions'
     AND j.deadline_rule ~* '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'
),
l AS MATERIALIZED (
  SELECT x.id, x.ticked_at, x.decision, x.job, x.reason, x.armed_for, x.unit_ms, x.excluded
    FROM public.dispatch_log x, w
   WHERE x.ticked_at >= w.lo - interval '36 hours' AND x.ticked_at < w.hi
),
r AS MATERIALIZED (
  SELECT wk.job, d.id, d.pipeline, d.started_at, d.completed_at, d.status,
         d.rows_inserted, d.rows_updated, d.rows_failed,
         d.metadata->'written' AS written, d.metadata->'requests' AS requests,
         d.metadata->>'next_due_at' AS next_due_at,
         prev.id AS prev_id, prev.completed_at AS prev_end, prev.due_at AS prev_due,
         GREATEST(prev.completed_at, prev.due_at) AS clock_at,
         CASE WHEN prev.id IS NULL THEN NULL
              WHEN prev.due_at IS NOT NULL AND prev.due_at > prev.completed_at THEN 'next_due_at'
              ELSE 'run_end' END AS clock_term
    FROM wk
    JOIN public.data_sync_log d ON d.pipeline = wk.pipeline
    CROSS JOIN w
    LEFT JOIN LATERAL (
      SELECT p.id, p.completed_at,
             CASE WHEN p.metadata->>'next_due_at' ~ '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$'
                   AND pg_input_is_valid(p.metadata->>'next_due_at', 'timestamptz')
                  THEN LEAST((p.metadata->>'next_due_at')::timestamptz, p.completed_at + interval '14 days')
             END AS due_at
        FROM public.data_sync_log p
       WHERE p.pipeline = d.pipeline AND p.status IN ('complete', 'partial')
         AND p.completed_at IS NOT NULL AND p.completed_at <= d.started_at
       ORDER BY p.completed_at DESC LIMIT 1) prev ON true
   WHERE d.started_at >= w.lo AND d.started_at < w.hi
),
ex AS (
  SELECT wk.job, l.ticked_at, e,
         CASE WHEN e LIKE 'live%' THEN 'live'
              WHEN e ~ '^units: .*\(ramp\)' THEN 'units (ramp)'
              ELSE substring(e FROM '^[a-z_ -]+') END AS cls
    FROM wk, l, unnest(l.excluded) e
   WHERE e LIKE '%(' || wk.job || ')'
),
sk AS (
  SELECT l.*, CASE WHEN reason LIKE 'hold: landing until %(provisional:%' THEN 'hold: landing (provisional)'
                   WHEN reason LIKE 'hold: landing until %' THEN 'hold: landing'
                   WHEN reason LIKE 'hold: %' THEN substring(reason FROM '^hold: [a-z]+')
                   WHEN reason LIKE 'box: %' THEN substring(reason FROM '^box: [a-z_]+')
                   ELSE left(reason, 40) END AS cls
    FROM l WHERE decision = 'skipped'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'walkers', (SELECT jsonb_agg(jsonb_build_object(
      'job', wk.job, 'pipeline', wk.pipeline, 'deadline_rule', wk.deadline_rule,
      'n_runs', (SELECT count(*) FROM r WHERE r.job = wk.job),
      'runs', (SELECT jsonb_agg(jsonb_build_object(
           'id', left(r.id::text, 8), 'started_at', r.started_at, 'completed_at', r.completed_at,
           'seconds', round(EXTRACT(epoch FROM (r.completed_at - r.started_at))::numeric, 1),
           'status', r.status, 'rows_inserted', r.rows_inserted, 'rows_updated', r.rows_updated,
           'rows_failed', r.rows_failed, 'written', r.written, 'requests', r.requests,
           'next_due_at', r.next_due_at,
           'prev_id', left(r.prev_id::text, 8), 'prev_end', r.prev_end, 'prev_next_due_at', r.prev_due,
           'clock_at', r.clock_at, 'clock_term', r.clock_term,
           'h_past_clock', round((EXTRACT(epoch FROM (r.started_at - r.clock_at)) / 3600)::numeric, 2),
           'between_clock_and_start', CASE WHEN r.clock_at < r.started_at THEN jsonb_build_object(
               'by_decision', (SELECT jsonb_object_agg(q.decision, q.n) FROM (
                    SELECT l.decision, count(*) AS n FROM l
                     WHERE l.ticked_at >= r.clock_at AND l.ticked_at < r.started_at GROUP BY 1) q),
               'skipped_by_class', (SELECT jsonb_agg(jsonb_build_object('class', q.cls, 'n', q.n, 'first', q.f, 'last', q.la) ORDER BY q.f) FROM (
                    SELECT sk.cls, count(*) AS n, min(sk.ticked_at) AS f, max(sk.ticked_at) AS la FROM sk
                     WHERE sk.ticked_at >= r.clock_at AND sk.ticked_at < r.started_at GROUP BY 1) q),
               'excluded_by_class', (SELECT jsonb_agg(jsonb_build_object('class', q.cls, 'n', q.n, 'first', q.f, 'last', q.la) ORDER BY q.f) FROM (
                    SELECT ex.cls, count(*) AS n, min(ex.ticked_at) AS f, max(ex.ticked_at) AS la FROM ex
                     WHERE ex.job = r.job AND ex.ticked_at >= r.clock_at AND ex.ticked_at < r.started_at GROUP BY 1) q)) END)
         ORDER BY r.started_at) FROM r WHERE r.job = wk.job),
      'arms_and_reaps', (SELECT jsonb_agg(jsonb_build_object('id', l.id, 'ticked_at', l.ticked_at, 'decision', l.decision,
                                                          'reason', l.reason, 'armed_for', l.armed_for, 'unit_ms', l.unit_ms)
                                       ORDER BY l.ticked_at, l.id)
                           FROM l, w WHERE l.ticked_at >= w.lo AND l.job = wk.job AND l.decision IN ('armed', 'reaped')),
      'held_off_by_class', (SELECT jsonb_agg(jsonb_build_object('class', q.cls, 'n', q.n, 'first', q.f, 'last', q.la) ORDER BY q.f) FROM (
           SELECT ex.cls, count(*) AS n, min(ex.ticked_at) AS f, max(ex.ticked_at) AS la FROM ex, w
            WHERE ex.job = wk.job AND ex.ticked_at >= w.lo GROUP BY 1) q))
    ORDER BY wk.job) FROM wk)
)) AS w1_walkers;

-- E1 edgar_daily since the literal -----------------------------------------------
WITH w AS (SELECT '2026-12-19T00:00:00Z'::timestamptz AS lo),
e AS (
  SELECT l.* FROM public.data_sync_log l, w
   WHERE l.pipeline = 'edgar_daily' AND l.started_at >= w.lo
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'window', (SELECT jsonb_build_object('lo', lo) FROM w),
  'n_rows', (SELECT count(*) FROM e),
  'rows', (SELECT jsonb_agg(jsonb_build_object(
       'id', left(e.id::text, 8), 'started_at', e.started_at, 'completed_at', e.completed_at,
       'seconds', round(EXTRACT(epoch FROM (e.completed_at - e.started_at))::numeric, 1),
       'status', e.status, 'rows_inserted', e.rows_inserted, 'rows_updated', e.rows_updated,
       'no_filings', e.metadata->'no_filings', 'index_file', e.metadata->'index_file',
       'skip_reason', e.metadata->'skip_reason', 'rows_13dg', e.metadata->'rows_13dg',
       'error', left(e.error_message, 200),
       'other_keys', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(COALESCE(e.metadata, '{}'::jsonb)) k
                       WHERE k NOT IN ('no_filings', 'index_file', 'skip_reason', 'rows_13dg')))
     ORDER BY e.started_at) FROM e)
)) AS e1_edgar_daily;
