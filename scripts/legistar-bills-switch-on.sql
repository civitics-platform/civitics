-- =============================================================================
-- scripts/legistar-bills-switch-on.sql — cc-518 — THE
-- SWITCH, ON. One pipeline_state row: key 'legistar_bills_apply', value
-- exactly {"enabled": true}. The pass over the cities' bills, meetings and votes
-- reads the key once a run (packages/data/src/pipelines/legistar/bills.ts), so the
-- row brings nothing in by being written: the pass's next run does, from each
-- city's cursor on, and every weekly run after it (OPERATIONS §The cities' bills).
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/legistar-bills-switch-on.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/legistar-bills-switch-on.sql
--
-- On prod it runs behind the class-P gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/legistar-bills-switch-on.sql"
--
-- THE ROW: absent → the one INSERT; present and exactly {"enabled": true} →
-- no write, NOTICE "already on"; any other value → RAISE, nothing written.
-- READ-BACK: RAISEs unless there is one row and it reads exactly that.
-- ROLLBACK: scripts/legistar-bills-switch-off.sql. The pass goes dry
-- again; the bills, meetings and votes a run brought in stay.
-- TRANSACTION: its own BEGIN / COMMIT (run it with --call, not under
-- --single-transaction).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_key CONSTANT text  := 'legistar_bills_apply';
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
      RAISE EXCEPTION '[legistar-bills] switch-on: % row(s) inserted, expected 1', v_n;
    END IF;
    RAISE NOTICE '[legistar-bills] legistar_bills_apply inserted';
  ELSIF v_cur = c_on THEN
    RAISE NOTICE '[legistar-bills] legistar_bills_apply already on (%): no write', v_cur;
  ELSE
    RAISE EXCEPTION '[legistar-bills] switch-on: legistar_bills_apply reads %, not % — refusing, nothing written', v_cur, c_on;
  END IF;

  -- the read-back
  SELECT count(*), max(ps.value::text)::jsonb INTO v_n, v_cur
    FROM public.pipeline_state ps WHERE ps.key = c_key;
  IF v_n <> 1 OR v_cur IS DISTINCT FROM c_on THEN
    RAISE EXCEPTION '[legistar-bills] switch-on read-back: % row(s), value %', v_n, v_cur;
  END IF;

  RAISE NOTICE '[legistar-bills] legistar_bills_apply on; the bills'' pass writes at its next run';
END
$$;

COMMIT;
