-- =============================================================================
-- FIX-1517 (cc-423 D7 steps 1 and 3) — snapshot the nightly rule tagger's three
-- scopes on the LOCAL clone into a scratch table, as snapshot N+1.
--
-- Every column but id and created_at, which the old path (clear + insert)
-- renews every run and the new path keeps: the snapshots compare what a reader
-- sees, not when the row was written. The scopes are the tagger's own, word for
-- word (packages/data/src/pipelines/tags/rules.ts: PROPOSAL_RULE_SCOPE,
-- OFFICIAL_RULE_SCOPE, FE_RULE_INDUSTRY_SCOPE, FE_CURATED_INDUSTRY_SCOPE).
--
-- The scratch table public.scratch_fix1517_snap is created here if absent and
-- DROPPED by hand at the end of the proof (the clone is free for any SQL).
-- LOCAL ONLY: a write, so --prod refuses it by construction (read-only).
--
-- Run: node scripts/db-query.mjs --local --file scripts/fix1517-snapshot-scopes.sql
-- Compare the two newest: scripts/fix1517-compare-snapshots.sql
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.scratch_fix1517_snap (
  snap             int  NOT NULL,
  taken_at         timestamptz NOT NULL DEFAULT now(),
  entity_type      text,
  entity_id        uuid,
  tag              text,
  tag_category     text,
  display_label    text,
  display_icon     text,
  visibility       text,
  generated_by     text,
  confidence       numeric(3,2),
  ai_model         text,
  pipeline_version text,
  metadata         jsonb
);

INSERT INTO public.scratch_fix1517_snap
       (snap, entity_type, entity_id, tag, tag_category, display_label, display_icon, visibility,
        generated_by, confidence, ai_model, pipeline_version, metadata)
SELECT (SELECT coalesce(max(snap), 0) + 1 FROM public.scratch_fix1517_snap),
       e.entity_type, e.entity_id, e.tag, e.tag_category, e.display_label, e.display_icon, e.visibility,
       e.generated_by, e.confidence, e.ai_model, e.pipeline_version, e.metadata
  FROM public.entity_tags e
 WHERE (e.entity_type = 'proposal' AND e.generated_by = 'rule')
    OR (e.entity_type = 'official' AND e.generated_by = 'rule')
    OR (e.entity_type = 'financial_entity' AND e.generated_by = 'rule' AND e.tag_category = ANY(ARRAY['industry']))
    OR (e.entity_type = 'financial_entity' AND e.tag_category = 'industry' AND e.generated_by = 'curated');

SELECT s.snap, s.entity_type, s.generated_by, count(*) AS n, min(s.taken_at) AS taken_at
  FROM public.scratch_fix1517_snap s
 WHERE s.snap = (SELECT max(snap) FROM public.scratch_fix1517_snap)
 GROUP BY ROLLUP ((s.snap), (s.entity_type, s.generated_by))
 ORDER BY 2 NULLS LAST, 3;
