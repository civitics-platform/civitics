-- scripts/fix1493-revert-box.sql — FIX-1493 (cc-383) ROLLBACK, the box alone.
--
-- ONE COMMAND, from the primary checkout (PowerShell or bash alike):
--   clone: node scripts/db-query.mjs --local --file scripts/fix1493-revert-box.sql
--   prod:  node scripts/db-query.mjs --prod --call --yes-i-mean-prod --file scripts/fix1493-revert-box.sql
--          (a prod write: the operator's call, CLAUDE.md §Database; it prints
--          the host and the statement and waits 5 s before connecting)
--
-- Removes ec_crawl.unit_box_seconds and nothing else: every unit takes one
-- window again, as before file 2. defer_stats_probe_on_request,
-- probe_wait_minutes, the blackout, both crawls' gates and file 1's body stay.
-- The whole package's reverts are scripts/fix1493-revert-dials.sql, then
-- scripts/fix1493-revert-body.sql. Idempotent: a re-run is a NOTICE.

DO $$
DECLARE
  v_n   int;
  v_had jsonb;
BEGIN
  SELECT value->'unit_box_seconds' INTO v_had FROM public.pipeline_state WHERE key = 'ec_crawl';
  UPDATE public.pipeline_state
     SET value = value - 'unit_box_seconds', updated_at = now()
   WHERE key = 'ec_crawl' AND value ? 'unit_box_seconds';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1493-revert-box] ec_crawl − unit_box_seconds (was %) — % row(s)', COALESCE(v_had::text, 'absent'), v_n;
END $$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.pipeline_state WHERE key = 'ec_crawl' AND value ? 'unit_box_seconds') THEN
    RAISE EXCEPTION '[fix1493-revert-box] read-back failed: ec_crawl still carries unit_box_seconds';
  END IF;
  RAISE NOTICE '[fix1493-revert-box] read-back ok: no unit_box_seconds — one window a unit';
END $$;
