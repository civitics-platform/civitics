-- =============================================================================
-- ai-summaries-read-official-profiles (cc-405 B6) — READ how many official
-- profile summaries are stored, by prompt version. Read-only; one statement,
-- one jsonb_pretty row with read_at. --timeout 30s.
--
-- Why a new file: no committed read counts ai_summary_cache's official /
-- profile rows by prompt_version. The current version is
-- packages/db/src/ai-prompt-versions.ts's "official:profile" (2026-09-20 at
-- writing); GET /api/officials/[id]/summary treats a row of any other version
-- as a miss and regenerates it, so the count on the current version is what a
-- version bump would re-buy (about 0.13 cents a row, cc-396). The clone holds
-- 0 such rows.
--
-- Reads:
--   rows                     official / profile rows in all.
--   by_prompt_version        their count by prompt_version (NULL as '<null>').
--   current_*                on the current version: the oldest and newest
--                            created_at; how many belong to a sitting member
--                            (is_active, role_title exactly Senator or
--                            Representative, source_ids ? 'congress_gov');
--                            how many to an official row of any other kind;
--                            how many name no officials row; the mean
--                            tokens_used.
--   sitting_members          the sitting members in all, for the share.
--
-- The version is a literal here: change it with ai-prompt-versions.ts.
-- ai_summary_cache_version_idx (entity_type, summary_type, prompt_version)
-- serves the filter; officials is joined by primary key.
-- =============================================================================
WITH c AS (
  SELECT a.prompt_version, a.created_at, a.entity_id, a.tokens_used
    FROM public.ai_summary_cache a
   WHERE a.entity_type = 'official'
     AND a.summary_type = 'profile'
), cur AS (
  SELECT c.created_at, c.tokens_used,
         o.id IS NOT NULL AS has_official,
         coalesce(o.is_active AND o.role_title IN ('Senator', 'Representative')
                  AND o.source_ids ? 'congress_gov', false) AS sitting
    FROM c
    LEFT JOIN public.officials o ON o.id = c.entity_id
   WHERE c.prompt_version = '2026-09-20'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'current_version', '2026-09-20',
  'rows', (SELECT count(*) FROM c),
  'by_prompt_version', (SELECT coalesce(jsonb_object_agg(v, n), '{}'::jsonb)
                          FROM (SELECT coalesce(prompt_version, '<null>') AS v, count(*) AS n FROM c GROUP BY 1) x),
  'current_rows',              (SELECT count(*) FROM cur),
  'current_oldest_created_at', (SELECT min(created_at) FROM cur),
  'current_newest_created_at', (SELECT max(created_at) FROM cur),
  'current_sitting',           (SELECT count(*) FROM cur WHERE sitting),
  'current_other_official',    (SELECT count(*) FROM cur WHERE has_official AND NOT sitting),
  'current_no_official_row',   (SELECT count(*) FROM cur WHERE NOT has_official),
  'current_mean_tokens_used',  (SELECT round(avg(tokens_used), 1) FROM cur),
  'sitting_members', (SELECT count(*) FROM public.officials o
                       WHERE o.is_active
                         AND o.role_title IN ('Senator', 'Representative')
                         AND o.source_ids ? 'congress_gov')
)) AS official_profile_summaries;
