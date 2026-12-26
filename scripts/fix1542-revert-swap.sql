-- =============================================================================
-- scripts/fix1542-revert-swap.sql — FIX-1542 (cc-485) — ROLLBACK of
-- fix1542-swap.sql, good until fix1542-drop-old.sql has run: the table that was
-- moved aside is fec_emit_keys again, with every run's keys, and the copy goes
-- back to fec_emit_keys_kept, where fix1542-swap.sql finds it.
--
-- It refuses when a landing has written since the swap: a run whose keys are in
-- the live table and not in the old one would be stamped complete with no keys.
-- The guards, the 5 s lock_timeout and the single statement are the swap's. The
-- old table kept its own owner, grants and comment, so none is set here.
--
-- From the repo root: node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 60s --file scripts/fix1542-revert-swap.sql
-- Rehearse: --local --call --file.
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL enable_seqscan = off;  -- the probes below are index probes, whatever the statistics say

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

DO $revert$
DECLARE
  v_bad text;
  v_t0  timestamptz;
BEGIN
  IF to_regclass('public.fec_emit_keys_old') IS NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: there is no fec_emit_keys_old: the swap has not run, or the old table is dropped';
  END IF;
  IF to_regclass('public.fec_emit_keys_kept') IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: fec_emit_keys_kept exists beside fec_emit_keys_old; look before renaming over it';
  END IF;

  LOCK TABLE public.fec_emit_runs IN SHARE MODE;
  LOCK TABLE public.fec_emit_keys, public.fec_emit_keys_old IN ACCESS EXCLUSIVE MODE;
  v_t0 := clock_timestamp();

  -- Two index probes a run of the ledger.
  SELECT string_agg(format('%s %s run %s', r.cycle_year, r.source, r.run_id), '; ') INTO v_bad
    FROM public.fec_emit_runs r
    LEFT JOIN LATERAL (SELECT 1 AS hit FROM public.fec_emit_keys k
                        WHERE k.run_id = r.run_id AND k.cycle_year = r.cycle_year AND k.source = r.source LIMIT 1) live ON true
    LEFT JOIN LATERAL (SELECT 1 AS hit FROM public.fec_emit_keys_old k
                        WHERE k.run_id = r.run_id AND k.cycle_year = r.cycle_year AND k.source = r.source LIMIT 1) old ON true
   WHERE live.hit IS NOT NULL AND old.hit IS NULL;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'FIX-1542 refusing: written since the swap, and lost by going back: %', v_bad;
  END IF;

  ALTER INDEX public.fec_emit_keys_slice_idx RENAME TO fec_emit_keys_kept_slice_idx;
  ALTER TABLE public.fec_emit_keys RENAME TO fec_emit_keys_kept;
  ALTER TABLE public.fec_emit_keys_old RENAME TO fec_emit_keys;
  ALTER INDEX public.fec_emit_keys_old_slice_idx RENAME TO fec_emit_keys_slice_idx;
  REVOKE ALL ON public.fec_emit_keys_kept FROM PUBLIC, anon, authenticated, service_role;
  RAISE NOTICE 'FIX-1542: reverted; both key tables were locked for % ms before the commit',
    round(EXTRACT(epoch FROM clock_timestamp() - v_t0)::numeric * 1000, 1);
END $revert$;
COMMIT;

SELECT c.relname, pg_size_pretty(pg_relation_size(c.oid)) AS heap, pg_size_pretty(pg_indexes_size(c.oid)) AS indexes, c.relacl
  FROM pg_class c WHERE c.oid IN ('public.fec_emit_keys'::regclass, 'public.fec_emit_keys_kept'::regclass) ORDER BY c.relname;
