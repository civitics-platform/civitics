-- =============================================================================
-- scripts/state-legislators-switch-on.sql — cc-520 — THE
-- SWITCH, ON. One pipeline_state row: key 'state_legislators_apply', value
-- exactly {"enabled": true}. The state legislators' pass reads the key once a run
-- (applySwitch, packages/data/src/pipelines/openstates-bulk/membership.ts), so the
-- row changes no officials row by being written: the pass's next run applies its
-- plan, and every nightly after it (OPERATIONS §Who serves in a state legislature).
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/state-legislators-switch-on.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/state-legislators-switch-on.sql
--
-- On prod it runs behind the class-P gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/state-legislators-switch-on.sql"
--
-- THE ROW: absent → the one INSERT; present and exactly {"enabled": true} →
-- no write, NOTICE "already on"; any other value → RAISE, nothing written.
-- READ-BACK: RAISEs unless there is one row and it reads exactly that.
-- ROLLBACK: scripts/state-legislators-switch-off.sql. The pass goes dry
-- again; what an applied run wrote is put back by --undo, not by it.
-- TRANSACTION: its own BEGIN / COMMIT (run it with --call, not under
-- --single-transaction).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_key CONSTANT text  := 'state_legislators_apply';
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
      RAISE EXCEPTION '[state-legislators] switch-on: % row(s) inserted, expected 1', v_n;
    END IF;
    RAISE NOTICE '[state-legislators] state_legislators_apply inserted';
  ELSIF v_cur = c_on THEN
    RAISE NOTICE '[state-legislators] state_legislators_apply already on (%): no write', v_cur;
  ELSE
    RAISE EXCEPTION '[state-legislators] switch-on: state_legislators_apply reads %, not % — refusing, nothing written', v_cur, c_on;
  END IF;

  -- the read-back
  SELECT count(*), max(ps.value::text)::jsonb INTO v_n, v_cur
    FROM public.pipeline_state ps WHERE ps.key = c_key;
  IF v_n <> 1 OR v_cur IS DISTINCT FROM c_on THEN
    RAISE EXCEPTION '[state-legislators] switch-on read-back: % row(s), value %', v_n, v_cur;
  END IF;

  RAISE NOTICE '[state-legislators] state_legislators_apply on; the state legislators'' pass applies at its next run';
END
$$;

COMMIT;
