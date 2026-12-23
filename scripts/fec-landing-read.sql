-- =============================================================================
-- scripts/fec-landing-read.sql — cc-456: who owns the bytes of a FEC landing.
-- READ-ONLY; four statements, each one jsonb_pretty row. Nothing here builds or
-- changes anything. The only literal is F4's floor.
--
--   F1  the statements: pg_stat_statements summed by class. A class is the
--       statement's first words and its table (quotes and runs of spaces taken
--       out first: the loader writes public."financial_relationships").
--       The named classes are the INSERTs into financial_relationships,
--       financial_entities, fec_emit_keys and fec_emit_runs, split by their
--       column list (`shape`: usaspending-bulk writes financial_relationships
--       too); the emit set's DELETE, its `WITH superseded` statement and its
--       stamp; the donor_fingerprint = ANY probes. Any other class naming one
--       of the four tables in its first 4,000 characters is printed when it
--       holds over 1 % of the view's blocks read or of its WAL bytes.
--       Per class: entries, calls, rows, seconds, blocks read / hit / dirtied /
--       written, read and write seconds (0 while track_io_timing is off), WAL
--       records / full-page images / bytes, and the oldest and newest
--       stats_since among its entries. Beside them the view's totals, dealloc,
--       stats_reset, max, track and track_io_timing.
--
--       A CLASS'S SUM IS A FLOOR. The loader closes a batch on a change of
--       donor, so its multi-row INSERT ... VALUES statements do not all carry
--       the same number of tuples, and each tuple count is its own queryid.
--       One writer therefore holds many entries, the view holds at most `max`
--       of them, and an evicted entry takes its counts with it (`dealloc`
--       counts the eviction passes; stats_since dates what is left).
--
--       The view is read through query_to_xml, so where it is absent `view`
--       and `classes` are null and nothing errors. The XML carries one base64
--       jsonb value, so no statement text needs unescaping. Reading the view
--       loads its whole text file: run F1 once.
--   F2  the tables: for the same four, pg_class (reltuples, relpages,
--       relallvisible, persistence), the heap's and each index's bytes (from
--       the files, no count(*)), each index's scans and blocks, and the whole
--       pg_stat_user_tables and pg_statio_user_tables rows. Beside them the
--       database's blocks read and stats_reset and pg_stat_wal's bytes, the
--       denominators. fec_emit_keys and fec_emit_runs are UNLOGGED ('u').
--   F3  the state: the newest 40 fec_emit_runs rows, the whole ledger's count,
--       key sum and oldest start; and the three pipeline_state keys whole.
--   F4  the runs: every fec_bulk data_sync_log row since the floor, oldest
--       first: start, end, status, seconds, row counts, the metadata's first
--       1,500 characters, and beside each the nightly_cron phases started from
--       2 h before it to 5 h after.
--
-- Run each statement alone, from the primary checkout (READ ONLY is enforced
-- by --prod); <s> is a scratch directory. F1 first:
--   F1  awk '/^-- F1 /,/^-- F2 /' scripts/fec-landing-read.sql > <s>/f1.sql
--   F2  awk '/^-- F2 /,/^-- F3 /' scripts/fec-landing-read.sql > <s>/f2.sql
--   F3  awk '/^-- F3 /,/^-- F4 /' scripts/fec-landing-read.sql > <s>/f3.sql
--   F4  awk '/^-- F4 /,0'         scripts/fec-landing-read.sql > <s>/f4.sql
--       node scripts/db-query.mjs --prod --raw --timeout 30s --file <s>/f<n>.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

-- F1 the statements ---------------------------------------------------------------
WITH v AS (
  SELECT to_regclass('extensions.pg_stat_statements') IS NOT NULL
     AND to_regclass('extensions.pg_stat_statements_info') IS NOT NULL AS has_pgss,
         (SELECT array_agg(a.attname::text) FROM pg_attribute a
           WHERE a.attrelid = to_regclass('extensions.pg_stat_statements') AND a.attnum > 0 AND NOT a.attisdropped) AS cols
), src AS (
  SELECT v.has_pgss, format($q$
    WITH s AS MATERIALIZED (
      SELECT regexp_replace(replace(left(p.query, 4000), '"', ''), '\s+', ' ', 'g') AS t,
             p.calls, p.rows, p.total_exec_time AS ms,
             p.shared_blks_read AS br, p.shared_blks_hit AS bh, p.shared_blks_dirtied AS bd, p.shared_blks_written AS bw,
             %1$s AS rms, %2$s AS wms, p.wal_records AS wr, p.wal_fpi AS wf, p.wal_bytes AS wb, %3$s AS since
        FROM extensions.pg_stat_statements p
    ), c AS (
      SELECT CASE
               WHEN t ~ '^INSERT INTO public\.(financial_relationships|financial_entities|fec_emit_keys|fec_emit_runs)\M'
                 THEN substring(t FROM '^INSERT INTO public\.\w+')
               WHEN t ~ '^\s*DELETE FROM public\.fec_emit_keys\M'  THEN 'DELETE FROM public.fec_emit_keys'
               WHEN t ~ '^\s*WITH superseded AS'                   THEN 'WITH superseded (fec_emit_runs, fec_emit_keys)'
               WHEN t ~ '^\s*UPDATE public\.fec_emit_runs\M'       THEN 'UPDATE public.fec_emit_runs (the stamp)'
               WHEN t ~ 'FROM public\.financial_entities WHERE donor_fingerprint = ANY'
                 THEN 'SELECT ... financial_entities WHERE donor_fingerprint = ANY'
               WHEN t ~ '\m(financial_relationships|financial_entities|fec_emit_keys|fec_emit_runs)\M'
                 THEN 'other: ' || left(ltrim(t), 140)
             END AS class,
             substring(t FROM '^INSERT INTO public\.\w+ ?\(([^)]*)\)') AS shape, s.*
        FROM s
    ), tot AS (
      SELECT count(*) AS entries, sum(calls) AS calls, sum(ms) AS ms, sum(br) AS br, sum(bh) AS bh, sum(bd) AS bd,
             sum(bw) AS bw, sum(rms) AS rms, sum(wr) AS wr, sum(wf) AS wf, sum(wb) AS wb,
             min(since) AS since_min, max(since) AS since_max
        FROM s
    ), g AS (
      SELECT class, shape, count(*) AS entries, sum(calls) AS calls, sum(rows) AS rows, sum(ms) AS ms, sum(br) AS br,
             sum(bh) AS bh, sum(bd) AS bd, sum(bw) AS bw, sum(rms) AS rms, sum(wms) AS wms, sum(wr) AS wr,
             sum(wf) AS wf, sum(wb) AS wb, min(since) AS since_min, max(since) AS since_max
        FROM c WHERE class IS NOT NULL GROUP BY class, shape
    )
    SELECT encode(convert_to(jsonb_build_object(
      'info', (SELECT to_jsonb(i) FROM extensions.pg_stat_statements_info i),
      'totals', (SELECT jsonb_build_object('entries', entries, 'calls', calls, 'seconds', round((ms / 1000)::numeric, 1),
                   'blks_read', br, 'blks_hit', bh, 'blks_dirtied', bd, 'blks_written', bw,
                   'read_s', round((rms / 1000)::numeric, 1), 'wal_records', wr, 'wal_fpi', wf, 'wal_bytes', wb,
                   'oldest_since', since_min, 'newest_since', since_max) FROM tot),
      'classes', (SELECT jsonb_agg(jsonb_build_object('class', g.class, 'shape', g.shape, 'entries', g.entries,
                   'calls', g.calls, 'rows', g.rows, 'seconds', round((g.ms / 1000)::numeric, 1),
                   'blks_read', g.br, 'blks_hit', g.bh, 'blks_dirtied', g.bd, 'blks_written', g.bw,
                   'read_s', round((g.rms / 1000)::numeric, 1), 'write_s', round((g.wms / 1000)::numeric, 1),
                   'wal_records', g.wr, 'wal_fpi', g.wf, 'wal_bytes', g.wb,
                   'read_share_pct', round(100.0 * g.br / NULLIF(tot.br, 0), 2),
                   'wal_share_pct', round(100.0 * g.wb / NULLIF(tot.wb, 0), 2),
                   'oldest_since', g.since_min, 'newest_since', g.since_max) ORDER BY g.br DESC)
                   FROM g CROSS JOIN tot
                  WHERE g.class NOT LIKE 'other: %%' OR g.br > 0.01 * tot.br OR g.wb > 0.01 * tot.wb)
    )::text, 'UTF8'), 'base64') AS r$q$,
      CASE WHEN 'shared_blk_read_time'  = ANY (v.cols) THEN 'p.shared_blk_read_time'  WHEN 'blk_read_time'  = ANY (v.cols) THEN 'p.blk_read_time'  ELSE '0::float8' END,
      CASE WHEN 'shared_blk_write_time' = ANY (v.cols) THEN 'p.shared_blk_write_time' WHEN 'blk_write_time' = ANY (v.cols) THEN 'p.blk_write_time' ELSE '0::float8' END,
      CASE WHEN 'stats_since'           = ANY (v.cols) THEN 'p.stats_since'           ELSE 'NULL::timestamptz' END) AS sql
    FROM v
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'max', current_setting('pg_stat_statements.max', true),
  'track', current_setting('pg_stat_statements.track', true),
  'track_io_timing', current_setting('track_io_timing', true),
  'view', CASE WHEN src.has_pgss THEN
      convert_from(decode((xpath('/table/row/r/text()', query_to_xml(src.sql, true, false, '')))[1]::text, 'base64'), 'UTF8')::jsonb END
)) AS f1
FROM src;

-- F2 the tables -------------------------------------------------------------------
WITH t AS (
  SELECT c.oid, c.relname, c.relpersistence, c.reltuples, c.relpages, c.relallvisible
    FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('financial_relationships', 'financial_entities', 'fec_emit_keys', 'fec_emit_runs')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'block_size', current_setting('block_size'),
  'postmaster_start', pg_postmaster_start_time(),
  'database', (SELECT jsonb_build_object('blks_read', d.blks_read, 'blks_hit', d.blks_hit, 'tup_inserted', d.tup_inserted,
                 'tup_updated', d.tup_updated, 'tup_deleted', d.tup_deleted, 'temp_bytes', d.temp_bytes, 'stats_reset', d.stats_reset)
                 FROM pg_stat_database d WHERE d.datname = current_database()),
  'wal', (SELECT to_jsonb(w) FROM pg_stat_wal w),
  'tables', (SELECT jsonb_agg(jsonb_build_object(
      'table', t.relname, 'persistence', t.relpersistence, 'reltuples', t.reltuples::bigint, 'relpages', t.relpages,
      'relallvisible', t.relallvisible, 'heap_bytes', pg_relation_size(t.oid), 'indexes_bytes', pg_indexes_size(t.oid),
      'stat', (SELECT to_jsonb(s) - 'schemaname' - 'relname' FROM pg_stat_user_tables s WHERE s.relid = t.oid),
      'statio', (SELECT to_jsonb(s) - 'schemaname' - 'relname' - 'relid' FROM pg_statio_user_tables s WHERE s.relid = t.oid),
      'indexes', (SELECT jsonb_agg(jsonb_build_object('index', i.indexrelname, 'bytes', pg_relation_size(i.indexrelid),
                     'scans', i.idx_scan, 'last_scan', i.last_idx_scan, 'blks_read', o.idx_blks_read, 'blks_hit', o.idx_blks_hit)
                     ORDER BY o.idx_blks_read DESC)
                    FROM pg_stat_user_indexes i JOIN pg_statio_user_indexes o USING (indexrelid) WHERE i.relid = t.oid)
    ) ORDER BY t.relname) FROM t)
)) AS f2;

-- F3 the state --------------------------------------------------------------------
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'ledger', (SELECT jsonb_build_object('runs', count(*), 'complete', count(r.complete_at), 'superseded', count(r.superseded_at),
               'keys', sum(r.keys), 'keys_complete', sum(r.keys) FILTER (WHERE r.complete_at IS NOT NULL),
               'oldest_started', min(r.started_at)) FROM public.fec_emit_runs r),
  'emit_runs', (SELECT jsonb_agg(jsonb_build_object('run', left(e.run_id::text, 8), 'cycle', e.cycle_year, 'source', e.source,
                  'keys', e.keys, 'started', e.started_at, 'completed', e.complete_at, 'superseded', e.superseded_at)
                  ORDER BY e.started_at DESC)
                  FROM (SELECT * FROM public.fec_emit_runs ORDER BY started_at DESC LIMIT 40) e),
  'state', (SELECT jsonb_object_agg(k.key, (SELECT jsonb_build_object('value', p.value, 'updated_at', p.updated_at)
                                              FROM public.pipeline_state p WHERE p.key = k.key))
              FROM unnest(ARRAY['fec_indiv_watermark', 'fec_bulk_run_state', 'fec_drop_probe']) AS k(key))
)) AS f3;

-- F4 the runs ---------------------------------------------------------------------
WITH l AS MATERIALIZED (
  SELECT x.id, x.started_at, x.completed_at, x.status, x.rows_inserted, x.rows_updated, x.rows_failed, x.estimated_mb,
         x.error_message, x.metadata
    FROM public.data_sync_log x
   WHERE x.pipeline = 'fec_bulk' AND x.started_at >= '2026-10-25T00:00:00Z'::timestamptz
), n AS MATERIALIZED (
  SELECT x.started_at, x.completed_at, x.status, x.metadata->>'phase' AS phase, x.metadata->>'github_run_id' AS run
    FROM public.data_sync_log x
   WHERE x.pipeline = 'nightly_cron' AND x.started_at >= (SELECT min(l.started_at) FROM l) - interval '2 hours'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'runs', (SELECT jsonb_agg(jsonb_build_object(
      'id', left(l.id::text, 8), 'dow', to_char(l.started_at, 'Dy'), 'started', l.started_at, 'completed', l.completed_at, 'status', l.status,
      'seconds', round(extract(epoch FROM l.completed_at - l.started_at)::numeric, 1),
      'inserted', l.rows_inserted, 'updated', l.rows_updated, 'failed', l.rows_failed, 'mb', l.estimated_mb,
      'error', left(l.error_message, 300), 'metadata', left(l.metadata::text, 1500),
      'nightly', (SELECT jsonb_agg(concat_ws(' ', n.phase, n.status, to_char(n.started_at AT TIME ZONE 'UTC', 'HH24:MI:SS'),
                         round(extract(epoch FROM n.completed_at - n.started_at)::numeric, 1), n.run) ORDER BY n.started_at)
                    FROM n WHERE n.started_at BETWEEN l.started_at - interval '2 hours' AND l.started_at + interval '5 hours')
    ) ORDER BY l.started_at) FROM l)
)) AS f4;
