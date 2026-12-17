-- =============================================================================
-- fix1520-refresh-agency-pages (cc-429 W4) — WRITE: one call of
-- public.refresh_agency_page_cache() in one guarded transaction, then
-- VACUUM (ANALYZE) of the one store.
--
-- Writes: agency_page_cache only. The refresher upserts one row per active
-- agency (FROM public.agencies ag WHERE ag.is_active; about 140 on prod at
-- 12-16: 121 cached and 19 not) with get_agency_page_live(id) and now(). It
-- never deletes. Nothing else is written. No revert file: a store row is a
-- copy of what the live function returns. A guard that fails rolls the whole
-- transaction back.
--
-- Pinned on the clone at 2026-12-17 (B3 reads prod's; a mismatch is a STOP):
--   refresh_agency_page_cache  md5(prosrc) 94c1ba37382339fc0a325a1b4e2a9521
--   get_agency_page_live       md5(prosrc) 443e7bb1af0116f0ea39e753fbb631c3
--
--   BEGIN; SET LOCAL lock_timeout = '5s';
--   a temp copy of the store (fix1520_before);
--   the refresher once (its return value into fix1520_run, between two
--   clock_timestamp() reads);
--   the guard (a DO block) RAISEs, rolling everything back, unless:
--     - every target row (every active agency, re-read) carries this
--       transaction's now() as refreshed_at, and the refresher returned the
--       target's count;
--     - the store holds no fewer rows than the copy;
--   one read-back row; COMMIT; then VACUUM (ANALYZE) of the store (CLAUDE.md
--   §Data-state changes: no dispatched vacuum row names it) and one stats row.
--
-- Bound: the caller's --timeout 120s (statement_timeout, per statement).
-- Rehearse first: scripts/fix1520-rehearse-agency-pages.sql (W2).
-- Run ONCE on prod, on Craig's go, under the gate, from the PRIMARY's
-- packages/data, in the foreground, started at :17–:24 or :47–:54 (W6):
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 7 --reason "cc-429 FIX-1520 agency page cache refresh: one function call, about 140 upserts, no DDL" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 120s --file ../../scripts/fix1520-refresh-agency-pages.sql"
-- On the clone (Item 2):
--   node scripts/db-query.mjs --local --call --timeout 120s --file scripts/fix1520-refresh-agency-pages.sql
-- A call that fails its guard or its lock_timeout is not retried.
-- =============================================================================
\timing on
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE fix1520_before ON COMMIT DROP AS
  SELECT agency_id, payload, refreshed_at FROM public.agency_page_cache;
CREATE TEMP TABLE fix1520_run (t0 timestamptz, returned int, t1 timestamptz) ON COMMIT DROP;

INSERT INTO fix1520_run (t0) VALUES (clock_timestamp());
UPDATE fix1520_run SET returned = public.refresh_agency_page_cache();
UPDATE fix1520_run SET t1 = clock_timestamp();

DO $$
DECLARE
  v_returned   int;
  v_before     int;
  v_after      int;
  v_target     int;
  v_unstamped  int;
  v_unstamped_ids text;
BEGIN
  SELECT returned INTO v_returned FROM fix1520_run;
  SELECT count(*) INTO v_before FROM fix1520_before;
  SELECT count(*) INTO v_after  FROM public.agency_page_cache;

  SELECT count(*),
         count(*) FILTER (WHERE c.refreshed_at IS DISTINCT FROM now()),
         string_agg(ag.id::text, ', ') FILTER (WHERE c.refreshed_at IS DISTINCT FROM now())
    INTO v_target, v_unstamped, v_unstamped_ids
    FROM public.agencies ag
    LEFT JOIN public.agency_page_cache c ON c.agency_id = ag.id
   WHERE ag.is_active;

  IF v_unstamped <> 0 THEN
    RAISE EXCEPTION 'FIX-1520: % of % target row(s) do not carry this transaction''s refreshed_at (%): %; rolled back',
      v_unstamped, v_target, now(), v_unstamped_ids;
  END IF;
  IF v_returned IS DISTINCT FROM v_target THEN
    RAISE EXCEPTION 'FIX-1520: the refresher returned %, the target holds %; rolled back', v_returned, v_target;
  END IF;
  IF v_after < v_before THEN
    RAISE EXCEPTION 'FIX-1520: the store holds % row(s), fewer than the % before; rolled back', v_after, v_before;
  END IF;

  RAISE NOTICE 'FIX-1520 guard held: returned % = target %; rows % -> %',
    v_returned, v_target, v_before, v_after;
END $$;

SELECT jsonb_pretty(jsonb_build_object(
  'txn_now',         now(),
  'returned',        r.returned,
  'wall_s',          round(extract(epoch FROM r.t1 - r.t0)::numeric, 3),
  'rows_before',     (SELECT count(*) FROM fix1520_before),
  'rows',            count(*),
  'oldest',          min(c.refreshed_at),
  'newest',          max(c.refreshed_at),
  'stamped_now',     count(*) FILTER (WHERE c.refreshed_at = now()),
  'added',           count(*) FILTER (WHERE b.agency_id IS NULL),
  'payload_changed', count(*) FILTER (WHERE b.agency_id IS NOT NULL AND b.payload IS DISTINCT FROM c.payload),
  'payload_same',    count(*) FILTER (WHERE b.agency_id IS NOT NULL AND b.payload IS NOT DISTINCT FROM c.payload)
)) AS readback
  FROM public.agency_page_cache c
  LEFT JOIN fix1520_before b ON b.agency_id = c.agency_id
 CROSS JOIN fix1520_run r
 GROUP BY r.returned, r.t0, r.t1;

COMMIT;

SET lock_timeout = '5s';
VACUUM (ANALYZE) public.agency_page_cache;
SELECT clock_timestamp() AS vacuumed_by, s.n_live_tup, s.n_dead_tup, s.last_vacuum, s.last_analyze
  FROM pg_stat_user_tables s
 WHERE s.relid = 'public.agency_page_cache'::regclass;
