-- =============================================================================
-- 20261215002000_fix1513_officials_read_indexes.sql — FIX-1513 (cc-418). Two
-- partial indexes on public.officials, for the reads that find a district's
-- officials and a state's sitting members of Congress.
--
-- WHAT IT IS. Two plain CREATE INDEX IF NOT EXISTS, then a read-back.
--   officials_district_link_idx  ((metadata->>'district_jurisdiction_id'))
--     WHERE is_active AND that key IS NOT NULL. Serves every read of "the
--     active officials linked to district X": readUserRepresentatives'
--     legislative read (apps/civitics/src/lib/user-districts.ts), each
--     /districts/[id] view's holders read (app/districts/[id]/page.tsx) and
--     GET /api/districts/holders' district_officials read.
--   officials_sitting_role_idx  (role_title)
--     WHERE is_active AND source_ids->>'congress_gov' IS NOT NULL. Serves
--     sittingMembers() with a role (apps/civitics/src/lib/official-state.ts:
--     readSittingMembersOfState, called by readUserRepresentatives, GET
--     /api/profile/districts and GET /api/districts/holders). role_title
--     alone: the embed's LATERAL ... LIMIT keeps the planner driving from
--     officials, so a jurisdiction_id column takes no part in the plan
--     (cc-416, contradiction 3).
-- Before this file each of those reads scanned the whole table (37,197 rows
-- on the clone; cc-416's plans).
--
-- CLASS: P. No row is written; no ANALYZE, no VACUUM; no CONCURRENTLY (the
-- heap is ~21 MB on prod, cc-405's catalog read; the clone built the two in
-- 63 ms and 19 ms on 19 MB, cc-416 Tier C).
-- LOCK: each plain build takes SHARE on public.officials, held until the
-- file's transaction commits (supabase db push runs a file as one
-- transaction). Readers go on; a writer of officials waits for that long.
-- Taken under lock_timeout 5s: if a writer holds the table, the file fails
-- clean with 55P03 and leaves no index behind.
-- IDEMPOTENT: IF NOT EXISTS; a second run prints two "already exists"
-- NOTICEs and the read-back.
-- A CAVEAT THAT IS NOT A DEFECT: PostgREST sends the JSON key and is_active
-- as bind parameters (metadata->>$2, is_active = $1). A custom plan folds
-- them in and matches these indexes; a generic plan cannot. The plan cache
-- stays custom while the index makes the custom plan far cheaper than the
-- generic seq scan. packages/data/src/__tests__/fix1513-officials-read-
-- indexes.test.ts pins both halves.
-- ROLLBACK: scripts/fix1513-revert-officials-read-indexes.sql (two DROP
-- INDEX IF EXISTS under the same lock_timeout, and a read-back that neither
-- exists).
-- =============================================================================

SET lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS officials_district_link_idx
  ON public.officials ((metadata->>'district_jurisdiction_id'))
  WHERE is_active AND (metadata->>'district_jurisdiction_id') IS NOT NULL;

CREATE INDEX IF NOT EXISTS officials_sitting_role_idx
  ON public.officials (role_title)
  WHERE is_active AND (source_ids->>'congress_gov') IS NOT NULL;

RESET lock_timeout;

-- ── read-back ───────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_name text;
  v_bytes bigint;
  v_ok boolean;
BEGIN
  FOREACH v_name IN ARRAY ARRAY['officials_district_link_idx', 'officials_sitting_role_idx'] LOOP
    SELECT i.indisvalid AND i.indisready, pg_relation_size(i.indexrelid)
      INTO v_ok, v_bytes
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = v_name
       AND c.relnamespace = 'public'::regnamespace
       AND i.indrelid = 'public.officials'::regclass;
    IF v_ok IS NOT TRUE THEN
      RAISE EXCEPTION '[fix1513] read-back failed: % on public.officials is %',
        v_name, CASE WHEN v_ok IS NULL THEN 'absent' ELSE 'not valid and ready' END;
    END IF;
    RAISE NOTICE '[fix1513] % % bytes', v_name, v_bytes;
  END LOOP;
END $$;
