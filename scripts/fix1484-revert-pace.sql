-- scripts/fix1484-revert-pace.sql — FIX-1484 (cc-357) ROLLBACK, the pace alone.
--
-- ONE COMMAND, from the primary checkout (PowerShell or bash alike):
--   clone: node scripts/db-query.mjs --local --file scripts/fix1484-revert-pace.sql
--   prod:  node scripts/db-query.mjs --prod --call --yes-i-mean-prod --file scripts/fix1484-revert-pace.sql
--          (a prod write: the operator's call, CLAUDE.md §Database; it prints
--          the host and the statement and waits 5 s before connecting)
--
-- Sets ec_crawl.pace_factor to 0 (no unit writes a next_due_at; D3 off) and
-- ec-crawl's rule back to `stale_after 25 minutes` (matched on
-- `stale_after 4 minutes`). Leaves pace_min_minutes, pace_max_minutes,
-- waive_cooldown_on_landing, vacuum_request_min_writes and both yield_to arrays
-- as file 3 set them, and both bodies as file 2 set them: the crawl is back to a
-- constant 25-minute rest, with the waiver after a landing and the vacuum
-- request (cc-362 E2) still on. Order of the four reverts:
-- pace → dials → bodies → dispatcher. Idempotent: a re-run is a NOTICE.

DO $$
DECLARE
  v_n    int;
  v_rule text;
BEGIN
  UPDATE public.pipeline_state
     SET value = value || '{"pace_factor": 0}'::jsonb, updated_at = now()
   WHERE key = 'ec_crawl' AND value->'pace_factor' IS DISTINCT FROM '0'::jsonb;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1484-revert-pace] ec_crawl.pace_factor → 0 — % row(s)', v_n;
  UPDATE public.job_registry
     SET deadline_rule = 'stale_after 25 minutes',
         updated_at    = now()
   WHERE job = 'ec-crawl'
     AND deadline_rule = 'stale_after 4 minutes';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 1 THEN
    RAISE NOTICE '[fix1484-revert-pace] ec-crawl: stale_after 4 minutes → 25 minutes (1 row)';
  ELSE
    SELECT deadline_rule INTO v_rule FROM public.job_registry WHERE job = 'ec-crawl';
    IF v_rule IS DISTINCT FROM 'stale_after 25 minutes' THEN
      RAISE EXCEPTION '[fix1484-revert-pace] ec-crawl deadline_rule = %, expected stale_after 4 minutes (or 25)', v_rule;
    END IF;
    RAISE NOTICE '[fix1484-revert-pace] ec-crawl already stale_after 25 minutes — 0 rows';
  END IF;
END $$;

DO $$
DECLARE
  v_pf   jsonb;
  v_rule text;
BEGIN
  SELECT value->'pace_factor' INTO v_pf FROM public.pipeline_state WHERE key = 'ec_crawl';
  SELECT deadline_rule INTO v_rule FROM public.job_registry WHERE job = 'ec-crawl';
  IF v_pf IS DISTINCT FROM '0'::jsonb OR v_rule IS DISTINCT FROM 'stale_after 25 minutes' THEN
    RAISE EXCEPTION '[fix1484-revert-pace] read-back failed: pace_factor %, ec-crawl %', v_pf, v_rule;
  END IF;
  RAISE NOTICE '[fix1484-revert-pace] read-back ok: pace_factor 0, ec-crawl stale_after 25 minutes';
END $$;
