-- =============================================================================
-- FIX-1293 (cc-356) — READ get_ec_crawl_health() statement by statement.
-- Read-only; ten statements, each a stand-alone EXPLAIN (ANALYZE, BUFFERS) of
-- one statement of the live body, as cc-267's read 14 ran the two
-- cron.job_run_details statements it replaced.
--
-- Lifted from the newest file that defines the function,
-- supabase/migrations/20261111005000_fix1293_get_ec_crawl_health_firings_bounded.sql
-- (body md5 0365316a209dd5b5db80f81e9364b2b0 — the clone and prod both read it
-- on 2026-12-03). The body takes no parameters. Its INTO targets are dropped;
-- S8's v_cfg is the S1 read, inlined as a scalar subquery. now() is the
-- transaction's, as it is inside the function.
--
-- No statement here touches entity_connections, financial_relationships or
-- votes: the body reads pipeline_state (S1–S4, S8), dispatch_log (S5, S6) and
-- data_sync_log (S6, S7, S9, S10).
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod), one
-- statement at a time so each gets its own bound:
--   node scripts/db-query.mjs --prod --timeout 30s "<one EXPLAIN below>"
-- Rehearse with --local first.
-- =============================================================================

-- S1 — v_cfg: pipeline_state 'ec_crawl' -----------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT value FROM public.pipeline_state WHERE key = 'ec_crawl';

-- S2 — v_cursor: pipeline_state 'entity_connections_rebuild_cursor' --------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT value FROM public.pipeline_state
 WHERE key = 'entity_connections_rebuild_cursor';

-- S3 — v_wm: the donations watermark ----------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT (value->>'last_indexed_at')::timestamptz
  FROM public.pipeline_state WHERE key = 'entity_connections_donations';

-- S4 — v_cycle: the donations cycle ------------------------------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT value->'cycle'
  FROM public.pipeline_state WHERE key = 'entity_connections_donations';

-- S5 — firings_7d total / failed: ec-crawl arms + each arm's first reap ------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*),
       count(*) FILTER (WHERE r.decision = 'missed'
                           OR (r.decision = 'reaped' AND r.reason NOT LIKE 'succeeded%'))
  FROM public.dispatch_log a
  LEFT JOIN LATERAL (SELECT x.decision, x.reason FROM public.dispatch_log x
                      WHERE x.armed_jobid = a.armed_jobid
                        AND x.decision IN ('reaped', 'missed')
                      ORDER BY x.id LIMIT 1) r ON true
 WHERE a.job = 'ec-crawl'
   AND a.decision = 'armed'
   AND a.armed_jobid IS NOT NULL
   AND a.ticked_at >= now() - interval '7 days';

-- S6 — firings_7d units_run: arms with a units-bearing rebuild row ----------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)
  FROM public.dispatch_log a
 WHERE a.job = 'ec-crawl'
   AND a.decision = 'armed'
   AND a.armed_jobid IS NOT NULL
   AND a.ticked_at >= now() - interval '7 days'
   AND EXISTS (
     SELECT 1 FROM public.data_sync_log l
      WHERE l.pipeline = 'entity_connections_rebuild'
        AND l.started_at >  a.armed_for - interval '5 seconds'
        AND l.started_at <  a.armed_for + interval '60 seconds'
        AND COALESCE(jsonb_array_length(l.metadata->'units'), 0) > 0);

-- S7 — units_all_7d: every units-bearing rebuild row, 7 d -------------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)
  FROM public.data_sync_log
 WHERE pipeline = 'entity_connections_rebuild'
   AND started_at >= now() - interval '7 days'
   AND COALESCE(jsonb_array_length(metadata->'units'), 0) > 0;

-- S8 — backoff_7d: recent_units not 'ok', 7 d (v_cfg inlined) ----------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)
  FROM jsonb_array_elements(COALESCE((SELECT value FROM public.pipeline_state WHERE key = 'ec_crawl')->'recent_units', '[]'::jsonb)) e
 WHERE (e.value->>'at')::timestamptz >= now() - interval '7 days'
   AND (e.value->>'outcome') IS DISTINCT FROM 'ok';

-- S9 — cycles_last5: 30 d of units-bearing rows, grouped by close -----------------
EXPLAIN (ANALYZE, BUFFERS)
WITH rows AS (
  SELECT started_at, status,
         count(*) FILTER (WHERE status = 'complete')
           OVER (ORDER BY started_at DESC
                 ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS grp
    FROM public.data_sync_log
   WHERE pipeline = 'entity_connections_rebuild'
     AND COALESCE(jsonb_array_length(metadata->'units'), 0) > 0
     AND started_at >= now() - interval '30 days'
), cycles AS (
  SELECT grp,
         count(*)          AS units,
         min(started_at)   AS first_unit,
         max(started_at)   AS last_unit,
         bool_or(status = 'complete') AS closed
    FROM rows GROUP BY grp
)
SELECT jsonb_agg(jsonb_build_object(
         'units',            units,
         'first_unit_at',    first_unit,
         'closed_at',        CASE WHEN closed THEN last_unit END,
         'closed',           closed,
         'span_minutes',     round(EXTRACT(epoch FROM (last_unit - first_unit))::numeric / 60.0, 1)
       ) ORDER BY first_unit DESC)
  FROM (SELECT * FROM cycles WHERE closed ORDER BY first_unit DESC LIMIT 5) c;

-- S10 — last_cycle_closed_at: the newest complete rebuild row ----------------------
EXPLAIN (ANALYZE, BUFFERS)
SELECT max(started_at)
  FROM public.data_sync_log
 WHERE pipeline = 'entity_connections_rebuild' AND status = 'complete';
