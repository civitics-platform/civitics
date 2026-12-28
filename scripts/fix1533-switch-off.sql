-- =============================================================================
-- scripts/fix1533-switch-off.sql — FIX-1533 (cc-488) — THE SWITCH, OFF.
-- The rollback of scripts/fix1533-switch-on.sql: the one DELETE of
-- pipeline_state key 'fec_landing_changed_only' when it reads the switch's value. Run it
-- on prod on Craig's word only.
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1533-switch-off.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/fix1533-switch-off.sql
--
-- On prod it runs behind the class-P gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1533-switch-off.sql"
--
-- THE ROW: present and exactly {"on": true} → the one DELETE; absent →
-- no write, NOTICE "already off"; any other value → RAISE, nothing written.
-- READ-BACK: RAISEs unless the key is absent.
-- WHAT FOLLOWS: the next landing sends every row, which repairs whatever a
-- changed-only one left. One that is under way keeps the mode it began with,
-- its second night too; FEC_LANDING_WHOLE=1 turns that one whole.
-- TRANSACTION: its own BEGIN / COMMIT (run it with --call, not under
-- --single-transaction).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_key CONSTANT text  := 'fec_landing_changed_only';
  c_on  CONSTANT jsonb := '{"on": true}'::jsonb;
  v_n   int;
  v_cur jsonb;
BEGIN
  -- the row
  SELECT ps.value INTO v_cur FROM public.pipeline_state ps WHERE ps.key = c_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE NOTICE '[fix1533] fec_landing_changed_only already off (absent): no write';
  ELSIF v_cur = c_on THEN
    DELETE FROM public.pipeline_state WHERE key = c_key AND value = c_on;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '[fix1533] switch-off: % row(s) deleted, expected 1', v_n;
    END IF;
  ELSE
    RAISE EXCEPTION '[fix1533] switch-off: fec_landing_changed_only reads %, not % — refusing, nothing written', v_cur, c_on;
  END IF;

  -- the read-back
  SELECT count(*) INTO v_n FROM public.pipeline_state ps WHERE ps.key = c_key;
  IF v_n <> 0 THEN
    RAISE EXCEPTION '[fix1533] switch-off read-back: % row(s)', v_n;
  END IF;

  RAISE NOTICE '[fix1533] fec_landing_changed_only off; the next landing is whole';
END
$$;

COMMIT;
