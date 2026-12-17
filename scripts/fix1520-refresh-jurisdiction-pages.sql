-- =============================================================================
-- fix1520-refresh-jurisdiction-pages (cc-429 W4) — WRITE: one call of
-- public.refresh_jurisdiction_page_cache() in one guarded transaction, then
-- VACUUM (ANALYZE) of the one store.
--
-- Writes: jurisdiction_page_cache only. The refresher upserts one row per
-- target jurisdiction (the WITH target in its prosrc; about 62 on prod at
-- 12-16) with get_jurisdiction_page_live(id) and now(). It never deletes.
-- Nothing else is written. No revert file: a store row is a copy of what the
-- live function returns. A guard that fails rolls the whole transaction back.
--
-- Pinned on the clone at 2026-12-17 (B3 reads prod's; a mismatch is a STOP):
--   refresh_jurisdiction_page_cache  md5(prosrc) ce6df46db45abda85f49867e6083eabc
--   get_jurisdiction_page_live       md5(prosrc) 7a465c73bcd359bb82b16b0a0b98324d
--
--   BEGIN; SET LOCAL lock_timeout = '5s';
--   a temp copy of the store (fix1520_before);
--   the refresher once (its return value into fix1520_run, between two
--   clock_timestamp() reads);
--   the guard (a DO block) RAISEs, rolling everything back, unless:
--     - every target row (the refresher's own predicate, re-read) carries this
--       transaction's now() as refreshed_at, and the refresher returned the
--       target's count;
--     - the store holds no fewer rows than the copy;
--     - New Mexico's and Puerto Rico's rows exist and their children hold no
--       U+00C3 (chr(195));
--     - no official listed on any page is missing from officials or inactive;
--   one read-back row; COMMIT; then VACUUM (ANALYZE) of the store (CLAUDE.md
--   §Data-state changes: no dispatched vacuum row names it) and one stats row.
--
-- Bound: the caller's --timeout 120s (statement_timeout, per statement).
-- Rehearse first: scripts/fix1520-rehearse-jurisdiction-pages.sql (W2).
-- Run ONCE on prod, on Craig's go, under the gate, from the PRIMARY's
-- packages/data, in the foreground, started at :17–:24 or :47–:54 (W6):
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 7 --reason "cc-429 FIX-1520 jurisdiction page cache refresh: one function call, about 62 upserts, no DDL" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 120s --file ../../scripts/fix1520-refresh-jurisdiction-pages.sql"
-- On the clone (Item 2):
--   node scripts/db-query.mjs --local --call --timeout 120s --file scripts/fix1520-refresh-jurisdiction-pages.sql
-- A call that fails its guard or its lock_timeout is not retried.
-- =============================================================================
\timing on
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TEMP TABLE fix1520_before ON COMMIT DROP AS
  SELECT jurisdiction_id, payload, refreshed_at FROM public.jurisdiction_page_cache;
CREATE TEMP TABLE fix1520_run (t0 timestamptz, returned int, t1 timestamptz) ON COMMIT DROP;

INSERT INTO fix1520_run (t0) VALUES (clock_timestamp());
UPDATE fix1520_run SET returned = public.refresh_jurisdiction_page_cache();
UPDATE fix1520_run SET t1 = clock_timestamp();

DO $$
DECLARE
  v_returned   int;
  v_before     int;
  v_after      int;
  v_target     int;
  v_unstamped  int;
  v_unstamped_ids text;
  v_nmpr       int;
  v_c3         int;
  v_c3_ids     text;
  v_missing    int;
  v_inactive   int;
  v_off_ids    text;
BEGIN
  SELECT returned INTO v_returned FROM fix1520_run;
  SELECT count(*) INTO v_before FROM fix1520_before;
  SELECT count(*) INTO v_after  FROM public.jurisdiction_page_cache;

  WITH target AS (
    SELECT jr.id
      FROM public.jurisdictions jr
     WHERE jr.is_active
       AND (
         jr.type IN ('country', 'state')
         OR EXISTS (SELECT 1 FROM public.officials o     WHERE o.jurisdiction_id = jr.id AND o.is_active)
         OR EXISTS (SELECT 1 FROM public.institutions i  WHERE i.jurisdiction_id = jr.id AND i.is_active)
         OR EXISTS (SELECT 1 FROM public.proposals p     WHERE p.jurisdiction_id = jr.id)
         OR EXISTS (SELECT 1 FROM public.jurisdictions c WHERE c.parent_id = jr.id AND c.is_active)
         OR EXISTS (
           SELECT 1 FROM public.meetings mt
           JOIN public.governing_bodies gb ON gb.id = mt.governing_body_id
           WHERE gb.jurisdiction_id = jr.id
         )
       )
  )
  SELECT count(*),
         count(*) FILTER (WHERE c.refreshed_at IS DISTINCT FROM now()),
         string_agg(t.id::text, ', ') FILTER (WHERE c.refreshed_at IS DISTINCT FROM now())
    INTO v_target, v_unstamped, v_unstamped_ids
    FROM target t
    LEFT JOIN public.jurisdiction_page_cache c ON c.jurisdiction_id = t.id;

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

  SELECT count(*),
         count(*) FILTER (WHERE position(chr(195) IN COALESCE((c.payload->'children')::text, '')) > 0),
         string_agg(j.id::text, ', ') FILTER (WHERE position(chr(195) IN COALESCE((c.payload->'children')::text, '')) > 0)
    INTO v_nmpr, v_c3, v_c3_ids
    FROM public.jurisdiction_page_cache c
    JOIN public.jurisdictions j ON j.id = c.jurisdiction_id
   WHERE j.name IN ('New Mexico', 'Puerto Rico');
  IF v_nmpr <> 2 THEN
    RAISE EXCEPTION 'FIX-1520: expected New Mexico''s and Puerto Rico''s store rows, found %; rolled back', v_nmpr;
  END IF;
  IF v_c3 <> 0 THEN
    RAISE EXCEPTION 'FIX-1520: children still hold U+00C3 on %; rolled back', v_c3_ids;
  END IF;

  WITH offs AS (
    SELECT (e->>'id')::uuid AS oid
      FROM public.jurisdiction_page_cache c
     CROSS JOIN LATERAL jsonb_array_elements(
             CASE WHEN jsonb_typeof(c.payload->'officials') = 'array'
                  THEN c.payload->'officials' ELSE '[]'::jsonb END) e
  )
  SELECT count(DISTINCT offs.oid) FILTER (WHERE o.id IS NULL),
         count(DISTINCT offs.oid) FILTER (WHERE o.id IS NOT NULL AND NOT o.is_active),
         string_agg(DISTINCT COALESCE(offs.oid::text, '<null id>'), ', ')
           FILTER (WHERE o.id IS NULL OR NOT o.is_active)
    INTO v_missing, v_inactive, v_off_ids
    FROM offs
    LEFT JOIN public.officials o ON o.id = offs.oid;
  IF v_missing <> 0 OR v_inactive <> 0 THEN
    RAISE EXCEPTION 'FIX-1520: listed officials missing % and inactive %: %; rolled back',
      v_missing, v_inactive, v_off_ids;
  END IF;

  RAISE NOTICE 'FIX-1520 guard held: returned % = target %; rows % -> %; New Mexico and Puerto Rico children clean; listed officials missing 0, inactive 0',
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
  'added',           count(*) FILTER (WHERE b.jurisdiction_id IS NULL),
  'payload_changed', count(*) FILTER (WHERE b.jurisdiction_id IS NOT NULL AND b.payload IS DISTINCT FROM c.payload),
  'payload_same',    count(*) FILTER (WHERE b.jurisdiction_id IS NOT NULL AND b.payload IS NOT DISTINCT FROM c.payload)
)) AS readback
  FROM public.jurisdiction_page_cache c
  LEFT JOIN fix1520_before b ON b.jurisdiction_id = c.jurisdiction_id
 CROSS JOIN fix1520_run r
 GROUP BY r.returned, r.t0, r.t1;

COMMIT;

SET lock_timeout = '5s';
VACUUM (ANALYZE) public.jurisdiction_page_cache;
SELECT clock_timestamp() AS vacuumed_by, s.n_live_tup, s.n_dead_tup, s.last_vacuum, s.last_analyze
  FROM pg_stat_user_tables s
 WHERE s.relid = 'public.jurisdiction_page_cache'::regclass;
