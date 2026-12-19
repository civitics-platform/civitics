-- =============================================================================
-- FIX-1523 — the sitemap's officials set keeps former members with a record,
-- and its refresh no longer TRUNCATEs (cc-433, G5–G7).
--
-- A MIGRATION SINCE cc-436. Written by cc-433 as
-- supabase/held/fix1523_sitemap_officials_former_members.sql (code only, no
-- prod contact). cc-436 moved it here with one `git mv`, the SQL below this
-- header unchanged, at the version after FIX-1522's
-- (20261219001000_fix1522_recent_votes_congress_only.sql), for one class-P
-- push of the two; then scripts/fix1523-rehearse-sitemap-officials.sql and,
-- on Craig's go, scripts/fix1523-refresh-sitemap-officials.sql. It does not
-- depend on FIX-1522's file. It is CLASS P (the locks below, lock_timeout 5s),
-- IDEMPOTENT, and its ROLLBACK is scripts/fix1523-revert-sitemap-officials.sql;
-- each as stated below.
--
-- THE FINDING (cc-428 / cc-429 B3, ruling 3a). refresh_official_content_ids()
-- (20260627001200, FIX-685) TRUNCATEs official_content_ids, then INSERTs
-- `o.is_active AND official_is_content_bearing(o.id)`. So a refresh drops every
-- former member (prod: 167 of the 197 former, inactive members with a bioguide
-- are in the set today), and while it runs its ACCESS EXCLUSIVE lock, held to
-- the INSERT's commit, makes get_sitemap_official_ids wait — the sitemap's 5 s
-- bound renders the officials segment empty on a miss.
--
-- WHAT THIS FILE CHANGES. One function body, by CREATE OR REPLACE (the
-- signature and return type stand):
--   G5  the set is `(o.is_active OR o.tier = 'former') AND
--       public.official_is_content_bearing(o.id)`: former members with a
--       record stay; an inactive elected or candidate row leaves.
--   G6  no TRUNCATE. One statement deletes the ids that left, inserts the ids
--       that joined and stamps refreshed_at on the rest (INSERT … ON CONFLICT
--       DO UPDATE), so its locks are ROW EXCLUSIVE and row locks: a reader
--       never waits on it and, under MVCC, sees the old set whole until the
--       commit — never an empty one. It returns the set's size.
--   LANGUAGE plpgsql, SECURITY DEFINER and SET search_path stand as they
--   were; the proconfig is search_path alone on the clone and prod
--   (20260913000000 took the inert statement_timeout off). The grants are
--   restated as they stand (EXECUTE to service_role; postgres owns it).
--   get_sitemap_official_ids and official_is_content_bearing do not move.
--
-- PINS (md5(prosrc)):
--   refresh_official_content_ids  27c2ddff3c9cfc3eeda24095d785a4c7 (20260627001200, prod and the clone)
--                              -> 63a10ad30c0777f1b86ae4d224653d92
-- packages/data/src/__tests__/fix1523-sitemap-officials.test.ts pins both.
--
-- ROLLBACK: scripts/fix1523-revert-sitemap-officials.sql (the old body at
-- 27c2ddff3c9cfc3eeda24095d785a4c7). The set itself moves only at the next
-- refresh, on whichever body is live then.
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1523-revert-sitemap-officials.sql
--
-- CLASS: P. No row written: the set moves only when the refresher next runs
-- (the post-steps of rebuild-entity-connections.ts, or the refresh file). The
-- locks: the guard reads pg_proc; CREATE OR REPLACE takes a catalog lock on
-- this one function, under lock_timeout 5s.
-- IDEMPOTENT: the guard admits the old body or this file's, and CREATE OR
-- REPLACE over this file's own body is a no-op.
-- =============================================================================

-- (1) the guard — the live body is the old one or this file's
DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(p.prosrc) INTO v_md5
    FROM pg_proc p
   WHERE p.proname = 'refresh_official_content_ids' AND p.pronamespace = 'public'::regnamespace;
  RAISE NOTICE '[fix1523] guard: refresh_official_content_ids %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '27c2ddff3c9cfc3eeda24095d785a4c7' AND v_md5 IS DISTINCT FROM '63a10ad30c0777f1b86ae4d224653d92' THEN
    RAISE EXCEPTION '[fix1523] refresh_official_content_ids md5 % is neither 27c2ddff3c9cfc3eeda24095d785a4c7 nor 63a10ad30c0777f1b86ae4d224653d92 — rebuild this file on the live body', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

-- (2) the body
CREATE OR REPLACE FUNCTION public.refresh_official_content_ids()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_count integer;
BEGIN
  -- FIX-1523 (cc-433): former members with a record stay (G5); no TRUNCATE —
  -- one statement deletes the ids that left, inserts the ids that joined and
  -- stamps the rest, so a reader never waits and never sees an empty set (G6).
  WITH want AS MATERIALIZED (
    SELECT o.id
      FROM public.officials o
     WHERE (o.is_active OR o.tier = 'former')
       AND public.official_is_content_bearing(o.id)
  ),
  gone AS (
    DELETE FROM public.official_content_ids c
     WHERE NOT EXISTS (SELECT 1 FROM want w WHERE w.id = c.official_id)
    RETURNING c.official_id
  ),
  kept AS (
    INSERT INTO public.official_content_ids AS c (official_id, refreshed_at)
    SELECT w.id, now()
      FROM want w
    ON CONFLICT (official_id) DO UPDATE
      SET refreshed_at = EXCLUDED.refreshed_at
    RETURNING c.official_id
  )
  SELECT count(*) INTO v_count FROM kept;

  RETURN v_count;
END;
$$;

RESET lock_timeout;

-- (3) the grants, restated as they stand on the clone
REVOKE ALL ON FUNCTION public.refresh_official_content_ids() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_official_content_ids() TO service_role;

-- (4) the read-back — RAISE unless the body, its attributes and its grants are
-- this file's; a NOTICE of the new md5(prosrc)
DO $$
DECLARE
  v_md5 text;
  v_cfg text;
  v_sec boolean;
  v_vol "char";
  v_res text;
  v_acl text;
BEGIN
  SELECT md5(p.prosrc), array_to_string(p.proconfig, ','), p.prosecdef, p.provolatile,
         pg_get_function_result(p.oid),
         (SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a)
    INTO v_md5, v_cfg, v_sec, v_vol, v_res, v_acl
    FROM pg_proc p
   WHERE p.oid = 'public.refresh_official_content_ids()'::regprocedure;
  IF v_md5 IS DISTINCT FROM '63a10ad30c0777f1b86ae4d224653d92'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM true
     OR v_vol IS DISTINCT FROM 'v'
     OR v_res IS DISTINCT FROM 'integer'
     OR v_acl IS DISTINCT FROM 'postgres=X/postgres,service_role=X/postgres' THEN
    RAISE EXCEPTION '[fix1523] read-back failed: md5 %, proconfig %, secdef %, volatility %, result %, acl %', v_md5, v_cfg, v_sec, v_vol, v_res, v_acl;
  END IF;
  RAISE NOTICE '[fix1523] read-back ok: refresh_official_content_ids md5(prosrc) % (was 27c2ddff3c9cfc3eeda24095d785a4c7)', v_md5;
END $$;
