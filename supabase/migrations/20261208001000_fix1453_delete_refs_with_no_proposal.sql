-- supabase/migrations/20261208001000_fix1453_delete_refs_with_no_proposal.sql
--
-- FIX-1453 (cc-378 Item 2) — Craig's ruling F of 2026-12-07: a congress_gov
-- ref whose entity_id has no proposals row is deleted. These are 16 rows of
-- public.external_source_refs, source 'congress_gov', entity_type 'proposal',
-- created 2026-04-22 04:26:12Z–04:35:11Z, each pointing at a proposal that no
-- longer exists. Three of their keys are measures the bill-details walker
-- counts and can never stamp (119-HRES-539, 119-S-27, 119-SJRES-53, cc-374);
-- the other thirteen are not measure-shaped (119-S-<n>-<n>).
--
-- cc-378's read 3 (scripts/fix1453-read-orphan-refs.sql, prod, 03:32:20Z
-- 12-08) named exactly these 16 and no other: no votes or bill_details row
-- names any entity_id, each key and each entity_id is on one row, and no
-- foreign key or trigger points at the table. The clone held the same 16
-- rows, byte for byte. Every row is kept whole in
-- docs/audits/2026-12-08-fix1453-refs-with-no-proposal.tsv, so any one can be
-- put back by one INSERT.
--
-- The DELETE names the source, the entity type, the creation window, the 16
-- keys and the missing proposal, so it can reach no other row. The DO block
-- RAISEs (rolling the file back) unless it deleted 16 rows (prod, the clone)
-- or 0 (a database that never held them), and RAISEs if any congress_gov
-- proposal ref with no proposals row is left.
--
-- CLASS: P. A 16-row DELETE through the (source, external_id) key, and one
-- count over the congress_gov proposal refs (about 10,000) by index. No DDL.
-- ROLLBACK: the audit file above, one INSERT a row.
-- =============================================================================

DO $$
DECLARE
  v_deleted bigint;
  v_left    bigint;
BEGIN
  DELETE FROM public.external_source_refs x
   WHERE x.source = 'congress_gov'
     AND x.entity_type = 'proposal'
     AND x.created_at >= '2026-04-22T04:26:00Z'
     AND x.created_at <  '2026-04-22T04:36:00Z'
     AND x.external_id = ANY (ARRAY[
           '119-HRES-539', '119-S-25-18', '119-S-12-29', '119-S-27',
           '119-S-24-5',   '119-S-12-10', '119-S-25-50', '119-S-12-38',
           '119-S-55-47',  '119-S-12-33', '119-S-13-6',  '119-S-12-27',
           '119-SJRES-53', '119-S-25-1',  '119-S-24-6',  '119-S-129-4'])
     AND NOT EXISTS (SELECT 1 FROM public.proposals p WHERE p.id = x.entity_id);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  IF v_deleted NOT IN (0, 16) THEN
    RAISE EXCEPTION '[fix1453 refs] deleted % rows; expected 16 (prod, the clone) or 0 (a database that never held them)', v_deleted;
  END IF;

  SELECT count(*) INTO v_left
    FROM public.external_source_refs x
   WHERE x.source = 'congress_gov'
     AND x.entity_type = 'proposal'
     AND NOT EXISTS (SELECT 1 FROM public.proposals p WHERE p.id = x.entity_id);
  IF v_left > 0 THEN
    RAISE EXCEPTION '[fix1453 refs] % congress_gov proposal ref(s) with no proposals row remain', v_left;
  END IF;

  RAISE NOTICE '[fix1453 refs] deleted % rows; congress_gov proposal refs with no proposals row: 0', v_deleted;
END $$;
