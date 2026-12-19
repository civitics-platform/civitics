-- =============================================================================
-- scripts/fix1524-read-names-storage.sql — FIX-1524 (cc-441 R1): where
-- public.jurisdictions keeps its names. READ-ONLY. ONE statement, one
-- jsonb_pretty row. It reads TOAST pointers only (pg_column_toast_chunk_id),
-- never a toasted value, so it reads the heap and not the TOAST relation.
--
--   node scripts/db-query.mjs --prod  --timeout 20s --file scripts/fix1524-read-names-storage.sql
--   node scripts/db-query.mjs --local --timeout 20s --file scripts/fix1524-read-names-storage.sql
--
-- Read it before the push (what file 2 will rewrite), after file 2 (0 and 0),
-- and after the vacuum (dead tuples gone, last_vacuum stamped).
--
-- The keys:
--   storage        pg_attribute.attstorage of name, short_name, metadata and
--                  boundary_geometry: 'x' EXTENDED, 'm' MAIN, 'p' PLAIN, 'e'
--                  EXTERNAL. File 1 moves name and short_name 'x' → 'm'.
--   rows, active   count(*), and is_active
--   out_of_line    names, short names, metadata values and boundaries whose
--                  stored datum is a TOAST pointer; boundaries_inline, the
--                  non-null boundaries stored in the row
--   names_out_by_type / short_names_out_by_type   the same by type (a type
--                  with none is left out)
--   rows_to_rewrite  rows file 2's UPDATE would touch (name or short_name out
--                  of line)
--   max_updated_at max(updated_at): file 2 must leave it equal
--   sizes          heap, TOAST, indexes and total, in bytes and pretty
--   trigger        each non-internal trigger: name, tgenabled ('O' enabled,
--                  'D' disabled), its function
--   stats / toast_stats  pg_stat_all_tables for the heap and its TOAST
--                  relation: live and dead tuples, n_mod_since_analyze, the
--                  heap's n_tup_upd / n_tup_hot_upd (cumulative: the
--                  difference across file 2 is its rows and how many were
--                  HOT), the last-vacuum / analyze stamps
--   reloptions     the heap's reloptions (autovacuum settings), or null
--   vacuum_owners  any cron.job command, job_registry row (job / pipeline /
--                  unit_call / note) or public routine (prosrc reads VACUUM)
--                  naming jurisdictions. Empty is the expected answer: the
--                  table has no dispatched vacuum.
-- =============================================================================
SET TRANSACTION READ ONLY;

WITH by_type AS (
  SELECT j.type::text AS type,
         count(*) AS n,
         count(*) FILTER (WHERE j.is_active) AS active,
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.name) IS NOT NULL) AS names_out,
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.short_name) IS NOT NULL) AS short_names_out,
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.metadata) IS NOT NULL) AS metadata_out,
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.boundary_geometry) IS NOT NULL) AS boundaries_out,
         count(*) FILTER (WHERE j.boundary_geometry IS NOT NULL
                            AND pg_column_toast_chunk_id(j.boundary_geometry) IS NULL) AS boundaries_inline,
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.name) IS NOT NULL
                             OR pg_column_toast_chunk_id(j.short_name) IS NOT NULL) AS to_rewrite,
         max(j.updated_at) AS max_updated_at
    FROM public.jurisdictions j
   GROUP BY 1
), rel AS (
  SELECT c.oid, c.reltoastrelid, c.reloptions
    FROM pg_class c
   WHERE c.oid = 'public.jurisdictions'::regclass
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'storage', (SELECT jsonb_object_agg(a.attname, a.attstorage::text)
                FROM pg_attribute a
               WHERE a.attrelid = 'public.jurisdictions'::regclass
                 AND a.attname IN ('name', 'short_name', 'metadata', 'boundary_geometry')
                 AND NOT a.attisdropped),
  'rows', (SELECT sum(n) FROM by_type),
  'active', (SELECT sum(active) FROM by_type),
  'out_of_line', (SELECT jsonb_build_object(
                     'names', sum(names_out),
                     'short_names', sum(short_names_out),
                     'metadata', sum(metadata_out),
                     'boundaries', sum(boundaries_out),
                     'boundaries_inline', sum(boundaries_inline))
                    FROM by_type),
  'names_out_by_type', (SELECT coalesce(jsonb_object_agg(type, names_out) FILTER (WHERE names_out > 0), '{}')
                          FROM by_type),
  'short_names_out_by_type', (SELECT coalesce(jsonb_object_agg(type, short_names_out) FILTER (WHERE short_names_out > 0), '{}')
                                FROM by_type),
  'rows_to_rewrite', (SELECT sum(to_rewrite) FROM by_type),
  'max_updated_at', (SELECT max(max_updated_at) FROM by_type),
  'sizes', (SELECT jsonb_build_object(
               'heap', pg_relation_size(r.oid),
               'toast', pg_relation_size(r.reltoastrelid),
               'indexes', pg_indexes_size(r.oid),
               'total', pg_total_relation_size(r.oid),
               'heap_pretty', pg_size_pretty(pg_relation_size(r.oid)),
               'toast_pretty', pg_size_pretty(pg_relation_size(r.reltoastrelid)),
               'indexes_pretty', pg_size_pretty(pg_indexes_size(r.oid)),
               'total_pretty', pg_size_pretty(pg_total_relation_size(r.oid)))
              FROM rel r),
  'trigger', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                 'name', t.tgname, 'tgenabled', t.tgenabled::text, 'function', t.tgfoid::regproc::text)
                 ORDER BY t.tgname), '[]')
                FROM pg_trigger t
               WHERE t.tgrelid = 'public.jurisdictions'::regclass AND NOT t.tgisinternal),
  'stats', (SELECT jsonb_build_object(
               'n_live_tup', s.n_live_tup, 'n_dead_tup', s.n_dead_tup,
               'n_mod_since_analyze', s.n_mod_since_analyze,
               'n_tup_upd', s.n_tup_upd, 'n_tup_hot_upd', s.n_tup_hot_upd,
               'last_vacuum', s.last_vacuum, 'last_autovacuum', s.last_autovacuum,
               'last_analyze', s.last_analyze, 'last_autoanalyze', s.last_autoanalyze)
              FROM pg_stat_all_tables s, rel r WHERE s.relid = r.oid),
  'toast_stats', (SELECT jsonb_build_object(
               'relname', s.relname,
               'n_live_tup', s.n_live_tup, 'n_dead_tup', s.n_dead_tup,
               'last_vacuum', s.last_vacuum, 'last_autovacuum', s.last_autovacuum)
              FROM pg_stat_all_tables s, rel r WHERE s.relid = r.reltoastrelid),
  'reloptions', (SELECT to_jsonb(r.reloptions) FROM rel r),
  'vacuum_owners', jsonb_build_object(
     'cron_job', (SELECT coalesce(jsonb_agg(jsonb_build_object('jobname', c.jobname, 'active', c.active,
                                                               'command', left(c.command, 200))
                                            ORDER BY c.jobname), '[]')
                    FROM cron.job c WHERE c.command ILIKE '%jurisdictions%'),
     'job_registry', (SELECT coalesce(jsonb_agg(jsonb_build_object('job', g.job, 'unit_call', g.unit_call)
                                                ORDER BY g.job), '[]')
                        FROM public.job_registry g
                       WHERE concat_ws(' ', g.job, g.pipeline, g.unit_call, g.note) ILIKE '%jurisdictions%'),
     'routines', (SELECT coalesce(jsonb_agg(p.proname::text ORDER BY p.proname), '[]')
                    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                   WHERE n.nspname = 'public'
                     AND p.prosrc ~* '\mvacuum\M' AND p.prosrc ~* 'jurisdictions'))
)) AS fix1524_names_storage;
