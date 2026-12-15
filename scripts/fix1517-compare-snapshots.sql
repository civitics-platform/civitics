-- =============================================================================
-- FIX-1517 (cc-423 D7 step 4) — compare the two newest snapshots in
-- public.scratch_fix1517_snap (scripts/fix1517-snapshot-scopes.sql), both ways
-- by EXCEPT ALL, every column but id and created_at.
--
-- Prints: each snapshot's row count; then every row that is in one and not the
-- other, WHOLE, with `clock` true when its tag is one the tagger computes from
-- the clock ('urgent', 'closing_soon', 'new' — rules.ts tagProposals; the
-- tenure tag's metadata.through is the run's UTC day, so two runs on one day
-- agree). Zero rows after the counts is equality.
--
-- Run: node scripts/db-query.mjs --local --file scripts/fix1517-compare-snapshots.sql
-- =============================================================================
WITH n AS (SELECT max(snap) AS hi FROM public.scratch_fix1517_snap)
SELECT s.snap, count(*) AS rows, min(s.taken_at) AS taken_at
  FROM public.scratch_fix1517_snap s, n
 WHERE s.snap IN (n.hi - 1, n.hi)
 GROUP BY s.snap
 ORDER BY s.snap;

WITH n AS (SELECT max(snap) AS hi FROM public.scratch_fix1517_snap),
lo AS (
  SELECT entity_type, entity_id, tag, tag_category, display_label, display_icon, visibility,
         generated_by, confidence, ai_model, pipeline_version, metadata
    FROM public.scratch_fix1517_snap, n WHERE snap = n.hi - 1
),
hi AS (
  SELECT entity_type, entity_id, tag, tag_category, display_label, display_icon, visibility,
         generated_by, confidence, ai_model, pipeline_version, metadata
    FROM public.scratch_fix1517_snap, n WHERE snap = n.hi
),
diff AS (
  SELECT 'only in older' AS side, x.* FROM (SELECT * FROM lo EXCEPT ALL SELECT * FROM hi) x
  UNION ALL
  SELECT 'only in newer' AS side, y.* FROM (SELECT * FROM hi EXCEPT ALL SELECT * FROM lo) y
)
SELECT d.tag IN ('urgent', 'closing_soon', 'new') AS clock, d.*
  FROM diff d
 ORDER BY d.entity_type, d.entity_id, d.tag, d.tag_category, d.side;
