-- =============================================================================
-- scripts/fix1488-switch-off.sql — FIX-1488 (cc-450) — THE SWITCH, OFF. The
-- rollback of scripts/fix1488-switch-on.sql: the one DELETE of pipeline_state
-- key 'search_index_person_rows' when it reads the switch's value. Run it on
-- Craig's word only.
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1488-switch-off.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/fix1488-switch-off.sql
--
-- On prod it runs behind the class-P gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1488-switch-off.sql"
--
-- NO md5 GUARD: it must run whatever the bodies are.
-- THE ROW: present and exactly {"enabled": true} → the one DELETE; absent →
-- no write, NOTICE "already off"; any other value → RAISE, nothing written.
-- READ-BACK: RAISEs unless the key is absent and the rebuild's own expression
-- (the body's line, verbatim) reads false.
-- WHAT FOLLOWS: before the rebuild has run, nothing has changed at all. After
-- it, the next rebuild_entity_search_index writes every row back (off writes
-- today's rows byte for byte, both new columns NULL). It does not call the
-- rebuild, and it names no other key.
-- TRANSACTION: its own BEGIN / COMMIT (run it with --call, not under
-- --single-transaction).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_key  CONSTANT text  := 'search_index_person_rows';
  c_on   CONSTANT jsonb := '{"enabled": true}'::jsonb;
  v_n    int;
  v_cur  jsonb;
  v_on   boolean;
BEGIN
  -- the row
  SELECT ps.value INTO v_cur FROM public.pipeline_state ps WHERE ps.key = c_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE NOTICE '[fix1488] search_index_person_rows already off (absent): no write';
  ELSIF v_cur = c_on THEN
    DELETE FROM public.pipeline_state WHERE key = c_key AND value = c_on;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '[fix1488] switch-off: % row(s) deleted, expected 1', v_n;
    END IF;
  ELSE
    RAISE EXCEPTION '[fix1488] switch-off: search_index_person_rows reads %, not % — refusing, nothing written', v_cur, c_on;
  END IF;

  -- the read-back
  SELECT count(*) INTO v_n FROM public.pipeline_state ps WHERE ps.key = c_key;
  -- rebuild_entity_search_index's own line, verbatim
  v_on := COALESCE((SELECT ps.value = '{"enabled": true}'::jsonb
                      FROM public.pipeline_state ps
                     WHERE ps.key = 'search_index_person_rows'), false);
  IF v_n <> 0 OR v_on IS NOT FALSE THEN
    RAISE EXCEPTION '[fix1488] switch-off read-back: % row(s), the rebuild reads %', v_n, v_on;
  END IF;

  RAISE NOTICE '[fix1488] search_index_person_rows off; the next rebuild_entity_search_index writes every row back';
END
$$;

COMMIT;
