-- =============================================================================
-- scripts/fix1542-build-kept.sql — FIX-1542 (cc-485), file 1 of 3: copy the keys
-- worth keeping into a new table beside the live one. The live table is read,
-- never written.
--
-- fec_emit_keys holds every landing's keys since 2026-10-25 and only the newest
-- complete run of each (cycle, source) is ever read. Craig's ruling 23a: keep
-- those. They are about 11 % of the table, so they are copied and the names
-- swapped; a DELETE would touch the other 89 % and give no disk back.
--
-- The order, each run by hand:
--   1. scripts/fix1542-build-kept.sql    this file
--   2. scripts/fix1542-swap.sql          the names change; nothing is dropped
--   3. scripts/fix1542-drop-old.sql      the disk comes back; no way back after it
-- Between 2 and 3 the way back is scripts/fix1542-revert-swap.sql.
--
-- ONE transaction: any refusal leaves nothing behind.
--   guards  no pipeline_state.fec_bulk_run_state; the loader's lock free; no
--           nightly phase running; no other backend holding a write lock on
--           either emit table; nothing hangs on the live table that a swap would
--           leave behind; file 2 has not run already.
--   which   for each slice of the ledger, the run resolveEmitRun()
--           (audit-fec-emit-residue.ts) would use: the newest by started_at,
--           walking past a superseded run that emitted nothing. A slice whose
--           run is not complete refuses the whole file.
--   copy    those runs' keys, by fec_emit_keys_slice_idx, into
--           fec_emit_keys_kept (UNLOGGED); then the index and ANALYZE.
--   count   every slice's copied rows against the ledger's `keys`, exact.
-- fec_emit_keys_kept_runs keeps which runs were copied, for file 2 to compare.
--
-- Run again, it REPLACES its own two tables and says so. To give up after it:
--   DROP TABLE public.fec_emit_keys_kept, public.fec_emit_keys_kept_runs;
--
-- A new table in public is readable by anon until revoked (the default
-- privileges), so both are revoked in this same transaction.
--
-- From the repo root: node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 10min --file scripts/fix1542-build-kept.sql
-- Rehearse: --local --call --file. Seconds: docs/OPERATIONS.md §The FEC loader.
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL max_parallel_workers_per_gather = 0;
SET LOCAL max_parallel_maintenance_workers = 0;

-- The guards: the same block, letter for letter, in fix1542-build-kept.sql,
-- fix1542-swap.sql and fix1542-revert-swap.sql (a test holds them equal).
DO $guards$
DECLARE
  v_hit text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.pipeline_state WHERE key = 'fec_bulk_run_state') THEN
    RAISE EXCEPTION 'FIX-1542 refusing: pipeline_state.fec_bulk_run_state is present, a landing is not finished';
  END IF;
  IF (public.fec_bulk_interlock_state()->>'lock_held')::boolean THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the FEC loader is running (its advisory lock is held)';
  END IF;
  SELECT string_agg(format('%s since %s', COALESCE(d.metadata->>'phase', 'all'), d.started_at), '; ') INTO v_hit
    FROM public.data_sync_log d
   WHERE d.pipeline = 'nightly_cron' AND d.status = 'running' AND d.started_at > now() - interval '6 hours';
  IF v_hit IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the nightly is running (%)', v_hit;
  END IF;
  SELECT string_agg(format('pid %s, %s on %s', l.pid, l.mode, l.relation::regclass), '; ') INTO v_hit
    FROM pg_locks l
   WHERE l.locktype = 'relation' AND l.pid <> pg_backend_pid()
     AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
     AND l.relation IN ('public.fec_emit_keys'::regclass, 'public.fec_emit_runs'::regclass)
     AND l.mode NOT IN ('AccessShareLock', 'RowShareLock', 'ShareUpdateExclusiveLock');
  IF v_hit IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: another backend is writing (%)', v_hit;
  END IF;
  SELECT string_agg(pg_describe_object(d.classid, d.objid, d.objsubid), '; ') INTO v_hit
    FROM pg_depend d
   WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid = 'public.fec_emit_keys'::regclass
     AND d.deptype <> 'i' AND d.classid <> 'pg_attrdef'::regclass
     AND NOT (d.classid = 'pg_class'::regclass
              AND d.objid = COALESCE(to_regclass('public.fec_emit_keys_slice_idx'), 0::regclass));
  IF v_hit IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: a rename would leave these on the old table: %', v_hit;
  END IF;
END $guards$;

DO $own$
BEGIN
  IF to_regclass('public.fec_emit_keys_old') IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: fec_emit_keys_old exists, so the swap has run; next is fix1542-drop-old.sql or fix1542-revert-swap.sql';
  END IF;
  IF to_regclass('public.fec_emit_keys_kept') IS NOT NULL OR to_regclass('public.fec_emit_keys_kept_runs') IS NOT NULL THEN
    DROP TABLE IF EXISTS public.fec_emit_keys_kept, public.fec_emit_keys_kept_runs;
    RAISE NOTICE 'FIX-1542: replacing the copy an earlier run of this file made';
  END IF;
END $own$;

-- Which runs: resolveEmitRun()'s walk, one row a slice.
CREATE UNLOGGED TABLE public.fec_emit_keys_kept_runs AS
SELECT DISTINCT ON (r.cycle_year, r.source)
       r.cycle_year, r.source, r.run_id, r.started_at, r.complete_at, r.keys
  FROM public.fec_emit_runs r
 WHERE NOT (r.complete_at IS NULL AND r.superseded_at IS NOT NULL AND r.keys = 0)
 ORDER BY r.cycle_year, r.source, r.started_at DESC;
REVOKE ALL ON public.fec_emit_keys_kept_runs FROM PUBLIC, anon, authenticated, service_role;

DO $which$
DECLARE
  v_bad text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.fec_emit_keys_kept_runs) THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the ledger names no run at all (both tables are UNLOGGED: a crash empties them)';
  END IF;
  SELECT string_agg(format('%s %s', s.cycle_year, s.source), '; ') INTO v_bad
    FROM (SELECT DISTINCT cycle_year, source FROM public.fec_emit_runs) s
   WHERE NOT EXISTS (SELECT 1 FROM public.fec_emit_keys_kept_runs m WHERE m.cycle_year = s.cycle_year AND m.source = s.source);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: no usable run for %', v_bad;
  END IF;
  SELECT string_agg(format('%s %s: run %s started %s', m.cycle_year, m.source, m.run_id, m.started_at), '; ') INTO v_bad
    FROM public.fec_emit_keys_kept_runs m WHERE m.complete_at IS NULL;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: the newest run is not complete for %', v_bad;
  END IF;
END $which$;

CREATE UNLOGGED TABLE public.fec_emit_keys_kept (LIKE public.fec_emit_keys INCLUDING ALL EXCLUDING INDEXES);
REVOKE ALL ON public.fec_emit_keys_kept FROM PUBLIC, anon, authenticated, service_role;

-- A nested loop over the few kept runs into a bitmap scan of the slice index: it
-- reads each kept row's heap page once, in heap order. A plain index scan would
-- jump about the heap, and a sequential one would read all of it.
SET LOCAL enable_seqscan = off;
SET LOCAL enable_indexscan = off;
SET LOCAL enable_hashjoin = off;
SET LOCAL enable_mergejoin = off;
INSERT INTO public.fec_emit_keys_kept
       (run_id, cycle_year, source, relationship_type, to_type, to_id, from_id, emitted_at)
SELECT k.run_id, k.cycle_year, k.source, k.relationship_type, k.to_type, k.to_id, k.from_id, k.emitted_at
  FROM public.fec_emit_keys_kept_runs m
  JOIN public.fec_emit_keys k
    ON k.run_id = m.run_id AND k.cycle_year = m.cycle_year AND k.source = m.source;
SET LOCAL enable_seqscan = on;
SET LOCAL enable_indexscan = on;
SET LOCAL enable_hashjoin = on;
SET LOCAL enable_mergejoin = on;

CREATE INDEX fec_emit_keys_kept_slice_idx
  ON public.fec_emit_keys_kept (run_id, cycle_year, source, to_type, to_id, from_id);
ANALYZE public.fec_emit_keys_kept;

DO $count$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(format('%s %s: ledger %s, copied %s', COALESCE(m.cycle_year, c.cycle_year), COALESCE(m.source, c.source),
                           COALESCE(m.keys::text, 'no run'), COALESCE(c.n, 0)), '; ')
    INTO v_bad
    FROM public.fec_emit_keys_kept_runs m
    FULL JOIN (SELECT run_id, cycle_year, source, count(*) AS n FROM public.fec_emit_keys_kept GROUP BY 1, 2, 3) c
      ON c.run_id = m.run_id AND c.cycle_year = m.cycle_year AND c.source = m.source
   WHERE m.keys IS DISTINCT FROM COALESCE(c.n, 0);
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542: the copy does not equal the ledger, nothing kept: %', v_bad;
  END IF;
END $count$;

SELECT m.cycle_year, m.source, m.keys AS copied_equals_ledger, m.run_id, m.started_at
  FROM public.fec_emit_keys_kept_runs m ORDER BY m.keys DESC;
SELECT round(EXTRACT(epoch FROM clock_timestamp() - transaction_timestamp())::numeric, 1) AS seconds,
       pg_size_pretty(pg_total_relation_size('public.fec_emit_keys')) AS live_table,
       pg_size_pretty(pg_relation_size('public.fec_emit_keys_kept')) AS kept_heap,
       pg_size_pretty(pg_relation_size('public.fec_emit_keys_kept_slice_idx')) AS kept_index;
COMMIT;
