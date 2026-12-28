-- =============================================================================
-- scripts/fix1533-switch-on.sql — FIX-1533 (cc-488) — THE SWITCH, ON.
-- One pipeline_state row: key 'fec_landing_changed_only', value exactly
-- {"on": true}. The FEC loader reads the key once a landing (switchRefusal,
-- packages/data/src/pipelines/fec-bulk/landing-mode.ts), so the row changes no
-- donation by being written: from the next drop, a landing with a base it can
-- vouch for sends the donors that changed and no others. Every other landing is
-- whole, and the first drop of a month always is (OPERATIONS §What a landing
-- sends). FEC_LANDING_WHOLE=1 makes one landing whole whatever this row says.
-- NOT TO BE RUN BEFORE CRAIG'S GO, which is asked for after 2027-01-17's read.
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1533-switch-on.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/fix1533-switch-on.sql
--
-- On prod it runs behind the class-P gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 6 --reason "…" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1533-switch-on.sql"
--
-- THE ROW: absent → the one INSERT; present and exactly {"on": true} →
-- no write, NOTICE "already on"; any other value → RAISE, nothing written.
-- READ-BACK: RAISEs unless there is one row and it reads exactly that.
-- ROLLBACK: scripts/fix1533-switch-off.sql. The next landing is then whole,
-- which repairs whatever a changed-only one left.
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
    INSERT INTO public.pipeline_state (key, value) VALUES (c_key, c_on);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n <> 1 THEN
      RAISE EXCEPTION '[fix1533] switch-on: % row(s) inserted, expected 1', v_n;
    END IF;
    RAISE NOTICE '[fix1533] fec_landing_changed_only inserted';
  ELSIF v_cur = c_on THEN
    RAISE NOTICE '[fix1533] fec_landing_changed_only already on (%): no write', v_cur;
  ELSE
    RAISE EXCEPTION '[fix1533] switch-on: fec_landing_changed_only reads %, not % — refusing, nothing written', v_cur, c_on;
  END IF;

  -- the read-back
  SELECT count(*), max(ps.value::text)::jsonb INTO v_n, v_cur
    FROM public.pipeline_state ps WHERE ps.key = c_key;
  IF v_n <> 1 OR v_cur IS DISTINCT FROM c_on THEN
    RAISE EXCEPTION '[fix1533] switch-on read-back: % row(s), value %', v_n, v_cur;
  END IF;

  RAISE NOTICE '[fix1533] fec_landing_changed_only on; the next drop with a base it can vouch for lands changed-only';
END
$$;

COMMIT;
