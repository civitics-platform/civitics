-- =============================================================================
-- supabase/held/fix1563_illinois_monthly_slot.sql
--
-- HELD, NOT A MIGRATION (cc-544). It is outside supabase/migrations/ so that no
-- push carries it before its own prompt, which moves it there with one git mv
-- (docs/OPERATIONS.md §Four held files, one push). Its revert is beside it:
-- fix1563_illinois_monthly_slot_revert.sql.
--
-- FIX-1563: Illinois's state campaign money gets its monthly slot, the 5th at
-- 16:00Z. The state makes its files new each morning at about 14:10Z. From
-- 2027-01-13 a run refuses until the state's list names the new legislature,
-- which may be as late as 02-04, so 02-05 is the first day after that.
--
-- TWO ROWS, AND NEITHER STARTS ANYTHING:
--   job_registry            state-campaign-il, in the shape of
--                           20261126008000's: what runs, when, what it costs.
--                           An `at …` rule is never picked by the dispatcher.
--   rollup_watch_overrides  state_campaign_il at 744 h, so the canary reports
--                           past 1,116 h and escalates past 1,860 h. Without it
--                           the canary judges on the median gap between runs,
--                           and the first runs are days apart, not a month.
-- WHAT STARTS THE RUN is a line in apps/civitics/vercel.json, path
-- /api/cron/gha-dispatch/state-campaign-il, schedule 0 16 5 * *. It is not there
-- yet: it goes in after the push, in a commit of its own (cc-545), because with
-- it on the site the run starts by itself and writes.
--
-- GUARD: each row is absent, or reads as this file writes it; no other job names
-- the pipeline. READ-BACK: both rows as written, the dispatcher's pick does not
-- admit the job, and the canary's list, when it lists the pipeline, reads 744
-- from override with the thresholds its own CASE gives (none while the pipeline
-- has no closure in its window).
-- CLASS: P. Two one-row INSERTs. IDEMPOTENT: ON CONFLICT DO NOTHING, and the
-- guard refuses a row that is not this file's. No BEGIN / COMMIT: the clone test
-- runs it in a transaction of its own and rolls it back.
-- ROLLBACK: the revert deletes the two rows. It does not stop the run: taking
-- the line out of vercel.json does.
-- =============================================================================

-- ═══════════════════════════════════════════════════════════════════════════
-- (1) the guard
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  c_job   CONSTANT text := 'at 0 16 5 * * | github_actions | gha-dispatch:state-campaign-il | state_campaign_il | atomic | 5 | cpu | 16 | none | 5400 | {} | t | f | {} | 0';
  v_job   text;
  v_watch public.rollup_watch_overrides%ROWTYPE;
  v_other text;
BEGIN
  SELECT concat_ws(' | ', deadline_rule, runner, unit_call, pipeline, unit_shape, priority, cost_class, cap_mb,
                   COALESCE(exclusion_group, 'none'), budget_seconds, gates, idempotent_refire, phase_lock, yield_to, yield_lead_seconds)
    INTO v_job FROM public.job_registry WHERE job = 'state-campaign-il';
  IF FOUND AND v_job IS DISTINCT FROM c_job THEN
    RAISE EXCEPTION '[fix1563-slot] a state-campaign-il row already exists and is not this file''s: %', v_job;
  END IF;
  SELECT string_agg(job, ', ' ORDER BY job) INTO v_other
    FROM public.job_registry WHERE pipeline = 'state_campaign_il' AND job <> 'state-campaign-il';
  IF v_other IS NOT NULL THEN
    RAISE EXCEPTION '[fix1563-slot] another job already names state_campaign_il: %', v_other;
  END IF;
  SELECT * INTO v_watch FROM public.rollup_watch_overrides WHERE pipeline = 'state_campaign_il';
  IF FOUND AND (v_watch.cadence_hours IS DISTINCT FROM 744 OR v_watch.held_since IS NOT NULL OR v_watch.retired_at IS NOT NULL
                OR NOT starts_with(v_watch.note, 'FIX-1563 (cc-544) — ')) THEN
    RAISE EXCEPTION '[fix1563-slot] state_campaign_il has a watch row that is not this file''s: cadence_hours %, held_since %, hold_reason %, retired_at %, note %',
      v_watch.cadence_hours, v_watch.held_since, v_watch.hold_reason, v_watch.retired_at, left(v_watch.note, 40);
  END IF;
  RAISE NOTICE '[fix1563-slot] guard: job row %; watch row %', COALESCE(v_job, 'absent'),
    CASE WHEN v_watch.pipeline IS NULL THEN 'absent' ELSE 'this file''s' END;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- (2) the two rows
-- ═══════════════════════════════════════════════════════════════════════════

-- job-registry-seed:begin
INSERT INTO public.job_registry (job, runner, pipeline, unit_shape, unit_call, priority, deadline_rule, cost_class, cap_mb, exclusion_group, budget_seconds, gates, idempotent_refire, note) VALUES
  ('state-campaign-il', 'github_actions', 'state_campaign_il', 'atomic', 'gha-dispatch:state-campaign-il', 5, 'at 0 16 5 * *', 'cpu', 16, NULL, 5400, '{}', true, 'FIX-1563 (cc-544): Illinois''s state campaign money, the State Board of Elections'' seven files read whole, once a month; no-band. The 5th at 16:00Z: the state makes the files new at about 14:10Z, and from 2027-01-13 a run refuses until the state''s list names the new legislature. Started by the Vercel cron on /api/cron/gha-dispatch/state-campaign-il alone: the workflow has no schedule: block, and the dispatcher never picks an at-rule. gates {}: the run itself gives way to a held session just before its write, with a skipped row. Writes state_campaign_totals and state_campaign_donors, in one transaction; a second run over the same files changes neither. budget_seconds 5,400 = the workflow''s 90 minutes, nearly all of them the state''s server''s. cap_mb 16: the adding up is done on the runner, and only the rows that differ are sent.')
ON CONFLICT (job) DO NOTHING;
-- job-registry-seed:end

INSERT INTO public.rollup_watch_overrides (pipeline, cadence_hours, note) VALUES
  ('state_campaign_il', 744, 'FIX-1563 (cc-544) — state_campaign_il declaration row: 744 h, so the canary reports past 1,116 h and escalates past 1,860 h. It runs on the 5th of each month (job_registry state-campaign-il, at 0 16 5 * *), and the canary takes no cadence from an at-rule: on the median gap between the first runs, which are days apart, it would call a monthly run late. Revert: scripts/fix1563_illinois_monthly_slot_revert.sql')
ON CONFLICT (pipeline) DO NOTHING;

-- ═══════════════════════════════════════════════════════════════════════════
-- (3) read-back — RAISE on any miss
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  c_job     CONSTANT text := 'at 0 16 5 * * | github_actions | gha-dispatch:state-campaign-il | state_campaign_il | atomic | 5 | cpu | 16 | none | 5400 | {} | t | f | {} | 0';
  v_missing text[] := '{}';
  v_job     text;
  v_picked  boolean;
  v_watch   public.rollup_watch_overrides%ROWTYPE;
  v_entry   jsonb;
  v_report  numeric;
  v_escal   numeric;
BEGIN
  SELECT concat_ws(' | ', deadline_rule, runner, unit_call, pipeline, unit_shape, priority, cost_class, cap_mb,
                   COALESCE(exclusion_group, 'none'), budget_seconds, gates, idempotent_refire, phase_lock, yield_to, yield_lead_seconds),
         (deadline_rule NOT LIKE 'at %' AND (runner = 'pg_cron' OR unit_call ~ '^gha-dispatch:[a-z0-9-]+$'))
    INTO v_job, v_picked FROM public.job_registry WHERE job = 'state-campaign-il';
  IF v_job IS DISTINCT FROM c_job THEN
    v_missing := v_missing || format('state-campaign-il reads %L, expected %L', v_job, c_job)::text;
  END IF;
  IF v_picked IS DISTINCT FROM false THEN
    v_missing := v_missing || 'the dispatcher''s pick admits state-campaign-il'::text;
  END IF;
  SELECT * INTO v_watch FROM public.rollup_watch_overrides WHERE pipeline = 'state_campaign_il';
  IF NOT FOUND OR v_watch.cadence_hours IS DISTINCT FROM 744 OR v_watch.held_since IS NOT NULL OR v_watch.retired_at IS NOT NULL THEN
    v_missing := v_missing || format('the watch row reads cadence_hours %s, held_since %s, retired_at %s',
                                     v_watch.cadence_hours, v_watch.held_since, v_watch.retired_at)::text;
  END IF;
  SELECT x INTO v_entry FROM jsonb_array_elements(public.list_scheduled_rollup_pipelines()->'pipelines') x
   WHERE x->>'pipeline' = 'state_campaign_il';
  IF v_entry IS NOT NULL THEN
    IF (v_entry->>'has_closures')::boolean THEN
      v_report := 1116.0;
      v_escal  := 1860.0;
    END IF;
    IF (v_entry->>'cadence_hours')::numeric IS DISTINCT FROM 744
       OR v_entry->>'cadence_source' IS DISTINCT FROM 'override'
       OR (v_entry->>'report_after_hours')::numeric IS DISTINCT FROM v_report
       OR (v_entry->>'escalate_after_hours')::numeric IS DISTINCT FROM v_escal THEN
      v_missing := v_missing || format('the canary''s list reads %s', v_entry)::text;
    END IF;
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1563-slot] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1563-slot] read-back ok: state-campaign-il %; state_campaign_il 744 h, report %, escalate %',
    v_job, COALESCE(v_report::text, 'none'), COALESCE(v_escal::text, 'none');
END $$;
