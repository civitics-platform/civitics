-- supabase/migrations/20261215001000_fix1516_crs_summaries_watch_cadence_72.sql — FIX-1516 (cc-420)
--
-- One rollup_watch_overrides row: congress_crs_summaries at cadence_hours 72,
-- so the canary reports past 108 h and escalates past 180 h. A stop-gap, on
-- Craig's ruling of 2026-12-13 ("recs good", Cowork's 2a); the repair is
-- FIX-1516 itself, and the migration that makes the canary read next_due_at
-- deletes this row.
--
-- Why the canary needs it. crs-summaries is a request-gated walker
-- (job_registry crs-summaries, runner github_actions, `stale_after 2 hours`).
-- A run with nothing to take closes complete with metadata.next_due_at, the
-- oldest ask still without a summary plus REASK_AFTER_DAYS (7 d,
-- packages/data/src/scripts/backfill-crs-summaries.ts), and the dispatcher
-- rests the row on it: a rest of up to 168 h. list_scheduled_rollup_pipelines()
-- does not read next_due_at. FIX-1317's C2 gives a github_actions row no
-- registry cadence on purpose (a cadence from the 2-hour rule would page on a
-- correct rest), so COALESCE(override, registry, cron, median, 168) falls to
-- the observed median of the walker's bursts (2.25 h, support 14 at cc-408),
-- which escalates the same rest past 5.6 h. An override cadence escalates at
-- 2.5 x with no support test: 72 h gives 108 / 180, and 180 h is the longest
-- rest (168 h) plus 12.
--
-- What the row gives up: a walker that has died is reported after 4.5 days and
-- escalates after 7.5.
--
-- One DO block, one transaction:
--   1. the function's answer, before;
--   2. the guard, RAISE unless the answer lists congress_crs_summaries and its
--      row is absent, or reads cadence_hours NULL and retired_at NULL with
--      held_since NULL or a session's hold_reason ('prod session held: %'), or
--      already reads 72 with this file's note (then one NOTICE, nothing written);
--   3. the INSERT … ON CONFLICT DO UPDATE of cadence_hours and note, only onto
--      a row with no cadence and not retired. held_since / hold_reason are not
--      touched: a session's hold is the release's to clear, and a row with a
--      cadence survives deleteInertHoldRows (packages/data/src/lib/prod-session.ts);
--   4. the read-back, RAISE unless the row reads 72 and this note; the entry
--      reads cadence_hours 72, cadence_source 'override', and the thresholds
--      the function's own CASE gives a 72 h override: 108.0 / 180.0, or NULL
--      for both when the row is held or the pipeline has no closure in the
--      lookback (has_closures false, as on a clone whose walker rows are
--      stale); every other key of the entry unchanged; and every other
--      pipeline's entry, and the orphans, equal key for key to step 1's;
--   5. one NOTICE with the row and the entry.
--
-- congress_crs_summaries is GHA-driven, so it is not in Q_GUARDED_PIPELINES
-- and a gated push's claim writes it no row (cc-253's session hold reaches the
-- other pipelines' rows; this file reads them only through the answer, which
-- is the same before and after inside one claim).
-- Revert: scripts/fix1516-revert-crs-watch-cadence.sql.

DO $$
DECLARE
  c_pipeline CONSTANT text := 'congress_crs_summaries';
  c_note     CONSTANT text := 'FIX-1516 (cc-420) — congress_crs_summaries cadence row: 72 h, so the canary reports past 108 h and escalates past 180 h. crs-summaries is a request-gated walker that rests on next_due_at for up to REASK_AFTER_DAYS (7 d, 168 h), and the canary does not read next_due_at: on the observed median of its bursts (2.25 h) it escalated the whole rest. A stop-gap, Craig 2026-12-13; the migration that makes the canary read next_due_at deletes this row.';
  c_moved    CONSTANT text[] := ARRAY['cadence_hours', 'cadence_source', 'report_after_hours', 'escalate_after_hours'];
  v_before   jsonb;
  v_after    jsonb;
  v_was      jsonb;
  v_now      jsonb;
  v_row      public.rollup_watch_overrides%ROWTYPE;
  v_found    boolean;
  v_report   numeric;
  v_escalate numeric;
  v_missing  text[] := '{}';
  e          record;
BEGIN
  -- 1. The answer, before.
  v_before := public.list_scheduled_rollup_pipelines();
  SELECT x INTO v_was FROM jsonb_array_elements(v_before->'pipelines') x WHERE x->>'pipeline' = c_pipeline;

  -- 2. The guard.
  IF v_was IS NULL THEN
    RAISE EXCEPTION '[fix1516] list_scheduled_rollup_pipelines() does not list % — the premise moved; nothing written', c_pipeline;
  END IF;
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_pipeline;
  v_found := FOUND;
  IF v_found THEN
    IF v_row.cadence_hours = 72 AND v_row.note = c_note AND v_row.retired_at IS NULL THEN
      RAISE NOTICE '[fix1516] already applied: % reads cadence_hours 72 with this file''s note; nothing written (entry: %)', c_pipeline, v_was;
      RETURN;
    END IF;
    IF NOT (v_row.cadence_hours IS NULL
            AND v_row.retired_at IS NULL
            AND (v_row.held_since IS NULL OR v_row.hold_reason LIKE 'prod session held: %')) THEN
      RAISE EXCEPTION '[fix1516] % has a row this file may not touch: cadence_hours %, retired_at %, held_since %, hold_reason %, md5(note) % — it is a decision already made; nothing written',
        c_pipeline, v_row.cadence_hours, v_row.retired_at, v_row.held_since, v_row.hold_reason, md5(v_row.note);
    END IF;
  END IF;
  RAISE NOTICE '[fix1516] guard: % listed on % (% h, report %, escalate %); its row %', c_pipeline,
    v_was->>'cadence_source', v_was->>'cadence_hours', v_was->>'report_after_hours', v_was->>'escalate_after_hours',
    CASE WHEN v_found THEN format('reads no cadence (held_since %s)', COALESCE(v_row.held_since::text, 'NULL')) ELSE 'is absent' END;

  -- 3. The row.
  INSERT INTO public.rollup_watch_overrides (pipeline, cadence_hours, note)
  VALUES (c_pipeline, 72, c_note)
  ON CONFLICT (pipeline) DO UPDATE
     SET cadence_hours = EXCLUDED.cadence_hours,
         note          = EXCLUDED.note,
         updated_at    = now()
   WHERE public.rollup_watch_overrides.cadence_hours IS NULL
     AND public.rollup_watch_overrides.retired_at IS NULL;

  -- 4. The read-back.
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_pipeline;
  IF NOT FOUND OR v_row.cadence_hours IS DISTINCT FROM 72 OR v_row.note IS DISTINCT FROM c_note OR v_row.retired_at IS NOT NULL THEN
    v_missing := v_missing || format('the row reads cadence_hours %s, retired_at %s, md5(note) %s',
                                     v_row.cadence_hours, v_row.retired_at, md5(v_row.note));
  END IF;

  v_after := public.list_scheduled_rollup_pipelines();
  SELECT x INTO v_now FROM jsonb_array_elements(v_after->'pipelines') x WHERE x->>'pipeline' = c_pipeline;
  IF v_now IS NULL THEN
    v_missing := v_missing || format('%s is no longer listed', c_pipeline);
  ELSE
    -- The function's own CASE for an override cadence: NULL when held or with
    -- no closure in the lookback; else 1.5 x and 2.5 x.
    IF (v_now->>'held')::boolean OR NOT (v_now->>'has_closures')::boolean THEN
      v_report := NULL; v_escalate := NULL;
    ELSE
      v_report := 108.0; v_escalate := 180.0;
    END IF;
    IF (v_now->>'cadence_hours')::numeric IS DISTINCT FROM 72
       OR v_now->>'cadence_source' IS DISTINCT FROM 'override'
       OR (v_now->>'report_after_hours')::numeric IS DISTINCT FROM v_report
       OR (v_now->>'escalate_after_hours')::numeric IS DISTINCT FROM v_escalate THEN
      v_missing := v_missing || format('%s entry reads %s h from %s, report %s, escalate %s (expected 72 from override, %s / %s)',
                                       c_pipeline, v_now->>'cadence_hours', v_now->>'cadence_source',
                                       COALESCE(v_now->>'report_after_hours', 'NULL'), COALESCE(v_now->>'escalate_after_hours', 'NULL'),
                                       COALESCE(v_report::text, 'NULL'), COALESCE(v_escalate::text, 'NULL'));
    END IF;
    IF (v_was - c_moved) IS DISTINCT FROM (v_now - c_moved) THEN
      v_missing := v_missing || format('%s moved outside its cadence: %s -> %s', c_pipeline, v_was - c_moved, v_now - c_moved);
    END IF;
  END IF;

  IF (v_before->'orphans') IS DISTINCT FROM (v_after->'orphans') THEN
    v_missing := v_missing || format('orphans %s -> %s', v_before->'orphans', v_after->'orphans');
  END IF;
  FOR e IN
    SELECT COALESCE(b.el->>'pipeline', a.el->>'pipeline') AS pipeline, b.el AS was, a.el AS now
      FROM jsonb_array_elements(v_before->'pipelines') b(el)
      FULL JOIN jsonb_array_elements(v_after->'pipelines') a(el) ON a.el->>'pipeline' = b.el->>'pipeline'
     WHERE COALESCE(b.el->>'pipeline', a.el->>'pipeline') <> c_pipeline
  LOOP
    IF e.was IS NULL OR e.now IS NULL THEN
      v_missing := v_missing || format('%s listed %s', e.pipeline, CASE WHEN e.was IS NULL THEN 'after only' ELSE 'before only' END);
    ELSIF e.was IS DISTINCT FROM e.now THEN
      v_missing := v_missing || format('%s moved: %s -> %s', e.pipeline, e.was, e.now);
    END IF;
  END LOOP;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1516] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;

  -- 5. The NOTICE.
  RAISE NOTICE '[fix1516] read-back ok: % row cadence_hours 72, md5(note) %, held_since %; entry % h from %, report %, escalate %, has_closures %; % pipelines listed, none other moved',
    c_pipeline, md5(v_row.note), COALESCE(v_row.held_since::text, 'NULL'),
    v_now->>'cadence_hours', v_now->>'cadence_source',
    COALESCE(v_now->>'report_after_hours', 'NULL'), COALESCE(v_now->>'escalate_after_hours', 'NULL'),
    v_now->>'has_closures', jsonb_array_length(v_after->'pipelines');
END $$;
