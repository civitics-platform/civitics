-- =============================================================================
-- scripts/fix1573-revert-officials-breakdown.sql — FIX-1573 (cc-511) ROLLBACK of
-- supabase/migrations/20261227003000_fix1573_officials_breakdown_counts_fjc_judges.sql:
-- get_officials_breakdown back to 0021's body, byte for byte, with its grants as
-- they stand. A judge the pass made then counts as federal on the dashboard.
--
--   node scripts/db-query.mjs --local --file scripts/fix1573-revert-officials-breakdown.sql
--   prod, from the PRIMARY's packages/data:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1573 revert" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file ../../scripts/fix1573-revert-officials-breakdown.sql"
-- Idempotent: the guard admits the new body or the old.
-- PINS (back): get_officials_breakdown 3ca9c106e47e64882fa978ba9d61696e -> 338710874377878d41d122df0a1e97c7
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.get_officials_breakdown()');
  RAISE NOTICE '[fix1573-revert] guard: get_officials_breakdown %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '3ca9c106e47e64882fa978ba9d61696e' AND v_md5 IS DISTINCT FROM '338710874377878d41d122df0a1e97c7' THEN
    RAISE EXCEPTION '[fix1573-revert] get_officials_breakdown md5 % is neither 3ca9c106e47e64882fa978ba9d61696e nor 338710874377878d41d122df0a1e97c7: rebuild this file on the live body', COALESCE(v_md5, '(no function)');
  END IF;
END $$;

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.get_officials_breakdown()
 RETURNS TABLE(category text, count bigint)
 LANGUAGE sql
 STABLE
AS $function$
  SELECT
    CASE
      WHEN source_ids ? 'courtlistener_person_id' THEN 'judges'
      WHEN source_ids ? 'openstates_id'           THEN 'state'
      ELSE 'federal'
    END             AS category,
    COUNT(*)::BIGINT AS count
  FROM public.officials
  WHERE is_active = true
  GROUP BY category;
$function$;

RESET lock_timeout;

REVOKE ALL ON FUNCTION public.get_officials_breakdown() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_officials_breakdown() TO service_role;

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
    FROM pg_proc WHERE oid = 'public.get_officials_breakdown()'::regprocedure;
  IF v_md5 IS DISTINCT FROM '338710874377878d41d122df0a1e97c7'
     OR v_cfg IS NOT NULL
     OR v_sec IS DISTINCT FROM false
     OR v_vol IS DISTINCT FROM 's'
     OR v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION '[fix1573-revert] read-back failed: md5 %, proconfig %, secdef %, volatility %, acl %', v_md5, v_cfg, v_sec, v_vol, v_acl;
  END IF;
  RAISE NOTICE '[fix1573-revert] read-back ok: get_officials_breakdown % (was 3ca9c106e47e64882fa978ba9d61696e)', v_md5;
END $$;
