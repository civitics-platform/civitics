-- =============================================================================
-- FIX-1516 (file 2 of 2, cc-440) — fec_bulk's cadence is declared, and cc-420's
-- congress_crs_summaries stop-gap row goes.
--
-- A MIGRATION SINCE cc-442. Written by cc-440 (code only, no prod contact) as
-- supabase/held-fix1516/fix1516_2_fec_bulk_declared_crs_row_deleted.sql (not
-- supabase/held/, for the reason file 1's header gives). cc-442 moved it here
-- with one `git mv`, the SQL below this header unchanged, and pushed it after
-- file 1 (20261219003000_fix1516_1_canary_judges_on_what_starts_a_pipeline.sql)
-- in the same class-P push. It refuses until file 1 is live: without file 1
-- the crs walker would fall back to the observed median of its bursts, the
-- escalation cc-420's row was written to stop.
--
-- F1  One rollup_watch_overrides row: fec_bulk, cadence_hours 168 (report
--     252 h, escalate 420 h). Inserted only when no row exists; a row with
--     other values RAISEs; this file's own row is a NOTICE. What starts
--     fec_bulk is a code gate, not a schedule: the nightly's fec phase runs it
--     when shouldRunFecBulk holds (the nominal Sunday, a resume state, a drop
--     pending; packages/data/src/pipelines/fec-hold.ts:58-65). Its complete
--     rows come in a Saturday-then-Sunday pair (gaps p25 24 · p50 83.11 · p75
--     144 h on prod, cc-438 N1), so the observed median read 24.22 h at
--     10:51Z 12-18 (escalate, 107.51 h) and 83.11 h at 05:00Z 12-19 (report,
--     125.67 h) with no new row between. A declaration, not a stop-gap:
--     nothing in the database names a code gate's cadence.
-- F2  DELETE the congress_crs_summaries row cc-420 wrote, matched on
--     cadence_hours 72, no hold, no retirement and its note's
--     `FIX-1516 (cc-420)` prefix; never on an md5 of the note (cc-390).
--     Already absent is a NOTICE; any other shape RAISEs. After it the walker
--     reads its registry cadence (24 h: report 36, escalate 60) on its due
--     instant (file 1, W2 / W3).
--
-- One DO block, one statement: a RAISE anywhere writes nothing, under
-- --call's autocommit too. A second run is two NOTICEs and writes nothing.
-- READ-BACK: the fec_bulk row reads 168 with this note and no hold; the crs
-- row is gone; no other rollup_watch_overrides row changed; in the list's
-- answer fec_bulk (when listed) reads 168 from override and crs (when listed)
-- its registry cadence, each moving only in cadence_hours / cadence_source /
-- report_after_hours / escalate_after_hours, with the thresholds the
-- function's own CASE gives; every other entry and the orphans are equal.
--
-- ROLLBACK, in this order (this file's first):
--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-watch-rows.sql
--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-canary-clock.sql
-- After this file scripts/fix1516-revert-crs-watch-cadence.sql finds no row.
--
-- CLASS: P. One INSERT, one DELETE, a read-back.
-- =============================================================================

DO $$
DECLARE
  c_list_new  CONSTANT text    := '93f5950ca08e747cbdd130455ef7ec25';
  c_fresh_new CONSTANT text    := 'd318b49e37d33aae7e9d8267f4bae92f';
  c_fec       CONSTANT text    := 'fec_bulk';
  c_fec_h     CONSTANT numeric := 168;
  c_fec_note  CONSTANT text    := 'FIX-1516 (cc-440) — fec_bulk declaration row: 168 h, so the canary reports past 252 h and escalates past 420 h. What starts fec_bulk is a code gate, not a schedule: the nightly''s fec phase runs it when shouldRunFecBulk holds (the nominal Sunday, a resume state, a drop pending; packages/data/src/pipelines/fec-hold.ts:58-65). Its complete rows come in a Saturday-then-Sunday pair, so the observed median read 24.22 h at 10:51Z 2026-12-18 and 83.11 h at 05:00Z 2026-12-19 with no new row between. A declaration, not a stop-gap: nothing in the database names a code gate''s cadence. Revert: scripts/fix1516-revert-watch-rows.sql';
  c_crs       CONSTANT text    := 'congress_crs_summaries';
  c_crs_lead  CONSTANT text    := 'FIX-1516 (cc-420) — ';
  c_moved     CONSTANT text[]  := ARRAY['cadence_hours', 'cadence_source', 'report_after_hours', 'escalate_after_hours'];
  v_l         text;
  v_f         text;
  v_row       public.rollup_watch_overrides%ROWTYPE;
  v_fec_wrote boolean := false;
  v_crs_wrote boolean := false;
  v_before    jsonb;
  v_after     jsonb;
  v_rows0     text;
  v_rows1     text;
  v_missing   text[] := '{}';
  v_c         numeric;
  v_r         numeric;
  v_x         numeric;
  v_want_src  text;
  e           record;
BEGIN
  -- 1. The guard: file 1 is live.
  SELECT md5(prosrc) INTO v_l FROM pg_proc
   WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_f FROM pg_proc
   WHERE proname = 'check_rollup_freshness' AND pronamespace = 'public'::regnamespace;
  IF v_l IS DISTINCT FROM c_list_new OR v_f IS DISTINCT FROM c_fresh_new THEN
    RAISE EXCEPTION '[fix1516-2] file 1 is not live: list_scheduled_rollup_pipelines %, check_rollup_freshness % (want % and %) — apply supabase/held-fix1516/fix1516_1_canary_judges_on_what_starts_a_pipeline.sql first; nothing written',
      v_l, v_f, c_list_new, c_fresh_new;
  END IF;

  -- 2. The answer and the other rows, before.
  v_before := public.list_scheduled_rollup_pipelines();
  SELECT string_agg(format('%s|%s|%s|%s|%s|%s', pipeline, cadence_hours, held_since, hold_reason, retired_at, md5(note)), E'\n' ORDER BY pipeline)
    INTO v_rows0 FROM public.rollup_watch_overrides WHERE pipeline NOT IN (c_fec, c_crs);

  -- 3. F1 — fec_bulk's declared cadence.
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_fec;
  IF FOUND THEN
    IF v_row.cadence_hours = c_fec_h AND v_row.note = c_fec_note AND v_row.held_since IS NULL AND v_row.retired_at IS NULL THEN
      RAISE NOTICE '[fix1516-2] F1 already applied: % reads cadence_hours 168 with this file''s note; nothing written', c_fec;
    ELSE
      RAISE EXCEPTION '[fix1516-2] F1: % has a row this file did not write: cadence_hours %, held_since %, hold_reason %, retired_at %, md5(note) % — a decision already made; nothing written',
        c_fec, v_row.cadence_hours, v_row.held_since, v_row.hold_reason, v_row.retired_at, md5(v_row.note);
    END IF;
  ELSE
    INSERT INTO public.rollup_watch_overrides (pipeline, cadence_hours, note) VALUES (c_fec, c_fec_h, c_fec_note);
    v_fec_wrote := true;
  END IF;

  -- 4. F2 — cc-420's stop-gap row goes.
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_crs;
  IF NOT FOUND THEN
    RAISE NOTICE '[fix1516-2] F2 already applied: % has no row; nothing deleted', c_crs;
  ELSIF v_row.cadence_hours = 72 AND v_row.held_since IS NULL AND v_row.retired_at IS NULL AND starts_with(v_row.note, c_crs_lead) THEN
    DELETE FROM public.rollup_watch_overrides
     WHERE pipeline = c_crs AND cadence_hours = 72 AND held_since IS NULL AND retired_at IS NULL AND starts_with(note, c_crs_lead);
    v_crs_wrote := true;
  ELSE
    RAISE EXCEPTION '[fix1516-2] F2: % has a row that is not cc-420''s stop-gap: cadence_hours %, held_since %, hold_reason %, retired_at %, note prefix % — nothing written',
      c_crs, v_row.cadence_hours, v_row.held_since, v_row.hold_reason, v_row.retired_at, left(v_row.note, 20);
  END IF;

  IF NOT v_fec_wrote AND NOT v_crs_wrote THEN
    RETURN;
  END IF;

  -- 5. The read-back.
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_fec;
  IF NOT FOUND OR v_row.cadence_hours IS DISTINCT FROM c_fec_h OR v_row.note IS DISTINCT FROM c_fec_note
     OR v_row.held_since IS NOT NULL OR v_row.retired_at IS NOT NULL THEN
    v_missing := v_missing || format('the %s row reads cadence_hours %s, held_since %s, retired_at %s, md5(note) %s',
                                     c_fec, v_row.cadence_hours, v_row.held_since, v_row.retired_at, md5(v_row.note));
  END IF;
  IF EXISTS (SELECT 1 FROM public.rollup_watch_overrides WHERE pipeline = c_crs) THEN
    v_missing := v_missing || format('the %s row is still there', c_crs);
  END IF;
  SELECT string_agg(format('%s|%s|%s|%s|%s|%s', pipeline, cadence_hours, held_since, hold_reason, retired_at, md5(note)), E'\n' ORDER BY pipeline)
    INTO v_rows1 FROM public.rollup_watch_overrides WHERE pipeline NOT IN (c_fec, c_crs);
  IF v_rows0 IS DISTINCT FROM v_rows1 THEN
    v_missing := v_missing || 'another rollup_watch_overrides row changed'::text;
  END IF;

  v_after := public.list_scheduled_rollup_pipelines();
  IF (v_before->'orphans') IS DISTINCT FROM (v_after->'orphans') THEN
    v_missing := v_missing || format('orphans %s -> %s', v_before->'orphans', v_after->'orphans');
  END IF;
  FOR e IN
    SELECT COALESCE(b.el->>'pipeline', a.el->>'pipeline') AS pipeline, b.el AS was, a.el AS now
      FROM jsonb_array_elements(v_before->'pipelines') b(el)
      FULL JOIN jsonb_array_elements(v_after->'pipelines') a(el) ON a.el->>'pipeline' = b.el->>'pipeline'
     ORDER BY 1
  LOOP
    IF e.was IS NULL OR e.now IS NULL THEN
      v_missing := v_missing || format('%s listed %s', e.pipeline, CASE WHEN e.was IS NULL THEN 'after only' ELSE 'before only' END);
    ELSIF e.pipeline IN (c_fec, c_crs) THEN
      IF (e.was - c_moved) IS DISTINCT FROM (e.now - c_moved) THEN
        v_missing := v_missing || format('%s moved outside its cadence: %s -> %s', e.pipeline, e.was - c_moved, e.now - c_moved);
      END IF;
      v_want_src := CASE WHEN e.pipeline = c_fec THEN 'override' ELSE 'registry' END;
      v_c := (e.now->>'cadence_hours')::numeric;
      IF e.now->>'cadence_source' IS DISTINCT FROM v_want_src OR (e.pipeline = c_fec AND v_c IS DISTINCT FROM c_fec_h) THEN
        v_missing := v_missing || format('%s reads %s h from %s, expected %s', e.pipeline, e.now->>'cadence_hours', e.now->>'cadence_source',
                                         CASE WHEN e.pipeline = c_fec THEN '168 from override' ELSE 'its registry cadence' END);
      END IF;
      IF (e.now->>'held')::boolean OR (e.now->>'retired')::boolean OR NOT (e.now->>'has_closures')::boolean THEN
        v_r := NULL; v_x := NULL;
      ELSE
        v_r := ROUND(v_c * 1.5, 1);
        v_x := CASE WHEN (e.now->>'orphan')::boolean THEN NULL ELSE ROUND(v_c * 2.5, 1) END;
      END IF;
      IF (e.now->>'report_after_hours')::numeric IS DISTINCT FROM v_r
         OR (e.now->>'escalate_after_hours')::numeric IS DISTINCT FROM v_x THEN
        v_missing := v_missing || format('%s thresholds %s / %s, expected %s / %s', e.pipeline,
                                         COALESCE(e.now->>'report_after_hours', 'NULL'), COALESCE(e.now->>'escalate_after_hours', 'NULL'),
                                         COALESCE(v_r::text, 'NULL'), COALESCE(v_x::text, 'NULL'));
      END IF;
      RAISE NOTICE '[fix1516-2] % entry: % h from % (report %, escalate %) -> % h from % (report %, escalate %)', e.pipeline,
        e.was->>'cadence_hours', e.was->>'cadence_source', COALESCE(e.was->>'report_after_hours', 'NULL'), COALESCE(e.was->>'escalate_after_hours', 'NULL'),
        e.now->>'cadence_hours', e.now->>'cadence_source', COALESCE(e.now->>'report_after_hours', 'NULL'), COALESCE(e.now->>'escalate_after_hours', 'NULL');
    ELSIF e.was IS DISTINCT FROM e.now THEN
      v_missing := v_missing || format('%s moved: %s -> %s', e.pipeline, e.was, e.now);
    END IF;
  END LOOP;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1516-2] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1516-2] read-back ok: % row % (168 h, md5(note) %); % row %; % pipelines listed (fec_bulk %, crs %), none other moved',
    c_fec, CASE WHEN v_fec_wrote THEN 'inserted' ELSE 'kept' END, md5(c_fec_note),
    c_crs, CASE WHEN v_crs_wrote THEN 'deleted' ELSE 'already absent' END,
    jsonb_array_length(v_after->'pipelines'),
    CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_after->'pipelines') x WHERE x->>'pipeline' = c_fec) THEN 'listed' ELSE 'not listed' END,
    CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(v_after->'pipelines') x WHERE x->>'pipeline' = c_crs) THEN 'listed' ELSE 'not listed' END;
END $$;
