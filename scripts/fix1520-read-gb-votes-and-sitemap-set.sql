-- =============================================================================
-- fix1520-read-gb-votes-and-sitemap-set (cc-429 B3) — READ why the
-- governing-body store and the sitemap's officials set are NOT refreshed by
-- cc-429, and the /jurisdictions list statement's two plans. Read-only (one
-- transaction under db-query's wrapper; SET TRANSACTION READ ONLY below makes
-- the clone read-only too). Nothing is refreshed and no payload text is
-- printed. Bound: --timeout 20s.
--
-- Statement 1 — one jsonb_pretty row:
--   src_md5      md5(prosrc) of the four refreshers, the three live page
--                functions, get_institution_recent_votes and
--                official_is_content_bearing (set beside A1's and the clone's)
--   gb_recent_votes  gb_page_cache rows by the body's type and its
--                jurisdiction's type: cached, and with a non-empty
--                payload->'recent_votes' (get_gb_page_live takes it from
--                get_institution_recent_votes(p_id, 10), which picks 'Senate'
--                or 'House' from the body's type alone)
--   state_upper_first_vote  the first state upper chamber (by name) holding
--                recent votes: its name, refreshed_at, and its first listed
--                vote's bill_number and voted_at only
-- Statement 2 — one jsonb_pretty row:
--   content_ids_by_tier_active  official_content_ids joined to officials, by
--                tier / is_active (a join; official_is_content_bearing is not
--                evaluated)
--   former_inactive_bioguide  officials with tier 'former', not active, and a
--                bioguide (source_ids ? 'congress_gov', the key cc-428's
--                fix1464-read-day-after.sql reads), and how many are in the set
-- Statement 3 — as role anon (SET LOCAL ROLE anon): EXPLAIN (ANALYZE, BUFFERS)
--   of the /jurisdictions list for q=Mayag (apps/civitics/app/jurisdictions/
--   page.tsx), the shape PostgREST sends for .select(..., { count: "exact" })
--   with .eq("is_active", true), the name / short_name ILIKE pair,
--   .order(population desc nullsLast).order(name).range(0, 49): the page CTE,
--   the exact count over the same WHERE, and the json body. Twice: with no
--   type filter (the All pill), and with the Civic set's five types. The
--   page's bound is 3 s (withDbTimeout 3000).
--
-- Run:
--   node scripts/db-query.mjs --prod  --timeout 20s --file scripts/fix1520-read-gb-votes-and-sitemap-set.sql
--   node scripts/db-query.mjs --local --timeout 20s --file scripts/fix1520-read-gb-votes-and-sitemap-set.sql
-- =============================================================================
SET TRANSACTION READ ONLY;

-- Statement 1 -----------------------------------------------------------------
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'src_md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
               WHERE n.nspname = 'public'
                 AND p.proname IN ('refresh_jurisdiction_page_cache', 'refresh_agency_page_cache',
                                   'refresh_gb_page_cache', 'refresh_official_content_ids',
                                   'get_jurisdiction_page_live', 'get_agency_page_live',
                                   'get_gb_page_live', 'get_institution_recent_votes',
                                   'official_is_content_bearing')),
  'gb_recent_votes', (SELECT jsonb_agg(jsonb_build_object(
                         'body_type', x.body_type, 'jurisdiction_type', x.jtype,
                         'cached', x.n, 'with_recent_votes', x.nv)
                         ORDER BY x.body_type, x.jtype)
                        FROM (SELECT g.type::text AS body_type, j.type::text AS jtype,
                                     count(*) AS n,
                                     count(*) FILTER (WHERE jsonb_typeof(c.payload->'recent_votes') = 'array'
                                                        AND jsonb_array_length(c.payload->'recent_votes') > 0) AS nv
                                FROM public.gb_page_cache c
                                JOIN public.governing_bodies g ON g.id = c.gb_id
                                LEFT JOIN public.jurisdictions j ON j.id = g.jurisdiction_id
                               GROUP BY 1, 2) x),
  'with_recent_votes_by_body_type', (SELECT jsonb_object_agg(y.body_type, y.nv)
                        FROM (SELECT g.type::text AS body_type, count(*) AS nv
                                FROM public.gb_page_cache c
                                JOIN public.governing_bodies g ON g.id = c.gb_id
                               WHERE jsonb_typeof(c.payload->'recent_votes') = 'array'
                                 AND jsonb_array_length(c.payload->'recent_votes') > 0
                               GROUP BY 1) y),
  'state_upper_first_vote', (SELECT jsonb_build_object(
                         'body', g.name, 'gb_id', g.id, 'refreshed_at', c.refreshed_at,
                         'bill_number', c.payload->'recent_votes'->0->>'bill_number',
                         'voted_at',    c.payload->'recent_votes'->0->>'voted_at')
                        FROM public.gb_page_cache c
                        JOIN public.governing_bodies g ON g.id = c.gb_id
                        JOIN public.jurisdictions j ON j.id = g.jurisdiction_id
                       WHERE g.type = 'legislature_upper' AND j.type = 'state'
                         AND jsonb_typeof(c.payload->'recent_votes') = 'array'
                         AND jsonb_array_length(c.payload->'recent_votes') > 0
                       ORDER BY g.name
                       LIMIT 1)
)) AS gb_votes;

-- Statement 2 -----------------------------------------------------------------
WITH bg AS (
  SELECT o.id
    FROM public.officials o
   WHERE o.tier = 'former' AND NOT o.is_active AND o.source_ids ? 'congress_gov'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'content_ids', (SELECT count(*) FROM public.official_content_ids),
  'content_ids_refreshed_at', (SELECT max(refreshed_at) FROM public.official_content_ids),
  'content_ids_by_tier_active', (SELECT jsonb_object_agg(k, n)
                                   FROM (SELECT coalesce(o.tier, '<null>') || ' / ' || o.is_active::text AS k,
                                                count(*) AS n
                                           FROM public.official_content_ids c
                                           JOIN public.officials o ON o.id = c.official_id
                                          GROUP BY 1) x),
  'former_inactive_bioguide', (SELECT count(*) FROM bg),
  'former_inactive_bioguide_in_set', (SELECT count(*) FROM bg
                                        JOIN public.official_content_ids c ON c.official_id = bg.id)
)) AS sitemap_set;

-- Statement 3 -----------------------------------------------------------------
SET LOCAL ROLE anon;

-- 3a — the All pill: no type filter.
EXPLAIN (ANALYZE, BUFFERS)
WITH pgrst_source AS (
  SELECT j.id, j.name, j.short_name, j.type, j.population, j.parent_id, j.is_synthetic
    FROM public.jurisdictions j
   WHERE j.is_active = true
     AND (j.name ILIKE '%Mayag%' OR j.short_name ILIKE '%Mayag%')
   ORDER BY j.population DESC NULLS LAST, j.name ASC
   LIMIT 50 OFFSET 0
),
pgrst_source_count AS (
  SELECT 1
    FROM public.jurisdictions j
   WHERE j.is_active = true
     AND (j.name ILIKE '%Mayag%' OR j.short_name ILIKE '%Mayag%')
)
SELECT (SELECT pg_catalog.count(*) FROM pgrst_source_count) AS total_result_set,
       pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body
  FROM (SELECT * FROM pgrst_source) _postgrest_t;

-- 3b — the Civic set: the five types.
EXPLAIN (ANALYZE, BUFFERS)
WITH pgrst_source AS (
  SELECT j.id, j.name, j.short_name, j.type, j.population, j.parent_id, j.is_synthetic
    FROM public.jurisdictions j
   WHERE j.is_active = true
     AND j.type = ANY ('{state,federal_district,unincorporated_territory,county,city}'::public.jurisdiction_type[])
     AND (j.name ILIKE '%Mayag%' OR j.short_name ILIKE '%Mayag%')
   ORDER BY j.population DESC NULLS LAST, j.name ASC
   LIMIT 50 OFFSET 0
),
pgrst_source_count AS (
  SELECT 1
    FROM public.jurisdictions j
   WHERE j.is_active = true
     AND j.type = ANY ('{state,federal_district,unincorporated_territory,county,city}'::public.jurisdiction_type[])
     AND (j.name ILIKE '%Mayag%' OR j.short_name ILIKE '%Mayag%')
)
SELECT (SELECT pg_catalog.count(*) FROM pgrst_source_count) AS total_result_set,
       pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body
  FROM (SELECT * FROM pgrst_source) _postgrest_t;
