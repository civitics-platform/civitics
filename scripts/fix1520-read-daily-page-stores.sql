-- =============================================================================
-- fix1520-read-daily-page-stores (cc-504) — READ whether the 06:00Z daily owns
-- the four page stores (FIX-1520) and whether search gives the District and the
-- territories a level (FIX-1558). Read-only; one statement, one jsonb_pretty
-- row with read_at. The same file is read before the push, after it, and after
-- the first daily that ran the new bodies.
--
-- Reads:
--   md5        md5(prosrc) of the two bodies the push replaces and of the four
--              refreshers (whose bodies cc-504 does not edit).
--   acl        the two bodies' grants, SET clauses and SECURITY DEFINER.
--   head       the newest three migration versions.
--   stores     per store: rows, oldest / newest refreshed_at, and for the three
--              caches `not_a_target`, the rows whose place the refresher no
--              longer visits. The caches upsert and never delete, so such a row
--              keeps its last payload. Counted here, not repaired (cc-504 D).
--   dailies    the newest three daily rows of refresh_derived_mvs: status,
--              start, end, units, units_ok, elapsed, unit_seconds, skipped,
--              error.
--   index      pipeline_state.entity_search_index: when the index was built.
--   null_level_officials   officials' index rows with no level, whole index.
--   levels     index rows on the District and the five territories, by kind,
--              place and level.
--   heads      their mayors and governors, as the index prints them.
--
-- Run: node scripts/db-query.mjs --local|--prod --timeout 30s --file scripts/fix1520-read-daily-page-stores.sql
-- =============================================================================
WITH places AS (
  SELECT j.id, j.short_name, j.type::text AS type
    FROM public.jurisdictions j
   WHERE j.type::text IN ('federal_district', 'unincorporated_territory')
),
rows_there AS (
  SELECT 'official' AS kind, p.short_name, e.jurisdiction_level AS level, e.display_name, e.secondary_label, e.state
    FROM places p
    JOIN public.officials o ON o.jurisdiction_id = p.id
    JOIN public.entity_search_index e ON e.kind = 'official' AND e.entity_id = o.id
  UNION ALL
  SELECT 'institution', p.short_name, e.jurisdiction_level, e.display_name, e.secondary_label, e.state
    FROM places p
    JOIN public.governing_bodies g ON g.jurisdiction_id = p.id
    JOIN public.entity_search_index e ON e.kind = 'institution' AND e.entity_id = g.id
  UNION ALL
  SELECT 'jurisdiction', p.short_name, e.jurisdiction_level, e.display_name, e.secondary_label, e.state
    FROM places p
    JOIN public.entity_search_index e ON e.kind = 'jurisdiction' AND e.entity_id = p.id
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
            FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('refresh_derived_mvs', 'rebuild_entity_search_index',
                               'refresh_jurisdiction_page_cache', 'refresh_agency_page_cache',
                               'refresh_gb_page_cache', 'refresh_official_content_ids')),
  'acl', (SELECT jsonb_object_agg(p.proname, jsonb_build_object('acl', p.proacl::text, 'config', p.proconfig, 'definer', p.prosecdef))
            FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('refresh_derived_mvs', 'rebuild_entity_search_index')),
  'head', (SELECT jsonb_agg(v.version ORDER BY v.version DESC)
             FROM (SELECT version FROM supabase_migrations.schema_migrations
                    ORDER BY version DESC LIMIT 3) v),
  'stores', jsonb_build_object(
    'jurisdiction_page_cache',
      (SELECT jsonb_build_object('rows', count(*), 'oldest', min(c.refreshed_at), 'newest', max(c.refreshed_at),
              'not_a_target', count(*) FILTER (WHERE NOT (jr.is_active AND (
                   jr.type IN ('country', 'state')
                OR EXISTS (SELECT 1 FROM public.officials o     WHERE o.jurisdiction_id = jr.id AND o.is_active)
                OR EXISTS (SELECT 1 FROM public.institutions i  WHERE i.jurisdiction_id = jr.id AND i.is_active)
                OR EXISTS (SELECT 1 FROM public.proposals p     WHERE p.jurisdiction_id = jr.id)
                OR EXISTS (SELECT 1 FROM public.jurisdictions k WHERE k.parent_id = jr.id AND k.is_active)
                OR EXISTS (SELECT 1 FROM public.meetings mt
                             JOIN public.governing_bodies gb ON gb.id = mt.governing_body_id
                            WHERE gb.jurisdiction_id = jr.id)))))
         FROM public.jurisdiction_page_cache c JOIN public.jurisdictions jr ON jr.id = c.jurisdiction_id),
    'agency_page_cache',
      (SELECT jsonb_build_object('rows', count(*), 'oldest', min(c.refreshed_at), 'newest', max(c.refreshed_at),
              'not_a_target', count(*) FILTER (WHERE a.is_active IS NOT TRUE))
         FROM public.agency_page_cache c JOIN public.agencies a ON a.id = c.agency_id),
    'gb_page_cache',
      (SELECT jsonb_build_object('rows', count(*), 'oldest', min(c.refreshed_at), 'newest', max(c.refreshed_at),
              'not_a_target', count(*) FILTER (WHERE g.is_active IS NOT TRUE))
         FROM public.gb_page_cache c JOIN public.governing_bodies g ON g.id = c.gb_id),
    'official_content_ids',
      (SELECT jsonb_build_object('rows', count(*), 'oldest', min(c.refreshed_at), 'newest', max(c.refreshed_at))
         FROM public.official_content_ids c)),
  'dailies', (SELECT jsonb_agg(jsonb_build_object(
                'status', s.status, 'started_at', s.started_at, 'completed_at', s.completed_at,
                'units', s.metadata->'units', 'units_ok', s.metadata->'units_ok',
                'elapsed_s', s.metadata->'elapsed_seconds', 'unit_seconds', s.metadata->'unit_seconds',
                'skipped', s.metadata->'skipped_units', 'error', s.error_message) ORDER BY s.started_at DESC)
              FROM (SELECT * FROM public.data_sync_log
                     WHERE pipeline = 'refresh_derived_mvs' AND metadata->>'cadence' = 'daily'
                     ORDER BY started_at DESC LIMIT 3) s),
  'index', (SELECT value FROM public.pipeline_state WHERE key = 'entity_search_index'),
  'null_level_officials', (SELECT count(*) FROM public.entity_search_index
                            WHERE kind = 'official' AND jurisdiction_level IS NULL),
  'levels', (SELECT jsonb_agg(x.line ORDER BY x.line)
               FROM (SELECT format('%s %s %s: %s', r.kind, r.short_name, COALESCE(r.level, '(none)'), count(*)) AS line
                       FROM rows_there r GROUP BY r.kind, r.short_name, r.level) x),
  'heads', (SELECT jsonb_agg(format('%s | %s | level %s | state %s', r.display_name, r.secondary_label,
                                    COALESCE(r.level, '(none)'), COALESCE(r.state, '(none)'))
                             ORDER BY r.short_name, r.display_name)
              FROM rows_there r
             WHERE r.kind = 'official' AND r.secondary_label IN ('Mayor', 'Governor'))
)) AS fix1520;
