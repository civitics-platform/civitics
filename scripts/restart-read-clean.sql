-- =============================================================================
-- cc-419 G4.1 (R1) — READ a restart: clean or crash. Read-only; one statement,
-- one jsonb_pretty row. ENGINEERING_PLAYBOOK §D13 as one read.
--
-- A CLEAN restart keeps pg_stat_statements, every pg_stat_* counter and the
-- UNLOGGED tables; only crash recovery erases them (D13; cc-250 §4, cc-313
-- "Clean or crash"). Two witnesses (rule corrected by cc-422 H8):
--   crash  an UNLOGGED staging table cc-313 read populated (fec_emit_keys,
--          _drb_fe) is empty, OR pgss's stats_reset falls within 60 s BEFORE
--          the postmaster's start: 0 <= pgss_reset_before_start_s <= 60.
--          cc-250 §4's list then applies (nothing is re-staged by this read).
--   clean  neither: both tables populated, and stats_reset more than 60 s
--          before the start.
--   If the two witnesses disagree, the read says so and the tables decide.
--
-- Why "stats_reset before the start" alone is no test (cc-419): a crash also
-- reads "before". The clean shutdown writes pgss's stats, stats_reset with
-- them, and the next start loads them back, so a clean restart keeps an old
-- stats_reset (prod's: 2026-10-25, across the 12-14 restart). A crash writes
-- nothing, so the next start stamps a FRESH stats_reset as shared memory is
-- set up, which is just before the postmaster records its start time. The
-- clone's crash-shaped start at 00:57:21.044Z 12-15 (every UNLOGGED table
-- empty) read stats_reset 00:57:20.913Z, 131 ms before it; prod's own crash
-- on 10-25 (D13) stamped 13:25:52.563Z against a start of 13:25:53.305Z, 0.742 s
-- before. So the test is how far before: within a minute is a crash, days or
-- weeks is clean.
-- `pgss_reset_before_start_s` is start minus stats_reset in seconds
-- (positive = before). A NEGATIVE value is a pg_stat_statements_reset() by
-- hand after the start: no witness either way, and the tables decide.
-- `pgss_reset_before_start` (the old boolean) is kept for comparison with
-- cc-419's read.
--
-- Printed: pg_postmaster_start_time(); now(); pgss_info's stats_reset and
-- dealloc; the stats_reset of pg_stat_database (postgres), pg_stat_bgwriter,
-- pg_stat_checkpointer and pg_stat_io (one row: the client-backend relation
-- normal row); every public table with relpersistence 'u', its heap bytes
-- (pg_relation_size) and n_live_tup. No table is scanned: n_live_tup is the
-- stats view's, which a crash zeroes with the rest.
--
-- No date in this file. Run, from the primary checkout (READ ONLY is enforced
-- by --prod):
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/restart-read-clean.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'postmaster_start', pg_postmaster_start_time(),
  'uptime_h', round((EXTRACT(epoch FROM now() - pg_postmaster_start_time()) / 3600)::numeric, 2),
  'pgss_info', (SELECT jsonb_build_object('stats_reset', i.stats_reset, 'dealloc', i.dealloc)
                  FROM extensions.pg_stat_statements_info i),
  'pgss_reset_before_start', (SELECT i.stats_reset < pg_postmaster_start_time()
                                FROM extensions.pg_stat_statements_info i),
  'pgss_reset_before_start_s', (SELECT round(EXTRACT(epoch FROM (pg_postmaster_start_time() - i.stats_reset))::numeric, 3)
                                  FROM extensions.pg_stat_statements_info i),
  'pg_stat_database_postgres', (SELECT jsonb_build_object('stats_reset', d.stats_reset, 'blks_hit', d.blks_hit,
                                                          'blks_read', d.blks_read, 'xact_commit', d.xact_commit)
                                  FROM pg_stat_database d WHERE d.datname = 'postgres'),
  'pg_stat_bgwriter', (SELECT jsonb_build_object('stats_reset', b.stats_reset, 'buffers_clean', b.buffers_clean)
                         FROM pg_stat_bgwriter b),
  'pg_stat_checkpointer', (SELECT jsonb_build_object('stats_reset', c.stats_reset, 'num_timed', c.num_timed,
                                                     'num_requested', c.num_requested)
                             FROM pg_stat_checkpointer c),
  'pg_stat_io_one_row', (SELECT jsonb_build_object('backend_type', o.backend_type, 'object', o.object,
                                                   'context', o.context, 'stats_reset', o.stats_reset, 'reads', o.reads)
                           FROM pg_stat_io o
                          WHERE o.backend_type = 'client backend' AND o.object = 'relation' AND o.context = 'normal'),
  'unlogged_tables', (SELECT jsonb_agg(jsonb_build_object('table', c.relname,
                                                          'bytes', pg_relation_size(c.oid),
                                                          'n_live_tup', s.n_live_tup) ORDER BY c.relname)
                        FROM pg_class c
                        LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
                       WHERE c.relnamespace = 'public'::regnamespace
                         AND c.relkind IN ('r', 'p')
                         AND c.relpersistence = 'u')
)) AS r1_restart;
