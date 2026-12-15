-- =============================================================================
-- FIX-1513 (cc-418) ROLLBACK — drops the two partial indexes that
-- supabase/migrations/20261215002000_fix1513_officials_read_indexes.sql made
-- on public.officials. Run on Craig's word only.
--
-- NOT a migration: a payload for the gated class-P path —
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop \
--     --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1513 revert" \
--     --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod \
--             --timeout 30s --file ../../scripts/fix1513-revert-officials-read-indexes.sql"
-- (from the primary's packages/data), or on the clone:
--   node scripts/db-query.mjs --local --file scripts/fix1513-revert-officials-read-indexes.sql
--
-- LOCK: DROP INDEX takes ACCESS EXCLUSIVE on public.officials for the
-- instant of the catalog change, under lock_timeout 5s: if a reader or a
-- writer holds the table, the drop fails clean with 55P03 and nothing has
-- changed. No row is written. After it, the reads the indexes served scan
-- the table again (as before the migration). The migration's row in
-- supabase_migrations.schema_migrations stays; a later re-apply is the same
-- file's two IF NOT EXISTS, run by hand.
-- IDEMPOTENT: IF EXISTS; a second run prints two "does not exist, skipping"
-- NOTICEs and the read-back.
-- =============================================================================

SET lock_timeout = '5s';

DROP INDEX IF EXISTS public.officials_district_link_idx;
DROP INDEX IF EXISTS public.officials_sitting_role_idx;

RESET lock_timeout;

-- ── read-back ───────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_left text;
BEGIN
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO v_left
    FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('officials_district_link_idx', 'officials_sitting_role_idx');
  IF v_left IS NOT NULL THEN
    RAISE EXCEPTION '[fix1513-revert] read-back failed: % still exists', v_left;
  END IF;
  RAISE NOTICE '[fix1513-revert] officials_district_link_idx and officials_sitting_role_idx: absent';
END $$;
