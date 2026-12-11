-- =============================================================================
-- FIX-1488 (cc-386) — one search result a person: the READ. One statement, one
-- jsonb_pretty row, read-only. It runs before and after the two migrations
-- (supabase/migrations/20261210001000_fix1488_1_person_search_columns.sql and
-- 20261210002000_fix1488_2_person_search_rows.sql, cc-386's held file split by
-- cc-391) land: the two new columns are read through to_jsonb(e), never by
-- name, and person_search_rows() is never called, so a database without them
-- answers too.
--
--   node scripts/db-query.mjs --local --raw --timeout 30s --file scripts/fix1488-read-person-search-rows.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 30s --file scripts/fix1488-read-person-search-rows.sql
--
-- What it prints:
--   md5s           the four bodies the held file pins, and whether
--                  person_search_rows() exists
--   columns        entity_search_index.alt_names / also_records, if present
--   switch         pipeline_state 'search_index_person_rows' (absent = off)
--   people, links, page links by kind, people whose page row is unlinked or
--                  linked to another person (expect 0 and 0)
--   other_by_kind  per evidence_kind: n, merge shells, in the index, a
--                  full_name the page row's does not contain, a full_name that
--                  differs from the page row's (case and outer spaces ignored)
--   would_leave    the other records in the index today: the results the
--                  switch takes out (each is a non-shell linked row)
--   page rows not in the index; people qualified only by another record;
--   people whose header record (G3's first) is not the page row
--   index          its officials count, rows carrying also_records, its stamp
--   three          Schiff (S001150), Vance (V000137), Gallego (G000574): the
--                  page row's index row (search_tsv left out) and each record
-- =============================================================================
WITH lk AS (
  SELECT l.official_id, l.person_id, l.evidence_kind, p.primary_official_id AS page_id,
         l.official_id = p.primary_official_id AS is_page
    FROM public.official_person_links l
    JOIN public.people p ON p.id = l.person_id
), rec AS (
  SELECT lk.*, o.full_name, o.role_title, o.tier, o.is_active, o.term_start,
         NULLIF(o.metadata->>'cycle', '') AS cycle,
         o.source_ids ?| ARRAY['merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into'] AS shell,
         (o.is_active OR o.source_ids ? 'congress_gov')
           AND NOT (o.source_ids ?| ARRAY['merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into']) AS passes,
         po.full_name AS page_name,
         EXISTS (SELECT 1 FROM public.entity_search_index e
                  WHERE e.kind = 'official' AND e.entity_id = lk.official_id) AS in_idx,
         row_number() OVER (PARTITION BY lk.person_id ORDER BY
           CASE WHEN o.tier = 'candidate' THEN 2 WHEN o.is_active THEN 0 ELSE 1 END,
           CASE WHEN o.tier = 'candidate' THEN NULLIF(o.metadata->>'cycle', '') END COLLATE "C" DESC NULLS LAST,
           CASE WHEN o.tier <> 'candidate' THEN o.term_start END DESC NULLS LAST,
           o.id) AS g3
    FROM lk
    JOIN public.officials o  ON o.id  = lk.official_id
    JOIN public.officials po ON po.id = lk.page_id
), three AS (
  SELECT p.id AS person_id, o.source_ids->>'congress_gov' AS bioguide, o.id AS page_id
    FROM public.officials o
    JOIN public.people p ON p.primary_official_id = o.id
   WHERE o.source_ids->>'congress_gov' IN ('S001150', 'V000137', 'G000574')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'md5s', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
             FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('rebuild_entity_search_index', 'get_browse_page',
                                'get_browse_facets', 'get_sitemap_official_ids', 'person_search_rows')),
  'person_search_rows_exists', to_regprocedure('public.person_search_rows()') IS NOT NULL,
  'columns', (SELECT COALESCE(jsonb_agg(column_name::text ORDER BY column_name), '[]'::jsonb)
                FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'entity_search_index'
                 AND column_name IN ('alt_names', 'also_records')),
  'switch', (SELECT value FROM public.pipeline_state WHERE key = 'search_index_person_rows'),
  'people', (SELECT count(*) FROM public.people),
  'links', (SELECT count(*) FROM public.official_person_links),
  'page_links_by_kind', (SELECT jsonb_object_agg(evidence_kind, n)
                           FROM (SELECT evidence_kind, count(*) AS n FROM lk WHERE is_page GROUP BY 1) s),
  'page_row_unlinked', (SELECT count(*) FROM public.people p
                         WHERE NOT EXISTS (SELECT 1 FROM public.official_person_links l
                                            WHERE l.official_id = p.primary_official_id)),
  'page_row_linked_to_another_person', (SELECT COALESCE(jsonb_agg(p.id), '[]'::jsonb)
                                          FROM public.people p
                                          JOIN public.official_person_links l ON l.official_id = p.primary_official_id
                                         WHERE l.person_id <> p.id),
  'other_by_kind', (SELECT jsonb_object_agg(evidence_kind, x) FROM (
      SELECT evidence_kind, jsonb_build_object(
               'n', count(*),
               'shells', count(*) FILTER (WHERE shell),
               'in_index', count(*) FILTER (WHERE in_idx),
               'name_not_in_page_name', count(*) FILTER (WHERE position(lower(btrim(full_name)) IN lower(page_name)) = 0),
               'name_differs', count(*) FILTER (WHERE lower(btrim(full_name)) <> lower(btrim(page_name)))) AS x
        FROM rec WHERE NOT is_page GROUP BY 1) s),
  'would_leave', (SELECT count(*) FROM rec WHERE NOT is_page AND in_idx),
  'would_leave_shells', (SELECT count(*) FROM rec WHERE NOT is_page AND in_idx AND shell),
  'people_with_other_in_index', (SELECT count(DISTINCT person_id) FROM rec WHERE NOT is_page AND in_idx),
  'page_rows_not_in_index', (SELECT count(*) FROM public.people p
                              WHERE NOT EXISTS (SELECT 1 FROM public.entity_search_index e
                                                 WHERE e.kind = 'official' AND e.entity_id = p.primary_official_id)),
  'people_qualified_only_by_another_record', (SELECT count(*) FROM (
      SELECT person_id FROM rec GROUP BY person_id
      HAVING NOT bool_or(is_page AND passes) AND bool_or(passes)) s),
  'people_qualified_by_no_record', (SELECT count(*) FROM (
      SELECT person_id FROM rec GROUP BY person_id HAVING NOT bool_or(passes)) s),
  'people_header_not_page_row', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                     'page', page_name, 'header', role_title)), '[]'::jsonb)
                                   FROM rec WHERE g3 = 1 AND NOT is_page),
  'index', (SELECT jsonb_build_object(
              'officials', count(*),
              'rows_with_also_records', count(*) FILTER (WHERE jsonb_typeof(to_jsonb(e)->'also_records') = 'array'),
              'rows_with_alt_names', count(*) FILTER (WHERE jsonb_typeof(to_jsonb(e)->'alt_names') = 'string'))
              FROM public.entity_search_index e WHERE e.kind = 'official'),
  'stamp', (SELECT value FROM public.pipeline_state WHERE key = 'entity_search_index'),
  'three', (SELECT jsonb_object_agg(t.bioguide, jsonb_build_object(
              'index_row', (SELECT to_jsonb(e) - 'search_tsv' - 'refreshed_at'
                              FROM public.entity_search_index e
                             WHERE e.kind = 'official' AND e.entity_id = t.page_id),
              'records', (SELECT jsonb_agg(jsonb_build_object(
                                'g3', r.g3, 'id', r.official_id, 'page', r.is_page, 'kind', r.evidence_kind,
                                'full_name', r.full_name, 'role_title', r.role_title, 'tier', r.tier,
                                'is_active', r.is_active, 'cycle', r.cycle, 'shell', r.shell,
                                'in_index', r.in_idx) ORDER BY r.g3)
                            FROM rec r WHERE r.person_id = t.person_id)))
              FROM three t)
));
