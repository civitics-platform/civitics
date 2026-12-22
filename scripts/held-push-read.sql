-- =============================================================================
-- scripts/held-push-read.sql — the read before and after cc-451's push of
-- FIX-1525 (rebuild_ec_donation_edges_for_donors) and FIX-1458
-- (rebuild_entity_connections_cosponsors), R1. READ-ONLY. ONE statement, one
-- jsonb_pretty row, no literal instant, so it runs unchanged on any day.
--
--   node scripts/db-query.mjs --prod  --timeout 30s --file scripts/held-push-read.sql
--   node scripts/db-query.mjs --local --timeout 30s --file scripts/held-push-read.sql
--
-- THE KEYS.
--   read_at            now(), the reading's instant
--   functions          each of the two: md5(prosrc), proconfig, prosecdef, the
--                      result type, the ACL. Before the push 0b1f9fe9… and
--                      675d2a68…; after it 1f932855… and 93655201….
--   head, head_n       the newest supabase_migrations version, and the count
--   pgss               pg_stat_statements' rows whose query starts
--                      "ANALYZE public.entity_connections" (calls, total and
--                      mean ms, toplevel), stats_reset, and the `track`
--                      setting. Under track = top a statement run INSIDE a
--                      function is never recorded, so the arms' own ANALYZE
--                      has no row whatever they do: `rows` [] then says
--                      nothing about the arms. The view is read through
--                      query_to_xml, so where it is absent `rows` and
--                      `stats_reset` are null and nothing errors.
--   entity_connections last_analyze, last_autoanalyze, last_vacuum,
--                      last_autovacuum, n_mod_since_analyze, analyze_count,
--                      autoanalyze_count
--   backends           pg_stat_activity rows, this one aside, whose query names
--                      either function (pid, state, ages, the query's start)
--   crawl_backends     the same for run_entity_connections_rebuild: a crawl
--                      unit's activity row shows its top-level CALL, never the
--                      arm it is in, so `backends` alone cannot see the
--                      cosponsor arm running
--   newest_crawl_unit  the newest entity_connections_rebuild row of
--                      data_sync_log: start, end, status
-- =============================================================================
WITH v AS (
  SELECT to_regclass('extensions.pg_stat_statements') IS NOT NULL
     AND to_regclass('extensions.pg_stat_statements_info') IS NOT NULL AS has_pgss
), act AS (
  SELECT a.pid, a.state, a.usename, a.application_name,
         round(extract(epoch FROM now() - a.query_start)::numeric, 1) AS query_age_s,
         round(extract(epoch FROM now() - a.xact_start)::numeric, 1) AS xact_age_s,
         left(a.query, 160) AS query, a.query AS whole
    FROM pg_stat_activity a
   WHERE a.pid <> pg_backend_pid()
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'functions', (SELECT jsonb_object_agg(p.proname, jsonb_build_object(
                   'md5', md5(p.prosrc), 'proconfig', to_jsonb(p.proconfig), 'prosecdef', p.prosecdef,
                   'result', pg_get_function_result(p.oid), 'acl', p.proacl::text))
                  FROM pg_proc p
                 WHERE p.pronamespace = 'public'::regnamespace
                   AND p.proname IN ('rebuild_ec_donation_edges_for_donors', 'rebuild_entity_connections_cosponsors')),
  'head', (SELECT max(version) FROM supabase_migrations.schema_migrations),
  'head_n', (SELECT count(*) FROM supabase_migrations.schema_migrations),
  'pgss', jsonb_build_object(
    'track', current_setting('pg_stat_statements.track', true),
    'stats_reset', (SELECT CASE WHEN v.has_pgss THEN
        (xpath('/table/row/r/text()', query_to_xml('SELECT stats_reset AS r FROM extensions.pg_stat_statements_info', true, false, '')))[1]::text END FROM v),
    'rows', (SELECT CASE WHEN v.has_pgss THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'query', (xpath('/row/q/text()', x))[1]::text,
                 'toplevel', (xpath('/row/t/text()', x))[1]::text,
                 'calls', (xpath('/row/c/text()', x))[1]::text::bigint,
                 'total_ms', (xpath('/row/tot/text()', x))[1]::text::numeric,
                 'mean_ms', (xpath('/row/mean/text()', x))[1]::text::numeric))
          FROM unnest(xpath('/table/row', query_to_xml(
                 $q$SELECT left(s.query, 80) AS q, s.toplevel AS t, s.calls AS c,
                           round(s.total_exec_time::numeric, 1) AS tot, round(s.mean_exec_time::numeric, 1) AS mean
                      FROM extensions.pg_stat_statements s
                     WHERE s.query ILIKE 'ANALYZE public.entity\_connections%'$q$, true, false, ''))) AS x), '[]'::jsonb) END FROM v)),
  'entity_connections', (SELECT jsonb_build_object(
      'last_analyze', s.last_analyze, 'last_autoanalyze', s.last_autoanalyze,
      'last_vacuum', s.last_vacuum, 'last_autovacuum', s.last_autovacuum,
      'n_mod_since_analyze', s.n_mod_since_analyze,
      'analyze_count', s.analyze_count, 'autoanalyze_count', s.autoanalyze_count)
     FROM pg_stat_all_tables s WHERE s.relid = 'public.entity_connections'::regclass),
  'backends', (SELECT COALESCE(jsonb_agg(to_jsonb(act) - 'whole'), '[]'::jsonb) FROM act
                WHERE act.whole ~ 'rebuild_ec_donation_edges_for_donors|rebuild_entity_connections_cosponsors'),
  'crawl_backends', (SELECT COALESCE(jsonb_agg(to_jsonb(act) - 'whole'), '[]'::jsonb) FROM act
                      WHERE act.whole ~ 'run_entity_connections_rebuild'),
  'newest_crawl_unit', (SELECT jsonb_build_object('started_at', l.started_at, 'completed_at', l.completed_at, 'status', l.status)
                          FROM public.data_sync_log l WHERE l.pipeline = 'entity_connections_rebuild'
                         ORDER BY l.started_at DESC LIMIT 1)
)) AS held_push;
