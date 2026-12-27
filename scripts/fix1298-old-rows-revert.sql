-- =============================================================================
-- scripts/fix1298-old-rows-revert.sql — FIX-1298 (cc-499, cc-503) — put back the
-- rows scripts/fix1298-old-rows-delete.sql took, from public.fix1298_old_rows:
-- those of every pass at once.
--
-- ONE DO block: whole or not at all. Every column comes back as it was, id and
-- updated_at included. It refuses when the copy is not there, or when a row of the
-- same id or number is. The copy stays; drop it by hand when it has served, and
-- before the delete is run again.
-- The edges and the rollups follow at their own refresh, as after the delete.
--
-- Run on prod under the gate, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1298 put the old loader's rows back" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 60s --file ../../scripts/fix1298-old-rows-revert.sql"
-- =============================================================================
DO $$
DECLARE
  v_n     bigint;
  v_there bigint;
BEGIN
  IF to_regclass('public.fix1298_old_rows') IS NULL THEN
    RAISE EXCEPTION 'FIX-1298: public.fix1298_old_rows is not there; nothing to put back';
  END IF;
  SELECT count(*) INTO v_there
    FROM public.financial_relationships fr
    JOIN public.fix1298_old_rows c ON c.id = fr.id OR c.usaspending_award_id = fr.usaspending_award_id;
  IF v_there > 0 THEN
    RAISE EXCEPTION 'FIX-1298: % of the rows are there already; nothing put back', v_there;
  END IF;
  INSERT INTO public.financial_relationships SELECT * FROM public.fix1298_old_rows;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE 'FIX-1298: put back % rows', v_n;
END $$;
