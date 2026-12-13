-- =============================================================================
-- my-reps-plan-district-link (cc-416 A3) — PLAN AND TIME read 3 of
-- /api/graph/my-representatives' reps wave: the active officials linked to
-- the user's legislative districts (readUserRepresentatives,
-- apps/civitics/src/lib/user-districts.ts). The same predicate is every
-- /districts/[id] view's holders read. Read-only: ONE statement,
-- EXPLAIN (ANALYZE, BUFFERS) of a SELECT. --timeout 20s.
--
-- The statement is PostgREST's own, as the clone's log printed it on
-- 2026-12-13 20:12:07Z (PostgREST 14.4, log_statement = all for that call):
-- a named prepared statement whose five values are bind parameters:
--   $1 't'                              is_active
--   $2 'district_jurisdiction_id'       the metadata key (a parameter)
--   $3 '{<upper id>,<lower id>}'        the user's legislative districts
--   $4 '1000', $5 '0'                   LIMIT / OFFSET (db-max-rows)
-- Where this file differs from what PostgREST runs:
--   * $3 is not typed: the two ids are Washington's legislative district 26,
--     read by census_geoid '53026', type 'district' and metadata chamber
--     upper / lower, so the file runs unchanged on the clone and on prod
--     (their ids differ). That makes the array an InitPlan ($0) where
--     PostgREST passes a constant; the filter on officials is the same
--     "= ANY (array)", and an index can take an InitPlan parameter.
--   * literals, not parameters. PostgREST's prepared statement is planned
--     with the values folded in (a custom plan) unless the plan cache picks
--     a generic plan after five runs on one connection; a generic plan
--     cannot match an expression index on metadata->>'district_jurisdiction_id',
--     because the key itself is $2.
--   * it runs as the db-query role, not under SET LOCAL ROLE service_role.
--     officials is read with RLS bypassed either way.
-- Otherwise the text is PostgREST's, with its json_agg wrapper.
-- =============================================================================
EXPLAIN (ANALYZE, BUFFERS)
WITH pgrst_source AS (
  SELECT "public"."officials"."id", "public"."officials"."full_name", "public"."officials"."role_title",
         "public"."officials"."party", "public"."officials"."photo_url", "public"."officials"."metadata"
    FROM "public"."officials"
   WHERE "public"."officials"."is_active" = true
     AND "public"."officials"."metadata"->>'district_jurisdiction_id' = ANY (ARRAY(
           SELECT j.id::text
             FROM public.jurisdictions j
            WHERE j.census_geoid = '53026'
              AND j.type = 'district'
              AND j.metadata->>'chamber' IN ('upper', 'lower')))
   ORDER BY "public"."officials"."full_name" ASC
   LIMIT 1000 OFFSET 0
)
SELECT null::bigint AS total_result_set,
       pg_catalog.count(_postgrest_t) AS page_total,
       coalesce(json_agg(_postgrest_t), '[]') AS body,
       nullif(current_setting('response.headers', true), '') AS response_headers,
       nullif(current_setting('response.status', true), '') AS response_status,
       '' AS response_inserted
  FROM (SELECT * FROM pgrst_source) _postgrest_t;
