-- =============================================================================
-- FIX-1484 (file 3 of 3) + FIX-1367 — the crawl's dials on (cc-357, D6; cc-362,
-- E4). Data only: five ec_crawl keys, ec-crawl's rule, two yield_to appends.
--
-- A MIGRATION SINCE cc-360. Written by cc-357 as
-- supabase/held/fix1484_3_crawl_dials_on.sql (code only, no prod contact;
-- cc-362 added the fifth key and moved the guard to its rebuilt bodies).
-- cc-360 moved it here with one `git mv`, the SQL below this header unchanged,
-- and pushed it after files 1 and 2 in one class-P push.
--
-- D6 and E4, as built:
--   ec_crawl || {"pace_factor": 10, "pace_min_minutes": 4, "pace_max_minutes": 25, "waive_cooldown_on_landing": true, "vacuum_request_min_writes": 10000}
--     (a merge; RAISE if a key exists with another value). The fifth key is
--     cc-362's E4: file 2's crawl body sums each unit's entity_connections
--     writes (E1's `written`) per cycle and, at the unit that leaves the stats
--     arm next with at least this many, stamps vacuum_request:ec-vacuum-analyze
--     (E2), which file 1's dispatcher honours (cc-357 D2 (i)).
--   ec-crawl: `stale_after 25 minutes` → `stale_after 4 minutes`, matched on
--     the exact old text. The unit now reports its own rest (D3, file 2); the
--     4 minutes is the floor under it.
--   FIX-1367: refresh-derived-mvs-weekly appended to ec-crawl's and fe-crawl's
--     yield_to, each matched on the exact old array {rule-taggers-daily,refresh-derived-mvs-daily}.
--   The guard RAISEs unless files 1 and 2's three bodies are live: these
--   dials mean nothing to the old bodies, and a 4-minute rule under the old
--   crawl body would run a unit every 4 minutes.
-- NOT TOUCHED (D8): min_cycle_interval_minutes, cadence_minutes, the backoff_*
--   keys, unit_budget_seconds, fe-crawl's rule, every note.
--
-- WHAT EACH KEY TURNS OFF: pace_factor 0 (or absent) → no unit writes a
--   next_due_at, so ec-crawl re-arms on its bare rule; waive_cooldown_on_landing
--   false (or absent) → every close rests min_cycle_interval_minutes, as before.
--   pace_min_minutes / pace_max_minutes absent → that bound is off.
--   vacuum_request_min_writes 0 (or absent) → nothing accumulates and the crawl
--   stamps no request (a key written by hand is still honoured).
--
-- ROLLBACK: the pace alone, one command — scripts/fix1484-revert-pace.sql
--   (pace_factor 0 and ec-crawl back to `stale_after 25 minutes`; the other
--   four keys and both yield_to arrays stay). This file whole —
--   scripts/fix1484-revert-crawl-dials.sql (it also deletes the two keys E2
--   writes, entity_connections_rebuild_written and
--   vacuum_request:ec-vacuum-analyze). Order: pace → dials → bodies → dispatcher.
--
-- CLASS: P. Row UPDATEs on pipeline_state and job_registry, a read-back.
-- IDEMPOTENT: each UPDATE matches only its old value; a re-run is a NOTICE.
-- =============================================================================

DO $$
DECLARE
  c_dials CONSTANT jsonb := '{"pace_factor": 10, "pace_min_minutes": 4, "pace_max_minutes": 25, "waive_cooldown_on_landing": true, "vacuum_request_min_writes": 10000}';
  v_d   text;
  v_c   text;
  v_r   text;
  v_cfg jsonb;
  v_k   text;
  v_v   jsonb;
  v_n   int;
  v_rule text;
  v_yt  text[];
  v_job text;
BEGIN
  -- (1) the guard: the three new bodies are live
  SELECT md5(prosrc) INTO v_d FROM pg_proc WHERE proname = 'dispatch_one_unit'              AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_c FROM pg_proc WHERE proname = 'crawl_gate'                     AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_r FROM pg_proc WHERE proname = 'run_entity_connections_rebuild' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM 'af6f430d6bfe9805eed5a14e2ca837fa' OR v_c IS DISTINCT FROM '449f0739f88bc3906336600d23959c3e' OR v_r IS DISTINCT FROM 'c7d7bacc253e50a7e18e4b33fc7bb6aa' THEN
    RAISE EXCEPTION '[fix1484-3] the new bodies are not live (dispatch_one_unit %, crawl_gate %, run_entity_connections_rebuild %; expected af6f430d6bfe9805eed5a14e2ca837fa / 449f0739f88bc3906336600d23959c3e / c7d7bacc253e50a7e18e4b33fc7bb6aa) — apply files 1 and 2 first',
      v_d, v_c, v_r;
  END IF;

  -- (2) the ec_crawl dials: a merge, never an overwrite of a different value
  SELECT value INTO v_cfg FROM public.pipeline_state WHERE key = 'ec_crawl' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '[fix1484-3] pipeline_state has no ec_crawl row';
  END IF;
  FOR v_k, v_v IN SELECT key, value FROM jsonb_each(c_dials) LOOP
    IF v_cfg ? v_k AND v_cfg->v_k IS DISTINCT FROM v_v THEN
      RAISE EXCEPTION '[fix1484-3] ec_crawl.% is % — expected absent or %; set by hand? decide before re-running', v_k, v_cfg->v_k, v_v;
    END IF;
  END LOOP;
  UPDATE public.pipeline_state
     SET value = value || c_dials, updated_at = now()
   WHERE key = 'ec_crawl' AND NOT (value @> c_dials);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-3] ec_crawl || % — % row(s)%', c_dials, v_n, CASE WHEN v_n = 0 THEN ' (already set)' ELSE '' END;

  -- (3) ec-crawl's rule, matched on the exact old text
  UPDATE public.job_registry
     SET deadline_rule = 'stale_after 4 minutes',
         updated_at    = now()
   WHERE job = 'ec-crawl'
     AND deadline_rule = 'stale_after 25 minutes';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    RAISE NOTICE '[fix1484-3] ec-crawl: stale_after 25 minutes → 4 minutes (1 row)';
  ELSE
    SELECT deadline_rule INTO v_rule FROM public.job_registry WHERE job = 'ec-crawl';
    IF NOT FOUND THEN
      RAISE EXCEPTION '[fix1484-3] job_registry has no row ec-crawl';
    ELSIF v_rule = 'stale_after 4 minutes' THEN
      RAISE NOTICE '[fix1484-3] ec-crawl already stale_after 4 minutes — 0 rows';
    ELSE
      RAISE EXCEPTION '[fix1484-3] ec-crawl deadline_rule = %, expected stale_after 25 minutes (or 4)', v_rule;
    END IF;
  END IF;

  -- (4) FIX-1367: refresh-derived-mvs-weekly joins both crawls' yield_to,
  -- each matched on the exact old array
  UPDATE public.job_registry
     SET yield_to   = '{rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly}'::text[],
         updated_at = now()
   WHERE job = 'ec-crawl'
     AND yield_to = '{rule-taggers-daily,refresh-derived-mvs-daily}'::text[];
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-3] ec-crawl yield_to + refresh-derived-mvs-weekly — % row(s)', v_n;
  UPDATE public.job_registry
     SET yield_to   = '{rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly}'::text[],
         updated_at = now()
   WHERE job = 'fe-crawl'
     AND yield_to = '{rule-taggers-daily,refresh-derived-mvs-daily}'::text[];
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-3] fe-crawl yield_to + refresh-derived-mvs-weekly — % row(s)', v_n;
  FOREACH v_job IN ARRAY ARRAY['ec-crawl', 'fe-crawl'] LOOP
    SELECT yield_to INTO v_yt FROM public.job_registry WHERE job = v_job;
    IF v_yt IS DISTINCT FROM '{rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly}'::text[] THEN
      RAISE EXCEPTION '[fix1484-3] % yield_to = %, expected {rule-taggers-daily,refresh-derived-mvs-daily} (or {rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly})', v_job, v_yt;
    END IF;
  END LOOP;
END $$;

-- read-back — RAISE on any miss
DO $$
DECLARE
  c_dials CONSTANT jsonb := '{"pace_factor": 10, "pace_min_minutes": 4, "pace_max_minutes": 25, "waive_cooldown_on_landing": true, "vacuum_request_min_writes": 10000}';
  v_missing text[] := '{}';
  v_cfg jsonb;
  v_row text;
BEGIN
  SELECT value INTO v_cfg FROM public.pipeline_state WHERE key = 'ec_crawl';
  IF NOT COALESCE(v_cfg @> c_dials, false) THEN
    v_missing := v_missing || format('ec_crawl does not carry %s', c_dials)::text;
  END IF;
  SELECT string_agg(concat_ws(' | ', job, deadline_rule, yield_to::text), ' ; ' ORDER BY job) INTO v_row
    FROM public.job_registry WHERE job IN ('ec-crawl', 'fe-crawl');
  IF v_row IS DISTINCT FROM 'ec-crawl | stale_after 4 minutes | {rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly} ; fe-crawl | stale_after 25 minutes | {rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly}' THEN
    v_missing := v_missing || format('registry reads %L', v_row)::text;
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1484-3] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1484-3] read-back ok: ec_crawl pace % / % – % min, waive %, vacuum request at % writes; %',
    v_cfg->'pace_factor', v_cfg->'pace_min_minutes', v_cfg->'pace_max_minutes', v_cfg->'waive_cooldown_on_landing',
    v_cfg->'vacuum_request_min_writes', v_row;
END $$;
