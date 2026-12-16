-- =============================================================================
-- page-stores-read-freshness (cc-425 A4) — READ how old the three page caches
-- and the sitemap's officials set are, whether anything names their
-- refreshers, and what in them is out of date. Read-only; one statement, one
-- jsonb_pretty row with read_at. No payload text and no geometry is printed.
-- --timeout 20s.
--
-- Why: refresh_jurisdiction_page_cache, refresh_agency_page_cache,
-- refresh_gb_page_cache and refresh_official_content_ids are called only by
-- the post-steps of packages/data/src/scripts/rebuild-entity-connections.ts,
-- which stopped being the scheduled path when FIX-688 moved the rebuild into
-- pg_cron (2026-06-28). cc-421 read jurisdiction_page_cache on prod as 62 rows
-- all refreshed 2026-06-27 10:02:41Z.
--
-- Reads:
--   stores      per store: rows, oldest / newest refreshed_at, distinct
--               refreshed_at values, heap bytes (pg_relation_size) and table
--               bytes (heap + toast + maps, pg_table_size).
--   cron_jobs   cron.job rows whose command names a refresher or a store:
--               jobname, schedule, active, the command's first 200 chars.
--               On the clone cron.job is local history (FIX-946); read prod.
--   registry    job_registry rows whose row text names a refresher or a store.
--   routines    routines (every schema but pg_catalog / information_schema)
--               whose prosrc names a refresher, other than that refresher.
--   ts_runs     data_sync_log, pipeline entity_connections_rebuild, the TS
--               script's rows (no metadata->>'source'; the in-DB path writes
--               'pg_cron' under the same pipeline name): newest three, status,
--               start, end. in_db_newest: the in-DB path's newest, for scale.
--   stale       probes only:
--     jurisdiction  payload->'officials' entries and distinct ids; ids with
--                   no officials row; ids whose row is not active; pages
--                   listing at least one of either.
--     official_content_ids  ids with no officials row (0 by its ON DELETE
--                   CASCADE FK); ids whose row is not active.
--     agency / gb   cached ids with no base row (0 by their CASCADE FKs);
--                   cached ids whose base row is not active; active base rows
--                   with no cache row (the refresher would add them).
--   nm_pr       New Mexico's and Puerto Rico's cache rows: id, type,
--               refreshed_at, and whether payload->'children' holds U+00C3.
--
-- Run: node scripts/db-query.mjs --local|--prod --timeout 20s --file <abs path>
-- EXPLAIN first on prod (cc-425's STOP: cost over 50,000, or a seq scan of a
-- table over 100 MB, and it is not run).
-- =============================================================================
WITH names AS (
  SELECT ARRAY['refresh_jurisdiction_page_cache', 'refresh_agency_page_cache',
               'refresh_gb_page_cache', 'refresh_official_content_ids']::text[] AS refreshers,
         'refresh_jurisdiction_page_cache|refresh_agency_page_cache|refresh_gb_page_cache|refresh_official_content_ids|jurisdiction_page_cache|agency_page_cache|gb_page_cache|official_content_ids'::text AS any_re
),
jpo AS (
  SELECT c.jurisdiction_id, (e->>'id')::uuid AS official_id
    FROM public.jurisdiction_page_cache c
   CROSS JOIN LATERAL jsonb_array_elements(
           CASE WHEN jsonb_typeof(c.payload->'officials') = 'array'
                THEN c.payload->'officials' ELSE '[]'::jsonb END) e
),
jpo_s AS (
  SELECT jpo.jurisdiction_id, jpo.official_id,
         o.id IS NULL AS no_row,
         (o.id IS NOT NULL AND NOT o.is_active) AS inactive
    FROM jpo
    LEFT JOIN public.officials o ON o.id = jpo.official_id
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'stores', jsonb_build_array(
    (SELECT jsonb_build_object('store', 'jurisdiction_page_cache', 'rows', count(*),
            'oldest', min(refreshed_at), 'newest', max(refreshed_at),
            'distinct_refreshed_at', count(DISTINCT refreshed_at),
            'heap_bytes', pg_relation_size('public.jurisdiction_page_cache'),
            'table_bytes', pg_table_size('public.jurisdiction_page_cache'))
       FROM public.jurisdiction_page_cache),
    (SELECT jsonb_build_object('store', 'agency_page_cache', 'rows', count(*),
            'oldest', min(refreshed_at), 'newest', max(refreshed_at),
            'distinct_refreshed_at', count(DISTINCT refreshed_at),
            'heap_bytes', pg_relation_size('public.agency_page_cache'),
            'table_bytes', pg_table_size('public.agency_page_cache'))
       FROM public.agency_page_cache),
    (SELECT jsonb_build_object('store', 'gb_page_cache', 'rows', count(*),
            'oldest', min(refreshed_at), 'newest', max(refreshed_at),
            'distinct_refreshed_at', count(DISTINCT refreshed_at),
            'heap_bytes', pg_relation_size('public.gb_page_cache'),
            'table_bytes', pg_table_size('public.gb_page_cache'))
       FROM public.gb_page_cache),
    (SELECT jsonb_build_object('store', 'official_content_ids', 'rows', count(*),
            'oldest', min(refreshed_at), 'newest', max(refreshed_at),
            'distinct_refreshed_at', count(DISTINCT refreshed_at),
            'heap_bytes', pg_relation_size('public.official_content_ids'),
            'table_bytes', pg_table_size('public.official_content_ids'))
       FROM public.official_content_ids)
  ),
  'cron_jobs', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                   'jobname', j.jobname, 'schedule', j.schedule, 'active', j.active,
                   'command_200', left(j.command, 200)) ORDER BY j.jobname), '[]'::jsonb)
                  FROM cron.job j, names
                 WHERE j.command ~ names.any_re),
  'registry', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                  'job', r.job, 'runner', r.runner, 'pipeline', r.pipeline,
                  'unit_call', left(r.unit_call, 200)) ORDER BY r.job), '[]'::jsonb)
                 FROM public.job_registry r, names
                WHERE to_jsonb(r)::text ~ names.any_re),
  'routines', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                  'routine', n.nspname || '.' || p.proname,
                  'names', (SELECT jsonb_agg(f ORDER BY f) FROM unnest(names.refreshers) f
                             WHERE p.prosrc LIKE '%' || f || '%' AND f <> p.proname))
                  ORDER BY n.nspname, p.proname), '[]'::jsonb)
                 FROM pg_proc p
                 JOIN pg_namespace n ON n.oid = p.pronamespace, names
                WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
                  AND EXISTS (SELECT 1 FROM unnest(names.refreshers) f
                               WHERE p.prosrc LIKE '%' || f || '%' AND f <> p.proname)),
  'ts_runs', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'status', s.status, 'started_at', s.started_at,
                 'completed_at', s.completed_at, 'mode', s.metadata->>'mode')
                 ORDER BY s.started_at DESC), '[]'::jsonb)
                FROM (SELECT * FROM public.data_sync_log
                       WHERE pipeline = 'entity_connections_rebuild'
                         AND (metadata->>'source') IS NULL
                       ORDER BY started_at DESC LIMIT 3) s),
  'in_db_newest', (SELECT jsonb_build_object('status', s.status, 'started_at', s.started_at,
                      'completed_at', s.completed_at, 'source', s.metadata->>'source')
                     FROM (SELECT * FROM public.data_sync_log
                            WHERE pipeline = 'entity_connections_rebuild'
                              AND (metadata->>'source') IS NOT NULL
                            ORDER BY started_at DESC LIMIT 1) s),
  'stale', jsonb_build_object(
    'jurisdiction', (SELECT jsonb_build_object(
        'pages', (SELECT count(*) FROM public.jurisdiction_page_cache),
        'officials_listed', count(*),
        'officials_listed_distinct', count(DISTINCT official_id),
        'no_officials_row', count(DISTINCT official_id) FILTER (WHERE no_row),
        'not_active', count(DISTINCT official_id) FILTER (WHERE inactive),
        'pages_listing_either', count(DISTINCT jurisdiction_id) FILTER (WHERE no_row OR inactive))
      FROM jpo_s),
    'official_content_ids', (SELECT jsonb_build_object(
        'ids', count(*),
        'no_officials_row', count(*) FILTER (WHERE o.id IS NULL),
        'not_active', count(*) FILTER (WHERE o.id IS NOT NULL AND NOT o.is_active))
      FROM public.official_content_ids c
      LEFT JOIN public.officials o ON o.id = c.official_id),
    'agency', jsonb_build_object(
        'no_base_row', (SELECT count(*) FROM public.agency_page_cache c
                         WHERE NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = c.agency_id)),
        'base_not_active', (SELECT count(*) FROM public.agency_page_cache c
                             JOIN public.agencies a ON a.id = c.agency_id WHERE NOT a.is_active),
        'active_not_cached', (SELECT count(*) FROM public.agencies a
                               WHERE a.is_active
                                 AND NOT EXISTS (SELECT 1 FROM public.agency_page_cache c WHERE c.agency_id = a.id))),
    'gb', jsonb_build_object(
        'no_base_row', (SELECT count(*) FROM public.gb_page_cache c
                         WHERE NOT EXISTS (SELECT 1 FROM public.governing_bodies g WHERE g.id = c.gb_id)),
        'base_not_active', (SELECT count(*) FROM public.gb_page_cache c
                             JOIN public.governing_bodies g ON g.id = c.gb_id WHERE NOT g.is_active),
        'active_not_cached', (SELECT count(*) FROM public.governing_bodies g
                               WHERE g.is_active
                                 AND NOT EXISTS (SELECT 1 FROM public.gb_page_cache c WHERE c.gb_id = g.id)))
  ),
  'nm_pr', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
               'id', j.id, 'name', j.name, 'type', j.type, 'refreshed_at', c.refreshed_at,
               'children', jsonb_array_length(c.payload->'children'),
               'children_hold_c3', position(chr(195) IN (c.payload->'children')::text) > 0)
               ORDER BY j.name), '[]'::jsonb)
              FROM public.jurisdiction_page_cache c
              JOIN public.jurisdictions j ON j.id = c.jurisdiction_id
             WHERE j.name IN ('New Mexico', 'Puerto Rico'))
)) AS page_stores;
