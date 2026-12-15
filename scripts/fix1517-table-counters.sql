-- =============================================================================
-- FIX-1517 (cc-423 D7 step 6) — entity_tags' write counters at one instant, on
-- the LOCAL clone, for the deltas beside each tagger run: pg_stat_user_tables'
-- n_tup_ins / n_tup_upd / n_tup_hot_upd / n_tup_del / n_dead_tup, and the WAL
-- position (pg_current_wal_lsn) so a run's WAL bytes are the difference of two
-- reads. The tagger's connections close at the end of each tagger, which
-- flushes their counts; a read after the run sees them.
--
-- relpages / relallvisible are pg_class's, and move only on VACUUM or ANALYZE:
-- read them after an ANALYZE for the visibility map. ANALYZE also re-estimates
-- n_dead_tup, so take the counters BEFORE an ANALYZE, never across one.
--
-- Read-only.
-- Run: node scripts/db-query.mjs --local --file scripts/fix1517-table-counters.sql
-- =============================================================================
SELECT now() AS read_at,
       pg_current_wal_lsn() AS wal_lsn,
       s.n_tup_ins, s.n_tup_upd, s.n_tup_hot_upd, s.n_tup_del, s.n_dead_tup, s.n_live_tup,
       c.relpages, c.relallvisible,
       round(100.0 * c.relallvisible / nullif(c.relpages, 0), 1) AS pct_all_visible,
       s.last_vacuum, s.last_analyze
  FROM pg_stat_user_tables s
  JOIN pg_class c ON c.oid = s.relid
 WHERE s.relid = 'public.entity_tags'::regclass;
