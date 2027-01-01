-- scripts/fix1563-revert-state-campaign-money.sql
--
-- The revert of supabase/migrations/20270101001000_fix1563_state_campaign_money.sql
-- (cc-517, a migration since cc-524): drops its two tables and every row in them.
-- Both are derived from the state's files, and one run of data:state-campaign:il
-- writes them again. On the clone:
--   node scripts/db-query.mjs --local --file scripts/fix1563-revert-state-campaign-money.sql
-- On prod it is destructive SQL: Craig's word on this file first, and the switch
-- off before it (scripts/state-campaign-il-switch-off.sql), or the next run fails
-- on the missing tables.
-- No CASCADE: if anything has come to depend on either table, this refuses.
-- =============================================================================

DROP TABLE IF EXISTS public.state_campaign_donors;
DROP TABLE IF EXISTS public.state_campaign_totals;

NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
  IF to_regclass('public.state_campaign_donors') IS NOT NULL OR to_regclass('public.state_campaign_totals') IS NOT NULL THEN
    RAISE EXCEPTION '[fix1563] revert: a table is still here';
  END IF;
  RAISE NOTICE '[fix1563] state_campaign_totals and state_campaign_donors are gone';
END $$;
