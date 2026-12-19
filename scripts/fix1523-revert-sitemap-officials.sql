-- =============================================================================
-- scripts/fix1523-revert-sitemap-officials.sql — FIX-1523 (cc-433) ROLLBACK of
-- supabase/migrations/20261219002000_fix1523_sitemap_officials_former_members.sql
-- (held until cc-436 moved it): refresh_official_content_ids back to the body of
-- 20260627001200_fix685_official_content_ids.sql, md5(prosrc)
-- 27c2ddff3c9cfc3eeda24095d785a4c7 — TRUNCATE, then `o.is_active AND
-- official_is_content_bearing(o.id)`. Its proconfig is restated as it stands
-- (search_path alone: 20260913000000_fix1128_reset_inert_statement_timeout.sql
-- took the 600s statement_timeout off), and its grants as they stand
-- (EXECUTE to service_role).
--
-- The set itself does not move here: it moves at the next refresh, on
-- whichever body is live then.
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1523-revert-sitemap-officials.sql
-- Locally: node scripts/db-query.mjs --local --file scripts/fix1523-revert-sitemap-officials.sql
-- Idempotent: the guard admits the new body or the old, and CREATE OR REPLACE
-- over the old body is a no-op. The read-back RAISEs unless the body, its
-- attributes and its grants are the old ones, and NOTICEs md5(prosrc).
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(p.prosrc) INTO v_md5
    FROM pg_proc p
   WHERE p.proname = 'refresh_official_content_ids' AND p.pronamespace = 'public'::regnamespace;
  RAISE NOTICE '[fix1523-revert] guard: refresh_official_content_ids %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '63a10ad30c0777f1b86ae4d224653d92' AND v_md5 IS DISTINCT FROM '27c2ddff3c9cfc3eeda24095d785a4c7' THEN
    RAISE EXCEPTION '[fix1523-revert] refresh_official_content_ids md5 % is neither 63a10ad30c0777f1b86ae4d224653d92 nor 27c2ddff3c9cfc3eeda24095d785a4c7 — refusing', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

-- 20260627001200's function, its body character for character; the
-- statement_timeout line is not restated (see the header)
CREATE OR REPLACE FUNCTION public.refresh_official_content_ids()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_count integer;
BEGIN
  TRUNCATE public.official_content_ids;

  INSERT INTO public.official_content_ids (official_id, refreshed_at)
  SELECT o.id, now()
  FROM public.officials o
  WHERE o.is_active
    AND public.official_is_content_bearing(o.id);

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

RESET lock_timeout;

REVOKE ALL ON FUNCTION public.refresh_official_content_ids() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_official_content_ids() TO service_role;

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
  IF v_md5 IS DISTINCT FROM '27c2ddff3c9cfc3eeda24095d785a4c7'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM true
     OR v_vol IS DISTINCT FROM 'v'
     OR v_res IS DISTINCT FROM 'integer'
     OR v_acl IS DISTINCT FROM 'postgres=X/postgres,service_role=X/postgres' THEN
    RAISE EXCEPTION '[fix1523-revert] read-back failed: md5 %, proconfig %, secdef %, volatility %, result %, acl %', v_md5, v_cfg, v_sec, v_vol, v_res, v_acl;
  END IF;
  RAISE NOTICE '[fix1523-revert] read-back ok: refresh_official_content_ids md5(prosrc) % (was 63a10ad30c0777f1b86ae4d224653d92)', v_md5;
END $$;
