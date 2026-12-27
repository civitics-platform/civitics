-- =============================================================================
-- scripts/fix1577-revert-content-bearing.sql — FIX-1577 (cc-511) ROLLBACK of
-- supabase/migrations/20261227004000_fix1577_content_bearing_without_withheld_edges.sql:
-- official_is_content_bearing back to 20260627001100's body, byte for byte, with
-- its search_path and grants. Every entity_connections row counts again.
--
-- FIX-1471 (show LittleSis edges on officials again) needs THIS FILE,
-- scripts/fix1477-revert-withheld-edges-sql.sql and
-- WITHHOLD_OFFICIAL_EXTERNAL_EDGES = false in packages/db/src/withheld-edges.ts.
-- withheld-edges-sql.test.ts fails on the clone until all three agree.
--
--   node scripts/db-query.mjs --local --file scripts/fix1577-revert-content-bearing.sql
--   prod, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1577 revert" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1577-revert-content-bearing.sql"
-- The sitemap's set follows at the next 06:03Z daily.
-- Idempotent: the guard admits the new body or the old.
-- PINS (back): official_is_content_bearing 854205af33a3a7fdffa202c9bb3ddba6 -> 982cc3e59385dcf39e9d18e738db6eed
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.official_is_content_bearing(uuid)');
  RAISE NOTICE '[fix1577-revert] guard: official_is_content_bearing %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '854205af33a3a7fdffa202c9bb3ddba6' AND v_md5 IS DISTINCT FROM '982cc3e59385dcf39e9d18e738db6eed' THEN
    RAISE EXCEPTION '[fix1577-revert] official_is_content_bearing md5 % is neither 854205af33a3a7fdffa202c9bb3ddba6 nor 982cc3e59385dcf39e9d18e738db6eed: rebuild this file on the live body', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.official_is_content_bearing(p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT
       EXISTS (SELECT 1 FROM public.votes v WHERE v.official_id = p_id)
    OR EXISTS (
         SELECT 1 FROM public.financial_relationships f
         WHERE f.to_type = 'official' AND f.to_id = p_id
       )
    OR EXISTS (
         SELECT 1 FROM public.entity_connections e
         WHERE (e.from_type = 'official' AND e.from_id = p_id)
            OR (e.to_type   = 'official' AND e.to_id   = p_id)
       );
$function$;

RESET lock_timeout;

REVOKE ALL ON FUNCTION public.official_is_content_bearing(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.official_is_content_bearing(uuid) TO anon, authenticated, service_role;

DO $$
DECLARE
  v_md5 text;
  v_cfg text;
  v_sec boolean;
  v_vol "char";
  v_acl text;
BEGIN
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, provolatile, proacl::text
    INTO v_md5, v_cfg, v_sec, v_vol, v_acl
    FROM pg_proc WHERE oid = 'public.official_is_content_bearing(uuid)'::regprocedure;
  IF v_md5 IS DISTINCT FROM '982cc3e59385dcf39e9d18e738db6eed'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM false
     OR v_vol IS DISTINCT FROM 's'
     OR v_acl IS DISTINCT FROM '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION '[fix1577-revert] read-back failed: md5 %, proconfig %, secdef %, volatility %, acl %', v_md5, v_cfg, v_sec, v_vol, v_acl;
  END IF;
  RAISE NOTICE '[fix1577-revert] read-back ok: official_is_content_bearing % (was 854205af33a3a7fdffa202c9bb3ddba6)', v_md5;
END $$;
