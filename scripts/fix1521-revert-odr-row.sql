-- scripts/fix1521-revert-odr-row.sql — FIX-1521 (cc-431) ROLLBACK of file 2
-- (supabase/migrations/20261218002000_fix1521_2_odr_row_index_cleanup_on.sql, a
-- migration since cc-435): odr-mv-vacuum-analyze's unit_call back to
-- `VACUUM (ANALYZE) public.official_donor_rollup_mv;` (INDEX_CLEANUP AUTO, the
-- default: the index pass is skipped again under 2 % of the pages).
-- The FIRST of the two reverts; scripts/fix1521-revert-dispatch-one-unit.sql
-- runs after it.
--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-odr-row.sql
--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-dispatch-one-unit.sql
-- Locally: node scripts/db-query.mjs --local --file scripts/fix1521-revert-odr-row.sql
-- Idempotent: the old text already there is a no-op by its own NOTICE; any
-- third text RAISEs. The read-back RAISEs unless the row reads the old text and
-- the dispatcher's vac_rel over it is the MV.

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
    RAISE EXCEPTION '[fix1521-revert-odr-row] job_registry has no row %', c_job;
  END IF;
  IF v_cur = c_old THEN
    RAISE NOTICE '[fix1521-revert-odr-row] % already reads % — a no-op', c_job, c_old;
    RETURN;
  END IF;
  IF v_cur IS DISTINCT FROM c_new THEN
    RAISE EXCEPTION '[fix1521-revert-odr-row] % unit_call reads %, neither % nor % — refusing', c_job, v_cur, c_new, c_old;
  END IF;
  UPDATE public.job_registry
     SET unit_call  = c_old,
         updated_at = now()
   WHERE job = c_job
     AND unit_call = c_new;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n <> 1 THEN
    RAISE EXCEPTION '[fix1521-revert-odr-row] % row(s) updated, expected 1', v_n;
  END IF;
  RAISE NOTICE '[fix1521-revert-odr-row] % unit_call % → %: 1 row', c_job, c_new, c_old;
END $$;

DO $$
DECLARE
  c_job CONSTANT text := 'odr-mv-vacuum-analyze';
  c_old CONSTANT text := 'VACUUM (ANALYZE) public.official_donor_rollup_mv;';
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
  IF v_cur IS DISTINCT FROM c_old OR v_rel IS DISTINCT FROM to_regclass('public.official_donor_rollup_mv') OR v_rel IS NULL THEN
    RAISE EXCEPTION '[fix1521-revert-odr-row] read-back failed: % unit_call %, vac_rel %', c_job, v_cur, v_rel;
  END IF;
  RAISE NOTICE '[fix1521-revert-odr-row] read-back ok: % unit_call %, vac_rel %', c_job, v_cur, v_rel;
END $$;
