-- =============================================================================
-- fix1522-refresh-gb-pages (cc-433 G8) — WRITE: one call of
-- public.refresh_gb_page_cache() in one guarded transaction, then
-- VACUUM (ANALYZE) of the one store. Run only once FIX-1522's migration
-- (supabase/migrations/20261219001000_fix1522_recent_votes_congress_only.sql) is live.
-- The shape is cc-429's scripts/fix1520-refresh-agency-pages.sql.
--
-- Writes: gb_page_cache only. The refresher upserts one row per active
-- governing body (FROM public.governing_bodies g WHERE g.is_active; 419 on the
-- clone at 12-18) with get_gb_page_live(id) and now(). It never deletes.
-- Nothing else is written. No revert file: a store row is a copy of what the
-- live function returns (to put June's recent votes back is to revert the
-- held file and refresh again). A guard that fails rolls the whole
-- transaction back.
--
-- Pinned at 2026-12-18 (a mismatch is a STOP; the first DO block RAISEs before
-- the refresher runs):
--   get_institution_recent_votes  md5(prosrc) 5d0e6b5c85548aa79352d6fc9f04f69f  (FIX-1522)
--   get_gb_page_live              md5(prosrc) 11d841b15bf2e3fb48d830ef194ad361
--   refresh_gb_page_cache         md5(prosrc) c95760f4561db732a93a341e57fbbeb5
--
--   BEGIN; SET LOCAL lock_timeout = '5s';
--   the pins (a DO block): RAISE unless all three hold;
--   a temp copy of the store (fix1522_before);
--   the refresher once (its return value into fix1522_run, between two
--   clock_timestamp() reads);
--   the guard (a DO block) RAISEs, rolling everything back, unless:
--     - exactly the Congress bodies hold recent votes: every store row whose
--       recent_votes is not empty is an active legislature_upper /
--       legislature_lower body whose jurisdiction's type is 'country', and
--       every such body's row holds some;
--     - every entry of every such row carries a roll_call_id;
--     - every target row (every active body, re-read) carries this
--       transaction's now() as refreshed_at, and the refresher returned the
--       target's count;
--     - the store holds no fewer rows than the copy;
--   one read-back row; COMMIT; then VACUUM (ANALYZE) of the store (CLAUDE.md
--   §Data-state changes: no dispatched vacuum row names it) and one stats row.
--
-- Bound: the caller's --timeout 120s (statement_timeout, per statement).
-- Rehearse first: scripts/fix1522-rehearse-gb-pages.sql.
-- On prod (the push prompt), once, on Craig's go, under the gate, from the
-- PRIMARY's packages/data, in the foreground:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 7 --reason "FIX-1522 gb page cache refresh: one function call, about 419 upserts, no DDL" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 120s --file ../../scripts/fix1522-refresh-gb-pages.sql"
-- On the clone (cc-433 Item 5):
--   node scripts/db-query.mjs --local --call --timeout 120s --file scripts/fix1522-refresh-gb-pages.sql
-- A call that fails its pins, its guard or its lock_timeout is not retried.
-- =============================================================================
\timing on
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_hold int;
  v_md5  text;
BEGIN
  SELECT count(*),
         string_agg(p.proname || ' ' || md5(p.prosrc), ', ' ORDER BY p.proname)
    INTO v_hold, v_md5
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND ((p.proname = 'get_institution_recent_votes' AND md5(p.prosrc) = '5d0e6b5c85548aa79352d6fc9f04f69f')
       OR (p.proname = 'get_gb_page_live'             AND md5(p.prosrc) = '11d841b15bf2e3fb48d830ef194ad361')
       OR (p.proname = 'refresh_gb_page_cache'        AND md5(p.prosrc) = 'c95760f4561db732a93a341e57fbbeb5'));
  IF v_hold <> 3 THEN
    RAISE EXCEPTION 'FIX-1522: % of 3 pins hold (%); FIX-1522''s held file is not live or a body moved — nothing written', v_hold, COALESCE(v_md5, 'none');
  END IF;
  RAISE NOTICE 'FIX-1522 pins hold: %', v_md5;
END $$;

CREATE TEMP TABLE fix1522_before ON COMMIT DROP AS
  SELECT gb_id, payload, refreshed_at FROM public.gb_page_cache;
CREATE TEMP TABLE fix1522_run (t0 timestamptz, returned int, t1 timestamptz) ON COMMIT DROP;

INSERT INTO fix1522_run (t0) VALUES (clock_timestamp());
UPDATE fix1522_run SET returned = public.refresh_gb_page_cache();
UPDATE fix1522_run SET t1 = clock_timestamp();

DO $$
DECLARE
  v_returned   int;
  v_before     int;
  v_after      int;
  v_target     int;
  v_unstamped  int;
  v_unstamped_ids text;
  v_not_congress int;
  v_not_congress_names text;
  v_congress   int;
  v_congress_empty int;
  v_no_rcid    int;
BEGIN
  SELECT returned INTO v_returned FROM fix1522_run;
  SELECT count(*) INTO v_before FROM fix1522_before;
  SELECT count(*) INTO v_after  FROM public.gb_page_cache;

  -- exactly the Congress bodies hold recent votes
  SELECT count(*), string_agg(gb.name, ', ' ORDER BY gb.name)
    INTO v_not_congress, v_not_congress_names
    FROM public.gb_page_cache c
    JOIN public.governing_bodies gb ON gb.id = c.gb_id
    LEFT JOIN public.jurisdictions j ON j.id = gb.jurisdiction_id
   WHERE jsonb_typeof(c.payload -> 'recent_votes') = 'array'
     AND jsonb_array_length(c.payload -> 'recent_votes') > 0
     AND NOT (gb.is_active AND gb.type IN ('legislature_upper', 'legislature_lower') AND j.type = 'country');
  IF v_not_congress <> 0 THEN
    RAISE EXCEPTION 'FIX-1522: % store row(s) that are not Congress hold recent votes: %; rolled back', v_not_congress, v_not_congress_names;
  END IF;

  SELECT count(*),
         count(*) FILTER (WHERE jsonb_typeof(c.payload -> 'recent_votes') IS DISTINCT FROM 'array'
                             OR jsonb_array_length(c.payload -> 'recent_votes') = 0)
    INTO v_congress, v_congress_empty
    FROM public.governing_bodies gb
    JOIN public.jurisdictions j ON j.id = gb.jurisdiction_id
    LEFT JOIN public.gb_page_cache c ON c.gb_id = gb.id
   WHERE gb.is_active AND gb.type IN ('legislature_upper', 'legislature_lower') AND j.type = 'country';
  IF v_congress = 0 OR v_congress_empty <> 0 THEN
    RAISE EXCEPTION 'FIX-1522: % of % Congress chamber(s) hold no recent votes; rolled back', v_congress_empty, v_congress;
  END IF;

  -- every such row carries a roll_call_id on every entry
  SELECT count(*) INTO v_no_rcid
    FROM public.gb_page_cache c
   CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(c.payload -> 'recent_votes') = 'array' THEN c.payload -> 'recent_votes' ELSE '[]'::jsonb END) e
   WHERE COALESCE(e ->> 'roll_call_id', '') = '';
  IF v_no_rcid <> 0 THEN
    RAISE EXCEPTION 'FIX-1522: % recent_votes entr(ies) carry no roll_call_id; rolled back', v_no_rcid;
  END IF;

  -- every target row carries this transaction's stamp
  SELECT count(*),
         count(*) FILTER (WHERE c.refreshed_at IS DISTINCT FROM now()),
         string_agg(g.id::text, ', ') FILTER (WHERE c.refreshed_at IS DISTINCT FROM now())
    INTO v_target, v_unstamped, v_unstamped_ids
    FROM public.governing_bodies g
    LEFT JOIN public.gb_page_cache c ON c.gb_id = g.id
   WHERE g.is_active;
  IF v_unstamped <> 0 THEN
    RAISE EXCEPTION 'FIX-1522: % of % target row(s) do not carry this transaction''s refreshed_at (%): %; rolled back',
      v_unstamped, v_target, now(), v_unstamped_ids;
  END IF;
  IF v_returned IS DISTINCT FROM v_target THEN
    RAISE EXCEPTION 'FIX-1522: the refresher returned %, the target holds %; rolled back', v_returned, v_target;
  END IF;
  IF v_after < v_before THEN
    RAISE EXCEPTION 'FIX-1522: the store holds % row(s), fewer than the % before; rolled back', v_after, v_before;
  END IF;

  RAISE NOTICE 'FIX-1522 guard held: returned % = target %; rows % -> %; recent votes on the % Congress chamber(s) only, every entry a roll',
    v_returned, v_target, v_before, v_after, v_congress;
END $$;

SELECT jsonb_pretty(jsonb_build_object(
  'txn_now',         now(),
  'returned',        r.returned,
  'wall_s',          round(extract(epoch FROM r.t1 - r.t0)::numeric, 3),
  'rows_before',     (SELECT count(*) FROM fix1522_before),
  'rows',            count(*),
  'oldest',          min(c.refreshed_at),
  'newest',          max(c.refreshed_at),
  'stamped_now',     count(*) FILTER (WHERE c.refreshed_at = now()),
  'added',           count(*) FILTER (WHERE b.gb_id IS NULL),
  'payload_changed', count(*) FILTER (WHERE b.gb_id IS NOT NULL AND b.payload IS DISTINCT FROM c.payload),
  'payload_same',    count(*) FILTER (WHERE b.gb_id IS NOT NULL AND b.payload IS NOT DISTINCT FROM c.payload),
  'recent_votes_changed', count(*) FILTER (WHERE b.gb_id IS NOT NULL AND b.payload -> 'recent_votes' IS DISTINCT FROM c.payload -> 'recent_votes'),
  'with_recent_votes_before', count(*) FILTER (WHERE jsonb_typeof(b.payload -> 'recent_votes') = 'array' AND jsonb_array_length(b.payload -> 'recent_votes') > 0),
  'with_recent_votes', (SELECT jsonb_object_agg(x.name, x.n ORDER BY x.name)
                          FROM (SELECT gb.name, jsonb_array_length(cc.payload -> 'recent_votes') AS n
                                  FROM public.gb_page_cache cc JOIN public.governing_bodies gb ON gb.id = cc.gb_id
                                 WHERE jsonb_typeof(cc.payload -> 'recent_votes') = 'array'
                                   AND jsonb_array_length(cc.payload -> 'recent_votes') > 0) x),
  'pins_hold',       (SELECT count(*) = 3
                        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                       WHERE n.nspname = 'public'
                         AND ((p.proname = 'get_institution_recent_votes' AND md5(p.prosrc) = '5d0e6b5c85548aa79352d6fc9f04f69f')
                           OR (p.proname = 'get_gb_page_live'             AND md5(p.prosrc) = '11d841b15bf2e3fb48d830ef194ad361')
                           OR (p.proname = 'refresh_gb_page_cache'        AND md5(p.prosrc) = 'c95760f4561db732a93a341e57fbbeb5')))
)) AS readback
  FROM public.gb_page_cache c
  LEFT JOIN fix1522_before b ON b.gb_id = c.gb_id
 CROSS JOIN fix1522_run r
 GROUP BY r.returned, r.t0, r.t1;

COMMIT;

SET lock_timeout = '5s';
VACUUM (ANALYZE) public.gb_page_cache;
SELECT clock_timestamp() AS vacuumed_by, s.n_live_tup, s.n_dead_tup, s.last_vacuum, s.last_analyze
  FROM pg_stat_user_tables s
 WHERE s.relid = 'public.gb_page_cache'::regclass;
