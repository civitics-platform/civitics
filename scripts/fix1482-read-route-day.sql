-- =============================================================================
-- FIX-1482 (cc-363 B6) — READ what pg_stat_statements holds for the Votes
-- tab's read, public.official_votes_page (pushed 2026-12-03T02:57:20Z; the
-- tab deployed 03:06:01Z). Read-only; one statement, one jsonb_pretty row.
-- --timeout 30s.
--
-- Why a new file: no committed read names official_votes_page. cc-355 read
-- the function under EXPLAIN (ANALYZE) on a fresh connection; the owed line
-- (a day of the route: its calls, its slowest, whether any ran over 1.5 s)
-- is the statistics view's, not a plan's.
--
-- Reads:
--   entries   every pg_stat_statements entry whose text names
--             official_votes_page (PostgREST's pgrst_source wrapper, and any
--             hand call): role, toplevel, calls, mean / max / stddev / total
--             exec ms, rows, shared blocks hit and read, and, where the
--             installed version carries them, the entry's stats_since and
--             minmax_stats_since (1.11+). The text is cut to 300 characters.
--   totals    calls, the largest max_exec_time, calls-weighted mean.
--   info      pg_stat_statements_info (dealloc, stats_reset), whole.
--   installed the extension's version.
--
-- Each entry is read through to_jsonb(), so a column an older version lacks
-- reads null instead of failing the statement. The view is a function scan
-- of shared memory; no table is read.
--
-- The 57014 half of the owed line is not here: cancellations live in
-- postgres_logs (the Logs API), read by
--   pnpm --filter @civitics/data data:census:cancellations:prod -- --by query --like official_votes_page --start <iso> --end <iso>
--
-- Run, from the primary checkout (EXPLAIN it first on prod: cc-363 Item 1):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1482-read-route-day.sql
-- =============================================================================
WITH e AS (
  SELECT s.userid::regrole::text AS role, to_jsonb(s) AS j
    FROM extensions.pg_stat_statements s
   WHERE s.query ILIKE '%official_votes_page%'
), x AS (
  SELECT role,
         (j ->> 'toplevel')::boolean AS toplevel,
         (j ->> 'calls')::bigint AS calls,
         round((j ->> 'mean_exec_time')::numeric, 2) AS mean_exec_ms,
         round((j ->> 'max_exec_time')::numeric, 2) AS max_exec_ms,
         round((j ->> 'min_exec_time')::numeric, 2) AS min_exec_ms,
         round((j ->> 'stddev_exec_time')::numeric, 2) AS stddev_exec_ms,
         round((j ->> 'total_exec_time')::numeric, 1) AS total_exec_ms,
         (j ->> 'rows')::bigint AS rows,
         (j ->> 'shared_blks_hit')::bigint AS shared_blks_hit,
         (j ->> 'shared_blks_read')::bigint AS shared_blks_read,
         j ->> 'stats_since' AS stats_since,
         j ->> 'minmax_stats_since' AS minmax_stats_since,
         j ->> 'queryid' AS queryid,
         left(regexp_replace(j ->> 'query', '\s+', ' ', 'g'), 300) AS query
    FROM e
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'installed', (SELECT extversion FROM pg_extension WHERE extname = 'pg_stat_statements'),
  'info', (SELECT to_jsonb(i) FROM extensions.pg_stat_statements_info i),
  'entries', (SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(x)) ORDER BY x.calls DESC) FROM x),
  'totals', (SELECT jsonb_build_object(
                'entries', count(*),
                'calls', COALESCE(sum(calls), 0),
                'max_exec_ms', max(max_exec_ms),
                'mean_exec_ms_weighted', round(sum(total_exec_ms) / nullif(sum(calls), 0), 2),
                'shared_blks_read', sum(shared_blks_read),
                'entries_at_or_over_1500_ms', count(*) FILTER (WHERE max_exec_ms >= 1500),
                'oldest_stats_since', min(stats_since),
                'newest_minmax_stats_since', max(minmax_stats_since))
               FROM x)
)) AS b6;
