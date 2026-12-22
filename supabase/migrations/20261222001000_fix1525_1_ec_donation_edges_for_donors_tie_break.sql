-- =============================================================================
-- supabase/migrations/20261222001000_fix1525_1_ec_donation_edges_for_donors_tie_break.sql
-- — FIX-1525 (cc-445 H6): the scoped donor repair orders its evidence as the
-- crawl does.
-- A MIGRATION. Built and held by cc-445 in supabase/held/; cc-451 moved it here
-- with one git mv, below FIX-1458's file
-- (20261222002000_fix1458_1_ec_cosponsors_arm_no_analyze.sql), for one class-P push
-- of both. The SQL below this header is the held file's, byte for byte.
--
-- THE FINDING (cc-445 Phase 0.5, when FIX-1504's drift check was pointed at
-- the body prod runs). rebuild_ec_donation_edges_for_donors(uuid[]) (FIX-1211,
-- 20261003020000_fix1211_scoped_donation_edge_rebuild.sql) builds evidence_ids
--   (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST))[1:100]
-- and the crawl's window since FIX-1441 (D5, 20261122000000) builds them
--   (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST, fr.id))[1:100]
-- occurred_at is a date, so on equal dates the repair leaves the array's
-- order, and past a hundred rows its membership, to the sort. The window's
-- merge compares evidence_ids with IS DISTINCT FROM, so it reads a repaired
-- edge with a tie as changed and rewrites it the next time its donor is
-- dirty. That tie-break, on both arms, is the only difference between the
-- two aggregations: the agg CTE's columns, FROM and GROUP BY (predicates
-- aside), the strength expression, the relationship_type lists, the INSERT's
-- column list and its SELECT from agg are equal.
--
-- WHAT THIS FILE CHANGES. The live body with ", fr.id" added to its two
-- ORDER BYs (the donation arm, the opposition arm) and nothing else: the
-- signature, RETURNS, LANGUAGE plpgsql, SECURITY DEFINER, SET search_path =
-- public (proconfig as it stands), the lock, the DELETE and both INSERTs are
-- 20261003020000's. No other SET. CREATE OR REPLACE keeps the function's
-- comment and owner; the grants are restated as 20261003020000 wrote them.
--
-- PINS (md5(prosrc)):
--   rebuild_ec_donation_edges_for_donors  0b1f9fe9aea5e0eb35267d2e40191b44 (20261003020000; the clone at cc-445)
--                                      -> 1f93285596dd4a36b59236fdec20ff14
-- packages/data/src/__tests__/ec-donation-edges-for-donors.test.ts pins both.
--
-- CLASS: P. No row written: one pg_proc row, and a caller mid-flight finishes
-- on the old body. The callers run on demand only: fr-rewrite-drain.ts (an FR
-- rewrite's tail) and remediation-manifest.ts.
-- IDEMPOTENT: the guard admits the old body or this file's; over this file's
-- own, CREATE OR REPLACE writes the same body and the read-back prints the
-- same md5.
-- TRANSACTION: none of its own, so it is one transaction under the migration
-- runner and under db-query's --single-transaction:
--   node scripts/db-query.mjs --local --file supabase/migrations/20261222001000_fix1525_1_ec_donation_edges_for_donors_tie_break.sql
--
-- ROLLBACK: scripts/fix1525-revert-ec-donation-edges-tie-break.sql (the old
-- body byte for byte, md5 0b1f9fe9aea5e0eb35267d2e40191b44; it drops nothing):
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1525-revert-ec-donation-edges-tie-break.sql
-- =============================================================================

-- (1) the guard — the live body is FIX-1211's or this file's
DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(p.prosrc) INTO v_md5
    FROM pg_proc p
   WHERE p.proname = 'rebuild_ec_donation_edges_for_donors' AND p.pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '0b1f9fe9aea5e0eb35267d2e40191b44' AND v_md5 IS DISTINCT FROM '1f93285596dd4a36b59236fdec20ff14' THEN
    RAISE EXCEPTION '[fix1525] rebuild_ec_donation_edges_for_donors md5 % is neither FIX-1211''s 0b1f9fe9aea5e0eb35267d2e40191b44 nor this file''s 1f93285596dd4a36b59236fdec20ff14 — rebuild this file on the live body',
      COALESCE(v_md5, '(no function)');
  END IF;
  IF v_md5 = '1f93285596dd4a36b59236fdec20ff14' THEN
    RAISE NOTICE '[fix1525] guard: rebuild_ec_donation_edges_for_donors is already this file''s 1f93285596dd4a36b59236fdec20ff14; the CREATE below writes the same body';
  ELSE
    RAISE NOTICE '[fix1525] guard: rebuild_ec_donation_edges_for_donors 0b1f9fe9aea5e0eb35267d2e40191b44 (FIX-1211''s), replaced below';
  END IF;
END $$;

-- (2) the body: 20261003020000's, with ", fr.id" in its two ORDER BYs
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
      (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST, fr.id))[1:100] AS evidence_ids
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
      (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST, fr.id))[1:100] AS evidence_ids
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

-- (4) the read-back — RAISE unless the body, its attributes and its grants are
-- this file's; a NOTICE of the old and the new md5(prosrc)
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
  IF v_md5 IS DISTINCT FROM '1f93285596dd4a36b59236fdec20ff14'
     OR v_cfg IS DISTINCT FROM 'search_path=public'
     OR v_sec IS DISTINCT FROM true
     OR v_res IS DISTINCT FROM 'TABLE(connection_type text, edges_deleted bigint, edges_inserted bigint)'
     OR v_pub
     OR has_function_privilege('anon', 'public.rebuild_ec_donation_edges_for_donors(uuid[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rebuild_ec_donation_edges_for_donors(uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.rebuild_ec_donation_edges_for_donors(uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION '[fix1525] read-back failed: md5 %, proconfig %, secdef %, result %, PUBLIC execute %', v_md5, v_cfg, v_sec, v_res, v_pub;
  END IF;
  RAISE NOTICE '[fix1525] read-back ok: rebuild_ec_donation_edges_for_donors md5(prosrc) 0b1f9fe9aea5e0eb35267d2e40191b44 -> %', v_md5;
END $$;
