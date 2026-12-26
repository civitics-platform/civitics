-- =============================================================================
-- scripts/fix1551-read-governors.sql — FIX-1551 (cc-482) — what the store holds
-- of the governors, before and after an applied run of the pass.
-- READ-ONLY. ONE statement, one jsonb_pretty row, so two readings lie side by
-- side.
--
--   node scripts/db-query.mjs --local --raw --timeout 30s --file scripts/fix1551-read-governors.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 30s --file scripts/fix1551-read-governors.sql
--
-- "A governor's row" is an officials row whose metadata.source is
-- wikidata_governors; "a jurisdiction" is one of the 56 the pass asks for (the
-- fifty states, the District, the five territories). The keys:
--   read_at          now(), the reading's instant
--   switch           the pipeline_state row governors_apply, or null
--   runs             the pass's last three data_sync_log rows, metadata whole:
--                    plan.held and held (a change waiting for a second day),
--                    answers (what the next day's run compares with)
--   counts           jurisdictions; governors' rows, and the active of them;
--                    executive bodies in the 56
--   governors        every governor's row by state: name, party, active, start,
--                    end, the office's id, the Q id, the row's id
--   offices          every executive body by jurisdiction, with its slug
--   nobody           jurisdictions with no active governor's row
--   two_active       jurisdictions with two or more
--   two_offices      jurisdictions with two or more executive bodies
--   office_missing   governors' rows with no office, or one of another place
--   other_ids        governors' rows whose source_ids hold a key but wikidata_id:
--                    another pass has reached the row. None
--   edges            entity_connections from or to a governor's row, by source.
--                    None: no pass gives one a post, a donor or a nonprofit
--   same_name_changed  rows of any other source changed in the last hour that
--                    carry a governor's name: a run of this pass writes none
-- =============================================================================
WITH place AS MATERIALIZED (
  SELECT j.id, j.short_name AS state
    FROM public.jurisdictions j
   WHERE j.type IN ('state', 'federal_district', 'unincorporated_territory') AND NOT j.is_synthetic AND j.is_active
), gov AS MATERIALIZED (
  SELECT o.id, o.jurisdiction_id, j.short_name AS state, o.full_name, o.role_title, o.party, o.is_active, o.term_start, o.term_end,
         o.governing_body_id, o.source_ids, o.created_at, o.updated_at
    FROM public.officials o LEFT JOIN public.jurisdictions j ON j.id = o.jurisdiction_id
   WHERE o.metadata ->> 'source' = 'wikidata_governors'
), office AS MATERIALIZED (
  SELECT b.id, b.jurisdiction_id, j.short_name AS state, b.name, b.slug, b.is_active
    FROM public.governing_bodies b LEFT JOIN public.jurisdictions j ON j.id = b.jurisdiction_id
   WHERE b.type = 'executive'
), run AS (
  SELECT d.started_at, d.completed_at, d.status, d.rows_inserted, d.rows_updated, d.rows_failed, d.error_message, d.metadata
    FROM public.data_sync_log d WHERE d.pipeline = 'governors'
   ORDER BY d.started_at DESC LIMIT 3
), edge AS (
  SELECT g.state, g.full_name, e.id, e.connection_type, e.evidence_source, 'from' AS side
    FROM gov g JOIN public.entity_connections e ON e.from_type = 'official' AND e.from_id = g.id
  UNION ALL
  SELECT g.state, g.full_name, e.id, e.connection_type, e.evidence_source, 'to'
    FROM gov g JOIN public.entity_connections e ON e.to_type = 'official' AND e.to_id = g.id
), touched AS (
  SELECT o.id, o.full_name, o.role_title, o.metadata ->> 'source' AS source, o.updated_at
    FROM public.officials o
   WHERE o.updated_at > now() - interval '1 hour'
     AND o.metadata ->> 'source' IS DISTINCT FROM 'wikidata_governors'
     AND lower(o.full_name) IN (SELECT lower(g.full_name) FROM gov g)
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'switch', (SELECT jsonb_build_object('value', ps.value, 'updated_at', ps.updated_at) FROM public.pipeline_state ps WHERE ps.key = 'governors_apply'),
  'runs', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.started_at DESC) FROM run r),
  'counts', jsonb_build_object(
    'jurisdictions', (SELECT count(*) FROM place),
    'rows', (SELECT count(*) FROM gov), 'active', (SELECT count(*) FROM gov WHERE is_active),
    'offices', (SELECT count(*) FROM office o WHERE o.jurisdiction_id IN (SELECT id FROM place))),
  'governors', (SELECT jsonb_agg(jsonb_build_object('state', g.state, 'name', g.full_name, 'role', g.role_title, 'party', g.party, 'active', g.is_active,
                 'start', g.term_start, 'end', g.term_end, 'office', g.governing_body_id, 'qid', g.source_ids ->> 'wikidata_id', 'id', g.id) ORDER BY g.state, g.term_start, g.id) FROM gov g),
  'offices', (SELECT jsonb_agg(jsonb_build_object('state', o.state, 'name', o.name, 'slug', o.slug, 'active', o.is_active, 'id', o.id) ORDER BY o.state, o.id) FROM office o),
  'nobody', (SELECT COALESCE(jsonb_agg(p.state ORDER BY p.state), '[]') FROM place p WHERE NOT EXISTS (SELECT 1 FROM gov g WHERE g.jurisdiction_id = p.id AND g.is_active)),
  'two_active', (SELECT COALESCE(jsonb_agg(x.state ORDER BY x.state), '[]') FROM (SELECT g.state FROM gov g WHERE g.is_active GROUP BY g.state HAVING count(*) > 1) x),
  'two_offices', (SELECT COALESCE(jsonb_agg(x.state ORDER BY x.state), '[]') FROM (SELECT o.state FROM office o GROUP BY o.state HAVING count(*) > 1) x),
  'office_missing', (SELECT COALESCE(jsonb_agg(g.state || ' ' || g.full_name ORDER BY g.state), '[]') FROM gov g
                      WHERE NOT EXISTS (SELECT 1 FROM office o WHERE o.id = g.governing_body_id AND o.jurisdiction_id = g.jurisdiction_id)),
  'other_ids', (SELECT COALESCE(jsonb_agg(jsonb_build_object('state', g.state, 'name', g.full_name, 'source_ids', g.source_ids) ORDER BY g.state), '[]') FROM gov g WHERE g.source_ids - 'wikidata_id' <> '{}'::jsonb),
  'edges', jsonb_build_object('count', (SELECT count(*) FROM edge),
             'first', (SELECT COALESCE(jsonb_agg(to_jsonb(x)), '[]') FROM (SELECT * FROM edge ORDER BY state, evidence_source, id LIMIT 40) x)),
  'same_name_changed', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.full_name, t.id), '[]') FROM touched t)
));
