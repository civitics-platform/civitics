-- =============================================================================
-- my-reps-plan-representatives (cc-416 A3) — PLAN AND TIME read 2 of
-- /api/graph/my-representatives' reps wave: one state's sitting Representatives
-- (readSittingMembersOfState(db, "WA", "Representative"),
-- apps/civitics/src/lib/official-state.ts). Read-only: ONE statement,
-- EXPLAIN (ANALYZE, BUFFERS) of a SELECT. --timeout 20s.
--
-- The statement is PostgREST's own, as the clone's log printed it on
-- 2026-12-13 20:12:07Z (PostgREST 14.4, log_statement = all for that call):
-- a named prepared statement whose nine values are bind parameters. Here
-- each parameter is written as its literal:
--   $1 'WA'                                         jurisdictions.short_name
--   $2 '{state,federal_district,unincorporated_territory}'  STATE_JURISDICTION_TYPES
--   $3 1000, $4 0      the embed's LIMIT / OFFSET (db-max-rows)
--   $5 'Representative'  role_title
--   $6 true            is_active
--   $7 'congress_gov'  the source_ids key (a parameter in PostgREST's text)
--   $8 1000, $9 0      the outer LIMIT / OFFSET (db-max-rows)
-- Where this file differs from what PostgREST runs:
--   * literals, not parameters. PostgREST's prepared statement is planned
--     with the values folded in (a custom plan) unless the plan cache picks
--     a generic plan after five runs on one connection; a generic plan
--     cannot match an expression index on source_ids->>'congress_gov',
--     because the key itself is $7.
--   * it runs as the db-query role, not under SET LOCAL ROLE service_role
--     and PostgREST's request GUCs. officials and jurisdictions are read
--     with RLS bypassed either way (owner / service_role).
-- Otherwise the text is PostgREST's: the INNER JOIN LATERAL with its own
-- LIMIT, the json_agg wrapper and the response-GUC columns.
-- =============================================================================
EXPLAIN (ANALYZE, BUFFERS)
WITH pgrst_source AS (
  SELECT "public"."officials"."id", "public"."officials"."full_name", "public"."officials"."role_title",
         "public"."officials"."party", "public"."officials"."photo_url", "public"."officials"."district_name",
         "public"."officials"."metadata", row_to_json("officials_jurisdictions_1".*)::jsonb AS "jurisdictions"
    FROM "public"."officials"
   INNER JOIN LATERAL (
     SELECT "jurisdictions_1"."short_name", "jurisdictions_1"."type"
       FROM "public"."jurisdictions" AS "jurisdictions_1"
      WHERE "jurisdictions_1"."short_name" = 'WA'
        AND "jurisdictions_1"."type" = ANY ('{state,federal_district,unincorporated_territory}')
        AND "jurisdictions_1"."id" = "public"."officials"."jurisdiction_id"
      LIMIT 1000 OFFSET 0
   ) AS "officials_jurisdictions_1" ON TRUE
   WHERE "public"."officials"."role_title" = 'Representative'
     AND "public"."officials"."is_active" = true
     AND NOT "public"."officials"."source_ids"->>'congress_gov' IS NULL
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
