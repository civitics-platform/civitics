-- =============================================================================
-- supabase/held/fix1563_illinois_monthly_slot_revert.sql
--
-- HELD, NOT A MIGRATION (cc-544): the way back from fix1563_illinois_monthly_slot.sql.
-- It deletes the two rows that file wrote: job_registry state-campaign-il and
-- rollup_watch_overrides state_campaign_il. At the push it moves to scripts/.
--
-- IT DOES NOT STOP THE RUN. The run is started by the line in
-- apps/civitics/vercel.json, path /api/cron/gha-dispatch/state-campaign-il, and
-- taking that line out by commit is what stops it: do that first. To stop only
-- its writes: scripts/state-campaign-il-switch-off.sql.
--
-- It refuses a row that is not the one the file wrote, and one held or retired
-- since. An absent row is a NOTICE, so a second run is safe. After it the canary
-- judges the pipeline on the median gap between its runs again.
-- CLASS: P. One DO block, so a refusal deletes neither row.
--
-- Apply, once the push has moved it, on the clone:
--   node scripts/db-query.mjs --local --file scripts/fix1563_illinois_monthly_slot_revert.sql
-- and on prod through the gate, from the PRIMARY checkout, as
-- docs/OPERATIONS.md §Four held files, one push says.
-- =============================================================================

DO $$
DECLARE
  c_job   CONSTANT text := 'at 0 16 5 * * | github_actions | gha-dispatch:state-campaign-il | state_campaign_il';
  v_job   text;
  v_watch public.rollup_watch_overrides%ROWTYPE;
  v_n     int;
BEGIN
  SELECT concat_ws(' | ', deadline_rule, runner, unit_call, pipeline) INTO v_job
    FROM public.job_registry WHERE job = 'state-campaign-il';
  IF FOUND AND v_job IS DISTINCT FROM c_job THEN
    RAISE EXCEPTION '[fix1563-slot-revert] state-campaign-il reads %, not the row the file wrote (%): read it before deleting', v_job, c_job;
  END IF;
  SELECT * INTO v_watch FROM public.rollup_watch_overrides WHERE pipeline = 'state_campaign_il';
  IF FOUND AND (v_watch.cadence_hours IS DISTINCT FROM 744 OR v_watch.held_since IS NOT NULL OR v_watch.retired_at IS NOT NULL
                OR NOT starts_with(v_watch.note, 'FIX-1563 (cc-544) — ')) THEN
    RAISE EXCEPTION '[fix1563-slot-revert] the state_campaign_il watch row is not the one the file wrote: cadence_hours %, held_since %, hold_reason %, retired_at %, note %',
      v_watch.cadence_hours, v_watch.held_since, v_watch.hold_reason, v_watch.retired_at, left(v_watch.note, 40);
  END IF;
  DELETE FROM public.job_registry WHERE job = 'state-campaign-il';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1563-slot-revert] job_registry state-campaign-il: % row(s) deleted', v_n;
  DELETE FROM public.rollup_watch_overrides WHERE pipeline = 'state_campaign_il';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1563-slot-revert] rollup_watch_overrides state_campaign_il: % row(s) deleted', v_n;
END $$;
