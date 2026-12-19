-- scripts/fix1516-revert-crs-watch-cadence.sql — FIX-1516 (cc-420): the revert of
-- supabase/migrations/20261215001000_fix1516_crs_summaries_watch_cadence_72.sql.
--
-- Puts back what prod held before the push. cc-420's before-read
-- (docs/audits/2026-12-15-fix1516-prod-before.json) found NO
-- rollup_watch_overrides row for congress_crs_summaries, so the revert is a
-- DELETE of the one row the migration wrote. It is guarded on that row reading
-- cadence_hours 72 with the migration's note, not retired, and either not held
-- or held by a prod session:
--   not held             -> DELETE (prod's before-state: no row);
--   a session's hold     -> cadence_hours NULL and the session's own note
--                           (SESSION_HOLD_NOTE, packages/data/src/lib/prod-session.ts),
--                           so the hold stands and the release's
--                           deleteInertHoldRows() removes the row as inert. A
--                           GHA-driven pipeline is not in Q_GUARDED_PIPELINES,
--                           so no claim holds it today; the branch is the
--                           clone's from-a-held-row case, put back exactly;
--   a person's hold, another cadence or note, retired -> RAISE: the row is a
--                           decision made since the push, and it is Craig's.
-- No row (or the session's inert NULL row) is a NOTICE and writes nothing, so a
-- second run is safe.
--
-- The read-back RAISEs unless the row is gone (or the session's NULL row), the
-- function's entry for congress_crs_summaries no longer reads 'override', and
-- every other pipeline's entry and the orphans are equal key for key to the
-- answer before the revert. One DO block: --call drops --single-transaction,
-- and the block is still one statement, so a RAISE writes nothing.
--
-- Run, from the PRIMARY's packages/data, under the gate (class P):
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "cc-420 FIX-1516 revert" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1516-revert-crs-watch-cadence.sql"
-- On the clone:
--   node scripts/db-query.mjs --local --file scripts/fix1516-revert-crs-watch-cadence.sql
-- then `supabase migration repair --local --status reverted 20261215001000`
-- if `migration up --local` recorded the version.
-- After FIX-1516's file 2 (cc-440, fix1516_2_fec_bulk_declared_crs_row_deleted.sql) it finds no row.

DO $$
DECLARE
  c_pipeline     CONSTANT text := 'congress_crs_summaries';
  c_note         CONSTANT text := 'FIX-1516 (cc-420) — congress_crs_summaries cadence row: 72 h, so the canary reports past 108 h and escalates past 180 h. crs-summaries is a request-gated walker that rests on next_due_at for up to REASK_AFTER_DAYS (7 d, 168 h), and the canary does not read next_due_at: on the observed median of its bursts (2.25 h) it escalated the whole rest. A stop-gap, Craig 2026-12-13; the migration that makes the canary read next_due_at deletes this row.';
  c_session_note CONSTANT text := 'FIX-1177/1172 — set by claimProdSession(); cleared by release(); a row with this note and no hold is inert';
  v_before       jsonb;
  v_after        jsonb;
  v_now          jsonb;
  v_row          public.rollup_watch_overrides%ROWTYPE;
  v_action       text;
  v_missing      text[] := '{}';
  e              record;
BEGIN
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_pipeline;
  IF NOT FOUND OR (v_row.cadence_hours IS NULL AND v_row.note = c_session_note) THEN
    RAISE NOTICE '[fix1516-revert] nothing to revert: % has %; nothing written', c_pipeline,
      CASE WHEN NOT FOUND THEN 'no row' ELSE 'the session''s inert NULL row' END;
    RETURN;
  END IF;
  IF v_row.cadence_hours IS DISTINCT FROM 72 OR v_row.note IS DISTINCT FROM c_note OR v_row.retired_at IS NOT NULL THEN
    RAISE EXCEPTION '[fix1516-revert] % does not read the migration''s row: cadence_hours %, retired_at %, md5(note) % — changed since the push; nothing written',
      c_pipeline, v_row.cadence_hours, v_row.retired_at, md5(v_row.note);
  END IF;
  IF v_row.held_since IS NOT NULL AND v_row.hold_reason NOT LIKE 'prod session held: %' THEN
    RAISE EXCEPTION '[fix1516-revert] % is held by a person since the push (held_since %, hold_reason %) — Craig''s; nothing written',
      c_pipeline, v_row.held_since, v_row.hold_reason;
  END IF;

  v_before := public.list_scheduled_rollup_pipelines();

  IF v_row.held_since IS NULL THEN
    DELETE FROM public.rollup_watch_overrides
     WHERE pipeline = c_pipeline AND cadence_hours = 72 AND note = c_note AND held_since IS NULL AND retired_at IS NULL;
    v_action := 'deleted';
  ELSE
    UPDATE public.rollup_watch_overrides
       SET cadence_hours = NULL, note = c_session_note, updated_at = now()
     WHERE pipeline = c_pipeline AND cadence_hours = 72 AND note = c_note AND hold_reason LIKE 'prod session held: %';
    v_action := 'set to the session''s NULL row';
  END IF;

  -- The read-back.
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_pipeline;
  IF FOUND AND NOT (v_row.cadence_hours IS NULL AND v_row.note = c_session_note AND v_row.hold_reason LIKE 'prod session held: %') THEN
    v_missing := v_missing || format('the row still reads cadence_hours %s, md5(note) %s', v_row.cadence_hours, md5(v_row.note));
  END IF;
  v_after := public.list_scheduled_rollup_pipelines();
  SELECT x INTO v_now FROM jsonb_array_elements(v_after->'pipelines') x WHERE x->>'pipeline' = c_pipeline;
  IF v_now->>'cadence_source' = 'override' THEN
    v_missing := v_missing || format('%s still reads cadence_source override', c_pipeline);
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
    RAISE EXCEPTION '[fix1516-revert] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;

  RAISE NOTICE '[fix1516-revert] read-back ok: % row %; entry % h from %, report %, escalate %; % pipelines listed, none other moved',
    c_pipeline, v_action, v_now->>'cadence_hours', v_now->>'cadence_source',
    COALESCE(v_now->>'report_after_hours', 'NULL'), COALESCE(v_now->>'escalate_after_hours', 'NULL'),
    jsonb_array_length(v_after->'pipelines');
END $$;
