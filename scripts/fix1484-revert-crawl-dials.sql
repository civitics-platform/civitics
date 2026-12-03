-- scripts/fix1484-revert-crawl-dials.sql — FIX-1484 (cc-357, cc-362) ROLLBACK of
-- file 3 whole: the five ec_crawl keys removed (pace_factor, pace_min_minutes,
-- pace_max_minutes, waive_cooldown_on_landing, vacuum_request_min_writes), with
-- cooldown_waived_close (the key file 2's crawl body writes; inert without the
-- dial); the two pipeline_state rows file 2's E2 writes deleted
-- (entity_connections_rebuild_written, the accumulator, and
-- vacuum_request:ec-vacuum-analyze, the crawl's request — one written by hand
-- goes too); ec-crawl back to `stale_after 25 minutes` (if the pace revert has
-- not run); both crawls' yield_to back to
-- {rule-taggers-daily,refresh-derived-mvs-daily}, each matched on file 3's array.
-- The SECOND of the four reverts (pace → dials → bodies → dispatcher).
--   node scripts/db-query.mjs --local --file scripts/fix1484-revert-crawl-dials.sql
-- Idempotent: a re-run is a NOTICE.

DO $$
DECLARE
  c_keys CONSTANT text[] := ARRAY['pace_factor', 'pace_min_minutes', 'pace_max_minutes',
                                  'waive_cooldown_on_landing', 'vacuum_request_min_writes', 'cooldown_waived_close'];
  c_rows CONSTANT text[] := ARRAY['entity_connections_rebuild_written', 'vacuum_request:ec-vacuum-analyze'];
  v_n    int;
  v_rule text;
  v_had  jsonb;
BEGIN
  SELECT jsonb_object_agg(k, value->k) INTO v_had
    FROM public.pipeline_state, unnest(c_keys) k
   WHERE key = 'ec_crawl' AND value ? k;
  UPDATE public.pipeline_state
     SET value = value - c_keys, updated_at = now()
   WHERE key = 'ec_crawl' AND value ?| c_keys;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-revert-crawl-dials] ec_crawl − % — % row(s)', COALESCE(v_had::text, '(none present)'), v_n;
  DELETE FROM public.pipeline_state WHERE key = ANY (c_rows);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-revert-crawl-dials] pipeline_state − % — % row(s)', c_rows, v_n;
  UPDATE public.job_registry
     SET deadline_rule = 'stale_after 25 minutes',
         updated_at    = now()
   WHERE job = 'ec-crawl'
     AND deadline_rule = 'stale_after 4 minutes';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-revert-crawl-dials] ec-crawl stale_after 4 minutes → 25 minutes — % row(s)', v_n;
  SELECT deadline_rule INTO v_rule FROM public.job_registry WHERE job = 'ec-crawl';
  IF v_rule IS DISTINCT FROM 'stale_after 25 minutes' THEN
    RAISE EXCEPTION '[fix1484-revert-crawl-dials] ec-crawl deadline_rule = %, expected stale_after 25 minutes', v_rule;
  END IF;
  UPDATE public.job_registry
     SET yield_to   = '{rule-taggers-daily,refresh-derived-mvs-daily}'::text[],
         updated_at = now()
   WHERE job = 'ec-crawl'
     AND yield_to = '{rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly}'::text[];
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-revert-crawl-dials] ec-crawl yield_to − refresh-derived-mvs-weekly — % row(s)', v_n;
  UPDATE public.job_registry
     SET yield_to   = '{rule-taggers-daily,refresh-derived-mvs-daily}'::text[],
         updated_at = now()
   WHERE job = 'fe-crawl'
     AND yield_to = '{rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly}'::text[];
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-revert-crawl-dials] fe-crawl yield_to − refresh-derived-mvs-weekly — % row(s)', v_n;
END $$;

DO $$
DECLARE
  v_cfg jsonb;
  v_row text;
BEGIN
  SELECT value INTO v_cfg FROM public.pipeline_state WHERE key = 'ec_crawl';
  SELECT string_agg(concat_ws(' | ', job, deadline_rule, yield_to::text), ' ; ' ORDER BY job) INTO v_row
    FROM public.job_registry WHERE job IN ('ec-crawl', 'fe-crawl');
  IF v_cfg ?| ARRAY['pace_factor', 'pace_min_minutes', 'pace_max_minutes', 'waive_cooldown_on_landing', 'vacuum_request_min_writes', 'cooldown_waived_close']
     OR v_row IS DISTINCT FROM 'ec-crawl | stale_after 25 minutes | {rule-taggers-daily,refresh-derived-mvs-daily} ; fe-crawl | stale_after 25 minutes | {rule-taggers-daily,refresh-derived-mvs-daily}'
     OR EXISTS (SELECT 1 FROM public.pipeline_state WHERE key IN ('entity_connections_rebuild_written', 'vacuum_request:ec-vacuum-analyze')) THEN
    RAISE EXCEPTION '[fix1484-revert-crawl-dials] read-back failed: ec_crawl keys %, registry %, E2 rows %',
      (SELECT array_agg(k) FROM jsonb_object_keys(v_cfg) k), v_row,
      (SELECT array_agg(key) FROM public.pipeline_state WHERE key IN ('entity_connections_rebuild_written', 'vacuum_request:ec-vacuum-analyze'));
  END IF;
  RAISE NOTICE '[fix1484-revert-crawl-dials] read-back ok: %', v_row;
END $$;
