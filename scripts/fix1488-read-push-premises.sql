-- =============================================================================
-- FIX-1488 (cc-391) — the PUSH PREMISES read. One statement, one jsonb_pretty
-- row, read-only. It runs before and after the class-P push of the two
-- person-search files (<v1>_fix1488_1_person_search_columns.sql, then
-- <v2>_fix1488_2_person_search_rows.sql): what the push changes, what it
-- locks, what its read-back asserts, and the three answers it must not move.
-- The new columns are read through to_jsonb(e) and pg_proc, never by name, so
-- a database without them answers too.
--
--   node scripts/db-query.mjs --local --raw --timeout 15s --file scripts/fix1488-read-push-premises.sql
--   node scripts/db-query.mjs --prod  --raw --timeout 15s --file scripts/fix1488-read-push-premises.sql
--
-- What it prints:
--   head                schema_migrations' newest version and its count
--   md5s, person_search_rows_exists, columns, switch
--                       the four bodies the files pin; the new function, the
--                       two columns, the switch key (expect none before)
--   table               entity_search_index: heap and total bytes, its
--                       indexes, its officials count and its stamp
--   acl                 for each of the four functions (and person_search_rows
--                       when present): proacl, proconfig, prosecdef and
--                       provolatile, beside what file 2's read-back asserts,
--                       and whether they are equal
--   default_acl         pg_default_acl rows for functions in public (they set
--                       person_search_rows' first proacl)
--   locks_not_access_share
--                       every lock on the table that is not AccessShareLock
--   long_statements     any other backend whose statement names the table
--                       and has run over 5 s
--   rebuild             a refresh_derived_mvs row still running (its
--                       current_unit), a backend running the rebuild, and the
--                       last three daily rows with the unit's seconds
--   content_ids         official_content_ids' count; how many are a linked
--                       row that is not its person's page row
--   answers             get_browse_page('official', '{}', q) for 'adam schiff'
--                       and 'schiff', get_browse_facets('official', '{}',
--                       'adam schiff'): md5 of the jsonb text and the row count
--                       (__total__ for facets); get_sitemap_official_ids(2500):
--                       its count, and how many of its ids are linked rows that
--                       are not a page row, and page rows
-- =============================================================================
WITH want AS (
  SELECT * FROM (VALUES
    ('rebuild_entity_search_index', 'search_path=public, extensions', true,  'v', '{postgres=X/postgres,service_role=X/postgres}'),
    ('get_browse_page',             'search_path=public, extensions', false, 's', '{postgres=X/postgres,service_role=X/postgres}'),
    ('get_browse_facets',           'search_path=public, extensions', false, 's', '{postgres=X/postgres,service_role=X/postgres}'),
    ('get_sitemap_official_ids',    'search_path=public, extensions', true,  's', '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}'),
    ('person_search_rows',          'search_path=public, extensions', false, 's', '{postgres=X/postgres,service_role=X/postgres}')
  ) w(proname, cfg, secdef, vol, acl)
), fn AS (
  SELECT p.proname::text AS proname, md5(p.prosrc) AS md5,
         array_to_string(p.proconfig, ',') AS cfg, p.prosecdef AS secdef,
         p.provolatile::text AS vol, p.proacl::text AS acl
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN (SELECT proname FROM want)
), linked_not_page AS (
  SELECT l.official_id
    FROM public.official_person_links l
    JOIN public.people p ON p.id = l.person_id
   WHERE l.official_id <> p.primary_official_id
), sitemap AS (
  SELECT public.get_sitemap_official_ids(2500) AS j
), sm_ids AS (
  SELECT (x #>> '{}')::uuid AS id FROM sitemap, jsonb_array_elements(sitemap.j) x
), ans AS (
  SELECT public.get_browse_page('official', '{}'::jsonb, 'adam schiff') AS page_adam_schiff,
         public.get_browse_page('official', '{}'::jsonb, 'schiff')      AS page_schiff,
         public.get_browse_facets('official', '{}'::jsonb, 'adam schiff') AS facets_adam_schiff
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'head', (SELECT jsonb_build_object('version', max(version), 'count', count(*))
             FROM supabase_migrations.schema_migrations),
  'md5s', (SELECT jsonb_object_agg(proname, md5) FROM fn),
  'person_search_rows_exists', to_regprocedure('public.person_search_rows()') IS NOT NULL,
  'columns', (SELECT COALESCE(jsonb_agg(column_name::text || ' ' || CASE WHEN data_type = 'ARRAY' THEN udt_name ELSE data_type END
                                        ORDER BY column_name), '[]'::jsonb)
                FROM information_schema.columns
               WHERE table_schema = 'public' AND table_name = 'entity_search_index'
                 AND column_name IN ('alt_names', 'also_records')),
  'switch', (SELECT value FROM public.pipeline_state WHERE key = 'search_index_person_rows'),
  'table', jsonb_build_object(
     'heap_bytes',  pg_relation_size('public.entity_search_index'::regclass),
     'heap',        pg_size_pretty(pg_relation_size('public.entity_search_index'::regclass)),
     'total_bytes', pg_total_relation_size('public.entity_search_index'::regclass),
     'total',       pg_size_pretty(pg_total_relation_size('public.entity_search_index'::regclass)),
     'index_count', (SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'entity_search_index'),
     'alt_names_trgm', (SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'entity_search_index_alt_names_trgm'),
     'officials', (SELECT count(*) FROM public.entity_search_index e WHERE e.kind = 'official'),
     'rows_with_alt_names', (SELECT count(*) FROM public.entity_search_index e
                              WHERE e.kind = 'official' AND jsonb_typeof(to_jsonb(e)->'alt_names') = 'string'),
     'rows_with_also_records', (SELECT count(*) FROM public.entity_search_index e
                                 WHERE e.kind = 'official' AND jsonb_typeof(to_jsonb(e)->'also_records') = 'array'),
     'stamp', (SELECT value FROM public.pipeline_state WHERE key = 'entity_search_index')),
  'acl', (SELECT jsonb_object_agg(w.proname, jsonb_build_object(
             'proacl', f.acl, 'proconfig', f.cfg, 'prosecdef', f.secdef, 'provolatile', f.vol,
             'asserted', jsonb_build_object('proacl', w.acl, 'proconfig', w.cfg, 'prosecdef', w.secdef, 'provolatile', w.vol),
             'equal', f.acl IS NOT DISTINCT FROM w.acl AND f.cfg IS NOT DISTINCT FROM w.cfg
                      AND f.secdef IS NOT DISTINCT FROM w.secdef AND f.vol IS NOT DISTINCT FROM w.vol))
            FROM want w JOIN fn f ON f.proname = w.proname),
  'default_acl', (SELECT COALESCE(jsonb_agg(jsonb_build_object('owner', r.rolname, 'acl', d.defaclacl::text)), '[]'::jsonb)
                    FROM pg_default_acl d JOIN pg_roles r ON r.oid = d.defaclrole
                   WHERE d.defaclobjtype = 'f' AND d.defaclnamespace IN (0, 'public'::regnamespace)),
  'locks_not_access_share', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                                 'pid', l.pid, 'mode', l.mode, 'granted', l.granted,
                                 'application_name', a.application_name, 'usename', a.usename,
                                 'state', a.state, 'query_start', a.query_start,
                                 'query', left(a.query, 200))), '[]'::jsonb)
                               FROM pg_locks l LEFT JOIN pg_stat_activity a ON a.pid = l.pid
                              WHERE l.locktype = 'relation'
                                AND l.relation = 'public.entity_search_index'::regclass
                                AND l.mode <> 'AccessShareLock'),
  'long_statements', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                          'pid', a.pid, 'state', a.state, 'usename', a.usename,
                          'application_name', a.application_name,
                          'running_s', round(extract(epoch FROM now() - a.query_start)::numeric, 1),
                          'query', left(a.query, 200))), '[]'::jsonb)
                        FROM pg_stat_activity a
                       WHERE a.pid <> pg_backend_pid() AND a.state <> 'idle'
                         AND a.query ILIKE '%entity_search_index%'
                         AND now() - a.query_start > interval '5 seconds'),
  'rebuild', jsonb_build_object(
     'running_row', (SELECT jsonb_agg(jsonb_build_object(
                        'id', d.id, 'started_at', d.started_at,
                        'current_unit', d.metadata->>'current_unit',
                        'current_unit_started_at', d.metadata->>'current_unit_started_at',
                        'backend_pid', d.metadata->>'backend_pid'))
                       FROM public.data_sync_log d
                      WHERE d.pipeline = 'refresh_derived_mvs' AND d.status = 'running'),
     'backend_running_it', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                               'pid', a.pid, 'query_start', a.query_start, 'state', a.state)), '[]'::jsonb)
                              FROM pg_stat_activity a
                             WHERE a.pid <> pg_backend_pid() AND a.state <> 'idle'
                               AND a.query ILIKE '%rebuild_entity_search_index%'),
     'last_daily', (SELECT jsonb_agg(jsonb_build_object(
                       'started_at', d.started_at, 'completed_at', d.completed_at, 'status', d.status,
                       'search_s', (d.metadata -> 'unit_seconds' ->> 'rebuild_entity_search_index')::numeric)
                       ORDER BY d.started_at DESC)
                      FROM (SELECT * FROM public.data_sync_log
                             WHERE pipeline = 'refresh_derived_mvs'
                               AND metadata ->> 'cadence' IS DISTINCT FROM 'weekly'
                             ORDER BY started_at DESC LIMIT 3) d)),
  'content_ids', jsonb_build_object(
     'count', (SELECT count(*) FROM public.official_content_ids),
     'linked_not_page', (SELECT count(*) FROM public.official_content_ids c
                          WHERE c.official_id IN (SELECT official_id FROM linked_not_page))),
  'answers', (SELECT jsonb_build_object(
     'page_adam_schiff', jsonb_build_object('md5', md5(a.page_adam_schiff::text),
                                            'rows', jsonb_array_length(a.page_adam_schiff->'rows'),
                                            'has_more', a.page_adam_schiff->'has_more'),
     'page_schiff', jsonb_build_object('md5', md5(a.page_schiff::text),
                                       'rows', jsonb_array_length(a.page_schiff->'rows'),
                                       'has_more', a.page_schiff->'has_more'),
     'facets_adam_schiff', jsonb_build_object('md5', md5(a.facets_adam_schiff::text),
                                              'total', a.facets_adam_schiff->'__total__'),
     'sitemap_2500', jsonb_build_object(
        'count', (SELECT jsonb_array_length(j) FROM sitemap),
        'md5', (SELECT md5(j::text) FROM sitemap),
        'linked_not_page', (SELECT count(*) FROM sm_ids WHERE id IN (SELECT official_id FROM linked_not_page)),
        'page_rows', (SELECT count(*) FROM sm_ids WHERE id IN (SELECT primary_official_id FROM public.people))))
     FROM ans a)
));
