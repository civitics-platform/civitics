-- =============================================================================
-- scripts/fix1524-explain-districts.sql — FIX-1524 (cc-443 R3): what
-- query_districts pays for a district's metadata held out of line, before and
-- after the two held files. READ-ONLY (SET TRANSACTION READ ONLY below makes
-- the clone read-only too), as anon. It runs each statement, so it reads what
-- the caller reads; it prints plans, not rows.
--
--   node scripts/db-query.mjs --prod  --timeout 30s --file scripts/fix1524-explain-districts.sql
--   node scripts/db-query.mjs --local --timeout 30s --file scripts/fix1524-explain-districts.sql
--
-- query_districts (12 arguments, SECURITY DEFINER, SET search_path, so it is
-- never inlined: each plan is one Function Scan whose Buffers include the
-- body's) reads d.metadata ->> in its WHERE (type 'district', the source test,
-- chamber, state_abbr, floterial), its select list and its ORDER BY, over
-- every district row; a value held out of line is fetched from TOAST for each
-- of them. The three calls are written as PostgREST sends supabase-js's rpc()
-- (named arguments, only the keys the caller passes; the json body built over
-- the rows), and the fourth is the function's own filter with no geometry.
--   1. voting-divergence (apps/civitics/app/api/graph/voting-divergence/
--      route.ts): its call for the largest band, PA lower — p_chamber 'lower',
--      p_state 'PA', p_simplify_tolerance 0.01, p_limit 400,
--      p_include_floterial true. The route makes 51 of these per bandLevel,
--      on the admin client (service_role); here as anon, which changes no
--      buffer: the body runs as its owner either way.
--   2. /api/districts (apps/civitics/app/api/districts/route.ts) for one
--      state, as the route sends it by default (?state=PA): every one of its
--      ten keys, the bbox and point NULL, p_simplify_tolerance 0.001, p_limit
--      500; no p_id, no p_include_floterial.
--   3. the district page (apps/civitics/app/districts/[id]/page.tsx): p_id,
--      p_simplify_tolerance 0.0005, p_limit 1, for Pennsylvania State House
--      District 100 — census_geoid '42100', chamber lower, under the state
--      whose fips_code is '42' — written as a sub-select that reads two
--      indexes (jurisdictions_statelevel_fips_uniq,
--      jurisdictions_district_geoid_chamber_unique), not the table.
--   4. the function's WHERE alone, no geometry: count(*) over type
--      'district', the source test, state_abbr 'PA' and chamber 'lower'.
-- Read each plan's top line (its buffers and Execution Time). Under file 2 a
-- scan reads the heap and the boundaries it simplifies; before it, every
-- district row's metadata too.
-- =============================================================================
SET TRANSACTION READ ONLY;
SET LOCAL ROLE anon;

-- 1 — voting-divergence, PA lower.
EXPLAIN (ANALYZE, BUFFERS)
WITH pgrst_source AS (
  SELECT pgrst_call.*
    FROM public.query_districts(
           p_chamber := 'lower',
           p_state := 'PA',
           p_simplify_tolerance := 0.01,
           p_limit := 400,
           p_include_floterial := true) pgrst_call
)
SELECT NULL::bigint AS total_result_set,
       pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body
  FROM (SELECT * FROM pgrst_source) _postgrest_t;

-- 2 — /api/districts?state=PA.
EXPLAIN (ANALYZE, BUFFERS)
WITH pgrst_source AS (
  SELECT pgrst_call.*
    FROM public.query_districts(
           p_chamber := NULL,
           p_state := 'PA',
           p_bbox_w := NULL,
           p_bbox_s := NULL,
           p_bbox_e := NULL,
           p_bbox_n := NULL,
           p_point_lng := NULL,
           p_point_lat := NULL,
           p_simplify_tolerance := 0.001,
           p_limit := 500) pgrst_call
)
SELECT NULL::bigint AS total_result_set,
       pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body
  FROM (SELECT * FROM pgrst_source) _postgrest_t;

-- 3 — the district page, by p_id (PA House District 100).
EXPLAIN (ANALYZE, BUFFERS)
WITH pgrst_source AS (
  SELECT pgrst_call.*
    FROM public.query_districts(
           p_id := (SELECT d.id
                      FROM public.jurisdictions d
                     WHERE d.parent_id = (SELECT s.id
                                            FROM public.jurisdictions s
                                           WHERE s.type = 'state' AND s.fips_code = '42')
                       AND d.type = 'district'
                       AND d.census_geoid = '42100'
                       AND (d.metadata ->> 'chamber') = 'lower'),
           p_simplify_tolerance := 0.0005,
           p_limit := 1) pgrst_call
)
SELECT NULL::bigint AS total_result_set,
       pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body
  FROM (SELECT * FROM pgrst_source) _postgrest_t;

-- 4 — the function's filter, PA lower, no geometry.
EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*)
  FROM public.jurisdictions d
 WHERE d.type = 'district'
   AND d.metadata ->> 'source' IN ('tiger', 'derived')
   AND d.metadata ->> 'state_abbr' = 'PA'
   AND d.metadata ->> 'chamber' = 'lower';
