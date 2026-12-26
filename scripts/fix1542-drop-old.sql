-- =============================================================================
-- scripts/fix1542-drop-old.sql — FIX-1542 (cc-485), file 3 of 3: drop the table
-- the swap moved aside, and file 1's list of runs. THERE IS NO WAY BACK after it:
-- the keys of every run but the kept ones are gone. fec_emit_runs keeps its rows.
--
-- ONE transaction, lock_timeout 5 s. Before the drop it counts the live table
-- again: for each slice, the run resolveEmitRun() would use must be complete and
-- hold exactly the ledger's `keys`. A landing since the swap is no obstacle, a
-- landing in progress is (its run is not complete).
--
-- From the repo root: node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 10min --file scripts/fix1542-drop-old.sql
-- Rehearse: --local --call --file.
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL max_parallel_workers_per_gather = 0;

SELECT pg_size_pretty(pg_database_size(current_database())) AS database_before,
       pg_size_pretty(pg_total_relation_size(to_regclass('public.fec_emit_keys_old'))) AS old_table;

DO $drop$
DECLARE
  v_bad text;
BEGIN
  IF to_regclass('public.fec_emit_keys_old') IS NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: there is no fec_emit_keys_old: the swap has not run, or this file has';
  END IF;
  LOCK TABLE public.fec_emit_runs IN SHARE MODE;

  WITH newest AS (
    SELECT DISTINCT ON (r.cycle_year, r.source) r.cycle_year, r.source, r.run_id, r.complete_at, r.keys
      FROM public.fec_emit_runs r
     WHERE NOT (r.complete_at IS NULL AND r.superseded_at IS NOT NULL AND r.keys = 0)
     ORDER BY r.cycle_year, r.source, r.started_at DESC
  ), present AS (
    SELECT k.run_id, k.cycle_year, k.source, count(*) AS n FROM public.fec_emit_keys k GROUP BY 1, 2, 3
  )
  SELECT string_agg(format('%s %s: run %s, ledger %s, present %s%s', s.cycle_year, s.source, COALESCE(n.run_id::text, 'none'),
                           COALESCE(n.keys, 0), COALESCE(p.n, 0), CASE WHEN n.complete_at IS NULL THEN ', not complete' ELSE '' END), '; ')
    INTO v_bad
    FROM (SELECT DISTINCT cycle_year, source FROM public.fec_emit_runs) s
    LEFT JOIN newest n ON n.cycle_year = s.cycle_year AND n.source = s.source
    LEFT JOIN present p ON p.run_id = n.run_id AND p.cycle_year = n.cycle_year AND p.source = n.source
   WHERE n.complete_at IS NULL OR n.keys <> COALESCE(p.n, 0);
  IF v_bad IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.fec_emit_runs) THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the live table does not hold what the ledger says, nothing dropped: %', COALESCE(v_bad, 'the ledger is empty');
  END IF;

  DROP TABLE public.fec_emit_keys_old;
  DROP TABLE IF EXISTS public.fec_emit_keys_kept_runs;
END $drop$;
COMMIT;

SELECT pg_size_pretty(pg_database_size(current_database())) AS database_after,
       pg_size_pretty(pg_total_relation_size('public.fec_emit_keys')) AS live_table;
