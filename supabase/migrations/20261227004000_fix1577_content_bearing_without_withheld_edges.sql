-- =============================================================================
-- 20261227004000_fix1577_content_bearing_without_withheld_edges.sql — FIX-1577 (cc-511)
-- An edge the site withholds does not make an official's page worth indexing.
--
-- official_is_content_bearing(uuid) is true when an official has a vote, money
-- received or an entity_connections row. It decides a page's noindex and what
-- the page reads (apps/civitics/app/officials/_lib/get-official-content.ts), and
-- refresh_official_content_ids() builds the sitemap's officials on it. It
-- counted every edge. Since FIX-1470 the site shows no LittleSis edge that
-- touches an official, so on the clone 4,116 of the 17,899 officials in the
-- sitemap have an empty page: no vote, no money, no edge anybody can see.
--
-- THE CHANGE: the edge test carries the withheld rule, WITHHELD_EDGE_SQL_PREDICATE
-- of packages/db/src/withheld-edges.ts, word for word, as find_entity_path and
-- get_group_connections do (FIX-1477). It is the third SQL body tied to that
-- switch, and withheld-edges-sql.test.ts fails on the clone while they disagree.
-- Showing the edges again (FIX-1471) needs this file's revert too.
--
-- PINS (md5(prosrc)):
--   official_is_content_bearing   982cc3e59385dcf39e9d18e738db6eed
--                                 -> 854205af33a3a7fdffa202c9bb3ddba6
--
-- COST, on the clone over the 34,657 rows the daily's refresh asks about: 0.90 s
-- against the old body's 0.97 s, 453,603 buffers against 448,324.
--
-- WHEN IT SHOWS: a page's noindex at its next render, within five minutes. The
-- sitemap's set at the next refresh_official_content_ids(), the 06:03Z daily's.
-- CLASS: P. One CREATE OR REPLACE FUNCTION: a catalog lock on the function
-- alone, under lock_timeout 5s. No row written.
-- IDEMPOTENT: the guard admits the old body or this file's.
-- ROLLBACK: scripts/fix1577-revert-content-bearing.sql
-- =============================================================================

DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = to_regprocedure('public.official_is_content_bearing(uuid)');
  RAISE NOTICE '[fix1577] guard: official_is_content_bearing %', COALESCE(v_md5, '(no function)');
  IF v_md5 IS DISTINCT FROM '982cc3e59385dcf39e9d18e738db6eed' AND v_md5 IS DISTINCT FROM '854205af33a3a7fdffa202c9bb3ddba6' THEN
    RAISE EXCEPTION '[fix1577] official_is_content_bearing md5 % is neither 982cc3e59385dcf39e9d18e738db6eed nor 854205af33a3a7fdffa202c9bb3ddba6: rebuild this file on the live body', COALESCE(v_md5, '(no function)');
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
         SELECT 1 FROM public.entity_connections ec
         WHERE ((ec.from_type = 'official' AND ec.from_id = p_id)
             OR (ec.to_type   = 'official' AND ec.to_id   = p_id))
           -- FIX-1577: an edge the site withholds does not count
           AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))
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
  IF v_md5 IS DISTINCT FROM '854205af33a3a7fdffa202c9bb3ddba6'
     OR v_cfg IS DISTINCT FROM 'search_path=public, extensions'
     OR v_sec IS DISTINCT FROM false
     OR v_vol IS DISTINCT FROM 's'
     OR v_acl IS DISTINCT FROM '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION '[fix1577] read-back failed: md5 %, proconfig %, secdef %, volatility %, acl %', v_md5, v_cfg, v_sec, v_vol, v_acl;
  END IF;
  RAISE NOTICE '[fix1577] read-back ok: official_is_content_bearing % (was 982cc3e59385dcf39e9d18e738db6eed)', v_md5;
END $$;
