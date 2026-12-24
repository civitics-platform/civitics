-- =============================================================================
-- scripts/fix1527-agency-leadership-switch-off.sql — FIX-1527 (cc-466) — THE
-- SWITCH, OFF. The rollback of scripts/fix1527-agency-leadership-switch-on.sql:
-- the one DELETE of pipeline_state key 'agency_leadership_apply' when it reads
-- the switch's value. Run it on prod on Craig's word only.
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1527-agency-leadership-switch-off.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/fix1527-agency-leadership-switch-off.sql
--
-- On prod it runs behind the class-P gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1527-agency-leadership-switch-off.sql"
--
-- THE ROW: present and exactly {"enabled": true} → the one DELETE; absent →
-- no write, NOTICE "already off"; any other value → RAISE, nothing written.
-- READ-BACK: RAISEs unless the key is absent.
-- WHAT FOLLOWS: the pass is dry from its next run: it asks, decides, and writes
-- only its own data_sync_log row. What an applied run wrote stays; each row's
-- and edge's values before that write are in the run's --plan file.
-- TRANSACTION: its own BEGIN / COMMIT (run it with --call, not under
-- --single-transaction).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  c_key CONSTANT text  := 'agency_leadership_apply';
  c_on  CONSTANT jsonb := '{"enabled": true}'::jsonb;
  v_n   int;
  v_cur jsonb;
BEGIN
  -- the row
  SELECT ps.value INTO v_cur FROM public.pipeline_state ps WHERE ps.key = c_key FOR UPDATE;
  IF NOT FOUND THEN
    RAISE NOTICE '[fix1527] agency_leadership_apply already off (absent): no write';
  ELSIF v_cur = c_on THEN
    DELETE FROM public.pipeline_state WHERE key = c_key AND value = c_on;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '[fix1527] switch-off: % row(s) deleted, expected 1', v_n;
    END IF;
  ELSE
    RAISE EXCEPTION '[fix1527] switch-off: agency_leadership_apply reads %, not % — refusing, nothing written', v_cur, c_on;
  END IF;

  -- the read-back
  SELECT count(*) INTO v_n FROM public.pipeline_state ps WHERE ps.key = c_key;
  IF v_n <> 0 THEN
    RAISE EXCEPTION '[fix1527] switch-off read-back: % row(s)', v_n;
  END IF;

  RAISE NOTICE '[fix1527] agency_leadership_apply off; agency-leadership is dry from its next run';
END
$$;

COMMIT;
