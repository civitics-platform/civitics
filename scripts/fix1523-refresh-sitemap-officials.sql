-- =============================================================================
-- fix1523-refresh-sitemap-officials (cc-433 G8) — WRITE: one call of
-- public.refresh_official_content_ids() in one guarded transaction, then
-- VACUUM (ANALYZE) of the one store. Run only once FIX-1523's migration
-- (supabase/migrations/20261219002000_fix1523_sitemap_officials_former_members.sql) is live.
-- The shape is cc-429's scripts/fix1520-refresh-agency-pages.sql.
--
-- Writes: official_content_ids only. The new body deletes the ids that left,
-- inserts the ids that joined and stamps the rest, in one statement — no
-- TRUNCATE, so get_sitemap_official_ids never waits on it and reads the old
-- set whole until the COMMIT. Nothing else is written. No revert file: the set
-- is a copy of a predicate over officials (to put the old set back is to
-- revert the held file and refresh again). A guard that fails rolls the whole
-- transaction back.
--
-- Pinned at 2026-12-18 (a mismatch is a STOP; the first DO block RAISEs before
-- the refresher runs):
--   refresh_official_content_ids  md5(prosrc) 63a10ad30c0777f1b86ae4d224653d92  (FIX-1523)
--   official_is_content_bearing   md5(prosrc) 854205af33a3a7fdffa202c9bb3ddba6  (FIX-1577, 20261227004000)
--   get_sitemap_official_ids      md5(prosrc) e82d829396e65e25afc3ed514010cf7e
--
--   BEGIN; SET LOCAL lock_timeout = '5s';
--   the pins (a DO block): RAISE unless all three hold;
--   a temp copy of the set (fix1523_before);
--   the refresher once (its return value into fix1523_run, between two
--   clock_timestamp() reads);
--   the guard (a DO block) RAISEs, rolling everything back, unless:
--     - no inactive `elected` or `candidate` id is in the set;
--     - every content-bearing `former` id is in the set;
--     - the set is not empty, and the refresher returned its size;
--     - every id carries this transaction's now() as refreshed_at;
--   one read-back row (by tier: stays, joins, leaves; the size before and
--   after; former members with a bioguide before and after); COMMIT; then
--   VACUUM (ANALYZE) of the store (CLAUDE.md §Data-state changes) and one
--   stats row.
--
-- Bound: the caller's --timeout 120s (statement_timeout, per statement).
-- Rehearse first: scripts/fix1523-rehearse-sitemap-officials.sql.
-- On prod (the push prompt), once, on Craig's go, under the gate, from the
-- PRIMARY's packages/data, in the foreground:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 7 --reason "FIX-1523 sitemap officials set refresh: one function call, a delete / insert / stamp of one id table, no DDL" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 120s --file ../../scripts/fix1523-refresh-sitemap-officials.sql"
-- On the clone (cc-433 Item 5):
--   node scripts/db-query.mjs --local --call --timeout 120s --file scripts/fix1523-refresh-sitemap-officials.sql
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
     AND ((p.proname = 'refresh_official_content_ids' AND md5(p.prosrc) = '63a10ad30c0777f1b86ae4d224653d92')
       OR (p.proname = 'official_is_content_bearing'  AND md5(p.prosrc) = '854205af33a3a7fdffa202c9bb3ddba6')
       OR (p.proname = 'get_sitemap_official_ids'     AND md5(p.prosrc) = 'e82d829396e65e25afc3ed514010cf7e'));
  IF v_hold <> 3 THEN
    RAISE EXCEPTION 'FIX-1523: % of 3 pins hold (%); FIX-1523''s held file is not live or a body moved — nothing written', v_hold, COALESCE(v_md5, 'none');
  END IF;
  RAISE NOTICE 'FIX-1523 pins hold: %', v_md5;
END $$;

CREATE TEMP TABLE fix1523_before ON COMMIT DROP AS
  SELECT official_id, refreshed_at FROM public.official_content_ids;
CREATE TEMP TABLE fix1523_run (t0 timestamptz, returned int, t1 timestamptz) ON COMMIT DROP;

INSERT INTO fix1523_run (t0) VALUES (clock_timestamp());
UPDATE fix1523_run SET returned = public.refresh_official_content_ids();
UPDATE fix1523_run SET t1 = clock_timestamp();

DO $$
DECLARE
  v_returned  int;
  v_before    int;
  v_after     int;
  v_inactive  int;
  v_missing   int;
  v_unstamped int;
BEGIN
  SELECT returned INTO v_returned FROM fix1523_run;
  SELECT count(*) INTO v_before FROM fix1523_before;
  SELECT count(*) INTO v_after  FROM public.official_content_ids;

  SELECT count(*) INTO v_inactive
    FROM public.official_content_ids c
    JOIN public.officials o ON o.id = c.official_id
   WHERE NOT o.is_active AND o.tier IN ('elected', 'candidate');
  IF v_inactive <> 0 THEN
    RAISE EXCEPTION 'FIX-1523: % inactive elected or candidate id(s) are in the set; rolled back', v_inactive;
  END IF;

  SELECT count(*) INTO v_missing
    FROM public.officials o
   WHERE o.tier = 'former'
     AND public.official_is_content_bearing(o.id)
     AND NOT EXISTS (SELECT 1 FROM public.official_content_ids c WHERE c.official_id = o.id);
  IF v_missing <> 0 THEN
    RAISE EXCEPTION 'FIX-1523: % content-bearing former id(s) are not in the set; rolled back', v_missing;
  END IF;

  IF v_after = 0 THEN
    RAISE EXCEPTION 'FIX-1523: the set is empty; rolled back';
  END IF;
  IF v_returned IS DISTINCT FROM v_after THEN
    RAISE EXCEPTION 'FIX-1523: the refresher returned %, the set holds %; rolled back', v_returned, v_after;
  END IF;

  SELECT count(*) INTO v_unstamped FROM public.official_content_ids WHERE refreshed_at IS DISTINCT FROM now();
  IF v_unstamped <> 0 THEN
    RAISE EXCEPTION 'FIX-1523: % id(s) do not carry this transaction''s refreshed_at (%); rolled back', v_unstamped, now();
  END IF;

  RAISE NOTICE 'FIX-1523 guard held: the set % -> % (returned %); no inactive elected or candidate id; every content-bearing former id in',
    v_before, v_after, v_returned;
END $$;

WITH cmp AS MATERIALIZED (
  SELECT COALESCE(c.official_id, b.official_id) AS id,
         b.official_id IS NOT NULL AS was_in,
         c.official_id IS NOT NULL AS is_in
    FROM public.official_content_ids c
    FULL JOIN fix1523_before b ON b.official_id = c.official_id
),
tiered AS MATERIALIZED (
  SELECT cmp.*,
         COALESCE(o.tier, '(no officials row)') || ' / ' ||
           CASE WHEN o.id IS NULL THEN '-' WHEN o.is_active THEN 'active' ELSE 'inactive' END AS bucket,
         (o.tier = 'former' AND NOT o.is_active AND o.source_ids ? 'congress_gov') AS former_bioguide
    FROM cmp
    LEFT JOIN public.officials o ON o.id = cmp.id
)
SELECT jsonb_pretty(jsonb_build_object(
  'txn_now',     now(),
  'returned',    (SELECT returned FROM fix1523_run),
  'wall_s',      (SELECT round(extract(epoch FROM t1 - t0)::numeric, 3) FROM fix1523_run),
  'set_before',  (SELECT count(*) FROM fix1523_before),
  'set_after',   (SELECT count(*) FROM public.official_content_ids),
  'stays',       (SELECT count(*) FROM cmp WHERE was_in AND is_in),
  'joins',       (SELECT count(*) FROM cmp WHERE NOT was_in AND is_in),
  'leaves',      (SELECT count(*) FROM cmp WHERE was_in AND NOT is_in),
  'by_tier',     (SELECT jsonb_object_agg(bucket, jsonb_build_object(
                           'stays',  stays, 'joins', joins, 'leaves', leaves,
                           'before', stays + leaves, 'after', stays + joins) ORDER BY bucket)
                    FROM (SELECT bucket,
                                 count(*) FILTER (WHERE was_in AND is_in)     AS stays,
                                 count(*) FILTER (WHERE NOT was_in AND is_in) AS joins,
                                 count(*) FILTER (WHERE was_in AND NOT is_in) AS leaves
                            FROM tiered GROUP BY bucket) s),
  'former_bioguide', jsonb_build_object(
                       'all',        (SELECT count(*) FROM public.officials o
                                       WHERE o.tier = 'former' AND NOT o.is_active AND o.source_ids ? 'congress_gov'),
                       'set_before', (SELECT count(*) FROM tiered WHERE former_bioguide AND was_in),
                       'set_after',  (SELECT count(*) FROM tiered WHERE former_bioguide AND is_in)),
  'stamped_now', (SELECT count(*) FROM public.official_content_ids WHERE refreshed_at = now()),
  'sitemap_pages', (SELECT jsonb_array_length(public.get_sitemap_official_ids(1000000))),
  'pins_hold',   (SELECT count(*) = 3
                    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname = 'public'
                     AND ((p.proname = 'refresh_official_content_ids' AND md5(p.prosrc) = '63a10ad30c0777f1b86ae4d224653d92')
                       OR (p.proname = 'official_is_content_bearing'  AND md5(p.prosrc) = '854205af33a3a7fdffa202c9bb3ddba6')
                       OR (p.proname = 'get_sitemap_official_ids'     AND md5(p.prosrc) = 'e82d829396e65e25afc3ed514010cf7e')))
)) AS readback;

COMMIT;

SET lock_timeout = '5s';
VACUUM (ANALYZE) public.official_content_ids;
SELECT clock_timestamp() AS vacuumed_by, s.n_live_tup, s.n_dead_tup, s.last_vacuum, s.last_analyze
  FROM pg_stat_user_tables s
 WHERE s.relid = 'public.official_content_ids'::regclass;
