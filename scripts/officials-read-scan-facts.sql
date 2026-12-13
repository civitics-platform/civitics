-- =============================================================================
-- officials-read-scan-facts (cc-416 A4) — READ what the officials table is,
-- how it has been read since its counters were reset, and how much of it
-- came from disk. Read-only; one statement, one jsonb_pretty row with
-- read_at. --timeout 20s.
--
-- Why: /api/graph/my-representatives' reps wave (three officials reads) took
-- 1,399 ms on prod against 14–25 ms on the clone (cc-412's ?timing=1). The
-- clone's officials has no index on role_title, on source_ids->>'congress_gov'
-- or on metadata->>'district_jurisdiction_id'. This read says whether prod's
-- table is the clone's size, whether it is scanned whole, and whether those
-- scans read from memory.
--
-- Reads:
--   table      heap (main fork), toast, table (heap + toast + maps) and total
--              (with indexes) bytes; pg_class.reltuples; an exact count(*).
--              The count(*) is one more scan of officials: it lands in the
--              counters AFTER this statement, not in the ones it prints.
--   indexes    every index on officials: name, pg_get_indexdef, bytes, and
--              its idx_scan from pg_stat_user_indexes.
--   scans      pg_stat_user_tables: seq_scan, seq_tup_read, idx_scan,
--              idx_tup_fetch, n_live_tup, n_dead_tup, last_seq_scan,
--              last_idx_scan (Postgres 16+), last_autovacuum,
--              last_autoanalyze.
--   io         pg_statio_user_tables: heap_blks_read / _hit, idx_blks_read /
--              _hit, toast_blks_read / _hit; heap_hit_pct.
--   stats_reset  pg_stat_database.stats_reset for this database (Postgres
--              keeps no per-table reset time), and the postmaster's start.
--   settings   shared_buffers and effective_cache_size, as set.
-- =============================================================================
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'table', (
    SELECT jsonb_build_object(
      'heap_bytes',  pg_relation_size(c.oid),
      'toast_bytes', CASE WHEN c.reltoastrelid = 0 THEN 0 ELSE pg_relation_size(c.reltoastrelid) END,
      'table_bytes', pg_table_size(c.oid),
      'total_bytes', pg_total_relation_size(c.oid),
      'heap_pretty', pg_size_pretty(pg_relation_size(c.oid)),
      'total_pretty', pg_size_pretty(pg_total_relation_size(c.oid)),
      'reltuples',   c.reltuples,
      'rows',        (SELECT count(*) FROM public.officials))
      FROM pg_class c
     WHERE c.oid = 'public.officials'::regclass),
  'indexes', (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'name',     i.indexrelid::regclass::text,
             'def',      pg_get_indexdef(i.indexrelid),
             'bytes',    pg_relation_size(i.indexrelid),
             'idx_scan', s.idx_scan)
           ORDER BY i.indexrelid::regclass::text), '[]'::jsonb)
      FROM pg_index i
      LEFT JOIN pg_stat_user_indexes s ON s.indexrelid = i.indexrelid
     WHERE i.indrelid = 'public.officials'::regclass),
  'scans', (
    SELECT jsonb_build_object(
      'seq_scan',         t.seq_scan,
      'seq_tup_read',     t.seq_tup_read,
      'idx_scan',         t.idx_scan,
      'idx_tup_fetch',    t.idx_tup_fetch,
      'n_live_tup',       t.n_live_tup,
      'n_dead_tup',       t.n_dead_tup,
      'last_seq_scan',    t.last_seq_scan,
      'last_idx_scan',    t.last_idx_scan,
      'last_autovacuum',  t.last_autovacuum,
      'last_autoanalyze', t.last_autoanalyze)
      FROM pg_stat_user_tables t
     WHERE t.relid = 'public.officials'::regclass),
  'io', (
    SELECT jsonb_build_object(
      'heap_blks_read',  io.heap_blks_read,
      'heap_blks_hit',   io.heap_blks_hit,
      'heap_hit_pct',    round(100.0 * io.heap_blks_hit / nullif(io.heap_blks_hit + io.heap_blks_read, 0), 3),
      'idx_blks_read',   io.idx_blks_read,
      'idx_blks_hit',    io.idx_blks_hit,
      'toast_blks_read', io.toast_blks_read,
      'toast_blks_hit',  io.toast_blks_hit)
      FROM pg_statio_user_tables io
     WHERE io.relid = 'public.officials'::regclass),
  'stats_reset', (SELECT d.stats_reset FROM pg_stat_database d WHERE d.datname = current_database()),
  'postmaster_start', pg_postmaster_start_time(),
  'settings', jsonb_build_object(
      'shared_buffers',       current_setting('shared_buffers'),
      'effective_cache_size', current_setting('effective_cache_size'))
)) AS officials_scan_facts;
