-- =============================================================================
-- scripts/fix1527-read-after-apply.sql — FIX-1527 (cc-466) — what the store
-- holds before and after agency-leadership's first applied run. READ-ONLY. ONE
-- statement, one jsonb_pretty row, so the two readings lie side by side.
--
--   node scripts/db-query.mjs --local --raw --timeout 30s --file scripts/fix1527-read-after-apply.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 30s --file scripts/fix1527-read-after-apply.sql
--
-- The keys:
--   read_at             now(), the reading's instant
--   switch              the pipeline_state row agency_leadership_apply, or null
--   runs                the pass's last three data_sync_log rows, metadata whole
--   run_day             the UTC day of the newest of them: "the run's day" below
--   heads_active        active officials rows of source
--                       wikidata_agency_leadership that hold a P488 edge: id,
--                       name, role, term_start, agency, the edge's start and end
--   nomination_edges    'congress_nominations' appointment edges to an agency:
--                       total, open, ended_and_current (ended_at set while
--                       metadata.is_current is true: FIX-1529's fault, 0 after
--                       an applied run), is_head
--   ended_by_later      those a later confirmation ended (is_current false with
--                       an end_date): who, when, and the name of the confirmed
--                       head's edge at that agency that starts that day
--   p488_ended_run_day  P488 edges ended on run_day with no end_date: name,
--                       agency, role, the row's is_active, and end_known (false
--                       is the rule's own mark for an end nobody recorded)
--   named_confirmations Rubio's at State and Rollins's at Agriculture, as stored
--   other_congress_ids  stored nomination ids, on rows and on edges, whose
--                       leading Congress is not 119: count, and the first ten
--   nomination_id_rows  officials rows carrying a nomination id, by
--                       metadata.source: rows, active
--   nomination_id_other each such row whose source is neither
--                       congress_nominations nor plum_book, with its role and
--                       the post its edge holds (FIX-1534)
--   statute_rows        the P457 rows, FIX-1491's: rows, active, their edges
--                       and open edges, the newest updated_at and derived_at,
--                       and a hash of the rows' and edges' values
--   linked              each person with a linked record that is an agency
--                       head's row, carries a nomination id or holds an
--                       appointment edge to an agency: the page header now
--                       (person_search_rows()) and the records it is made from
-- =============================================================================
WITH edge AS MATERIALIZED (
  SELECT e.id, e.from_id, e.to_id, e.evidence_source, e.strength,
         e.occurred_at, e.ended_at, e.derived_at, e.metadata,
         COALESCE(a.acronym, a.name) AS agency
    FROM public.entity_connections e
    LEFT JOIN public.agencies a ON a.id = e.to_id
   WHERE e.evidence_source IN ('wikidata', 'congress_nominations')
     AND e.connection_type = 'appointment'
     AND e.from_type = 'official' AND e.to_type = 'agency'
), noms AS (
  SELECT edge.*, o.full_name, edge.metadata ->> 'is_current' = 'true' AS is_current,
         edge.metadata ->> 'is_head' = 'true' AS is_head
    FROM edge LEFT JOIN public.officials o ON o.id = edge.from_id
   WHERE edge.evidence_source = 'congress_nominations'
), wiki AS (
  SELECT edge.*, o.full_name, o.role_title, o.is_active, o.term_start, o.term_end,
         o.updated_at, o.metadata ->> 'source' AS row_source,
         edge.metadata ->> 'position_property' AS prop
    FROM edge JOIN public.officials o ON o.id = edge.from_id
   WHERE edge.evidence_source = 'wikidata'
), runs AS (
  SELECT d.started_at, d.completed_at, d.status, d.rows_inserted,
         d.rows_updated, d.rows_failed, d.error_message, d.metadata
    FROM public.data_sync_log d
   WHERE d.pipeline = 'agency_leadership'
   ORDER BY d.started_at DESC
   LIMIT 3
), run_day AS (
  SELECT (max(started_at) AT TIME ZONE 'UTC')::date AS d FROM runs
), later AS (
  SELECT e.agency, e.full_name, e.occurred_at, e.ended_at,
         (SELECT string_agg(DISTINCT x.full_name, ' / ')
            FROM noms x
           WHERE x.to_id = e.to_id AND x.is_head AND x.from_id <> e.from_id
             AND x.occurred_at = e.ended_at) AS ended_by
    FROM noms e
   WHERE NOT COALESCE(e.is_current, false)
     AND e.metadata ->> 'end_date' IS NOT NULL
), carry AS MATERIALIZED (
  SELECT o.id, o.full_name, o.role_title, o.is_active,
         o.metadata ->> 'source' AS source,
         o.source_ids ->> 'congress_nomination_id' AS nomination_id
    FROM public.officials o
   WHERE o.source_ids ->> 'congress_nomination_id' IS NOT NULL
), foreign_ids AS (
  SELECT 'row' AS held_by, c.full_name AS name, c.nomination_id FROM carry c
   WHERE split_part(c.nomination_id, '-', 1) <> '119'
  UNION ALL
  SELECT 'edge', n.full_name, n.metadata ->> 'congress_nomination_id' FROM noms n
   WHERE split_part(n.metadata ->> 'congress_nomination_id', '-', 1) <> '119'
), statute AS (
  SELECT * FROM wiki WHERE prop = 'P457'
), link AS MATERIALIZED (
  SELECT l.person_id, l.official_id, o.full_name, o.role_title, o.is_active, o.tier,
         o.term_start, o.metadata ->> 'cycle' AS cycle, o.metadata ->> 'source' AS source,
         o.source_ids ->> 'congress_nomination_id' AS nomination_id,
         EXISTS (SELECT 1 FROM public.entity_connections e
                  WHERE e.from_type = 'official' AND e.from_id = l.official_id
                    AND e.to_type = 'agency' AND e.connection_type = 'appointment') AS appointed
    FROM public.official_person_links l
    JOIN public.officials o ON o.id = l.official_id
), near AS (
  SELECT DISTINCT person_id FROM link
   WHERE appointed OR nomination_id IS NOT NULL OR source = 'wikidata_agency_leadership'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'switch', (SELECT to_jsonb(p) FROM public.pipeline_state p WHERE p.key = 'agency_leadership_apply'),
  'runs', (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.started_at DESC), '[]'::jsonb) FROM runs r),
  'run_day', (SELECT d FROM run_day),
  'heads_active', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                            'id', w.from_id, 'full_name', w.full_name, 'role_title', w.role_title,
                            'term_start', w.term_start, 'agency', w.agency,
                            'edge_start', w.occurred_at, 'edge_end', w.ended_at)
                          ORDER BY w.agency, w.full_name), '[]'::jsonb)
                     FROM wiki w
                    WHERE w.prop = 'P488' AND w.is_active AND w.row_source = 'wikidata_agency_leadership'),
  'nomination_edges', (SELECT jsonb_build_object(
                         'total', count(*),
                         'open', count(*) FILTER (WHERE ended_at IS NULL),
                         'ended_and_current', count(*) FILTER (WHERE is_current AND ended_at IS NOT NULL),
                         'is_head', count(*) FILTER (WHERE is_head)) FROM noms),
  'ended_by_later', (SELECT COALESCE(jsonb_agg(to_jsonb(l) ORDER BY l.agency, l.full_name), '[]'::jsonb) FROM later l),
  'p488_ended_run_day', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                  'agency', w.agency, 'full_name', w.full_name, 'role_title', w.role_title,
                                  'is_active', w.is_active, 'end_known', w.metadata -> 'end_known')
                                ORDER BY w.agency, w.full_name), '[]'::jsonb)
                           FROM wiki w
                          WHERE w.prop = 'P488' AND w.ended_at = (SELECT d FROM run_day)
                            AND w.metadata ->> 'end_date' IS NULL),
  'named_confirmations', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                   'agency', n.agency, 'official_id', n.from_id, 'full_name', n.full_name,
                                   'position_title', n.metadata ->> 'position_title',
                                   'nomination_id', n.metadata ->> 'congress_nomination_id',
                                   'occurred_at', n.occurred_at, 'ended_at', n.ended_at, 'is_head', n.is_head)
                                 ORDER BY n.agency), '[]'::jsonb)
                            FROM noms n
                           WHERE (n.agency = 'DOS' AND n.full_name ILIKE '%rubio%')
                              OR (n.agency = 'USDA' AND n.full_name ILIKE '%rollins%')),
  'other_congress_ids', (SELECT jsonb_build_object('n', count(*), 'first_ten', COALESCE((
                                  SELECT jsonb_agg(to_jsonb(t)) FROM (
                                    SELECT * FROM foreign_ids ORDER BY held_by, nomination_id LIMIT 10) t), '[]'::jsonb))
                           FROM foreign_ids),
  'nomination_id_rows', (SELECT COALESCE(jsonb_object_agg(s.source, jsonb_build_object('rows', s.n, 'active', s.active)), '{}'::jsonb)
                           FROM (SELECT COALESCE(source, 'no_source') AS source, count(*) AS n,
                                        count(*) FILTER (WHERE is_active) AS active
                                   FROM carry GROUP BY 1) s),
  'nomination_id_other', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                   'id', c.id, 'full_name', c.full_name, 'role_title', c.role_title,
                                   'is_active', c.is_active, 'source', c.source, 'nomination_id', c.nomination_id,
                                   'posts', (SELECT jsonb_agg(jsonb_build_object(
                                                      'agency', n.agency, 'post', n.metadata ->> 'position_title',
                                                      'occurred_at', n.occurred_at, 'ended_at', n.ended_at)
                                                    ORDER BY n.occurred_at)
                                               FROM noms n WHERE n.from_id = c.id))
                                 ORDER BY c.source, c.full_name), '[]'::jsonb)
                            FROM (SELECT * FROM carry
                                   WHERE COALESCE(source, '') NOT IN ('congress_nominations', 'plum_book')
                                   ORDER BY full_name LIMIT 100) c),
  'statute_rows', (SELECT jsonb_build_object(
                     'rows', count(DISTINCT s.from_id),
                     'active', count(DISTINCT s.from_id) FILTER (WHERE s.is_active),
                     'edges', count(*), 'edges_open', count(*) FILTER (WHERE s.ended_at IS NULL),
                     'newest_updated_at', max(s.updated_at), 'newest_derived_at', max(s.derived_at),
                     'hash', md5(string_agg(concat_ws('|', s.from_id, s.full_name, s.role_title, s.is_active,
                                                      s.term_start, s.term_end, s.strength, s.occurred_at,
                                                      s.ended_at, s.metadata), E'\n' ORDER BY s.id)))
                     FROM statute s),
  'linked', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                      'person_id', k.person_id, 'page_official_id', r.page_official_id,
                      'header', r.secondary_label, 'also', r.also_records,
                      'records', (SELECT jsonb_agg(to_jsonb(x) - 'person_id' ORDER BY x.official_id)
                                    FROM link x WHERE x.person_id = k.person_id))
                    ORDER BY r.secondary_label, k.person_id), '[]'::jsonb)
               FROM near k
               LEFT JOIN public.person_search_rows() r ON r.person_id = k.person_id)
));
