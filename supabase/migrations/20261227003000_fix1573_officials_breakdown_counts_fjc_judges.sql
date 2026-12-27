-- =============================================================================
-- 20261227003000_fix1573_officials_breakdown_counts_fjc_judges.sql — FIX-1573 (cc-511)
-- The dashboard's count of officials knows a judge by the Federal Judicial
-- Center's id as well as by CourtListener's.
--
-- get_officials_breakdown() sorts the active rows into judges, state and
-- federal by the source id they carry, and a judge was a row with a
-- courtlistener_person_id. The judges' pass (cc-507) makes a row for each judge
-- CourtListener never brought us, with source_ids.fjc_nid alone, so those fell
-- to ELSE 'federal': on the clone, 125 judges where 235 serve.
--
-- THE CHANGE: one condition in the first WHEN. No signature, attribute or grant
-- moves. Its one caller is the status snapshot (getOfficialsBreakdown,
-- apps/civitics/app/api/claude/status/_lib/sections.ts), as service_role.
--
-- PINS (md5(prosrc)):
--   get_officials_breakdown   338710874377878d41d122df0a1e97c7
--                             -> 3ca9c106e47e64882fa978ba9d61696e
-- packages/data/src/__tests__/fix1573-fix1577-official-functions.test.ts pins both.
--
-- CLASS: P. One CREATE OR REPLACE FUNCTION: a catalog lock on the function
-- alone, under lock_timeout 5s. No row is read from or written to officials.
-- IDEMPOTENT: the guard admits the old body or this file's.
-- ROLLBACK: scripts/fix1573-revert-officials-breakdown.sql
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.get_officials_breakdown()');
  RAISE NOTICE '[fix1573] guard: get_officials_breakdown %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '338710874377878d41d122df0a1e97c7' AND v_md5 IS DISTINCT FROM '3ca9c106e47e64882fa978ba9d61696e' THEN
    RAISE EXCEPTION '[fix1573] get_officials_breakdown md5 % is neither 338710874377878d41d122df0a1e97c7 nor 3ca9c106e47e64882fa978ba9d61696e: rebuild this file on the live body', COALESCE(v_md5, '(no function)');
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
      WHEN source_ids ? 'courtlistener_person_id'
        OR source_ids ? 'fjc_nid'                 THEN 'judges'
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
  IF v_md5 IS DISTINCT FROM '3ca9c106e47e64882fa978ba9d61696e'
     OR v_cfg IS NOT NULL
     OR v_sec IS DISTINCT FROM false
     OR v_vol IS DISTINCT FROM 's'
     OR v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION '[fix1573] read-back failed: md5 %, proconfig %, secdef %, volatility %, acl %', v_md5, v_cfg, v_sec, v_vol, v_acl;
  END IF;
  RAISE NOTICE '[fix1573] read-back ok: get_officials_breakdown % (was 338710874377878d41d122df0a1e97c7)', v_md5;
END $$;
