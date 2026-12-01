-- =============================================================================
-- FIX-1425 — one cancel per backend. The window-budget enforcer and the
-- job-budget enforcer each skip a backend the other cancelled in the last 300 s
-- (cc-335, one class-P file; two CREATE OR REPLACE FUNCTION, neither pinned).
--
-- THE FINDING (cc-292 read 3; cc-335 read 4). Twice, one watchdog call found
-- an ec-crawl one-shot over its job budget AND its published donations window
-- over the window budget, and both enforcers signalled the same pid:
--
--   11-16  runid 245045, pid 2950021, window 8, both acted_at 12:56:20.340215Z
--          (vercel); the run failed 12:56:22Z
--   11-23  runid 268985, pid 3840415, window 1, both acted_at 00:22:05.922883Z
--          (pg_cron); the run failed 00:23:56Z
--
-- Both runs failed with `canceling statement due to user request / CONTEXT:
-- PL/pgSQL function run_entity_connections_rebuild(text,integer) line 474 at
-- assignment`. Line 474 is the first statement INSIDE the window's FIX-1028
-- `WHEN query_canceled` handler. enforce_cron_job_budgets() runs its job loop
-- first and calls enforce_ec_window_budget() last, in one transaction, so the
-- job-level cancel went first and the handler caught it; the window enforcer's
-- cancel arrived while the handler ran. A block's handlers do not cover their
-- own body, so the second cancel escaped the procedure, the terminal UPDATE never
-- ran, and the unit ended `failed` where a `partial` naming its window was due.
--
-- DECISIONS (cc-335, the shape Craig ratified 11-30 as (a)):
--   D1 one cancel per backend per 300 s, across both enforcers.
--      c_sibling_grace CONSTANT int := 300 in each body. A constant, not a dial.
--   D2 enforce_ec_window_budget(): after its age check and its own once-guard,
--      before the cancel probe — a signalled cron_job_budget_action row for
--      this pid, acted on or after the window started and inside the grace,
--      means NO cancel. One ec_window_budget_action row per window records it,
--      outcome 'deferred_sibling_cancel', signaled false (a second call inside
--      the grace writes none). Its once-guard keys on 'canceled', so the
--      deferral row never blocks a later cancel.
--   D3 enforce_cron_job_budgets(): in the loop, before the probe — a signalled
--      'canceled' ec_window_budget_action row for this pid, its window started
--      at or after the run and acted on inside the grace, means CONTINUE. It
--      writes NO cron_job_budget_action row (a row's presence is the
--      once-per-run guard, so a row would stop it cancelling for good). The
--      payload gains `deferred`. Past the grace, a run still over budget and
--      alive is cancelled as before.
--   D4 the order inside enforce_cron_job_budgets() stays: the job loop, then
--      the window check. D2 covers one call; D3 covers a window cancel in one
--      call and a job budget coming due in the next, while the handler is
--      still closing the run.
--   D5 nothing else moves: not run_entity_connections_rebuild or its handler,
--      not dispatch_one_unit or any pin, not run_cron_watchdogs, not the
--      route, not a budget row, not pipeline_state.
--   D6 each function behind a guard on the live md5(prosrc) (fix1101's, or
--      already this file's); SET search_path, the REVOKE and the COMMENT
--      restated (each comment gains one FIX-1425 sentence); a read-back NOTICE
--      of each new md5 with its unchanged proconfig, prosecdef and ACL.
--
-- THE CHANGE, against 20260826000000's text (additions only; every fix1101
-- line is kept, in order):
--   enforce_ec_window_budget  e20fdc7847b927159302580089230750
--                          →  117e63c5377cc29eb457d89d81cce129
--     + DECLARE c_sibling_grace, v_sib_runid, v_sib_age
--     + the D2 block between the once-guard and the cancel probe
--   enforce_cron_job_budgets  4996f602cc1a1ece3ebc4921fc63d037
--                          →  6d3651f436a803e7dffb1a2e128f4228
--     + DECLARE c_sibling_grace, v_deferred, v_win_id, v_win_age
--     + the D3 block immediately before the pg_stat_activity probe
--     + 'deferred' in the returned jsonb
--
-- NOT CHANGED, deliberately. Two live callers (pg_cron jobid 44 */2, and the
-- Vercel route via run_cron_watchdogs() */2) each run in their own
-- transaction, so a sibling row written by one is invisible to the other until
-- it commits. Serialising the two is out of FIX-1425's scope; this file makes
-- one CALL send one cancel.
--
-- ROLLBACK: scripts/fix1425-revert-one-cancel-per-backend.sql — fix1101's two
-- bodies and comments verbatim, behind the mirror guard. Rows written with
-- outcome 'deferred_sibling_cancel' stay (inert without these bodies).
-- =============================================================================


-- ═══════════════════════════════════════════════════════════════════════════
-- (1) guard — the live bodies are fix1101's, or already this file's
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_w text;
  v_j text;
BEGIN
  SELECT md5(prosrc) INTO v_w FROM pg_proc
   WHERE proname = 'enforce_ec_window_budget' AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_j FROM pg_proc
   WHERE proname = 'enforce_cron_job_budgets' AND pronamespace = 'public'::regnamespace;
  IF v_w IS NULL OR v_w NOT IN ('e20fdc7847b927159302580089230750', '117e63c5377cc29eb457d89d81cce129') THEN
    RAISE EXCEPTION '[fix1425] enforce_ec_window_budget md5 % is neither fix1101''s e20fdc7847b927159302580089230750 nor this file''s 117e63c5377cc29eb457d89d81cce129 — rebuild this file on the live body',
      v_w;
  END IF;
  IF v_j IS NULL OR v_j NOT IN ('4996f602cc1a1ece3ebc4921fc63d037', '6d3651f436a803e7dffb1a2e128f4228') THEN
    RAISE EXCEPTION '[fix1425] enforce_cron_job_budgets md5 % is neither fix1101''s 4996f602cc1a1ece3ebc4921fc63d037 nor this file''s 6d3651f436a803e7dffb1a2e128f4228 — rebuild this file on the live body',
      v_j;
  END IF;
  RAISE NOTICE '[fix1425] guard: enforce_ec_window_budget % (%) · enforce_cron_job_budgets % (%)',
    v_w, CASE WHEN v_w = '117e63c5377cc29eb457d89d81cce129' THEN 'already new' ELSE 'fix1101' END,
    v_j, CASE WHEN v_j = '6d3651f436a803e7dffb1a2e128f4228' THEN 'already new' ELSE 'fix1101' END;
END $$;


-- ═══════════════════════════════════════════════════════════════════════════
-- (2) enforce_ec_window_budget() — D2
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.enforce_ec_window_budget()
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
DECLARE
  c_state_key  CONSTANT text := 'entity_connections_window_inflight';
  c_budget_key CONSTANT text := 'entity_connections_window_budget';
  c_default    CONSTANT int  := 1800;   -- 30 minutes
  -- FIX-1425 — one cancel per backend per this many seconds, across both
  -- enforcers. A constant, not a dial.
  c_sibling_grace CONSTANT int := 300;
  v_state      jsonb;
  v_idx        int;
  v_started    timestamptz;
  v_pid        int;
  v_budget     int;
  v_age        numeric;
  v_present    boolean;
  v_signaled   boolean;
  v_sib_runid  bigint;    -- FIX-1425
  v_sib_age    numeric;   -- FIX-1425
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

  -- ── FIX-1425 — defer to a job-level cancel already sent to this backend ────
  -- enforce_cron_job_budgets() runs its job loop BEFORE calling this, in one
  -- transaction. If that loop (this call or one inside the grace) signalled
  -- this pid, that cancel is landing in the driver's FIX-1028 window handler;
  -- a second one would arrive INSIDE the handler, which does not cover its own
  -- body, and escape the procedure (11-16 and 11-23: `line 474 at
  -- assignment`). One row per window records the deferral; the once-guard
  -- above keys on 'canceled', so this row never blocks a later cancel.
  SELECT a.runid, round(EXTRACT(epoch FROM (clock_timestamp() - a.acted_at)), 1)
    INTO v_sib_runid, v_sib_age
    FROM public.cron_job_budget_action a
   WHERE a.job_pid  = v_pid
     AND a.signaled
     AND a.acted_at >= v_started
     AND a.acted_at >  now() - make_interval(secs => c_sibling_grace)
   ORDER BY a.acted_at DESC
   LIMIT 1;

  IF FOUND THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.ec_window_budget_action a
       WHERE a.window_started = v_started
         AND a.window_idx     = v_idx
         AND a.outcome        = 'deferred_sibling_cancel'
    ) THEN
      INSERT INTO public.ec_window_budget_action
        (window_idx, window_started, backend_pid, age_seconds, budget_seconds, signaled, outcome)
      VALUES
        (v_idx, v_started, v_pid, round(v_age, 1), v_budget, false, 'deferred_sibling_cancel');

      RAISE WARNING '[ec-window watchdog] window % (pid %) over budget after %s — NOT cancelled: runid % was cancelled at its job budget %s ago (one cancel per backend per %s s, FIX-1425)',
        v_idx, v_pid, round(v_age)::int, v_sib_runid, v_sib_age, c_sibling_grace;
    END IF;

    RETURN jsonb_build_object('action', 'none',
                              'reason', format('deferred: runid %s was cancelled at its job budget %s s ago (FIX-1425)',
                                               v_sib_runid, v_sib_age),
                              'window_idx', v_idx, 'pid', v_pid,
                              'sibling_runid', v_sib_runid,
                              'sibling_age_seconds', v_sib_age);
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
  '08-24 outlier was never established and looks box-wide (FIX-1103). '
  'FIX-1425 (cc-335): sends no cancel to a backend enforce_cron_job_budgets() '
  'signalled inside the last 300 s, and records one deferred_sibling_cancel row '
  'for the window instead, so a second cancel never lands inside the driver''s '
  'own query_canceled handler.';


-- ═══════════════════════════════════════════════════════════════════════════
-- (3) enforce_cron_job_budgets() — D3, D4
-- ═══════════════════════════════════════════════════════════════════════════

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
  -- FIX-1425 — one cancel per backend per this many seconds, across both
  -- enforcers. A constant, not a dial.
  c_sibling_grace CONSTANT int := 300;
  v_deferred jsonb := '[]'::jsonb;   -- FIX-1425
  v_win_id   bigint;                 -- FIX-1425
  v_win_age  numeric;                -- FIX-1425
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

    -- ── FIX-1425 — defer to a window-level cancel already sent to this pid ──
    -- enforce_ec_window_budget() signalled this backend inside the grace, for
    -- a window this run started: that cancel is landing in the driver's
    -- FIX-1028 handler, and a second one would arrive INSIDE the handler and
    -- escape the procedure. NO cron_job_budget_action row: its presence is the
    -- once-per-run guard above, so a row would stop this loop cancelling the
    -- run for good. Past the grace, a run still over budget and alive is
    -- cancelled below as before.
    SELECT w.id, round(EXTRACT(epoch FROM (clock_timestamp() - w.acted_at)), 1)
      INTO v_win_id, v_win_age
      FROM public.ec_window_budget_action w
     WHERE w.backend_pid    = r.job_pid
       AND w.outcome        = 'canceled'
       AND w.signaled
       AND w.window_started >= r.start_time
       AND w.acted_at       >  now() - make_interval(secs => c_sibling_grace)
     ORDER BY w.acted_at DESC
     LIMIT 1;

    IF FOUND THEN
      RAISE WARNING '[cron-budget watchdog] deferred % (jobid %, runid %, pid %) after %s — ec_window_budget_action id % cancelled this backend %s ago (one cancel per backend per %s s, FIX-1425)',
        r.jobname, r.jobid, r.runid, r.job_pid, round(r.age)::int, v_win_id, v_win_age, c_sibling_grace;

      v_deferred := v_deferred || jsonb_build_object(
        'jobname',                   r.jobname,
        'runid',                     r.runid,
        'pid',                       r.job_pid,
        'window_action_id',          v_win_id,
        'window_action_age_seconds', v_win_age);
      CONTINUE;
    END IF;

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
    'deferred',  v_deferred,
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
  'inherits this job''s */2 cadence instead of racing it from a sibling job. '
  'FIX-1425 (cc-335): skips a run whose pid an enforce_ec_window_budget() cancel '
  'signalled inside the last 300 s, for a window that run started (no ledger '
  'row; the payload''s deferred array names it), so one backend gets one cancel.';


-- ═══════════════════════════════════════════════════════════════════════════
-- (4) read-back — RAISE on any miss
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  c_new_w CONSTANT text := '117e63c5377cc29eb457d89d81cce129';
  c_old_w CONSTANT text := 'e20fdc7847b927159302580089230750';
  c_new_j CONSTANT text := '6d3651f436a803e7dffb1a2e128f4228';
  c_old_j CONSTANT text := '4996f602cc1a1ece3ebc4921fc63d037';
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
  IF v_w IS DISTINCT FROM c_new_w THEN
    v_missing := v_missing || format('enforce_ec_window_budget md5 %s, expected %s (was %s)', v_w, c_new_w, c_old_w)::text;
  END IF;
  IF v_j IS DISTINCT FROM c_new_j THEN
    v_missing := v_missing || format('enforce_cron_job_budgets md5 %s, expected %s (was %s)', v_j, c_new_j, c_old_j)::text;
  END IF;
  IF v_w_cfg IS DISTINCT FROM c_cfg OR v_w_def OR v_w_acl IS DISTINCT FROM c_acl THEN
    v_missing := v_missing || format('enforce_ec_window_budget proconfig %L secdef %s acl %s', v_w_cfg, v_w_def, v_w_acl)::text;
  END IF;
  IF v_j_cfg IS DISTINCT FROM c_cfg OR v_j_def OR v_j_acl IS DISTINCT FROM c_acl THEN
    v_missing := v_missing || format('enforce_cron_job_budgets proconfig %L secdef %s acl %s', v_j_cfg, v_j_def, v_j_acl)::text;
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1425] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1425] read-back ok: enforce_ec_window_budget % (was %) · enforce_cron_job_budgets % (was %) · both proconfig % secdef f acl % (unchanged)',
    v_w, c_old_w, v_j, c_old_j, c_cfg, c_acl;
END $$;
