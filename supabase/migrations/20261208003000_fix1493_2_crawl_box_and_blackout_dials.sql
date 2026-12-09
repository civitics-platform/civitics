-- =============================================================================
-- 20261208003000_fix1493_2_crawl_box_and_blackout_dials.sql — FIX-1493 + FIX-1492
-- (cc-383, file 2 of 2): the crawl's dials on. Data only: three ec_crawl keys,
-- ec_crawl.blackout, `blackout` in both crawls' gates.
--
-- Built and held in supabase/held/ by cc-383; cc-384 moved it here with one
-- `git mv` (the SQL below this header unchanged) and pushes it after file 1,
-- 20261208002000_fix1493_1_crawl_unit_box_probe_after_vacuum.sql, as one
-- class-P push. The guard's RAISE text still names supabase/held/ (SQL, so
-- byte-identical): file 1 is the migration above.
--
-- M8, as built:
--   ec_crawl || {"unit_box_seconds": 60, "defer_stats_probe_on_request": true, "probe_wait_minutes": 15}
--     (FIX-1493: file 1's box, deferred probe and wait; a merge, RAISE if a key
--     exists with another value).
--   ec_crawl.blackout = [{"from": "11:10", "to": "12:00"}] (FIX-1492), from
--     exactly [] (RAISE on any other value). UTC. The daily backup runs
--     11:20–11:56Z (an immediate checkpoint first); a window 10 minutes before
--     it covers a unit armed at 11:09Z (the tick reads its own instant, the
--     one-shot fires ~2 min later) and the stats window that would start inside
--     the backup and trip the 2 h backoff (cc-372: window 8, 151.6 s).
--   `blackout` appended to ec-crawl's and fe-crawl's gates, from exactly
--     {prod_session} (a row already carrying blackout is left; RAISE otherwise).
--     The tick reads `'blackout' = ANY (r.gates)` → in_blackout('ec_crawl',
--     v_now) for EITHER row (fe-crawl is held by ec_crawl's window; fe_crawl's
--     own blackout stays [] and its crawl_gate reads that), and arms neither
--     inside the window: `gated: blackout`. A unit armed just before 11:10Z
--     whose one-shot fires inside it meets crawl_gate's own blackout check
--     (ec_crawl.blackout, at the unit's start): skips.blackout + 1 and a
--     NOTICE, no data_sync_log row (only backoff writes one, FIX-1111).
--
-- ALSO READ BY prod_op_gate (cc-383 read 4). Check (c) of prod_op_gate, which
--   session:wait-for-gate and the donor-party runner poll, reads
--   ec_crawl.blackout ("the key stays as an operator override", FIX-1124 part
--   2). With this window a supervised prod operation whose span meets
--   11:10–12:00Z waits until 12:00Z. cc-384 states this before the push.
--
-- The guard RAISEs unless file 1's body is live: the three keys mean nothing
--   to the old body (inert), and this file is the second of a pair.
-- NOT TOUCHED: pace_factor / pace_min_minutes / pace_max_minutes,
--   vacuum_request_min_writes, the backoff_* keys, fe_crawl, every rule, every
--   yield_to, every note.
--
-- WHAT EACH KEY TURNS OFF: unit_box_seconds absent / 0 → one window a unit, as
--   before; defer_stats_probe_on_request absent / not true → the probe before
--   the cap and no wait, as before (M3 and M4 together); probe_wait_minutes
--   absent / 0 → M3 stays, no wait. blackout [] and the gate out → no window.
--
-- ROLLBACK, in order: scripts/fix1493-revert-dials.sql (the three keys, the
--   blackout back to [], both gates back to {prod_session}), then
--   scripts/fix1493-revert-body.sql (file 1). The box alone, one command:
--   scripts/fix1493-revert-box.sql (unit_box_seconds removed; everything else
--   stays).
--
-- CLASS: P. Row UPDATEs on pipeline_state and job_registry, a read-back.
-- IDEMPOTENT: each write matches only its old value; a re-run is a NOTICE.
-- =============================================================================

DO $$
DECLARE
  c_body   CONSTANT text  := '9f795bfc94c13afdf67f2ad624f5b4f8';
  c_dials  CONSTANT jsonb := '{"unit_box_seconds": 60, "defer_stats_probe_on_request": true, "probe_wait_minutes": 15}';
  c_window CONSTANT jsonb := '[{"from": "11:10", "to": "12:00"}]';
  v_r     text;
  v_cfg   jsonb;
  v_k     text;
  v_v     jsonb;
  v_n     int;
  v_job   text;
  v_gates text[];
BEGIN
  -- (1) the guard: file 1's body is live
  SELECT md5(prosrc) INTO v_r FROM pg_proc
   WHERE proname = 'run_entity_connections_rebuild' AND pronamespace = 'public'::regnamespace;
  IF v_r IS DISTINCT FROM c_body THEN
    RAISE EXCEPTION '[fix1493-2] run_entity_connections_rebuild md5 % is not file 1''s % — apply supabase/held/fix1493_1_crawl_unit_box_probe_after_vacuum.sql first',
      v_r, c_body;
  END IF;

  -- (2) the three keys and the blackout: a merge, never an overwrite of a different value
  SELECT value INTO v_cfg FROM public.pipeline_state WHERE key = 'ec_crawl' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '[fix1493-2] pipeline_state has no ec_crawl row';
  END IF;
  FOR v_k, v_v IN SELECT key, value FROM jsonb_each(c_dials) LOOP
    IF v_cfg ? v_k AND v_cfg->v_k IS DISTINCT FROM v_v THEN
      RAISE EXCEPTION '[fix1493-2] ec_crawl.% is % — expected absent or %; set by hand? decide before re-running', v_k, v_cfg->v_k, v_v;
    END IF;
  END LOOP;
  IF v_cfg->'blackout' IS DISTINCT FROM '[]'::jsonb AND v_cfg->'blackout' IS DISTINCT FROM c_window THEN
    RAISE EXCEPTION '[fix1493-2] ec_crawl.blackout is % — expected [] or %; an operator window? decide before re-running', v_cfg->'blackout', c_window;
  END IF;
  UPDATE public.pipeline_state
     SET value = value || c_dials || jsonb_build_object('blackout', c_window), updated_at = now()
   WHERE key = 'ec_crawl' AND NOT (value @> c_dials AND value->'blackout' = c_window);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1493-2] ec_crawl || % and blackout % — % row(s)%', c_dials, c_window, v_n,
    CASE WHEN v_n = 0 THEN ' (already set)' ELSE '' END;

  -- (3) the tick's gate: `blackout` appended to both crawls' gates
  FOREACH v_job IN ARRAY ARRAY['ec-crawl', 'fe-crawl'] LOOP
    SELECT gates INTO v_gates FROM public.job_registry WHERE job = v_job FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION '[fix1493-2] job_registry has no row %', v_job;
    ELSIF v_gates IS DISTINCT FROM '{prod_session}'::text[] AND NOT ('blackout' = ANY (COALESCE(v_gates, '{}'))) THEN
      RAISE EXCEPTION '[fix1493-2] % gates = %, expected {prod_session} (or carrying blackout)', v_job, v_gates;
    END IF;
  END LOOP;
  UPDATE public.job_registry
     SET gates      = '{prod_session,blackout}'::text[],
         updated_at = now()
   WHERE job IN ('ec-crawl', 'fe-crawl')
     AND gates = '{prod_session}'::text[];
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1493-2] ec-crawl, fe-crawl gates {prod_session} → {prod_session,blackout} — % row(s)%', v_n,
    CASE WHEN v_n = 0 THEN ' (already carrying blackout)' ELSE '' END;
END $$;

-- read-back — RAISE on any miss
DO $$
DECLARE
  c_dials  CONSTANT jsonb := '{"unit_box_seconds": 60, "defer_stats_probe_on_request": true, "probe_wait_minutes": 15}';
  c_window CONSTANT jsonb := '[{"from": "11:10", "to": "12:00"}]';
  v_missing text[] := '{}';
  v_cfg jsonb;
  v_r   text;
  v_row text;
BEGIN
  SELECT md5(prosrc) INTO v_r FROM pg_proc
   WHERE proname = 'run_entity_connections_rebuild' AND pronamespace = 'public'::regnamespace;
  IF v_r IS DISTINCT FROM '9f795bfc94c13afdf67f2ad624f5b4f8' THEN
    v_missing := v_missing || format('run_entity_connections_rebuild md5 %s', v_r)::text;
  END IF;
  SELECT value INTO v_cfg FROM public.pipeline_state WHERE key = 'ec_crawl';
  IF NOT COALESCE(v_cfg @> c_dials, false) THEN
    v_missing := v_missing || format('ec_crawl does not carry %s', c_dials)::text;
  END IF;
  IF v_cfg->'blackout' IS DISTINCT FROM c_window THEN
    v_missing := v_missing || format('ec_crawl.blackout is %s', v_cfg->'blackout')::text;
  END IF;
  SELECT string_agg(concat_ws(' | ', job, gates::text), ' ; ' ORDER BY job) INTO v_row
    FROM public.job_registry WHERE job IN ('ec-crawl', 'fe-crawl');
  IF v_row IS DISTINCT FROM 'ec-crawl | {prod_session,blackout} ; fe-crawl | {prod_session,blackout}' THEN
    v_missing := v_missing || format('registry reads %L', v_row)::text;
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1493-2] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1493-2] read-back ok: unit box % s, deferred probe %, wait % min, blackout %; %',
    v_cfg->'unit_box_seconds', v_cfg->'defer_stats_probe_on_request', v_cfg->'probe_wait_minutes', v_cfg->'blackout', v_row;
END $$;
