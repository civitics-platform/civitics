-- =============================================================================
-- scripts/fix1491-read-statute-row-references.sql — FIX-1491 (cc-470) — the
-- officials rows named after laws, and every row that points at one. READ-ONLY,
-- ONE statement. Run it before scripts/fix1491-delete-statute-rows.sql and again
-- after, when it must count zero victims.
--
-- A victim is found by its edge, not its name: an officials row that holds an
-- appointment edge of source 'wikidata' with position_property P457. P457 is
-- Wikidata's "foundational text", which the pass once read as a deputy head.
--
-- Output: one row a line, ordered by section.
--   set     the victims: how many, how many active, how many the delete file's
--           guards refuse, and the hash scripts/fix1527-read-after-apply.sql
--           takes of the same rows and edges (statute_rows.hash)
--   victim  each one: name, role, is_active, agency, the edge, and in
--           guards_failed every guard of the delete file it does not pass
--   ref     every (table, predicate) the delete file looks at, with the rows
--           there that name a victim, and its role:
--             refuse  any row RAISEs and nothing is deleted
--             delete  a derived row, removed with the victim
--             leave   a store its own refresh clears; refreshed_by names it
--           A foreign key to officials(id) in pg_constraint that the list does
--           not name is added here as 'refuse', from_catalog true.
--
-- The list is the delete file's, line for line
-- (packages/data/src/pipelines/agency-leadership/statute-rows.test.ts).
-- Bounded at 30 s by its own SET LOCAL (the plain path is one transaction).
-- From the PRIMARY (the worktree's .env.local.prod is a stub):
--   node scripts/db-query.mjs --prod --file scripts/fix1491-read-statute-row-references.sql
-- Local: --local in place of --prod.
-- =============================================================================
SET LOCAL statement_timeout = '30s';
WITH edge AS MATERIALIZED (
  SELECT e.id, e.from_id, e.to_id, e.strength, e.occurred_at, e.ended_at, e.metadata,
         COALESCE(a.acronym, a.name) AS agency
    FROM public.entity_connections e
    LEFT JOIN public.agencies a ON a.id = e.to_id
   WHERE e.evidence_source = 'wikidata' AND e.connection_type = 'appointment'
     AND e.from_type = 'official' AND e.metadata->>'position_property' = 'P457'
), v AS MATERIALIZED (
  SELECT COALESCE(array_agg(DISTINCT from_id), '{}'::uuid[]) AS ids FROM edge
), victim AS MATERIALIZED (
  SELECT u.id, o.id IS NOT NULL AS has_row, o.full_name, o.role_title, o.is_active, o.created_at, o.source_ids,
         array_remove(ARRAY[
           CASE WHEN o.id IS NULL THEN 'no officials row' END,
           CASE WHEN o.metadata->>'source' IS DISTINCT FROM 'wikidata_agency_leadership' THEN 'source' END,
           CASE WHEN (o.role_title LIKE 'Deputy Head of %') IS NOT TRUE THEN 'role' END,
           CASE WHEN (o.source_ids ? 'wikidata_id' AND o.source_ids - 'wikidata_id' = '{}'::jsonb) IS NOT TRUE THEN 'source ids' END,
           CASE WHEN (SELECT count(*) FROM edge WHERE edge.from_id = u.id) <> 1 THEN 'P457 edges' END
         ], NULL) AS guards_failed
    FROM v CROSS JOIN LATERAL unnest(v.ids) AS u(id)
    LEFT JOIN public.officials o ON o.id = u.id
), listed(ord, role, tbl, pred, refreshed_by) AS (VALUES
  ( 1, 'refuse', 'votes', 'official_id = ANY($1)', NULL),
  ( 2, 'refuse', 'entity_connections', 'from_type = ''official'' AND from_id = ANY($1) AND (evidence_source = ''wikidata'' AND connection_type = ''appointment'' AND metadata->>''position_property'' = ''P457'') IS NOT TRUE', NULL),
  ( 3, 'refuse', 'entity_connections', 'to_type = ''official'' AND to_id = ANY($1)', NULL),
  ( 4, 'refuse', 'financial_relationships', 'from_type = ''official'' AND from_id = ANY($1)', NULL),
  ( 5, 'refuse', 'financial_relationships', 'to_type = ''official'' AND to_id = ANY($1)', NULL),
  ( 6, 'refuse', 'official_redirects', 'old_id = ANY($1)', NULL),
  ( 7, 'refuse', 'official_redirects', 'new_id = ANY($1)', NULL),
  ( 8, 'refuse', 'data_flags', 'entity_id = ANY($1)', NULL),
  ( 9, 'refuse', 'user_follows', 'entity_id = ANY($1)', NULL),
  (10, 'refuse', 'user_preferences', 'followed_officials && $1', NULL),
  (11, 'refuse', 'entity_comments', 'entity_id = ANY($1)', NULL),
  (12, 'refuse', 'official_community_comments', 'official_id = ANY($1)', NULL),
  (13, 'refuse', 'entity_positions', 'entity_id = ANY($1)', NULL),
  (14, 'refuse', 'position_events', 'entity_id = ANY($1)', NULL),
  (15, 'refuse', 'civic_initiative_responses', 'official_id = ANY($1)', NULL),
  (16, 'refuse', 'notifications', 'entity_id = ANY($1)', NULL),
  (17, 'refuse', 'entity_statements', 'entity_id = ANY($1)', NULL),
  (18, 'refuse', 'citations', 'target_id = ANY($1)', NULL),
  (19, 'refuse', 'abuse_events', 'target_id = ANY($1)', NULL),
  (20, 'refuse', 'entity_grants', 'target_id = ANY($1)', NULL),
  (21, 'refuse', 'brigade_candidates', 'target_id = ANY($1)', NULL),
  (22, 'refuse', 'external_source_refs', 'entity_type = ''official'' AND entity_id = ANY($1)', NULL),
  (23, 'refuse', 'external_relationships', 'from_type = ''official'' AND from_id = ANY($1)', NULL),
  (24, 'refuse', 'external_relationships', 'to_type = ''official'' AND to_id = ANY($1)', NULL),
  (25, 'refuse', 'evidence_cards', 'from_id = ANY($1) OR to_id = ANY($1)', NULL),
  (26, 'refuse', 'ai_summary_cache', 'entity_id = ANY($1)', NULL),
  (27, 'refuse', 'career_history', 'official_id = ANY($1)', NULL),
  (28, 'refuse', 'promises', 'official_id = ANY($1)', NULL),
  (29, 'refuse', 'lobbying_disclosures', 'official_id = ANY($1)', NULL),
  (30, 'refuse', 'proposal_cosponsors', 'official_id = ANY($1)', NULL),
  (31, 'refuse', 'official_committee_memberships', 'official_id = ANY($1)', NULL),
  (32, 'refuse', 'bill_details', 'primary_sponsor_id = ANY($1)', NULL),
  (33, 'refuse', 'proposal_actions', 'performed_by_id = ANY($1)', NULL),
  (34, 'refuse', 'official_person_links', 'official_id = ANY($1)', NULL),
  (35, 'refuse', 'people', 'primary_official_id = ANY($1)', NULL),
  (36, 'refuse', 'vote_edge_stale_pairs', 'official_id = ANY($1)', NULL),
  (37, 'refuse', 'official_vote_stats', 'official_id = ANY($1)', NULL),
  (38, 'refuse', 'official_donor_totals', 'official_id = ANY($1)', NULL),
  (39, 'refuse', 'entity_activity_state', 'entity_id = ANY($1)', NULL),
  (40, 'delete', 'page_views', 'entity_type = ''official'' AND entity_id = ANY($1)', NULL),
  (41, 'refuse', 'official_donor_rollup_mv', 'official_id = ANY($1)', NULL),
  (42, 'refuse', 'official_donor_bracket_totals', 'official_id = ANY($1)', NULL),
  (43, 'refuse', 'official_sector_affinity_rollup', 'official_id = ANY($1)', NULL),
  (44, 'refuse', 'official_small_dollar_rollup', 'official_id = ANY($1)', NULL),
  (45, 'refuse', 'synthetic_position_rollup', 'entity_id = ANY($1)', NULL),
  (46, 'refuse', 'official_sector_dollars_mv', 'official_id = ANY($1)', NULL),
  (47, 'refuse', 'entity_engagement_rollup_mv', 'entity_id = ANY($1)', NULL),
  (48, 'refuse', 'commons_active_threads', 'entity_id = ANY($1)', NULL),
  (49, 'refuse', 'franklin_seed_map', 'row_id = ANY($1)', NULL),
  (50, 'refuse', 'irs990_officers', 'matched_entity_type = ''official'' AND matched_entity_id = ANY($1)', NULL),
  (51, 'refuse', 'irs990_grants_out', 'matched_entity_type = ''official'' AND matched_entity_id = ANY($1)', NULL),
  (52, 'delete', 'entity_tags', 'entity_type = ''official'' AND entity_id = ANY($1)', NULL),
  (53, 'delete', 'entity_search_index', 'kind = ''official'' AND entity_id = ANY($1)', NULL),
  (54, 'delete', 'enrichment_queue', 'entity_type = ''official'' AND entity_id = ANY($1::text[])', NULL),
  (55, 'delete', 'official_content_ids', 'official_id = ANY($1)', NULL),
  (56, 'delete', 'entity_connections', 'from_type = ''official'' AND from_id = ANY($1) AND evidence_source = ''wikidata'' AND connection_type = ''appointment'' AND metadata->>''position_property'' = ''P457''', NULL),
  (57, 'delete', 'officials', 'id = ANY($1)', NULL),
  (58, 'leave', 'entity_connection_stats_mv', 'entity_id = ANY($1)', 'ec-crawl''s stats windows (rebuild_entity_connection_stats_window)'),
  (59, 'leave', 'official_homepage_stats_mv', 'official_id = ANY($1)', 'refresh-derived-mvs-daily, 06:00Z'),
  (60, 'leave', 'treemap_individuals_rollup', 'scope_id = ANY($1)', 'the AFTER DELETE trigger on officials'),
  (61, 'leave', 'small_dollar_bracket_rollup', 'recipient_type = ''official'' AND recipient_id = ANY($1)', 'the AFTER DELETE trigger on officials'),
  (62, 'leave', 'agency_page_cache', 'EXISTS (SELECT 1 FROM unnest($1) AS x(id) WHERE payload::text LIKE ''%'' || x.id || ''%'')', 'refresh_agency_page_cache(), which nothing schedules: scripts/fix1520-refresh-agency-pages.sql'),
  (63, 'leave', 'jurisdiction_page_cache', 'EXISTS (SELECT 1 FROM unnest($1) AS x(id) WHERE payload::text LIKE ''%'' || x.id || ''%'')', 'refresh_jurisdiction_page_cache(), which nothing schedules: scripts/fix1520-refresh-jurisdiction-pages.sql'),
  (64, 'leave', 'gb_page_cache', 'EXISTS (SELECT 1 FROM unnest($1) AS x(id) WHERE payload::text LIKE ''%'' || x.id || ''%'')', 'refresh_gb_page_cache(), which nothing schedules: scripts/fix1522-refresh-gb-pages.sql')
), fk AS (
  SELECT c.relname::text AS tbl, format('%I = ANY($1)', att.attname) AS pred
    FROM pg_constraint k
    JOIN pg_class c ON c.oid = k.conrelid
    JOIN pg_attribute att ON att.attrelid = k.conrelid AND att.attnum = ANY (k.conkey)
   WHERE k.contype = 'f' AND k.confrelid = 'public.officials'::regclass
), refs AS (
  SELECT ord, role, tbl, pred, refreshed_by, false AS from_catalog FROM listed
  UNION ALL
  SELECT 900, 'refuse', fk.tbl, fk.pred, NULL, true FROM fk
   WHERE NOT EXISTS (SELECT 1 FROM listed l WHERE l.tbl = fk.tbl AND l.pred = fk.pred)
), counted AS MATERIALIZED (
  SELECT r.*, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM public.%I WHERE %s', r.tbl,
           replace(r.pred, '$1', format('%L::uuid[]', v.ids::text))), false, true, '')))[1]::text::bigint AS victims
    FROM refs r CROSS JOIN v
)
SELECT section, name, role, victims, detail
  FROM (
    SELECT 1 AS sec, 0 AS ord, 'set' AS section, 'statute rows' AS name, NULL::text AS role, count(*) AS victims,
           jsonb_build_object(
             'active', count(*) FILTER (WHERE is_active), 'failing_a_guard', count(*) FILTER (WHERE cardinality(guards_failed) > 0),
             'edges', (SELECT count(*) FROM edge), 'edges_open', (SELECT count(*) FROM edge WHERE ended_at IS NULL),
             'read_at', now(),
             'hash', (SELECT md5(string_agg(concat_ws('|', e.from_id, o.full_name, o.role_title, o.is_active,
                                                      o.term_start, o.term_end, e.strength, e.occurred_at,
                                                      e.ended_at, e.metadata), E'\n' ORDER BY e.id))
                        FROM edge e JOIN public.officials o ON o.id = e.from_id)) AS detail
      FROM victim
    UNION ALL
    SELECT 2, 0, 'victim', COALESCE(x.full_name, x.id::text), x.role_title, 1,
           jsonb_build_object('id', x.id, 'is_active', x.is_active, 'agency', e.agency, 'edge_id', e.id,
                              'edge_start', e.occurred_at, 'edge_end', e.ended_at, 'strength', e.strength,
                              'source_ids', x.source_ids, 'created_at', x.created_at, 'guards_failed', x.guards_failed)
      FROM victim x JOIN edge e ON e.from_id = x.id
    UNION ALL
    SELECT 3, CASE c.role WHEN 'refuse' THEN 0 WHEN 'delete' THEN 1000 ELSE 2000 END + c.ord, 'ref', c.tbl, c.role, c.victims,
           jsonb_strip_nulls(jsonb_build_object('predicate', c.pred, 'refreshed_by', c.refreshed_by,
                                                'from_catalog', NULLIF(c.from_catalog, false)))
      FROM counted c
  ) x
 ORDER BY sec, ord, name;
