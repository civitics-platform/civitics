-- =============================================================================
-- scripts/fix1524-explain-list.sql — FIX-1524 (cc-441 R2): the /jurisdictions
-- list's plans as anon, before and after the two held files. READ-ONLY (SET
-- TRANSACTION READ ONLY below makes the clone read-only too). It runs each
-- statement, so it reads what the page reads; it prints plans, not rows.
--
--   node scripts/db-query.mjs --prod  --timeout 30s --file scripts/fix1524-explain-list.sql
--   node scripts/db-query.mjs --local --timeout 30s --file scripts/fix1524-explain-list.sql
--
-- The statement is the one apps/civitics/app/jurisdictions/page.tsx :154–172
-- sends through PostgREST, written as scripts/fix1520-read-gb-votes-and-
-- sitemap-set.sql statement 3 writes it (cc-429): .select("id, name,
-- short_name, type, population, parent_id, is_synthetic", { count: "exact" }),
-- .eq("is_active", true), .in("type", …) under a type filter, the name /
-- short_name ILIKE pair under a search, .order(population desc nullsLast)
-- .order(name).range(0, 49) — the page CTE, the exact count over the same
-- WHERE, and the json body, in one statement. The page's bound is 3 s
-- (withDbTimeout 3000).
--   1. the All pill (no type filter), q=Mayag
--   2. the All pill, no search
--   3. the Civic set (the page's DEFAULT_TYPE, five types), q=Mayag
-- Read each plan's top line (its buffers and Execution Time), and the Seq
-- Scan nodes': a scan that reads a name out of line reads the TOAST relation,
-- and its buffers are the TOAST pages.
-- =============================================================================
SET TRANSACTION READ ONLY;
SET LOCAL ROLE anon;

-- 1 — the All pill, q=Mayag.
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

-- 2 — the All pill, no search.
EXPLAIN (ANALYZE, BUFFERS)
WITH pgrst_source AS (
  SELECT j.id, j.name, j.short_name, j.type, j.population, j.parent_id, j.is_synthetic
    FROM public.jurisdictions j
   WHERE j.is_active = true
   ORDER BY j.population DESC NULLS LAST, j.name ASC
   LIMIT 50 OFFSET 0
),
pgrst_source_count AS (
  SELECT 1
    FROM public.jurisdictions j
   WHERE j.is_active = true
)
SELECT (SELECT pg_catalog.count(*) FROM pgrst_source_count) AS total_result_set,
       pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body
  FROM (SELECT * FROM pgrst_source) _postgrest_t;

-- 3 — the Civic set, q=Mayag.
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
