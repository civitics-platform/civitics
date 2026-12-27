-- =============================================================================
-- fix1523-rehearse-sitemap-officials (cc-433 G8) — READ what
-- refresh_official_content_ids() would write once FIX-1523's held file is
-- live, and what its predicate costs, by evaluating the same predicate over
-- the same rows without writing anything.
-- Read-only (SET TRANSACTION READ ONLY below, so the clone is read-only too);
-- one SELECT; one jsonb_pretty row; no id is printed.
-- The shape is cc-429's scripts/fix1520-rehearse-agency-pages.sql.
--
-- Pinned at 2026-12-18 (the new body is the held file's; the other two are
-- cc-429 B3's / cc-386's, prod and the clone). The row prints them as read now
-- under src_md5 / pins_hold; pins_hold false means FIX-1523 is not live or a
-- body moved: do not trust the row.
--   refresh_official_content_ids  md5(prosrc) 63a10ad30c0777f1b86ae4d224653d92  (FIX-1523, supabase/migrations/20261219002000_fix1523_sitemap_officials_former_members.sql)
--   official_is_content_bearing   md5(prosrc) 854205af33a3a7fdffa202c9bb3ddba6  (FIX-1577, 20261227004000)
--   get_sitemap_official_ids      md5(prosrc) e82d829396e65e25afc3ed514010cf7e
--
-- want    the new body's own set, copied from its prosrc:
--         FROM public.officials o
--         WHERE (o.is_active OR o.tier = 'former')
--           AND public.official_is_content_bearing(o.id)
-- Prints:
--   set_before / set_after  the set's size now and after a refresh
--   by_tier                 per "<tier> / active|inactive": stays (in the set
--                           now and after), joins (after only), leaves (now
--                           only), before, after
--   former_bioguide         former, inactive members with a bioguide
--                           (source_ids ? 'congress_gov', cc-429 B3's key):
--                           all, in the set before, in the set after
--   sitemap_pages_before    get_sitemap_official_ids' length now (it lists a
--                           linked row's page row once, FIX-1488)
--   wall_s                  clock_timestamp() after the predicate minus the
--                           statement's start
--
-- Bound: --timeout 300s. Run:
--   node scripts/db-query.mjs --prod  --timeout 300s --file scripts/fix1523-rehearse-sitemap-officials.sql
--   node scripts/db-query.mjs --local --timeout 300s --file scripts/fix1523-rehearse-sitemap-officials.sql
-- =============================================================================
SET TRANSACTION READ ONLY;

WITH t0 AS MATERIALIZED (
  SELECT clock_timestamp() AS t
),
want AS MATERIALIZED (
  SELECT o.id
    FROM t0 CROSS JOIN public.officials o
   WHERE (o.is_active OR o.tier = 'former')
     AND public.official_is_content_bearing(o.id)
),
t1 AS MATERIALIZED (
  -- the count consumes want whole before the one row's clock_timestamp()
  SELECT s.n, clock_timestamp() AS t
    FROM (SELECT count(*) AS n FROM want) s
),
cur AS MATERIALIZED (
  SELECT c.official_id AS id FROM public.official_content_ids c
),
cmp AS MATERIALIZED (
  SELECT COALESCE(w.id, c.id) AS id,
         c.id IS NOT NULL AS was_in,
         w.id IS NOT NULL AS will_be_in
    FROM want w
    FULL JOIN cur c ON c.id = w.id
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
  'read_at', now(),
  'src_md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname = 'public'
                 AND p.proname IN ('refresh_official_content_ids', 'official_is_content_bearing', 'get_sitemap_official_ids')),
  'pins_hold', (SELECT count(*) = 3
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                 WHERE n.nspname = 'public'
                   AND ((p.proname = 'refresh_official_content_ids' AND md5(p.prosrc) = '63a10ad30c0777f1b86ae4d224653d92')
                     OR (p.proname = 'official_is_content_bearing'  AND md5(p.prosrc) = '854205af33a3a7fdffa202c9bb3ddba6')
                     OR (p.proname = 'get_sitemap_official_ids'     AND md5(p.prosrc) = 'e82d829396e65e25afc3ed514010cf7e'))),
  'set_before',  (SELECT count(*) FROM cur),
  'set_after',   (SELECT n FROM t1),
  'stays',       (SELECT count(*) FROM cmp WHERE was_in AND will_be_in),
  'joins',       (SELECT count(*) FROM cmp WHERE NOT was_in AND will_be_in),
  'leaves',      (SELECT count(*) FROM cmp WHERE was_in AND NOT will_be_in),
  'by_tier',     (SELECT jsonb_object_agg(bucket, jsonb_build_object(
                           'stays',  stays, 'joins', joins, 'leaves', leaves,
                           'before', stays + leaves, 'after', stays + joins) ORDER BY bucket)
                    FROM (SELECT bucket,
                                 count(*) FILTER (WHERE was_in AND will_be_in)     AS stays,
                                 count(*) FILTER (WHERE NOT was_in AND will_be_in) AS joins,
                                 count(*) FILTER (WHERE was_in AND NOT will_be_in) AS leaves
                            FROM tiered GROUP BY bucket) s),
  'former_bioguide', jsonb_build_object(
                       'all',        (SELECT count(*) FROM public.officials o
                                       WHERE o.tier = 'former' AND NOT o.is_active AND o.source_ids ? 'congress_gov'),
                       'set_before', (SELECT count(*) FROM tiered WHERE former_bioguide AND was_in),
                       'set_after',  (SELECT count(*) FROM tiered WHERE former_bioguide AND will_be_in)),
  'sitemap_pages_before', (SELECT jsonb_array_length(public.get_sitemap_official_ids(1000000))),
  'wall_s', (SELECT round(extract(epoch FROM t1.t - t0.t)::numeric, 3) FROM t0, t1)
)) AS rehearsal_sitemap_officials;
