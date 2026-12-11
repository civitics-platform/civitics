-- =============================================================================
-- FIX-1488 (cc-393) — the typeahead's officials match, two columns: the PLAN.
-- One statement, read-only: an EXPLAIN with no ANALYZE, so nothing executes.
--
-- The readers prompt moves /api/browse/typeahead's kind 'official' from
-- `display_name ILIKE '%q%'` to `display_name ILIKE '%q%' OR alt_names ILIKE
-- '%q%'` (D2). This is that select, as PostgREST sends it for q = schiff,
-- with the two new columns in the list. Expected: a BitmapOr over
-- entity_search_index_name_trgm and entity_search_index_alt_names_trgm (the
-- partial index 20261210002000_fix1488_2_person_search_rows.sql creates),
-- never a sequential scan of entity_search_index.
--
--   node scripts/db-query.mjs --local --file scripts/fix1488-explain-typeahead.sql
--   node scripts/db-query.mjs --prod --timeout 15s --file scripts/fix1488-explain-typeahead.sql
-- =============================================================================
EXPLAIN
SELECT entity_id, display_name, secondary_label, photo_url, party, state, status,
       proposal_type, agency_type, financial_type, industry, initiative_stage,
       institution_type, amount_cents, amount_label, connection_count, activity_at,
       is_synthetic, alt_names, also_records
  FROM public.entity_search_index
 WHERE kind = 'official'
   AND (display_name ILIKE '%schiff%' OR alt_names ILIKE '%schiff%')
 ORDER BY connection_count DESC
 LIMIT 6;
