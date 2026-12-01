-- =============================================================================
-- FIX-1425 REVERT — restore enforce_ec_window_budget() and
-- enforce_cron_job_budgets() to 20260826000000_fix1101's bodies and comments,
-- verbatim. NOT a migration: run by hand, only on Craig's word.
--
--   enforce_ec_window_budget  117e63c5377cc29eb457d89d81cce129 → e20fdc7847b927159302580089230750
--   enforce_cron_job_budgets  6d3651f436a803e7dffb1a2e128f4228 → 4996f602cc1a1ece3ebc4921fc63d037
--
-- The mirror of the forward file's guard: it RAISEs unless each live body is
-- FIX-1425's (or already fix1101's), so it cannot overwrite a body some later
-- file put there. The read-back RAISEs unless both md5s are fix1101's with
-- proconfig, prosecdef and ACL unchanged. Rows with outcome
-- 'deferred_sibling_cancel' stay in ec_window_budget_action; fix1101's bodies
-- never read them (the window once-guard keys on 'canceled').
--
-- Local:  node scripts/db-query.mjs --local --file scripts/fix1425-revert-one-cancel-per-backend.sql
-- Prod (Craig only; one line, from the PRIMARY checkout's packages/data):
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1425 revert" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1425-revert-one-cancel-per-backend.sql"
-- No pause is needed: neither body is a dispatcher pin, and the */2 watchdog
-- that calls them reads whichever body is live at its next call.
-- =============================================================================

DO $$
DECLARE
  v_w text;
  v_j text;
BEGIN
  SELECT md5(prosrc) INTO v_w FROM pg_proc
   WHERE proname = 'enforce_ec_window_budget' AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_j FROM pg_proc
   WHERE proname = 'enforce_cron_job_budgets' AND pronamespace = 'public'::regnamespace;
  IF v_w IS NULL OR v_w NOT IN ('117e63c5377cc29eb457d89d81cce129', 'e20fdc7847b927159302580089230750') THEN
    RAISE EXCEPTION '[fix1425 revert] enforce_ec_window_budget md5 % is neither FIX-1425''s 117e63c5377cc29eb457d89d81cce129 nor fix1101''s e20fdc7847b927159302580089230750 — refusing',
      v_w;
  END IF;
  IF v_j IS NULL OR v_j NOT IN ('6d3651f436a803e7dffb1a2e128f4228', '4996f602cc1a1ece3ebc4921fc63d037') THEN
    RAISE EXCEPTION '[fix1425 revert] enforce_cron_job_budgets md5 % is neither FIX-1425''s 6d3651f436a803e7dffb1a2e128f4228 nor fix1101''s 4996f602cc1a1ece3ebc4921fc63d037 — refusing',
      v_j;
  END IF;
  RAISE NOTICE '[fix1425 revert] guard: enforce_ec_window_budget % (%) · enforce_cron_job_budgets % (%)',
    v_w, CASE WHEN v_w = 'e20fdc7847b927159302580089230750' THEN 'already fix1101' ELSE 'fix1425' END,
    v_j, CASE WHEN v_j = '4996f602cc1a1ece3ebc4921fc63d037' THEN 'already fix1101' ELSE 'fix1425' END;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_ec_window_budget()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  c_state_key  CONSTANT text := 'entity_connections_window_inflight';
  c_budget_key CONSTANT text := 'entity_connections_window_budget';
  c_default    CONSTANT int  := 1800;   -- 30 minutes
  v_state      jsonb;
  v_idx        int;
  v_started    timestamptz;
  v_pid        int;
  v_budget     int;
  v_age        numeric;
  v_present    boolean;
  v_signaled   boolean;
BEGIN
  SELECT value INTO v_state FROM public.pipeline_state WHERE key = c_state_key;

  IF v_state IS NULL OR v_state->>'started_at' IS NULL THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'no window in flight');
  END IF;

  v_idx     := (v_state->>'window_idx')::int;
  v_started := (v_state->>'started_at')::timestamptz;
  v_pid     := (v_state->>'backend_pid')::int;

  -- Floor of 5 s, not a comfortable 60: FIX-1056's precedent is that this
  -- override exists partly so the repro paths exercise the SHIPPED code rather
  -- than a test variant of it, and a 60 s floor would force the forced-budget
  -- proof to run against a copy of this function instead of this function.
  SELECT GREATEST(5, (value->>'seconds')::int) INTO v_budget
    FROM public.pipeline_state
   WHERE key = c_budget_key AND (value->>'seconds') IS NOT NULL;
  v_budget := COALESCE(v_budget, c_default);

  v_age := EXTRACT(epoch FROM (clock_timestamp() - v_started));

  IF v_pid IS NULL THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'no backend_pid published',
                              'window_idx', v_idx);
  END IF;

  -- ── FIX-1035: LIVENESS FIRST ───────────────────────────────────────────────
  -- Presence alone, deliberately weaker than the cancel probe below: absence is
  -- the only unambiguous signal, and any extra predicate could turn "alive but
  -- momentarily not matching" into a false reap.
  SELECT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.pid = v_pid)
    INTO v_present;

  IF NOT v_present THEN
    -- The driver died without clearing its published window. Clear it here so a
    -- later firing is not handed a phantom, and record that we did. The window
    -- itself rolled back with its backend; nothing is lost and nothing needs
    -- undoing — FIX-1069's ratchet advances a watermark only inside the
    -- window's own committed transaction.
    DELETE FROM public.pipeline_state WHERE key = c_state_key;

    INSERT INTO public.ec_window_budget_action
      (window_idx, window_started, backend_pid, age_seconds, budget_seconds, signaled, outcome)
    VALUES
      (v_idx, v_started, v_pid, round(v_age, 1), v_budget, false, 'reaped_dead_backend');

    RAISE WARNING '[ec-window watchdog] published backend pid % gone while window % was in flight — cleared (age %s is an UPPER BOUND on how long it ran, not a measurement)',
      v_pid, v_idx, round(v_age)::int;

    RETURN jsonb_build_object('action', 'reaped', 'window_idx', v_idx,
                              'pid', v_pid, 'age_seconds', round(v_age, 1));
  END IF;

  IF v_age <= v_budget THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'within budget',
                              'window_idx', v_idx, 'age_seconds', round(v_age, 1),
                              'budget_seconds', v_budget);
  END IF;

  -- Cancel at most once per published window. Without this the watchdog would
  -- fire again two minutes later and cancel the driver's own bookkeeping, which
  -- is precisely the stranded-'running'-row failure FIX-1030 exists to prevent.
  IF EXISTS (
    SELECT 1 FROM public.ec_window_budget_action a
     WHERE a.window_started = v_started
       AND a.window_idx     = v_idx
       AND a.outcome        = 'canceled'
  ) THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'already cancelled this window',
                              'window_idx', v_idx);
  END IF;

  -- Narrow cancel probe: same database, not idle, and started BEFORE the window
  -- it claims to be running — a recycled pid necessarily started later.
  PERFORM 1
  FROM pg_stat_activity a
  WHERE a.pid            = v_pid
    AND a.datname        = current_database()
    AND a.state         <> 'idle'
    AND a.backend_start  < v_started;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('action', 'none', 'reason', 'cancel probe unsatisfied',
                              'window_idx', v_idx, 'pid', v_pid);
  END IF;

  -- Lands in the driver's FIX-1028 `WHEN query_canceled` handler for the window
  -- loop: the cancelled window rolls back whole (edges AND watermark together),
  -- previously banked windows survive, the loop EXITs, next_arm names the
  -- window, and the run closes 'partial' and resumable.
  v_signaled := pg_cancel_backend(v_pid);

  INSERT INTO public.ec_window_budget_action
    (window_idx, window_started, backend_pid, age_seconds, budget_seconds, signaled, outcome)
  VALUES
    (v_idx, v_started, v_pid, round(v_age, 1), v_budget, v_signaled, 'canceled');

  RAISE WARNING '[ec-window watchdog] cancelled window % (pid %) after %s — budget %s',
    v_idx, v_pid, round(v_age)::int, v_budget;

  RETURN jsonb_build_object('action', 'canceled', 'window_idx', v_idx, 'pid', v_pid,
                            'age_seconds', round(v_age, 1), 'budget_seconds', v_budget,
                            'signaled', v_signaled);
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_ec_window_budget() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.enforce_ec_window_budget() IS
  'FIX-1101 — bounds a SINGLE entity_connections donations window from outside '
  'the backend running it, because FIX-1071''s whole-run bound cannot see '
  'inside one window (prod 2026-08-24: window 5 spent 13,740s of an 18,000s '
  'budget on 5.4% of the run''s work). FIX-1030''s unit-watchdog shape with '
  'FIX-1035''s liveness-first ordering. Default 30 min, overridable at '
  'pipeline_state.entity_connections_window_budget = {"seconds": N}. Survives '
  'not knowing WHY a window is slow, which is the point — the cause of the '
  '08-24 outlier was never established and looks box-wide (FIX-1103).';

CREATE OR REPLACE FUNCTION public.enforce_cron_job_budgets()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  r          record;
  v_target   text;
  v_signaled boolean;
  v_acted    jsonb := '[]'::jsonb;
  v_checked  int   := 0;
  v_window   jsonb := jsonb_build_object('action', 'none', 'reason', 'not evaluated');
BEGIN
  FOR r IN
    SELECT d.runid,
           d.jobid,
           j.jobname,
           j.command,
           d.job_pid,
           d.start_time,
           b.budget_seconds,
           EXTRACT(epoch FROM (clock_timestamp() - d.start_time)) AS age
    FROM cron.job_run_details d
    JOIN cron.job              j ON j.jobid   = d.jobid
    JOIN public.cron_job_budget b ON b.jobname = j.jobname
    WHERE d.status = 'running'
    ORDER BY d.start_time
  LOOP
    v_checked := v_checked + 1;

    -- within budget: nothing to do
    CONTINUE WHEN r.age <= r.budget_seconds;

    -- already cancelled this firing
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.cron_job_budget_action a WHERE a.runid = r.runid
    );

    -- pg_cron did not record a pid for this run
    CONTINUE WHEN r.job_pid IS NULL;

    -- The procedure this job CALLs, e.g. 'public.refresh_treemap_individuals_global'.
    v_target := substring(r.command from 'CALL\s+([a-zA-Z0-9_."]+)');
    CONTINUE WHEN v_target IS NULL;

    PERFORM 1
    FROM pg_stat_activity a
    WHERE a.pid           = r.job_pid
      AND a.datname       = current_database()
      AND a.state        <> 'idle'
      AND a.backend_start <= r.start_time + interval '2 minutes'
      AND a.query ILIKE '%' || v_target || '%';

    CONTINUE WHEN NOT FOUND;

    -- The cancel lands in the target procedure's FIX-1028 / FIX-1021
    -- `WHEN query_canceled` handler, which closes its data_sync_log row
    -- 'partial' rather than leaving it stranded 'running'.
    v_signaled := pg_cancel_backend(r.job_pid);

    INSERT INTO public.cron_job_budget_action
      (runid, jobid, jobname, job_pid, age_seconds, budget_seconds, signaled)
    VALUES
      (r.runid, r.jobid, r.jobname, r.job_pid, round(r.age, 1), r.budget_seconds, v_signaled);

    RAISE WARNING '[cron-budget watchdog] cancelled % (jobid %, runid %, pid %) after %s — budget %s',
      r.jobname, r.jobid, r.runid, r.job_pid, round(r.age)::int, r.budget_seconds;

    v_acted := v_acted || jsonb_build_object(
      'jobname',        r.jobname,
      'jobid',          r.jobid,
      'runid',          r.runid,
      'pid',            r.job_pid,
      'age_seconds',    round(r.age, 1),
      'budget_seconds', r.budget_seconds,
      'signaled',       v_signaled);
  END LOOP;

  -- ── FIX-1101 — the per-window check, on the same firing ────────────────────
  BEGIN
    v_window := public.enforce_ec_window_budget();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING '[cron-budget watchdog] ec-window check failed: %', SQLERRM;
    v_window := jsonb_build_object('action', 'error', 'reason', SQLERRM);
  END;

  RETURN jsonb_build_object(
    'checked',   v_checked,
    'canceled',  jsonb_array_length(v_acted),
    'actions',   v_acted,
    'ec_window', v_window);
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_cron_job_budgets() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.enforce_cron_job_budgets() IS
  'FIX-1063 — bounds any pg_cron job listed in cron_job_budget from OUTSIDE '
  'the backend running it, because a CALL cannot bound itself: statement_timeout '
  'is armed once at CALL time and no SET, proconfig, or post-COMMIT transaction '
  'restart re-arms it (measured, FIX-1056). Generalises FIX-1030''s '
  'enforce_derived_mvs_unit_budget() by keying off cron.job_run_details.job_pid, '
  'so target jobs need no instrumentation. Cancels at most once per runid; '
  'every unsatisfied check refuses to cancel. FIX-1101: also runs '
  'enforce_ec_window_budget() on the same firing, so the per-window bound '
  'inherits this job''s */2 cadence instead of racing it from a sibling job.';

DO $$
DECLARE
  c_cfg   CONSTANT text := 'search_path=public, pg_catalog';
  c_acl   CONSTANT text := '{postgres=X/postgres,service_role=X/postgres}';
  v_missing text[] := '{}';
  v_w   text; v_w_cfg text; v_w_def boolean; v_w_acl text;
  v_j   text; v_j_cfg text; v_j_def boolean; v_j_acl text;
BEGIN
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, proacl::text
    INTO v_w, v_w_cfg, v_w_def, v_w_acl
    FROM pg_proc WHERE proname = 'enforce_ec_window_budget' AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, proacl::text
    INTO v_j, v_j_cfg, v_j_def, v_j_acl
    FROM pg_proc WHERE proname = 'enforce_cron_job_budgets' AND pronamespace = 'public'::regnamespace;
  IF v_w IS DISTINCT FROM 'e20fdc7847b927159302580089230750' THEN
    v_missing := v_missing || format('enforce_ec_window_budget md5 %s, expected fix1101''s e20fdc7847b927159302580089230750', v_w)::text;
  END IF;
  IF v_j IS DISTINCT FROM '4996f602cc1a1ece3ebc4921fc63d037' THEN
    v_missing := v_missing || format('enforce_cron_job_budgets md5 %s, expected fix1101''s 4996f602cc1a1ece3ebc4921fc63d037', v_j)::text;
  END IF;
  IF v_w_cfg IS DISTINCT FROM c_cfg OR v_w_def OR v_w_acl IS DISTINCT FROM c_acl THEN
    v_missing := v_missing || format('enforce_ec_window_budget proconfig %L secdef %s acl %s', v_w_cfg, v_w_def, v_w_acl)::text;
  END IF;
  IF v_j_cfg IS DISTINCT FROM c_cfg OR v_j_def OR v_j_acl IS DISTINCT FROM c_acl THEN
    v_missing := v_missing || format('enforce_cron_job_budgets proconfig %L secdef %s acl %s', v_j_cfg, v_j_def, v_j_acl)::text;
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1425 revert] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1425 revert] read-back ok: enforce_ec_window_budget % · enforce_cron_job_budgets % (fix1101''s) · both proconfig % secdef f acl %',
    v_w, v_j, c_cfg, c_acl;
END $$;
