-- =============================================================================
-- FIX-1399 / FIX-1441 (cc-333) — READ the post-landing ec-crawl pass: every
-- unit of every cycle, and the box skips, stall holds and restart reaps
-- around it. Read-only; two statements.
--
-- Written for Monday 11-30's records (cc-333, part 1), which read the pass the
-- 11-29 landing's ramp opened while it is still mid-flight. Part 2 (Tuesday)
-- re-runs it for the pass's close: set the literals at the top of EACH
-- statement (`w.lo` in (a); `w.lo` / `w.hi` in (b)). Nothing else in the file
-- names a date.
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file scripts/fix1399-read-post-landing-pass.sql
-- `--timeout` is SET LOCAL per transaction; each statement here is bounded by
-- it. Rehearse with --local first: an empty result is a pass, an error is not.
--
--   (a) every unit of every `entity_connections_rebuild` row since w.lo: its
--       cycle, donations target, rows, seconds, rate, median rate, backoff,
--       the stats upserted, and any cancel or backoff trip
--   (b) every box skip, `hold: stall` row, `closed N running row(s)` reap, and
--       any ARMED row whose box shows a `throttle_until` later than its tick,
--       in [w.lo, w.hi)
-- =============================================================================

-- (a) --------------------------------------------------------------------------
WITH w AS (SELECT '2026-11-28T20:00:00Z'::timestamptz AS lo)
SELECT l.id, l.started_at, l.completed_at, l.status,
       l.metadata->>'cycle_started_at' AS cycle,
       l.metadata->>'donations_target_at' AS donations_target_at,
       u->>'unit' AS unit, (u->>'seconds')::numeric AS s, (u->>'rows')::bigint AS rows_n,
       u->>'rate' AS rate, u->>'median_rate' AS median_rate, u->>'backoff_set' AS backoff_set,
       l.metadata->'stats_upserted' AS stats_upserted,
       l.metadata->>'canceled' AS canceled, l.metadata->>'backoff_tripped' AS backoff_tripped
  FROM w, public.data_sync_log l
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(l.metadata->'units', '[]'::jsonb)) u
 WHERE l.pipeline = 'entity_connections_rebuild' AND l.started_at >= w.lo
 ORDER BY l.started_at, u->>'unit';

-- (b) --------------------------------------------------------------------------
WITH w AS (SELECT '2026-11-29T20:00:00Z'::timestamptz AS lo, '2026-12-01T01:00:00Z'::timestamptz AS hi)
SELECT x.id, x.ticked_at, x.decision, x.job, left(x.reason, 160) AS reason, x.live_units,
       x.box->'io'->>'io_time_pct' AS io_pct, x.box->'io'->>'all_mbps' AS all_mbps,
       x.box->'io'->>'busy_streak' AS streak, x.box->'io'->>'throttle_until' AS throttle_until,
       x.box->'memory'->>'age_seconds' AS mirror_age_s, x.box->'memory'->>'load1' AS load1
  FROM w, public.dispatch_log x
 WHERE x.ticked_at >= w.lo AND x.ticked_at < w.hi
   AND (x.reason LIKE 'box: %' OR x.reason LIKE 'hold: stall%' OR x.reason ~ 'closed [0-9]+ running row'
        OR (x.decision = 'armed' AND (x.box->'io'->>'throttle_until')::timestamptz > x.ticked_at))
 ORDER BY x.id;
