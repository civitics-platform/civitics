-- FIX-1482 (cc-355) revert — drop public.official_votes_page.
--
-- Undoes supabase/migrations/20261203000000_fix1482_official_votes_page.sql:
-- the function is new, so its revert is a DROP. No table, index, row or other
-- function changed with it.
--
-- READ FIRST: /api/officials/[id]/votes calls this function. Drop it while that
-- route is deployed and every "Load more", filter and span request answers 500
-- (the Votes tab shows its failed state; the page's own 100 votes still draw).
-- Revert the route's commit first, or accept that.
--
-- GUARD: the live body is the migration's (md5 995eede9d2ffacf9bb04f95f4d60cc94)
-- or the function is already gone (a re-run).
--
-- Run (local):  node scripts/db-query.mjs --local --file scripts/fix1482-revert-official-votes-page.sql
-- Run (prod):   a class-P push of a migration carrying these statements.

DO $$
DECLARE
  v_self text[];
BEGIN
  SELECT array_agg(md5(prosrc)) INTO v_self
    FROM pg_proc WHERE proname = 'official_votes_page' AND pronamespace = 'public'::regnamespace;
  IF v_self IS NOT NULL AND v_self IS DISTINCT FROM ARRAY['995eede9d2ffacf9bb04f95f4d60cc94'] THEN
    RAISE EXCEPTION '[fix1482 revert] official_votes_page md5 % is not the migration''s 995eede9d2ffacf9bb04f95f4d60cc94 — a later body is live; revert that one instead',
      v_self;
  END IF;
  RAISE NOTICE '[fix1482 revert] guard: official_votes_page %', COALESCE(v_self::text, '(already absent)');
END $$;

DROP FUNCTION IF EXISTS public.official_votes_page(uuid, text, integer, text, text, text, boolean);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'official_votes_page' AND pronamespace = 'public'::regnamespace) THEN
    RAISE EXCEPTION '[fix1482 revert] read-back: official_votes_page still exists';
  END IF;
  RAISE NOTICE '[fix1482 revert] read-back ok: official_votes_page absent';
END $$;

NOTIFY pgrst, 'reload schema';
