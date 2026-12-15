-- scripts/fix1510-read-county-names.sql — FIX-1510 (cc-421 D6): the before and
-- the after of supabase/migrations/20261215003000_fix1510_county_names_utf8.sql.
-- READ-ONLY. Two statements; no geometry column is read.
--
--   node scripts/db-query.mjs --local --file scripts/fix1510-read-county-names.sql
--   node scripts/db-query.mjs --prod --timeout 20s --file <absolute path to this file>
--
-- 1. The 17 GEOIDs' county rows, each left-joined to its search-index row
--    (kind 'jurisdiction'): the stored name and short_name, their md5s (to set
--    beside the migration's old and new text byte for byte), updated_at,
--    whether each holds U+00C3 (chr(195), the lead character of every broken
--    pair), the index row's display_name and refreshed_at, whether
--    display_name holds U+00C3, and whether search_tsv holds "ã" (chr(227):
--    the index lowercases, so a broken word reads "ã"; none of the 17 right
--    names has that letter).
-- 2. Over all of jurisdictions: the rows holding U+00C3 in name, and in
--    short_name, by type. Expected before the migration on prod (cc-405 B8):
--    county 17 and 17, no other type. After: no row.
--
-- Plans on the clone (cc-421): statement 1 reads the jurisdictions_type index
-- and probes entity_search_index by its primary key; statement 2 is one scan
-- of the ~7 MB heap.

SELECT j.id,
       j.census_geoid,
       j.name,
       j.short_name,
       md5(j.name)                                AS name_md5,
       md5(j.short_name)                          AS short_md5,
       j.updated_at,
       strpos(j.name, chr(195)) > 0               AS name_c3,
       strpos(j.short_name, chr(195)) > 0         AS short_c3,
       e.display_name,
       e.refreshed_at,
       strpos(e.display_name, chr(195)) > 0       AS display_c3,
       strpos(e.search_tsv::text, chr(227)) > 0   AS tsv_e3
  FROM public.jurisdictions j
  LEFT JOIN public.entity_search_index e
    ON e.kind = 'jurisdiction' AND e.entity_id = j.id
 WHERE j.type = 'county'
   AND j.census_geoid IN ('35013', '72011', '72021', '72029', '72033', '72045', '72055', '72075', '72083',
                          '72087', '72091', '72097', '72111', '72117', '72119', '72125', '72131')
 ORDER BY j.census_geoid;

SELECT j.type::text                                              AS type,
       count(*) FILTER (WHERE strpos(j.name, chr(195)) > 0)       AS name_c3,
       count(*) FILTER (WHERE strpos(j.short_name, chr(195)) > 0) AS short_c3
  FROM public.jurisdictions j
 WHERE strpos(j.name, chr(195)) > 0
    OR strpos(j.short_name, chr(195)) > 0
 GROUP BY j.type
 ORDER BY j.type;
