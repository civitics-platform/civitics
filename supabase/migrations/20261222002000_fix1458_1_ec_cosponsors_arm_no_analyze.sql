-- =============================================================================
-- supabase/migrations/20261222002000_fix1458_1_ec_cosponsors_arm_no_analyze.sql
-- — FIX-1458 (cc-449): the cosponsor arm's trailing ANALYZE
-- public.entity_connections is removed, on Craig's ruling of 12-20 (REMOVE)
-- over cc-446's measurement.
-- A MIGRATION. Built and held by cc-449 in supabase/held/; cc-451 moved it here
-- with one git mv, above FIX-1525's file
-- (20261222001000_fix1525_1_ec_donation_edges_for_donors_tie_break.sql), for one
-- class-P push of both. The SQL below this header is the held file's, byte for
-- byte.
--
-- THE FINDING (cc-446, docs/audits/2026-12-19-fix1458-cosponsor-analyze.md).
-- rebuild_entity_connections_cosponsors() (FIX-1456 D3, 20261126007000) ends
--   IF v_deleted + v_updated + v_inserted > 0 THEN
--     ANALYZE public.entity_connections;
--   END IF;
-- On the clone, over 75 statements in 121 forms, a write with no ANALYZE
-- changed 0 plans at 1, 2,600 and 25,000 rows. One ANALYZE after it changed 3,
-- 2 and 1, and two ANALYZEs with no write between changed 3 and 2: the
-- re-sample, not the write. Only the 96,101-row fill moved a plan (four
-- readers; the order of a BitmapAnd's children or a hash join's build side; no
-- scan or index). Each ANALYZE samples 30,000 of 329,008 pages (0.32-1.37 s on
-- the clone, ~29,700 blocks outside shared_buffers; prod's figure is unread).
--
-- WHAT KEEPS THE STATISTICS WITHOUT IT. autovacuum's analyze (50 + 0.02 x
-- reltuples, about 140,000 changed rows); ec-vacuum-analyze's VACUUM (ANALYZE),
-- daily on its floor and on the crawl's request once a cycle's writes reach
-- ec_crawl.vacuum_request_min_writes (10,000), the arm's rows among them
-- (run_entity_connections_rebuild, 20261208002000, counts each arm's writes by
-- difference of entity_connections' xact counters); the other seven arms'
-- trailing ANALYZE when they are not gated. The one reader of the values,
-- refresh_connection_type_counts() (platform-counts-daily, 03:53Z), publishes
-- most_common_freqs x reltuples: a write's co_sponsorship count now waits for
-- the next ANALYZE of any kind, a day at most.
--
-- WHAT THIS FILE CHANGES. The live body with D3's comment line and its three
-- statement lines (IF ... THEN, the ANALYZE, END IF;) replaced by one comment,
-- and nothing else: the signature, RETURNS TABLE(connection_type text,
-- edges_upserted bigint), LANGUAGE plpgsql, no SET (proconfig NULL, as
-- check:proconfig holds it), the set and its own ANALYZE _ec_cosponsors_set,
-- the merge, the returned row and the NOTICE are 20261126007000's. CREATE OR
-- REPLACE keeps the function's comment and owner; the grants are restated as
-- 20261126007000 wrote them.
--
-- PINS (md5(prosrc)):
--   rebuild_entity_connections_cosponsors  675d2a6836402c235107e0f8a1686ae8 (20261126007000; the clone at cc-449)
--                                       -> 93655201bf3bb0be2825ddd89421c793
-- packages/data/src/__tests__/fix1458-ec-cosponsors-analyze.test.ts pins both.
--
-- CLASS: P. No row written: one pg_proc row, and a caller mid-flight finishes
-- on the old body. Its caller is the crawl's generic arm loop
-- (run_entity_connections_rebuild, 20261208002000).
-- IDEMPOTENT: the guard admits the old body or this file's; over this file's
-- own, CREATE OR REPLACE writes the same body and the read-back prints the
-- same md5.
-- TRANSACTION: none of its own, so it is one transaction under the migration
-- runner and under db-query's --single-transaction:
--   node scripts/db-query.mjs --local --file supabase/migrations/20261222002000_fix1458_1_ec_cosponsors_arm_no_analyze.sql
--
-- ROLLBACK: scripts/fix1458-revert-ec-cosponsors-analyze.sql (20261126007000's
-- body byte for byte, md5 675d2a6836402c235107e0f8a1686ae8; it drops nothing):
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1458-revert-ec-cosponsors-analyze.sql
-- =============================================================================

-- (1) the guard — the live body is FIX-1456's or this file's
DO $$
DECLARE
  v_md5 text;
BEGIN
  SELECT md5(p.prosrc) INTO v_md5
    FROM pg_proc p
   WHERE p.proname = 'rebuild_entity_connections_cosponsors' AND p.pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM '675d2a6836402c235107e0f8a1686ae8' AND v_md5 IS DISTINCT FROM '93655201bf3bb0be2825ddd89421c793' THEN
    RAISE EXCEPTION '[fix1458] rebuild_entity_connections_cosponsors md5 % is neither FIX-1456''s 675d2a6836402c235107e0f8a1686ae8 nor this file''s 93655201bf3bb0be2825ddd89421c793 — rebuild this file on the live body',
      COALESCE(v_md5, '(no function)');
  END IF;
  IF v_md5 = '93655201bf3bb0be2825ddd89421c793' THEN
    RAISE NOTICE '[fix1458] guard: rebuild_entity_connections_cosponsors is already this file''s 93655201bf3bb0be2825ddd89421c793; the CREATE below writes the same body';
  ELSE
    RAISE NOTICE '[fix1458] guard: rebuild_entity_connections_cosponsors 675d2a6836402c235107e0f8a1686ae8 (FIX-1456''s), replaced below';
  END IF;
END $$;

-- (2) the body: 20261126007000's, with D3's block replaced by one comment
CREATE OR REPLACE FUNCTION public.rebuild_entity_connections_cosponsors()
 RETURNS TABLE(connection_type text, edges_upserted bigint)
 LANGUAGE plpgsql
AS $function$
DECLARE v_count BIGINT;
  v_deleted  BIGINT;   -- FIX-1456: the merge's counts
  v_updated  BIGINT;
  v_inserted BIGINT;
BEGIN
  -- FIX-1456 — the set, built once: one row per non-withdrawn cosponsor row,
  -- the columns and the strength as the INSERT produced them.
  -- proposal_cosponsors_unique (proposal_id, official_id) makes its key unique.
  -- connection_type is an OUT column of this function, so the set carries none:
  -- every row is 'co_sponsorship'. Dropped at the end, so a second call in one
  -- transaction can build it again.
  CREATE TEMP TABLE _ec_cosponsors_set (
    from_type       text,
    from_id         uuid,
    to_type         text,
    to_id           uuid,
    strength        numeric(4,3),
    occurred_at     date,
    evidence_count  integer,
    evidence_ids    uuid[]
  ) ON COMMIT DROP;

  INSERT INTO _ec_cosponsors_set (
    from_type, from_id, to_type, to_id,
    strength, occurred_at, evidence_count, evidence_ids
  )
  SELECT
    'official', pc.official_id, 'proposal', pc.proposal_id,
    CASE WHEN pc.is_original_cosponsor THEN 0.700 ELSE 0.600 END::numeric(4,3),
    pc.date_added,
    1, ARRAY[pc.id]
  FROM public.proposal_cosponsors pc
  WHERE pc.date_withdrawn IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  ANALYZE _ec_cosponsors_set;

  -- 1. An edge whose key left the set goes. FIX-1136's scope.
  WITH gone AS (
    DELETE FROM public.entity_connections ec
     WHERE ec.connection_type = 'co_sponsorship'
       AND ec.evidence_source = 'cosponsorship'
       AND NOT EXISTS (
         SELECT 1 FROM _ec_cosponsors_set s
          WHERE s.from_type = ec.from_type AND s.from_id = ec.from_id
            AND s.to_type = ec.to_type AND s.to_id = ec.to_id)
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_deleted FROM gone;

  -- 2. Same key, a value moved: written, derived_at stamped. A row equal on
  --    every value is not written. No key column is in the SET list.
  WITH changed AS (
    UPDATE public.entity_connections ec
       SET strength       = s.strength,
           occurred_at    = s.occurred_at,
           evidence_count = s.evidence_count,
           evidence_ids   = s.evidence_ids,
           derived_at     = NOW()
      FROM _ec_cosponsors_set s
     WHERE ec.connection_type = 'co_sponsorship'
       AND ec.evidence_source = 'cosponsorship'
       AND s.from_type = ec.from_type AND s.from_id = ec.from_id
       AND s.to_type = ec.to_type AND s.to_id = ec.to_id
       AND (ec.strength       IS DISTINCT FROM s.strength
         OR ec.occurred_at    IS DISTINCT FROM s.occurred_at
         OR ec.evidence_count IS DISTINCT FROM s.evidence_count
         OR ec.evidence_ids   IS DISTINCT FROM s.evidence_ids)
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_updated FROM changed;

  -- 3. The set rows with no edge of their key from this source.
  WITH added AS (
    INSERT INTO public.entity_connections (
      from_type, from_id, to_type, to_id, connection_type,
      strength, occurred_at,
      evidence_count, evidence_source, evidence_ids
    )
    SELECT s.from_type, s.from_id, s.to_type, s.to_id, 'co_sponsorship'::public.connection_type,
           s.strength, s.occurred_at,
           s.evidence_count, 'cosponsorship', s.evidence_ids
      FROM _ec_cosponsors_set s
     WHERE NOT EXISTS (
       SELECT 1 FROM public.entity_connections ec
        WHERE ec.from_type = s.from_type AND ec.from_id = s.from_id
          AND ec.to_type = s.to_type AND ec.to_id = s.to_id
          AND ec.connection_type = 'co_sponsorship'
          AND ec.evidence_source = 'cosponsorship')
    RETURNING 1
  )
  SELECT COUNT(*) INTO v_inserted FROM added;

  RAISE NOTICE '[cosponsors] merge: deleted % / updated % / inserted % / untouched %',
    v_deleted, v_updated, v_inserted, v_count - v_updated - v_inserted;

  DROP TABLE _ec_cosponsors_set;

  -- FIX-1456 (D2): the set's size, as the delete-all + insert returned it — the
  -- crawl sensor's throughput denominator. The rows written are in the NOTICE.
  connection_type := 'co_sponsorship'; edges_upserted := v_count; RETURN NEXT;

  -- FIX-1458: no trailing ANALYZE. autovacuum's analyze and ec-vacuum-analyze
  -- (daily on its floor, and on the crawl's request) keep the statistics:
  -- docs/audits/2026-12-19-fix1458-cosponsor-analyze.md (cc-446).
  RETURN;
END;
$function$;

-- (3) the grants, restated as 20261126007000 wrote them
REVOKE ALL ON FUNCTION public.rebuild_entity_connections_cosponsors() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rebuild_entity_connections_cosponsors() TO service_role;

-- (4) the read-back — RAISE unless the body, its attributes and its grants are
-- this file's; a NOTICE of the old and the new md5(prosrc)
DO $$
DECLARE
  v_md5 text;
  v_cfg text[];
  v_sec boolean;
  v_res text;
  v_pub boolean;
BEGIN
  SELECT md5(p.prosrc), p.proconfig, p.prosecdef, pg_get_function_result(p.oid),
         EXISTS (SELECT 1 FROM aclexplode(p.proacl) x WHERE x.grantee = 0)
    INTO v_md5, v_cfg, v_sec, v_res, v_pub
    FROM pg_proc p
   WHERE p.oid = 'public.rebuild_entity_connections_cosponsors()'::regprocedure;
  IF v_md5 IS DISTINCT FROM '93655201bf3bb0be2825ddd89421c793'
     OR v_cfg IS NOT NULL
     OR v_sec IS DISTINCT FROM false
     OR v_res IS DISTINCT FROM 'TABLE(connection_type text, edges_upserted bigint)'
     OR v_pub
     OR has_function_privilege('anon', 'public.rebuild_entity_connections_cosponsors()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rebuild_entity_connections_cosponsors()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.rebuild_entity_connections_cosponsors()', 'EXECUTE') THEN
    RAISE EXCEPTION '[fix1458] read-back failed: md5 %, proconfig %, secdef %, result %, PUBLIC execute %', v_md5, v_cfg, v_sec, v_res, v_pub;
  END IF;
  RAISE NOTICE '[fix1458] read-back ok: rebuild_entity_connections_cosponsors md5(prosrc) 675d2a6836402c235107e0f8a1686ae8 -> %', v_md5;
END $$;
