-- =============================================================================
-- scripts/read-agency-leadership-evidence.sql — what the store holds about who
-- heads each agency (cc-457 Item 1, for FIX-1527). READ-ONLY. ONE statement,
-- one jsonb_pretty row.
--
--   node scripts/db-query.mjs --local --raw --timeout 30s --file scripts/read-agency-leadership-evidence.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 30s --file scripts/read-agency-leadership-evidence.sql
--
-- Its row, saved as printed, is the --store input of
-- packages/data/src/scripts/agency-heads-evidence.ts, which asks Wikidata and
-- scores the rules. This file reads; it judges nothing.
--
-- The writer is packages/data/src/pipelines/agency-leadership/index.ts. Pass 1
-- (Wikidata) writes officials with metadata.source 'wikidata_agency_leadership'
-- and appointment edges with evidence_source 'wikidata'. Pass 2 (Congress.gov
-- nominations) writes appointment edges with evidence_source
-- 'congress_nominations'.
--
-- The keys:
--   read_at      now(), the reading's instant
--   agencies     every federal agency with a wikidata_id, the pipeline's own
--                list: id, acronym, name, wikidata_id
--   heads        every officials row of the Wikidata pass, active or not: id,
--                full_name, role_title, is_active, updated_at, qid
--                (source_ids.wikidata_id), linked = it is in
--                official_person_links, person_page = the person's page row's
--                full_name; edges = its 'wikidata' appointment edges (agency
--                acronym, agency_id, occurred_at, ended_at, is_current =
--                metadata.is_current, strength, position_property, derived_at)
--   nominations  every 'congress_nominations' appointment edge at an agency in
--                agencies: agency acronym, agency_id, official_id, name,
--                position_title, occurred_at, ended_at, is_current, strength,
--                derived_at
--   edge_counts  per source: edges, open (ended_at IS NULL), is_current_true
--                (metadata.is_current), is_current_true_and_ended, and
--                ended_days, the five commonest ended_at days with their counts
--   runs         the pipeline's last five data_sync_log rows
--
-- The institution page reads metadata.is_current and strength, never ended_at,
-- so the two are printed side by side here.
-- =============================================================================
WITH ag AS MATERIALIZED (
  SELECT a.id, a.acronym, a.name, a.wikidata_id
    FROM public.agencies a
   WHERE a.agency_type = 'federal'
     AND a.wikidata_id IS NOT NULL
), ec AS MATERIALIZED (
  SELECT e.from_id, e.from_type, e.to_id, e.to_type, e.evidence_source,
         e.occurred_at, e.ended_at, e.strength, e.derived_at,
         e.metadata ->> 'is_current' = 'true' AS is_current,
         e.metadata ->> 'position_title' AS position_title,
         e.metadata ->> 'position_property' AS position_property
    FROM public.entity_connections e
   WHERE e.evidence_source IN ('wikidata', 'congress_nominations')
     AND e.connection_type = 'appointment'
), src AS MATERIALIZED (
  SELECT o.id, o.full_name, o.role_title, o.is_active, o.updated_at,
         o.source_ids ->> 'wikidata_id' AS qid,
         l.person_id IS NOT NULL AS linked, po.full_name AS person_page
    FROM public.officials o
    LEFT JOIN public.official_person_links l ON l.official_id = o.id
    LEFT JOIN public.people p ON p.id = l.person_id
    LEFT JOIN public.officials po ON po.id = p.primary_official_id
   WHERE o.metadata ->> 'source' = 'wikidata_agency_leadership'
), head_edges AS (
  SELECT ec.from_id,
         jsonb_agg(jsonb_build_object(
             'agency', a.acronym, 'agency_id', ec.to_id,
             'occurred_at', ec.occurred_at, 'ended_at', ec.ended_at,
             'is_current', ec.is_current, 'strength', ec.strength,
             'position_property', ec.position_property,
             'derived_at', ec.derived_at)
           ORDER BY a.acronym, ec.occurred_at) AS edges
    FROM ec
    LEFT JOIN public.agencies a ON a.id = ec.to_id
   WHERE ec.evidence_source = 'wikidata'
     AND ec.from_type = 'official' AND ec.to_type = 'agency'
   GROUP BY ec.from_id
), noms AS (
  SELECT ag.acronym, ec.to_id, ec.from_id, o.full_name, ec.position_title,
         ec.occurred_at, ec.ended_at, ec.is_current, ec.strength, ec.derived_at
    FROM ec
    JOIN ag ON ag.id = ec.to_id
    LEFT JOIN public.officials o ON o.id = ec.from_id
   WHERE ec.evidence_source = 'congress_nominations'
     AND ec.from_type = 'official' AND ec.to_type = 'agency'
), days AS (
  SELECT evidence_source, ended_at, count(*) AS n,
         row_number() OVER (PARTITION BY evidence_source
                                ORDER BY count(*) DESC, ended_at DESC) AS rn
    FROM ec
   WHERE ended_at IS NOT NULL
   GROUP BY evidence_source, ended_at
), counts AS (
  SELECT evidence_source,
         count(*) AS edges,
         count(*) FILTER (WHERE ended_at IS NULL) AS open,
         count(*) FILTER (WHERE is_current) AS is_current_true,
         count(*) FILTER (WHERE is_current AND ended_at IS NOT NULL) AS is_current_true_and_ended
    FROM ec
   GROUP BY evidence_source
), runs AS (
  SELECT d.started_at, d.completed_at, d.status, d.rows_inserted,
         d.rows_updated, d.rows_failed, d.error_message, d.metadata
    FROM public.data_sync_log d
   WHERE d.pipeline = 'agency_leadership'
   ORDER BY d.started_at DESC
   LIMIT 5
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'agencies', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'id', ag.id, 'acronym', ag.acronym, 'name', ag.name,
                        'wikidata_id', ag.wikidata_id)
                      ORDER BY ag.acronym, ag.name), '[]'::jsonb)
                 FROM ag),
  'heads', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'id', s.id, 'full_name', s.full_name, 'role_title', s.role_title,
                     'is_active', s.is_active, 'updated_at', s.updated_at, 'qid', s.qid,
                     'linked', s.linked, 'person_page', s.person_page,
                     'edges', COALESCE(h.edges, '[]'::jsonb))
                   ORDER BY s.role_title, s.is_active DESC, s.full_name, s.id), '[]'::jsonb)
              FROM src s
              LEFT JOIN head_edges h ON h.from_id = s.id),
  'nominations', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                           'agency', n.acronym, 'agency_id', n.to_id,
                           'official_id', n.from_id, 'name', n.full_name,
                           'position_title', n.position_title,
                           'occurred_at', n.occurred_at, 'ended_at', n.ended_at,
                           'is_current', n.is_current, 'strength', n.strength,
                           'derived_at', n.derived_at)
                         ORDER BY n.acronym, n.occurred_at, n.full_name), '[]'::jsonb)
                    FROM noms n),
  'edge_counts', (SELECT COALESCE(jsonb_object_agg(c.evidence_source, jsonb_build_object(
                           'edges', c.edges, 'open', c.open,
                           'is_current_true', c.is_current_true,
                           'is_current_true_and_ended', c.is_current_true_and_ended,
                           'ended_days', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                                   'day', d.ended_at, 'n', d.n) ORDER BY d.rn), '[]'::jsonb)
                                            FROM days d
                                           WHERE d.evidence_source = c.evidence_source
                                             AND d.rn <= 5))), '{}'::jsonb)
                    FROM counts c),
  'runs', (SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY r.started_at DESC), '[]'::jsonb) FROM runs r)
));
