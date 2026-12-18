-- =============================================================================
-- FIX-1521 (file 2 of 2) — odr's registry row vacuums with INDEX_CLEANUP ON
-- (cc-431, G6). One job_registry row's unit_call:
--   odr-mv-vacuum-analyze
--   VACUUM (ANALYZE) public.official_donor_rollup_mv;
--   → VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;
--
-- A MIGRATION SINCE cc-435. Written by cc-431 as
-- supabase/held/fix1521_2_odr_row_index_cleanup_on.sql (code only, no prod
-- contact). cc-435 moved it here with one `git mv`, the SQL below this header
-- unchanged, at the version after file 1's
-- (20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql), and pushed it
-- after file 1 in one class-P push. It does not depend on file 1: the census,
-- the io cap and vac_rel read the option list today (cc-431 Phase 0 read 5).
--
-- WHY THIS ROW ALONE. cc-430 measured it on prod (BYPASS CONFIRMED, 04:20Z
-- 12-17): with INDEX_CLEANUP AUTO a VACUUM skips the index pass when the pages
-- holding dead line pointers are under 2 % of the table (BYPASS_THRESHOLD_PAGES,
-- vacuumlazy.c), and ANALYZE counts each pointer left as a dead row. odr's
-- 27,358 sat on 608 of 32,784 pages (1.85 %); one VACUUM (VERBOSE, INDEX_CLEANUP
-- ON, ANALYZE) ran `index scans: 1`, removed 27,268 dead item identifiers and
-- left n_dead_tup 0 and every page all-visible, in 2.27 s. The MV has one index
-- (official_donor_rollup_mv_pkey, 12,576 pages). treemap_individuals_rollup and
-- votes show the same signature under their lines; they are not changed here.
-- File 1 is the guard for every dead_tuples row; this is the cure for the one
-- that looped.
--
-- WHAT READS unit_call (cc-431 Phase 0 read 5, the new text run through each):
--   vac_rel (the census and the pick's loop, and file 1's stamp):
--     to_regclass(substring(unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))
--     → official_donor_rollup_mv
--   the io cap and the VACUUM occupant: unit_call ~* '^\s*VACUUM' → true
--   the census's routine: map: (CALL|SELECT) only → NULL, as today
--   scripts/check-job-registry.mjs reads a row's unit_call from its seed fence
--   only; its BARE_RE now admits this form as well (rule (iv)).
--
-- ROLLBACK, in this order (this file's first):
--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-odr-row.sql
--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-dispatch-one-unit.sql
--
-- CLASS: P. One row UPDATE matched on its job and its exact old text, a
-- read-back.
-- IDEMPOTENT: the new text already there is a no-op by its own NOTICE; any
-- third text RAISEs.
-- =============================================================================

DO $$
DECLARE
  c_job CONSTANT text := 'odr-mv-vacuum-analyze';
  c_old CONSTANT text := 'VACUUM (ANALYZE) public.official_donor_rollup_mv;';
  c_new CONSTANT text := 'VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;';
  v_cur text;
  v_n   int;
BEGIN
  SELECT j.unit_call INTO v_cur FROM public.job_registry j WHERE j.job = c_job;
  IF NOT FOUND THEN
    RAISE EXCEPTION '[fix1521-2] job_registry has no row %', c_job;
  END IF;
  IF v_cur = c_new THEN
    RAISE NOTICE '[fix1521-2] % already reads % — a no-op', c_job, c_new;
    RETURN;
  END IF;
  IF v_cur IS DISTINCT FROM c_old THEN
    RAISE EXCEPTION '[fix1521-2] % unit_call reads %, neither % nor % — refusing', c_job, v_cur, c_old, c_new;
  END IF;
  UPDATE public.job_registry
     SET unit_call  = c_new,
         updated_at = now()
   WHERE job = c_job
     AND unit_call = c_old;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN
    RAISE EXCEPTION '[fix1521-2] % row(s) updated, expected 1', v_n;
  END IF;
  RAISE NOTICE '[fix1521-2] % unit_call % → %: 1 row', c_job, c_old, c_new;
END $$;

-- read-back — RAISE unless the row reads the new text and the dispatcher's own
-- vac_rel expression over it is the MV
DO $$
DECLARE
  c_job CONSTANT text := 'odr-mv-vacuum-analyze';
  c_new CONSTANT text := 'VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;';
  v_cur text;
  v_rel regclass;
BEGIN
  SELECT j.unit_call,
         CASE WHEN j.unit_shape = 'bare'
              THEN to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))
         END
    INTO v_cur, v_rel
    FROM public.job_registry j
   WHERE j.job = c_job;
  IF v_cur IS DISTINCT FROM c_new OR v_rel IS DISTINCT FROM to_regclass('public.official_donor_rollup_mv') OR v_rel IS NULL THEN
    RAISE EXCEPTION '[fix1521-2] read-back failed: % unit_call %, vac_rel %', c_job, v_cur, v_rel;
  END IF;
  RAISE NOTICE '[fix1521-2] read-back ok: % unit_call %, vac_rel %', c_job, v_cur, v_rel;
END $$;
