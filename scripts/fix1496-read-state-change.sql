-- =============================================================================
-- FIX-1496 (cc-400) — READ what the state rule changes in the search index.
-- Read-only; one statement, one jsonb_pretty row with read_at. --timeout 30s.
--
-- rebuild_entity_search_index writes the index's `state` from
-- `o.metadata->>'state'` in its officials statement and `h.metadata->>'state'`
-- in its person statement (20261210002000_fix1488_2_person_search_rows.sql,
-- body 57b6eef5…). FIX-1496's file writes Craig's rule (12-10) in both: the
-- jurisdiction's `short_name` when its type is `state`, `federal_district` or
-- `unincorporated_territory` and it is not synthetic (cc-400 Q2), else the
-- metadata key `state`, else `state_abbr`, each trimmed, empty as NULL. This
-- is apps/civitics/src/lib/official-state.ts officialState()'s order, less
-- the synthetic clause. The `new_state` expression below is the file's own
-- line, with the same aliases (o = the row, oj = its jurisdiction).
--
-- Over the officials statement's WHERE set (active, or a congress_gov key; no
-- merge-shell key), `old` = o.metadata->>'state' as written today and `new` =
-- the rule:
--   rows                 the set's size
--   unchanged            old = new
--   null_to_value        old NULL, new a value: by jurisdiction type and
--                        title class (Senator, Representative, State Senator,
--                        State Representative, Candidate…, other), and by
--                        whether the row is a sitting member (active,
--                        congress_gov, Senator or Representative)
--   value_to_other       old a value, new another value: each named
--   value_to_null        old a value, new NULL: each named
--   empty_key            old an empty or blank string
--   still_null           old and new NULL: by jurisdiction type
--   not_two_caps         new a value that is not two capital letters: named
--   synthetic_kept_null  rows on a synthetic state-type jurisdiction with a
--                        short_name that the rule leaves NULL: by title, with
--                        the short_name
-- persons_header_not_page  for each person person_search_rows() returns whose
--                        header record is not its page row: the page row's
--                        and the header's state by the rule, and the header's
--                        old key (what the person statement writes today)
-- index                  the index as it stands, against the rule: the
--                        switch; official rows; rows whose state differs from
--                        what the rule writes for them (a person's row under
--                        the switch reads its header's), counted and the
--                        first 20 named; sitting members whose own row reads
--                        state NULL
--
-- Plan: officials read once (~37k rows, no predicate index), hash-joined to
-- jurisdictions (~10.5k) and materialized; entity_search_index by kind =
-- 'official' (~33k), materialized; person_search_rows() once (~280 people).
-- No votes, entity_connections or financial_relationships.
--
-- Run (prod from the PRIMARY checkout; EXPLAIN it first):
--   node scripts/db-query.mjs --local --timeout 30s --file scripts/fix1496-read-state-change.sql
--   node scripts/db-query.mjs --prod  --timeout 30s --file <abs path>/scripts/fix1496-read-state-change.sql
-- =============================================================================
WITH r AS MATERIALIZED (
  SELECT o.id, o.full_name, o.role_title, o.is_active,
         o.source_ids ->> 'congress_gov' AS bioguide,
         (o.is_active OR o.source_ids ? 'congress_gov')
           AND NOT (o.source_ids ?| ARRAY['merged_fec_candidate_id', 'merged_fec_candidate_ids', 'merged_into']) AS in_set,
         (o.is_active AND o.source_ids ? 'congress_gov' AND o.role_title IN ('Senator', 'Representative')) AS sitting,
         CASE WHEN o.role_title IN ('Senator', 'Representative', 'State Senator', 'State Representative') THEN o.role_title
              WHEN o.role_title ILIKE 'Candidate%' THEN 'Candidate…'
              ELSE 'other' END AS title_class,
         oj.type::text AS j_type,
         oj.short_name AS j_short,
         oj.is_synthetic AS j_synthetic,
         o.metadata->>'state' AS old_state,
      COALESCE(
        CASE WHEN oj.type::text IN ('state', 'federal_district', 'unincorporated_territory')
                  AND oj.is_synthetic IS NOT TRUE
             THEN NULLIF(btrim(oj.short_name), '') END,
        NULLIF(btrim(o.metadata->>'state'), ''),
        NULLIF(btrim(o.metadata->>'state_abbr'), '')) AS new_state
    FROM public.officials o
    LEFT JOIN public.jurisdictions oj ON oj.id = o.jurisdiction_id
), s AS MATERIALIZED (
  SELECT * FROM r WHERE in_set
), ps AS MATERIALIZED (
  SELECT p.page_official_id, p.header_official_id, p.qualifies, p.former, p.status, p.secondary_label
    FROM public.person_search_rows() p
), sw AS (
  SELECT COALESCE((SELECT value = '{"enabled": true}'::jsonb FROM public.pipeline_state
                    WHERE key = 'search_index_person_rows'), false) AS on_
), x AS MATERIALIZED (
  SELECT e.entity_id, e.display_name, e.status, e.state,
         CASE WHEN sw.on_ AND p.page_official_id IS NOT NULL THEN rh.new_state ELSE ro.new_state END AS want,
         (sw.on_ AND p.page_official_id IS NOT NULL) AS person_row,
         ro.sitting
    FROM public.entity_search_index e
    CROSS JOIN sw
    LEFT JOIN r ro ON ro.id = e.entity_id
    LEFT JOIN ps p ON p.page_official_id = e.entity_id AND p.qualifies
    LEFT JOIN r rh ON rh.id = p.header_official_id
   WHERE e.kind = 'official'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'rows', (SELECT count(*) FROM s),
  'unchanged', (SELECT count(*) FROM s WHERE old_state IS NOT DISTINCT FROM new_state),
  'null_to_value', jsonb_build_object(
     'n', (SELECT count(*) FROM s WHERE old_state IS NULL AND new_state IS NOT NULL),
     'sitting', (SELECT count(*) FROM s WHERE old_state IS NULL AND new_state IS NOT NULL AND sitting),
     'by_j_type_and_title', (SELECT jsonb_agg(jsonb_build_object('j_type', j_type, 'title', title_class,
                                                                 'sitting', sitting, 'n', n)
                                              ORDER BY n DESC, j_type, title_class, sitting)
                               FROM (SELECT coalesce(j_type, '(none)') AS j_type, title_class, sitting, count(*) AS n
                                       FROM s WHERE old_state IS NULL AND new_state IS NOT NULL
                                      GROUP BY 1, 2, 3) g)),
  'value_to_other', jsonb_build_object(
     'n', (SELECT count(*) FROM s WHERE old_state IS NOT NULL AND new_state IS NOT NULL AND old_state <> new_state),
     'rows', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'role', role_title, 'old', old_state,
                                                           'new', new_state, 'j_type', j_type, 'short_name', j_short)
                                        ORDER BY full_name, id), '[]'::jsonb)
                FROM s WHERE old_state IS NOT NULL AND new_state IS NOT NULL AND old_state <> new_state)),
  'value_to_null', jsonb_build_object(
     'n', (SELECT count(*) FROM s WHERE old_state IS NOT NULL AND new_state IS NULL),
     'rows', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'role', role_title, 'old', old_state,
                                                           'j_type', j_type, 'short_name', j_short)
                                        ORDER BY full_name, id), '[]'::jsonb)
                FROM s WHERE old_state IS NOT NULL AND new_state IS NULL)),
  'empty_key', (SELECT count(*) FROM s WHERE btrim(old_state) = ''),
  'still_null', jsonb_build_object(
     'n', (SELECT count(*) FROM s WHERE old_state IS NULL AND new_state IS NULL),
     'by_j_type', (SELECT jsonb_object_agg(j_type, n)
                     FROM (SELECT coalesce(j_type, '(none)') AS j_type, count(*) AS n
                             FROM s WHERE old_state IS NULL AND new_state IS NULL GROUP BY 1) g)),
  'not_two_caps', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', full_name, 'role', role_title,
                                                                'new', new_state, 'j_type', j_type)
                                             ORDER BY full_name, id), '[]'::jsonb)
                     FROM s WHERE new_state IS NOT NULL AND new_state !~ '^[A-Z]{2}$'),
  'synthetic_kept_null', jsonb_build_object(
     'n', (SELECT count(*) FROM s
            WHERE j_synthetic AND j_type IN ('state', 'federal_district', 'unincorporated_territory')
              AND NULLIF(btrim(j_short), '') IS NOT NULL AND new_state IS NULL),
     'by_title', (SELECT jsonb_agg(jsonb_build_object('title', role_title, 'short_name', j_short, 'n', n) ORDER BY n DESC, role_title)
                    FROM (SELECT role_title, j_short, count(*) AS n FROM s
                           WHERE j_synthetic AND j_type IN ('state', 'federal_district', 'unincorporated_territory')
                             AND NULLIF(btrim(j_short), '') IS NOT NULL AND new_state IS NULL
                           GROUP BY 1, 2) g)),
  'persons_header_not_page', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                  'page', pg.full_name, 'page_role', pg.role_title, 'page_active', pg.is_active,
                                  'header_role', hd.role_title, 'header_active', hd.is_active,
                                  'status', p.status, 'label', p.secondary_label, 'qualifies', p.qualifies,
                                  'page_state', pg.new_state, 'header_state', hd.new_state,
                                  'header_old', hd.old_state,
                                  'header_j', hd.j_type || ' ' || coalesce(hd.j_short, '(none)'))
                                  ORDER BY pg.full_name), '[]'::jsonb)
                                FROM ps p
                                JOIN r pg ON pg.id = p.page_official_id
                                JOIN r hd ON hd.id = p.header_official_id
                               WHERE p.header_official_id <> p.page_official_id),
  'index', jsonb_build_object(
     'switch_on', (SELECT on_ FROM sw),
     'official_rows', (SELECT count(*) FROM x),
     'person_rows', (SELECT count(*) FROM x WHERE person_row),
     'would_move', (SELECT count(*) FROM x WHERE state IS DISTINCT FROM want),
     'would_move_by_kind', (SELECT jsonb_object_agg(k, n) FROM (
                              SELECT CASE WHEN state IS NULL THEN 'null_to_value'
                                          WHEN want IS NULL THEN 'value_to_null'
                                          ELSE 'value_to_other' END AS k, count(*) AS n
                                FROM x WHERE state IS DISTINCT FROM want GROUP BY 1) g),
     'would_move_first20', (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', display_name, 'status', status,
                                                                         'state', state, 'want', want, 'person_row', person_row)
                                                      ORDER BY display_name), '[]'::jsonb)
                              FROM (SELECT * FROM x WHERE state IS DISTINCT FROM want ORDER BY display_name, entity_id LIMIT 20) w),
     'sitting_rows', (SELECT count(*) FROM x WHERE sitting),
     'sitting_state_null', (SELECT count(*) FROM x WHERE sitting AND state IS NULL))
)) AS fix1496;
