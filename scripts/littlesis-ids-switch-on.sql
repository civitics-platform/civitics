-- =============================================================================
-- scripts/littlesis-ids-switch-on.sql — cc-549, FIX-1469 — THE SWITCH, ON. One
-- pipeline_state row: key 'littlesis_ids_apply', value exactly
-- {"enabled": true}. LittleSis's import reads the key once (applySwitch,
-- packages/data/src/pipelines/littlesis/index.ts). From its next run an id beats
-- a stored tie to a financial_entities row, and a name ties no person to any row.
--
-- THE RELEASE TURNS IT ON BY ITSELF (data:remediate:littlesis-ties), and refuses
-- when it finds it on. This file is for putting it back on after the other one.
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/littlesis-ids-switch-on.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/littlesis-ids-switch-on.sql
--
-- On prod it runs behind the class-P gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/littlesis-ids-switch-on.sql"
--
-- THE ROW: absent → the one INSERT; present and exactly {"enabled": true} →
-- no write, NOTICE "already on"; any other value → RAISE, nothing written.
-- READ-BACK: RAISEs unless there is one row and it reads exactly that.
-- ROLLBACK: scripts/littlesis-ids-switch-off.sql.
-- TRANSACTION: its own BEGIN / COMMIT (run it with --call, not under
-- --single-transaction).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_key CONSTANT text  := 'littlesis_ids_apply';
  c_on  CONSTANT jsonb := '{"enabled": true}'::jsonb;
  v_n   int;
  v_cur jsonb;
BEGIN
  -- the row
  SELECT ps.value INTO v_cur FROM public.pipeline_state ps WHERE ps.key = c_key FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.pipeline_state (key, value) VALUES (c_key, c_on);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '[littlesis-ids] switch-on: % row(s) inserted, expected 1', v_n;
    END IF;
    RAISE NOTICE '[littlesis-ids] littlesis_ids_apply inserted';
  ELSIF v_cur = c_on THEN
    RAISE NOTICE '[littlesis-ids] littlesis_ids_apply already on (%): no write', v_cur;
  ELSE
    RAISE EXCEPTION '[littlesis-ids] switch-on: littlesis_ids_apply reads %, not % — refusing, nothing written', v_cur, c_on;
  END IF;

  -- the read-back
  SELECT count(*), max(ps.value::text)::jsonb INTO v_n, v_cur
    FROM public.pipeline_state ps WHERE ps.key = c_key;
  IF v_n <> 1 OR v_cur IS DISTINCT FROM c_on THEN
    RAISE EXCEPTION '[littlesis-ids] switch-on read-back: % row(s), value %', v_n, v_cur;
  END IF;

  RAISE NOTICE '[littlesis-ids] littlesis_ids_apply on; the next LittleSis import ties a person by an id alone';
END
$$;

COMMIT;
