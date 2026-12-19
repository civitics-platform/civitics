-- =============================================================================
-- scripts/fix1525-revert-ec-donation-edges-tie-break.sql — FIX-1525 (cc-445)
-- ROLLBACK of supabase/held/fix1525_1_ec_donation_edges_for_donors_tie_break.sql
-- (a migration once the push prompt moves it):
-- rebuild_ec_donation_edges_for_donors(uuid[]) back to
-- 20261003020000_fix1211_scoped_donation_edge_rebuild.sql's body byte for byte,
--   md5(prosrc) 1f93285596dd4a36b59236fdec20ff14 -> 0b1f9fe9aea5e0eb35267d2e40191b44,
-- with its grants restated. It DROPS NOTHING and writes no row.
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1525-revert-ec-donation-edges-tie-break.sql
-- Locally: node scripts/db-query.mjs --local --file scripts/fix1525-revert-ec-donation-edges-tie-break.sql
--
-- Guarded: the live body is the held file's (replaced) or already
-- 20261003020000's (the CREATE writes the same body); any other md5 RAISEs.
-- =============================================================================

-- (1) the guard — the live body is the held file's or 20261003020000's
DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(p.prosrc) INTO v_md5
    FROM pg_proc p
   WHERE p.proname = 'rebuild_ec_donation_edges_for_donors' AND p.pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '1f93285596dd4a36b59236fdec20ff14' AND v_md5 IS DISTINCT FROM '0b1f9fe9aea5e0eb35267d2e40191b44' THEN
    RAISE EXCEPTION '[fix1525-revert] rebuild_ec_donation_edges_for_donors md5 % is neither the held file''s 1f93285596dd4a36b59236fdec20ff14 nor 20261003020000''s 0b1f9fe9aea5e0eb35267d2e40191b44 — rebuild this file on the live body',
      COALESCE(v_md5, '(no function)');
  END IF;
  IF v_md5 = '0b1f9fe9aea5e0eb35267d2e40191b44' THEN
    RAISE NOTICE '[fix1525-revert] guard: rebuild_ec_donation_edges_for_donors is already 20261003020000''s 0b1f9fe9aea5e0eb35267d2e40191b44; the CREATE below writes the same body';
  ELSE
    RAISE NOTICE '[fix1525-revert] guard: rebuild_ec_donation_edges_for_donors 1f93285596dd4a36b59236fdec20ff14 (the held file''s), put back below';
  END IF;
END $$;

-- (2) the body: 20261003020000's, byte for byte
CREATE OR REPLACE FUNCTION public.rebuild_ec_donation_edges_for_donors(p_from_ids uuid[])
RETURNS TABLE (connection_type text, edges_deleted bigint, edges_inserted bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
#variable_conflict use_column
DECLARE
  v_del_don bigint := 0;
  v_del_opp bigint := 0;
  v_count   bigint := 0;
  v_opp     bigint := 0;
BEGIN
  IF p_from_ids IS NULL OR cardinality(p_from_ids) = 0 THEN
    RETURN QUERY VALUES ('donation'::text, 0::bigint, 0::bigint),
                        ('opposition'::text, 0::bigint, 0::bigint);
    RETURN;
  END IF;

  -- The crawl's key, as a transaction lock: released at our commit/rollback.
  IF NOT pg_try_advisory_xact_lock(hashtext('entity_connections_rebuild')::bigint) THEN
    RAISE EXCEPTION 'rebuild_ec_donation_edges_for_donors: the entity_connections_rebuild lock is held (EC crawl or rebuild in flight) — retry'
      USING ERRCODE = '55P03';
  END IF;

  WITH del AS (
    DELETE FROM public.entity_connections ec
     WHERE ec.from_type = 'financial_entity'
       AND ec.from_id = ANY (p_from_ids)
       AND ec.connection_type IN ('donation', 'opposition')
       AND ec.evidence_source = 'financial_relationships'
    RETURNING ec.connection_type
  )
  SELECT count(*) FILTER (WHERE d.connection_type = 'donation'),
         count(*) FILTER (WHERE d.connection_type = 'opposition')
    INTO v_del_don, v_del_opp
    FROM del d;

  -- ── donation + ie_support -> 'donation' ────────────────────────────────────
  -- Copied from rebuild_ec_donations_incr_window; only the WHERE differs.
  WITH agg AS (
    SELECT
      fr.from_type, fr.from_id, fr.to_type, fr.to_id,
      COUNT(*)                                        AS evidence_count,
      SUM(COALESCE(fr.amount_cents, 0))               AS total_cents,
      MIN(fr.occurred_at)                             AS first_at,
      MAX(fr.occurred_at)                             AS last_at,
      (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST))[1:100] AS evidence_ids
    FROM public.financial_relationships fr
    WHERE fr.relationship_type IN ('donation', 'ie_support')
      AND fr.from_type = 'financial_entity'
      AND fr.from_id = ANY (p_from_ids)
    GROUP BY fr.from_type, fr.from_id, fr.to_type, fr.to_id
  ), inserted AS (
    INSERT INTO public.entity_connections (
      from_type, from_id, to_type, to_id, connection_type,
      strength, amount_cents, occurred_at, ended_at,
      evidence_count, evidence_source, evidence_ids
    )
    SELECT
      a.from_type, a.from_id, a.to_type, a.to_id, 'donation'::public.connection_type,
      LEAST(0.999, GREATEST(0.001,
        LOG(10, GREATEST(a.total_cents / 100.0, 1.0)) / 8.0
      ))::numeric(4,3),
      a.total_cents, a.first_at, a.last_at,
      a.evidence_count, 'financial_relationships', a.evidence_ids
    FROM agg a
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_count FROM inserted;

  -- ── ie_oppose -> 'opposition' ──────────────────────────────────────────────
  WITH agg AS (
    SELECT
      fr.from_type, fr.from_id, fr.to_type, fr.to_id,
      COUNT(*)                                        AS evidence_count,
      SUM(COALESCE(fr.amount_cents, 0))               AS total_cents,
      MIN(fr.occurred_at)                             AS first_at,
      MAX(fr.occurred_at)                             AS last_at,
      (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST))[1:100] AS evidence_ids
    FROM public.financial_relationships fr
    WHERE fr.relationship_type = 'ie_oppose'
      AND fr.from_type = 'financial_entity'
      AND fr.from_id = ANY (p_from_ids)
    GROUP BY fr.from_type, fr.from_id, fr.to_type, fr.to_id
  ), inserted AS (
    INSERT INTO public.entity_connections (
      from_type, from_id, to_type, to_id, connection_type,
      strength, amount_cents, occurred_at, ended_at,
      evidence_count, evidence_source, evidence_ids
    )
    SELECT
      a.from_type, a.from_id, a.to_type, a.to_id, 'opposition'::public.connection_type,
      LEAST(0.999, GREATEST(0.001,
        LOG(10, GREATEST(a.total_cents / 100.0, 1.0)) / 8.0
      ))::numeric(4,3),
      a.total_cents, a.first_at, a.last_at,
      a.evidence_count, 'financial_relationships', a.evidence_ids
    FROM agg a
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_opp FROM inserted;

  RETURN QUERY VALUES ('donation'::text,   v_del_don, v_count),
                      ('opposition'::text, v_del_opp, v_opp);
END;
$function$;

-- (3) the grants, restated as 20261003020000 wrote them
REVOKE ALL ON FUNCTION public.rebuild_ec_donation_edges_for_donors(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rebuild_ec_donation_edges_for_donors(uuid[]) TO service_role;

-- (4) the read-back
DO $$
DECLARE
  v_md5 text;
  v_cfg text;
  v_sec boolean;
  v_res text;
  v_pub boolean;
BEGIN
  SELECT md5(p.prosrc), array_to_string(p.proconfig, ','), p.prosecdef, pg_get_function_result(p.oid),
         EXISTS (SELECT 1 FROM aclexplode(p.proacl) x WHERE x.grantee = 0)
    INTO v_md5, v_cfg, v_sec, v_res, v_pub
    FROM pg_proc p
   WHERE p.oid = 'public.rebuild_ec_donation_edges_for_donors(uuid[])'::regprocedure;
  IF v_md5 IS DISTINCT FROM '0b1f9fe9aea5e0eb35267d2e40191b44'
     OR v_cfg IS DISTINCT FROM 'search_path=public'
     OR v_sec IS DISTINCT FROM true
     OR v_res IS DISTINCT FROM 'TABLE(connection_type text, edges_deleted bigint, edges_inserted bigint)'
     OR v_pub
     OR has_function_privilege('anon', 'public.rebuild_ec_donation_edges_for_donors(uuid[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rebuild_ec_donation_edges_for_donors(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.rebuild_ec_donation_edges_for_donors(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION '[fix1525-revert] read-back failed: md5 %, proconfig %, secdef %, result %, PUBLIC execute %', v_md5, v_cfg, v_sec, v_res, v_pub;
  END IF;
  RAISE NOTICE '[fix1525-revert] read-back ok: rebuild_ec_donation_edges_for_donors md5(prosrc) 1f93285596dd4a36b59236fdec20ff14 -> %', v_md5;
END $$;
