-- =============================================================================
-- scripts/fix1469-read-name-tied-rows.sql — FIX-1469, FIX-1534 (cc-490) — the
-- officials rows of another source that a federal post was put on by name.
-- READ-ONLY. ONE statement, one jsonb row.
--
--   node scripts/db-query.mjs --local --raw --timeout 30s --file scripts/fix1469-read-name-tied-rows.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 30s --file scripts/fix1469-read-name-tied-rows.sql
--
-- "A tied row" is an officials row whose metadata.source is none of plum_book,
-- congress_nominations, wikidata_agency_leadership and wikidata_governors, and
-- which holds a plum_id, a congress_nomination_id, or an appointment at an
-- agency from the PLUM Book import or the nominations pass. The keys:
--   read_at   now(), the reading's instant
--   counts    tied rows by kind and tier: rows, active, with each id, with an
--             open post, with no post, with a bioguide, merged, person-linked
--   marks     the active mark over EVERY row of each kind, tied or not: what an
--             untied row of the kind reads
--   rows      one a tied row: its own values, its source keys, `kind` (the
--             source that made it), `source_key` (that source's own id for it, as
--             scripts/fix1469-untie-name-tied-rows.sql computes it), `link` (its
--             person link, if any),
--             `posts` (its appointments at agencies, every source, the record
--             PLUM keeps beside a confirmation included) and `same_name` (the
--             appointee rows of the same name: whose row an untied post would
--             meet)
-- `kind` is read from the row's own key: candidate (metadata.source fec_bulk_*),
-- legislator (openstates_id), council (legistar:*), judge
-- (courtlistener_person_id); member when it carries a bioguide; else other.
-- `merged_into` is asked in both columns: an FEC merge shell keeps it in
-- source_ids, a PLUM Book row in metadata.
-- =============================================================================
WITH edge AS MATERIALIZED (
  SELECT e.id, e.from_id, e.to_id, e.evidence_source, e.occurred_at, e.ended_at, e.metadata,
         COALESCE(a.acronym, a.name) AS agency
    FROM public.entity_connections e
    LEFT JOIN public.agencies a ON a.id = e.to_id
   WHERE e.connection_type = 'appointment' AND e.from_type = 'official' AND e.to_type = 'agency'
), other AS MATERIALIZED (
  SELECT o.id, o.full_name, o.role_title, o.tier, o.is_active, o.term_start, o.term_end, o.district_name, o.party,
         o.source_ids, o.metadata, o.created_at, o.updated_at, o.jurisdiction_id,
         CASE WHEN o.source_ids ? 'congress_gov' THEN 'member'
              WHEN o.metadata ->> 'source' LIKE 'fec\_bulk\_%' THEN 'candidate'
              WHEN o.source_ids ? 'openstates_id' THEN 'legislator'
              WHEN o.source_ids ? 'courtlistener_person_id' THEN 'judge'
              WHEN o.source_ids::text LIKE '%"legistar:%' THEN 'council'
              ELSE 'other' END AS kind,
         COALESCE('bioguide:' || (o.source_ids ->> 'congress_gov'), 'fec:' || (o.source_ids ->> 'fec_candidate_id'),
                  'openstates:' || (o.source_ids ->> 'openstates_id'), 'courtlistener:' || (o.source_ids ->> 'courtlistener_person_id'),
                  (SELECT min(k.key || ':' || k.value) FROM jsonb_each_text(o.source_ids) k WHERE k.key LIKE 'legistar:%'),
                  'fec-merged:' || (o.source_ids ->> 'merged_fec_candidate_ids')) AS source_key,
         COALESCE(o.source_ids ->> 'merged_into', o.metadata ->> 'merged_into') AS merged_into
    FROM public.officials o
   WHERE COALESCE(o.metadata ->> 'source', '') NOT IN ('plum_book', 'congress_nominations', 'wikidata_agency_leadership', 'wikidata_governors')
), tied AS MATERIALIZED (
  SELECT x.*, lower(regexp_replace(btrim(x.full_name), '\s+', ' ', 'g')) AS name_key
    FROM other x
   WHERE x.source_ids ? 'plum_id' OR x.source_ids ? 'congress_nomination_id'
      OR x.id IN (SELECT from_id FROM edge WHERE evidence_source IN ('plum_book', 'congress_nominations'))
), post AS (
  SELECT e.from_id, bool_or(e.ended_at IS NULL) AS open,
         jsonb_agg(jsonb_build_object(
           'edge', e.id, 'agency_id', e.to_id, 'agency', e.agency, 'source', e.evidence_source, 'title', e.metadata ->> 'position_title',
           'type', e.metadata ->> 'appointment_type', 'start', e.occurred_at, 'end', e.ended_at,
           'plum_id', e.metadata ->> 'plum_person_id', 'nomination_id', e.metadata ->> 'congress_nomination_id',
           'beside', e.metadata -> 'plum_book') ORDER BY e.ended_at DESC NULLS FIRST, e.occurred_at DESC NULLS LAST, e.id) AS posts
    FROM edge e JOIN tied t ON t.id = e.from_id GROUP BY e.from_id
), twin AS (
  SELECT t.id, jsonb_agg(jsonb_build_object('id', o.id, 'source', o.metadata ->> 'source', 'title', o.role_title, 'active', o.is_active,
           'agencies', (SELECT jsonb_agg(DISTINCT e.agency) FROM edge e WHERE e.from_id = o.id)) ORDER BY o.metadata ->> 'source', o.id) AS rows
    FROM public.officials o
    JOIN tied t ON t.name_key = lower(regexp_replace(btrim(o.full_name), '\s+', ' ', 'g'))
   WHERE o.metadata ->> 'source' IN ('plum_book', 'congress_nominations', 'wikidata_agency_leadership') GROUP BY t.id
), line AS (
  SELECT t.kind, t.tier, t.is_active, t.full_name, t.id, t.source_ids, t.merged_into IS NOT NULL AS merged,
         COALESCE(p.open, false) AS open, p.from_id IS NOT NULL AS posted, l.official_id IS NOT NULL AS linked,
         jsonb_build_object(
           'id', t.id, 'name', t.full_name, 'title', t.role_title, 'kind', t.kind, 'source', t.metadata ->> 'source', 'source_key', t.source_key, 'tier', t.tier,
           'active', t.is_active, 'state', COALESCE(j.short_name, t.metadata ->> 'state'), 'office_state', t.metadata ->> 'state', 'district', t.district_name,
           'party', t.party, 'term_start', t.term_start, 'term_end', t.term_end, 'source_ids', t.source_ids,
           'election_year', t.metadata -> 'fec_election_yr', 'cycle', t.metadata -> 'cycle', 'merged_into', t.merged_into,
           'created', t.created_at::date, 'updated', t.updated_at::date,
           'link', CASE WHEN l.official_id IS NOT NULL THEN jsonb_build_object('kind', l.evidence_kind, 'ref', l.evidence_ref, 'person', pe.display_name) END,
           'posts', COALESCE(p.posts, '[]'::jsonb), 'same_name', COALESCE(w.rows, '[]'::jsonb)) AS row
    FROM tied t
    LEFT JOIN public.jurisdictions j ON j.id = t.jurisdiction_id
    LEFT JOIN post p ON p.from_id = t.id
    LEFT JOIN twin w ON w.id = t.id
    LEFT JOIN public.official_person_links l ON l.official_id = t.id
    LEFT JOIN public.people pe ON pe.id = l.person_id
), tally AS (
  SELECT kind, tier, jsonb_build_object('kind', kind, 'tier', tier, 'rows', count(*), 'active', count(*) FILTER (WHERE is_active),
           'plum_id', count(*) FILTER (WHERE source_ids ? 'plum_id'), 'nomination_id', count(*) FILTER (WHERE source_ids ? 'congress_nomination_id'),
           'open_post', count(*) FILTER (WHERE open), 'no_post', count(*) FILTER (WHERE NOT posted), 'bioguide', count(*) FILTER (WHERE source_ids ? 'congress_gov'),
           'merged', count(*) FILTER (WHERE merged), 'linked', count(*) FILTER (WHERE linked)) AS n
    FROM line GROUP BY kind, tier
), mark AS (
  SELECT x.kind, jsonb_build_object('kind', x.kind, 'active', x.is_active, 'has_end', x.term_end IS NOT NULL, 'merged', x.merged_into IS NOT NULL,
           'tied', t.id IS NOT NULL, 'rows', count(*)) AS n
    FROM other x LEFT JOIN tied t ON t.id = x.id
   GROUP BY x.kind, x.is_active, x.term_end IS NOT NULL, x.merged_into IS NOT NULL, t.id IS NOT NULL
)
SELECT jsonb_build_object(
  'read_at', now(),
  'counts', (SELECT jsonb_agg(n ORDER BY kind, tier) FROM tally),
  'marks',  (SELECT jsonb_agg(n ORDER BY kind, n::text) FROM mark),
  'rows',   (SELECT COALESCE(jsonb_agg(row ORDER BY kind, full_name, id), '[]'::jsonb) FROM line));
