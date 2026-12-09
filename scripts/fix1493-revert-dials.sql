-- scripts/fix1493-revert-dials.sql — FIX-1493 + FIX-1492 (cc-383) ROLLBACK of
-- supabase/migrations/20261208003000_fix1493_2_crawl_box_and_blackout_dials.sql
-- (held until cc-384) whole: the three
-- ec_crawl keys removed (unit_box_seconds, defer_stats_probe_on_request,
-- probe_wait_minutes); ec_crawl.blackout back to [] (matched on file 2's
-- window); ec-crawl's and fe-crawl's gates back to {prod_session} (matched on
-- {prod_session,blackout}). The FIRST of the two package reverts (dials →
-- body). vacuum_request:ec-vacuum-analyze and entity_connections_rebuild_written
-- are cc-362's E2 rows, not this file's, and stay.
--   clone: node scripts/db-query.mjs --local --file scripts/fix1493-revert-dials.sql
--   prod:  node scripts/db-query.mjs --prod --call --yes-i-mean-prod --file scripts/fix1493-revert-dials.sql
-- Idempotent: a re-run is a NOTICE. A blackout that is neither file 2's window
-- nor [] RAISEs: an operator's window is a decision, not this revert's.

DO $$
DECLARE
  c_keys   CONSTANT text[] := ARRAY['unit_box_seconds', 'defer_stats_probe_on_request', 'probe_wait_minutes'];
  c_window CONSTANT jsonb  := '[{"from": "11:10", "to": "12:00"}]';
  v_n   int;
  v_had jsonb;
  v_bo  jsonb;
BEGIN
  SELECT jsonb_object_agg(k, value->k) INTO v_had
    FROM public.pipeline_state, unnest(c_keys) k
   WHERE key = 'ec_crawl' AND value ? k;
  UPDATE public.pipeline_state
     SET value = value - c_keys, updated_at = now()
   WHERE key = 'ec_crawl' AND value ?| c_keys;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1493-revert-dials] ec_crawl − % — % row(s)', COALESCE(v_had::text, '(none present)'), v_n;

  SELECT value->'blackout' INTO v_bo FROM public.pipeline_state WHERE key = 'ec_crawl';
  IF v_bo IS DISTINCT FROM c_window AND v_bo IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION '[fix1493-revert-dials] ec_crawl.blackout is % — neither file 2''s % nor []; decide by hand', v_bo, c_window;
  END IF;
  UPDATE public.pipeline_state
     SET value = jsonb_set(value, '{blackout}', '[]'::jsonb), updated_at = now()
   WHERE key = 'ec_crawl' AND value->'blackout' = c_window;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1493-revert-dials] ec_crawl.blackout % → [] — % row(s)', c_window, v_n;

  UPDATE public.job_registry
     SET gates      = '{prod_session}'::text[],
         updated_at = now()
   WHERE job IN ('ec-crawl', 'fe-crawl')
     AND gates = '{prod_session,blackout}'::text[];
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1493-revert-dials] ec-crawl, fe-crawl gates {prod_session,blackout} → {prod_session} — % row(s)', v_n;
END $$;

DO $$
DECLARE
  v_cfg jsonb;
  v_row text;
BEGIN
  SELECT value INTO v_cfg FROM public.pipeline_state WHERE key = 'ec_crawl';
  SELECT string_agg(concat_ws(' | ', job, gates::text), ' ; ' ORDER BY job) INTO v_row
    FROM public.job_registry WHERE job IN ('ec-crawl', 'fe-crawl');
  IF v_cfg ?| ARRAY['unit_box_seconds', 'defer_stats_probe_on_request', 'probe_wait_minutes']
     OR v_cfg->'blackout' IS DISTINCT FROM '[]'::jsonb
     OR v_row IS DISTINCT FROM 'ec-crawl | {prod_session} ; fe-crawl | {prod_session}' THEN
    RAISE EXCEPTION '[fix1493-revert-dials] read-back failed: ec_crawl keys %, blackout %, registry %',
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(v_cfg) k), v_cfg->'blackout', v_row;
  END IF;
  RAISE NOTICE '[fix1493-revert-dials] read-back ok: no box / deferred-probe keys, blackout [], %', v_row;
END $$;
