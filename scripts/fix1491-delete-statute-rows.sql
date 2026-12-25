-- =============================================================================
-- scripts/fix1491-delete-statute-rows.sql — FIX-1491 (cc-470) — delete the
-- officials rows named after laws.
--
-- The agency-leadership pass read Wikidata's P457 ("foundational text") as a
-- deputy head until cc-459, and on 2026-05-09 wrote 18 laws as officials:
-- "Judiciary Act of 1789", Deputy Head of DOJ. Prod read 07:50Z 2026-12-24
-- (cc-466): 18 rows, 17 active. Nothing writes them any more.
--
-- ONE statement, a single DO block, so it is atomic: any RAISE or foreign-key
-- refusal rolls the whole block back and nothing is written.
--   1. Victims, by the edge and not the name: every officials row that holds an
--      appointment edge of source 'wikidata' with position_property P457. With
--      none it says "nothing to delete" and writes nothing.
--   2. RAISE unless there are 1 to 25 of them and each: has an officials row of
--      metadata.source 'wikidata_agency_leadership', a role like 'Deputy Head of
--      %', no source id but wikidata_id, and one P457 edge. Any other edge, in
--      either direction, is refused in step 3.
--   3. RAISE if a victim has a row in any 'refuse' store: the list below, and
--      every foreign key to officials(id) in pg_constraint the list does not
--      name, so a table added later refuses by itself. The message names each
--      store and its count.
--   4. DELETE the 'delete' stores' rows, the P457 edges, then the officials
--      rows. After step 3 no foreign key has a row to cascade to.
--   5. Read back: no officials row of those ids, and no P457 edge. NOTICE each
--      count, and what the 'leave' stores still hold with the refresh that
--      clears each.
--
-- page_views is a delete line, not a refusal (cc-474): it records whoever
-- opened the page, a person reading or a crawler, and no work of anybody.
--
-- After it: a cached agency page still lists a deleted row until
-- refresh_agency_page_cache() runs, and nothing schedules that. Run
-- scripts/fix1520-refresh-agency-pages.sql when the NOTICE counts any there.
--
-- Read the set first: scripts/fix1491-read-statute-row-references.sql. The list
-- is that file's, line for line.
-- Run ONCE on prod, on Craig's go, under the gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1491 delete the officials rows named after laws" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 60s --file ../../scripts/fix1491-delete-statute-rows.sql"
-- Rehearse on local first: --local --call --file (cc-470 did, 2026-12-25).
-- =============================================================================
DO $$
DECLARE
  v_victims uuid[];
  v_edges   uuid[];
  v_bad     text;
  v_hits    text[] := '{}';
  v_done    text[] := '{}';
  v_left    text[] := '{}';
  v_n       bigint;
  r         record;
  c_stores CONSTANT jsonb := (
    SELECT jsonb_agg(jsonb_build_object('ord', ord, 'role', role, 'tbl', tbl, 'pred', pred, 'by', refreshed_by) ORDER BY ord)
      FROM (VALUES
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
      ) AS t(ord, role, tbl, pred, refreshed_by));
BEGIN
  SELECT array_agg(DISTINCT e.from_id), array_agg(e.id) INTO v_victims, v_edges
    FROM public.entity_connections e
   WHERE e.evidence_source = 'wikidata' AND e.connection_type = 'appointment'
   AND e.from_type = 'official' AND e.metadata->>'position_property' = 'P457';
  IF v_victims IS NULL THEN
    RAISE NOTICE 'FIX-1491: no officials row holds a P457 edge; nothing to delete';
    RETURN;
  END IF;

  IF cardinality(v_victims) NOT BETWEEN 1 AND 25 THEN
    RAISE EXCEPTION 'FIX-1491: % victims is outside 1..25; nothing deleted', cardinality(v_victims);
  END IF;
  -- Held to the end: no new row can point at a victim between the checks and the delete.
  PERFORM 1 FROM public.officials WHERE id = ANY(v_victims) FOR UPDATE;

  SELECT string_agg(format('%s (%s)', COALESCE(o.full_name, 'no officials row'), u.id), '; ' ORDER BY o.full_name) INTO v_bad
    FROM unnest(v_victims) AS u(id)
    LEFT JOIN public.officials o ON o.id = u.id
   WHERE (o.id IS NOT NULL
          AND o.metadata->>'source' = 'wikidata_agency_leadership'
          AND o.role_title LIKE 'Deputy Head of %'
          AND o.source_ids ? 'wikidata_id' AND o.source_ids - 'wikidata_id' = '{}'::jsonb
          AND (SELECT count(*) FROM public.entity_connections e
                WHERE e.id = ANY(v_edges) AND e.from_id = u.id) = 1) IS NOT TRUE;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1491: not a statute row this file knows: %; nothing deleted', v_bad;
  END IF;

  FOR r IN
    WITH listed AS (
      SELECT (s->>'ord')::int AS ord, s->>'role' AS role, s->>'tbl' AS tbl, s->>'pred' AS pred
        FROM jsonb_array_elements(c_stores) AS s
    ), fk AS (
      SELECT c.relname::text AS tbl, format('%I = ANY($1)', att.attname) AS pred
        FROM pg_constraint k
        JOIN pg_class c ON c.oid = k.conrelid
        JOIN pg_attribute att ON att.attrelid = k.conrelid AND att.attnum = ANY (k.conkey)
       WHERE k.contype = 'f' AND k.confrelid = 'public.officials'::regclass
    )
    SELECT ord, tbl, pred FROM listed WHERE role = 'refuse'
    UNION ALL
    SELECT 900, fk.tbl, fk.pred FROM fk
     WHERE NOT EXISTS (SELECT 1 FROM listed l WHERE l.tbl = fk.tbl AND l.pred = fk.pred)
    ORDER BY 1, 2
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I WHERE %s', r.tbl, r.pred) INTO v_n USING v_victims;
    IF v_n > 0 THEN v_hits := v_hits || format('%s [%s] %s', r.tbl, r.pred, v_n); END IF;
  END LOOP;
  IF cardinality(v_hits) > 0 THEN
    RAISE EXCEPTION 'FIX-1491: % victim(s) still have rows in the refusal list: %; nothing deleted',
      cardinality(v_victims), array_to_string(v_hits, '; ');
  END IF;

  -- In the list's order: the derived stores, then the edges, then the officials rows.
  FOR r IN
    SELECT s->>'tbl' AS tbl, s->>'pred' AS pred FROM jsonb_array_elements(c_stores) AS s
     WHERE s->>'role' = 'delete' ORDER BY (s->>'ord')::int
  LOOP
    EXECUTE format('DELETE FROM public.%I WHERE %s', r.tbl, r.pred) USING v_victims;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_done := v_done || format('%s=%s', r.tbl, v_n);
    IF r.tbl IN ('entity_connections', 'officials') AND v_n <> cardinality(v_victims) THEN
      RAISE EXCEPTION 'FIX-1491: deleted % rows of %, expected %; rolled back', v_n, r.tbl, cardinality(v_victims);
    END IF;
  END LOOP;

  SELECT (SELECT count(*) FROM public.officials WHERE id = ANY(v_victims))
       + (SELECT count(*) FROM public.entity_connections e
           WHERE e.evidence_source = 'wikidata' AND e.connection_type = 'appointment'
             AND e.from_type = 'official' AND e.metadata->>'position_property' = 'P457') INTO v_n;
  IF v_n <> 0 THEN
    RAISE EXCEPTION 'FIX-1491: % row(s) of the victims are still there after the delete; rolled back', v_n;
  END IF;

  FOR r IN
    SELECT s->>'tbl' AS tbl, s->>'pred' AS pred, s->>'by' AS refreshed_by FROM jsonb_array_elements(c_stores) AS s
     WHERE s->>'role' = 'leave' ORDER BY (s->>'ord')::int
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I WHERE %s', r.tbl, r.pred) INTO v_n USING v_victims;
    IF v_n > 0 THEN v_left := v_left || format('%s=%s (%s)', r.tbl, v_n, r.refreshed_by); END IF;
  END LOOP;

  RAISE NOTICE 'FIX-1491: deleted %', array_to_string(v_done, ' ');
  RAISE NOTICE 'FIX-1491: left for their own refresh: %', COALESCE(NULLIF(array_to_string(v_left, '; '), ''), 'nothing');
END $$;
