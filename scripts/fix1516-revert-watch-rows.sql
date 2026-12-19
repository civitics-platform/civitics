-- scripts/fix1516-revert-watch-rows.sql — FIX-1516 (cc-440) ROLLBACK of file 2
-- (supabase/held-fix1516/fix1516_2_fec_bulk_declared_crs_row_deleted.sql, a
-- migration once a later ops prompt moves it): the fec_bulk row out, and
-- congress_crs_summaries' row back as
-- supabase/migrations/20261215001000_fix1516_crs_summaries_watch_cadence_72.sql
-- wrote it (cadence_hours 72, its note byte for byte).
-- The FIRST of the two reverts; scripts/fix1516-revert-canary-clock.sql runs
-- after it, and refuses while file 2's fec_bulk row stands.
--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-watch-rows.sql
--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-canary-clock.sql
-- Locally: node scripts/db-query.mjs --local --file scripts/fix1516-revert-watch-rows.sql
--
-- Guarded: the fec_bulk row is deleted only while it reads file 2's 168 and
-- note, with no hold and no retirement; absent is a NOTICE; any other shape
-- RAISEs (a decision made since the push, Craig's). The crs row is inserted
-- only when absent; cc-420's row already there is a NOTICE; any other row
-- RAISEs. A second run is two NOTICEs and writes nothing.
-- READ-BACK: no fec_bulk row; the crs row reads 72 with cc-420's note; no other
-- rollup_watch_overrides row changed; in the list's answer the two entries
-- move only in cadence_hours / cadence_source / report_after_hours /
-- escalate_after_hours (crs back to 72 from override, fec_bulk off
-- override), and every other entry and the orphans are equal.
-- One DO block: --call drops --single-transaction, and the block is still one
-- statement, so a RAISE writes nothing.

DO $$
DECLARE
  c_fec       CONSTANT text    := 'fec_bulk';
  c_fec_note  CONSTANT text    := 'FIX-1516 (cc-440) — fec_bulk declaration row: 168 h, so the canary reports past 252 h and escalates past 420 h. What starts fec_bulk is a code gate, not a schedule: the nightly''s fec phase runs it when shouldRunFecBulk holds (the nominal Sunday, a resume state, a drop pending; packages/data/src/pipelines/fec-hold.ts:58-65). Its complete rows come in a Saturday-then-Sunday pair, so the observed median read 24.22 h at 10:51Z 2026-12-18 and 83.11 h at 05:00Z 2026-12-19 with no new row between. A declaration, not a stop-gap: nothing in the database names a code gate''s cadence. Revert: scripts/fix1516-revert-watch-rows.sql';
  c_crs       CONSTANT text    := 'congress_crs_summaries';
  c_crs_note  CONSTANT text    := 'FIX-1516 (cc-420) — congress_crs_summaries cadence row: 72 h, so the canary reports past 108 h and escalates past 180 h. crs-summaries is a request-gated walker that rests on next_due_at for up to REASK_AFTER_DAYS (7 d, 168 h), and the canary does not read next_due_at: on the observed median of its bursts (2.25 h) it escalated the whole rest. A stop-gap, Craig 2026-12-13; the migration that makes the canary read next_due_at deletes this row.';
  c_moved     CONSTANT text[]  := ARRAY['cadence_hours', 'cadence_source', 'report_after_hours', 'escalate_after_hours'];
  v_row       public.rollup_watch_overrides%ROWTYPE;
  v_fec_wrote boolean := false;
  v_crs_wrote boolean := false;
  v_before    jsonb;
  v_after     jsonb;
  v_rows0     text;
  v_rows1     text;
  v_missing   text[] := '{}';
  e           record;
BEGIN
  v_before := public.list_scheduled_rollup_pipelines();
  SELECT string_agg(format('%s|%s|%s|%s|%s|%s', pipeline, cadence_hours, held_since, hold_reason, retired_at, md5(note)), E'\n' ORDER BY pipeline)
    INTO v_rows0 FROM public.rollup_watch_overrides WHERE pipeline NOT IN (c_fec, c_crs);

  -- The fec_bulk row out.
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_fec;
  IF NOT FOUND THEN
    RAISE NOTICE '[fix1516-revert-watch-rows] % has no row; nothing deleted', c_fec;
  ELSIF v_row.cadence_hours = 168 AND v_row.note = c_fec_note AND v_row.held_since IS NULL AND v_row.retired_at IS NULL THEN
    DELETE FROM public.rollup_watch_overrides
     WHERE pipeline = c_fec AND cadence_hours = 168 AND note = c_fec_note AND held_since IS NULL AND retired_at IS NULL;
    v_fec_wrote := true;
  ELSE
    RAISE EXCEPTION '[fix1516-revert-watch-rows] % does not read file 2''s row: cadence_hours %, held_since %, hold_reason %, retired_at %, md5(note) % — changed since the push, Craig''s; nothing written',
      c_fec, v_row.cadence_hours, v_row.held_since, v_row.hold_reason, v_row.retired_at, md5(v_row.note);
  END IF;

  -- The crs row back.
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_crs;
  IF NOT FOUND THEN
    INSERT INTO public.rollup_watch_overrides (pipeline, cadence_hours, note) VALUES (c_crs, 72, c_crs_note);
    v_crs_wrote := true;
  ELSIF v_row.cadence_hours = 72 AND v_row.note = c_crs_note AND v_row.retired_at IS NULL THEN
    RAISE NOTICE '[fix1516-revert-watch-rows] % already reads cc-420''s row; nothing written', c_crs;
  ELSE
    RAISE EXCEPTION '[fix1516-revert-watch-rows] % has a row that is not cc-420''s: cadence_hours %, held_since %, hold_reason %, retired_at %, md5(note) % — Craig''s; nothing written',
      c_crs, v_row.cadence_hours, v_row.held_since, v_row.hold_reason, v_row.retired_at, md5(v_row.note);
  END IF;

  IF NOT v_fec_wrote AND NOT v_crs_wrote THEN
    RETURN;
  END IF;

  -- The read-back.
  IF EXISTS (SELECT 1 FROM public.rollup_watch_overrides WHERE pipeline = c_fec) THEN
    v_missing := v_missing || format('the %s row is still there', c_fec);
  END IF;
  SELECT * INTO v_row FROM public.rollup_watch_overrides WHERE pipeline = c_crs;
  IF NOT FOUND OR v_row.cadence_hours IS DISTINCT FROM 72 OR v_row.note IS DISTINCT FROM c_crs_note OR v_row.retired_at IS NOT NULL THEN
    v_missing := v_missing || format('the %s row reads cadence_hours %s, retired_at %s, md5(note) %s', c_crs, v_row.cadence_hours, v_row.retired_at, md5(v_row.note));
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
      IF e.pipeline = c_crs AND ((e.now->>'cadence_hours')::numeric IS DISTINCT FROM 72 OR e.now->>'cadence_source' IS DISTINCT FROM 'override') THEN
        v_missing := v_missing || format('%s reads %s h from %s, expected 72 from override', c_crs, e.now->>'cadence_hours', e.now->>'cadence_source');
      END IF;
      IF e.pipeline = c_fec AND e.now->>'cadence_source' = 'override' THEN
        v_missing := v_missing || format('%s still reads cadence_source override', c_fec);
      END IF;
      RAISE NOTICE '[fix1516-revert-watch-rows] % entry: % h from % -> % h from % (report %, escalate %)', e.pipeline,
        e.was->>'cadence_hours', e.was->>'cadence_source', e.now->>'cadence_hours', e.now->>'cadence_source',
        COALESCE(e.now->>'report_after_hours', 'NULL'), COALESCE(e.now->>'escalate_after_hours', 'NULL');
    ELSIF e.was IS DISTINCT FROM e.now THEN
      v_missing := v_missing || format('%s moved: %s -> %s', e.pipeline, e.was, e.now);
    END IF;
  END LOOP;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1516-revert-watch-rows] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1516-revert-watch-rows] read-back ok: % row %; % row % (72 h, md5(note) %); % pipelines listed, none other moved',
    c_fec, CASE WHEN v_fec_wrote THEN 'deleted' ELSE 'already absent' END,
    c_crs, CASE WHEN v_crs_wrote THEN 'inserted' ELSE 'kept' END, md5(c_crs_note),
    jsonb_array_length(v_after->'pipelines');
END $$;
