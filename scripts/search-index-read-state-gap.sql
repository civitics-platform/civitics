-- =============================================================================
-- search-index state gap (cc-392 B3) — READ how many officials the search
-- index carries with no `state`, and why. Read-only; one statement, one
-- jsonb_pretty row with read_at. --timeout 30s.
--
-- Why a new file: no committed read counts officials.metadata->>'state'
-- against the jurisdiction the row points at, nor the index's NULL states.
-- rebuild_entity_search_index (live body 20261201001000, and both officials
-- statements of supabase/held/fix1488_person_search_rows.sql) writes the
-- index's `state` from `o.metadata->>'state'` alone, with no fallback to
-- `oj` (public.jurisdictions on officials.jurisdiction_id), which it already
-- joins for jurisdiction_level. Only the FEC bulk writers set that key, so a
-- sitting member whose row carries no FEC bulk metadata reads `state` NULL in
-- entity_search_index, and get_browse_page / get_browse_facets' State filter
-- and facet (e.state) leave them out. The directory and the person page read
-- jurisdictions and are right. FIX-550 fixed the same gap for the graph's
-- group route (its gb path) alone.
--
-- Cowork's clone read (postgres-local, 04:30Z 12-10), printed beside this
-- file's own clone run in the cc-392 report: 248 of 537 active Senator /
-- Representative congress_gov rows have no key (47 senators, 201
-- representatives); all 248 have a two-letter short_name (243 state, 1
-- federal_district, 4 territory); of the 289 with the key, 0 differ from the
-- short_name; 2 of 186 inactive congress_gov rows have none; 248 active
-- member rows read state NULL in the index.
--
-- Reads:
--   (i)   members        active congress_gov rows whose role_title is Senator
--                        or Representative: the count; how many have no
--                        metadata->>'state', by role; of those, by their
--                        jurisdiction's type, how many have a short_name of
--                        two capital letters, and how many carry
--                        metadata->>'state_abbr' instead (the key
--                        my-representatives and profile/districts filter on);
--                        how many carry state_abbr, and district, at all;
--                        the key's `source` among the rows that have it; of
--                        the rows that have the key, how many differ from the
--                        short_name, named.
--   (ii)  inactive       the same two counts (rows, no key) for inactive
--                        congress_gov rows, and by role.
--   (iii) index          entity_search_index rows of kind 'official' with
--                        state NULL, by status, chamber and primary_source,
--                        beside each group's total; the first ten active
--                        senators among them, named.
--   (iv)  others         active officials with no congress_gov id and no
--                        metadata->>'state' that the rebuild indexes (its
--                        WHERE: not a merge stub), by primary_source as the
--                        rebuild derives it and by their jurisdiction's type,
--                        with how many have a two-letter short_name.
--   named                Schiff S001150, Schumer S000148, Cruz C001098,
--                        Durbin D000563, Warnock W000790, Gallego G000574:
--                        metadata state, the jurisdiction's short_name and
--                        type, the index's state.
--
-- Plan: officials read once (no index on the predicates; ~39k rows),
-- materialized with its jurisdiction (by jurisdictions_pkey or a hash of the
-- small table); entity_search_index by its kind (entity_search_index_pkey /
-- a (kind, …) index on kind = 'official'), materialized. No votes,
-- entity_connections, financial_relationships or external_source_refs.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/search-index-read-state-gap.sql
-- =============================================================================
WITH o AS MATERIALIZED (
  SELECT o.id, o.full_name, o.role_title, o.is_active,
         o.source_ids ->> 'congress_gov'          AS bioguide,
         (o.source_ids ? 'congress_gov')          AS has_cg,
         NULLIF(o.metadata ->> 'state', '')       AS meta_state,
         NULLIF(o.metadata ->> 'state_abbr', '')  AS meta_state_abbr,
         NULLIF(o.metadata ->> 'district', '')    AS meta_district,
         o.metadata ->> 'source'                  AS meta_source,
         CASE WHEN o.source_ids ? 'congress_gov' OR o.source_ids ? 'bioguide_id' THEN 'congress.gov'
              WHEN o.source_ids ? 'openstates' THEN 'openstates' ELSE NULL END AS primary_source,
         (o.source_ids ?| ARRAY['merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into']) AS merge_stub,
         oj.type::text                            AS j_type,
         oj.short_name                            AS j_short,
         (oj.short_name ~ '^[A-Z]{2}$')           AS j_two
    FROM public.officials o
    LEFT JOIN public.jurisdictions oj ON oj.id = o.jurisdiction_id
   WHERE o.is_active OR o.source_ids ? 'congress_gov'
), m AS MATERIALIZED (
  SELECT * FROM o WHERE o.is_active AND o.has_cg AND o.role_title IN ('Senator', 'Representative')
), x AS MATERIALIZED (
  SELECT e.entity_id, e.state, e.status, e.chamber, e.primary_source, e.display_name
    FROM public.entity_search_index e
   WHERE e.kind = 'official'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'i_members', jsonb_build_object(
    'active_rows', (SELECT count(*) FROM m),
    'by_role', (SELECT jsonb_object_agg(role_title, n) FROM (SELECT role_title, count(*) AS n FROM m GROUP BY 1) s),
    'no_key', (SELECT count(*) FROM m WHERE meta_state IS NULL),
    'no_key_by_role', (SELECT jsonb_object_agg(role_title, n) FROM (
                         SELECT role_title, count(*) AS n FROM m WHERE meta_state IS NULL GROUP BY 1) s),
    'no_key_by_j_type', (SELECT jsonb_object_agg(coalesce(j_type, '(none)'), jsonb_build_object('n', n, 'two_letter_short_name', two)) FROM (
                           SELECT j_type, count(*) AS n, count(*) FILTER (WHERE j_two) AS two
                             FROM m WHERE meta_state IS NULL GROUP BY 1) s),
    'no_key_two_letter_short_name', (SELECT count(*) FROM m WHERE meta_state IS NULL AND j_two),
    'no_key_with_state_abbr', (SELECT count(*) FROM m WHERE meta_state IS NULL AND meta_state_abbr IS NOT NULL),
    'with_state_abbr', (SELECT count(*) FROM m WHERE meta_state_abbr IS NOT NULL),
    'with_district', (SELECT count(*) FROM m WHERE meta_district IS NOT NULL),
    'with_key', (SELECT count(*) FROM m WHERE meta_state IS NOT NULL),
    'with_key_by_source', (SELECT jsonb_object_agg(coalesce(meta_source, '(none)'), n) FROM (
                             SELECT meta_source, count(*) AS n FROM m WHERE meta_state IS NOT NULL GROUP BY 1) s),
    'with_key_differs_n', (SELECT count(*) FROM m WHERE meta_state IS NOT NULL AND meta_state IS DISTINCT FROM j_short),
    'with_key_differs', (SELECT jsonb_agg(jsonb_build_object('bioguide', bioguide, 'name', full_name, 'role', role_title,
                                                             'meta_state', meta_state, 'short_name', j_short, 'j_type', j_type) ORDER BY bioguide)
                           FROM m WHERE meta_state IS NOT NULL AND meta_state IS DISTINCT FROM j_short)
  ),
  'ii_inactive', jsonb_build_object(
    'rows', (SELECT count(*) FROM o WHERE NOT is_active AND has_cg),
    'no_key', (SELECT count(*) FROM o WHERE NOT is_active AND has_cg AND meta_state IS NULL),
    'by_role', (SELECT jsonb_object_agg(coalesce(role_title, '(none)'), jsonb_build_object('n', n, 'no_key', nk)) FROM (
                  SELECT role_title, count(*) AS n, count(*) FILTER (WHERE meta_state IS NULL) AS nk
                    FROM o WHERE NOT is_active AND has_cg GROUP BY 1) s)
  ),
  'iii_index', jsonb_build_object(
    'official_rows', (SELECT count(*) FROM x),
    'state_null', (SELECT count(*) FROM x WHERE state IS NULL),
    'groups', (SELECT jsonb_agg(jsonb_build_object('status', status, 'chamber', chamber, 'primary_source', primary_source,
                                                   'total', n, 'state_null', nn) ORDER BY status, chamber NULLS LAST, primary_source NULLS LAST)
                 FROM (SELECT status, chamber, primary_source, count(*) AS n, count(*) FILTER (WHERE state IS NULL) AS nn
                         FROM x GROUP BY 1, 2, 3) s),
    'active_senators_state_null', (SELECT count(*) FROM x WHERE state IS NULL AND status = 'active' AND chamber = 'senate'),
    'active_senators_state_null_first10', (SELECT jsonb_agg(display_name ORDER BY display_name) FROM (
                                             SELECT display_name FROM x WHERE state IS NULL AND status = 'active' AND chamber = 'senate'
                                              ORDER BY display_name LIMIT 10) s)
  ),
  'iv_others', jsonb_build_object(
    'rows', (SELECT count(*) FROM o WHERE is_active AND NOT has_cg AND NOT merge_stub AND meta_state IS NULL),
    'groups', (SELECT jsonb_agg(jsonb_build_object('primary_source', primary_source, 'j_type', j_type, 'n', n,
                                                   'two_letter_short_name', two) ORDER BY n DESC)
                 FROM (SELECT primary_source, j_type, count(*) AS n, count(*) FILTER (WHERE j_two) AS two
                         FROM o WHERE is_active AND NOT has_cg AND NOT merge_stub AND meta_state IS NULL GROUP BY 1, 2) s)
  ),
  'named', (SELECT jsonb_agg(jsonb_build_object('bioguide', w.bg, 'name', o.full_name, 'role', o.role_title, 'active', o.is_active,
                                                'meta_state', o.meta_state, 'short_name', o.j_short, 'j_type', o.j_type,
                                                'index_state', x.state, 'index_status', x.status) ORDER BY w.ord)
              FROM unnest(ARRAY['S001150', 'S000148', 'C001098', 'D000563', 'W000790', 'G000574']) WITH ORDINALITY AS w(bg, ord)
              LEFT JOIN o ON o.bioguide = w.bg
              LEFT JOIN x ON x.entity_id = o.id)
)) AS b3;
