-- =============================================================================
-- initiatives-read-response-windows (cc-405 B5, FIX-1507) — READ what an
-- initiative's response window would open, and has opened. Read-only; one
-- statement, one jsonb_pretty row with read_at. --timeout 30s.
--
-- Why a new file: no committed read counts the inputs of
-- apps/civitics/app/api/initiatives/_lib/milestones.ts. When an initiative's
-- district-verified signatures reach 1,000, checkAndFireMilestones inserts a
-- civic_initiative_milestone_events row (milestone 'response_window') and
-- openResponseWindows upserts one civic_initiative_responses row
-- (response_type 'no_response', a 30-day window) for each official that
-- matches:
--     officials.is_active
--     AND officials.metadata->>'level' = initiative_details.scope
--         (federal | state | local; any other scope opens nothing)
--     AND, when scope is not federal and target_district's first two
--         characters, upper-cased, are two letters:
--         officials.metadata->>'state' = those two letters
--     LIMIT 50
-- The sign route (api/initiatives/[id]/sign/route.ts) counts
-- civic_initiative_signatures by initiative_id: total, and verification_tier
-- 'district' as the constituent count. On the clone (cc-405) 0 of 33,238
-- active officials carry `level`, so the filter matches no one.
--
-- Reads:
--   officials        active rows: the count; how many carry metadata->>'level';
--                    its values with their counts.
--   initiatives      initiative_details: the count; by scope, with how many
--                    carry a non-empty target_district; by stage.
--   milestones       civic_initiative_milestone_events by milestone.
--   signatures       civic_initiative_signatures: rows; by verification_tier;
--                    the highest total and constituent counts on any one
--                    initiative.
--   responses        civic_initiative_responses by response_type; the oldest
--                    and newest window_opened_at.
--   fired            each initiative with a 'response_window' event: when, the
--                    counts it fired on, and its response rows.
--   per_initiative   each initiative_details row: scope, stage,
--                    target_district, its title, its total and constituent
--                    signatures, how many officials the filter above matches
--                    today (before the 50 cap, and capped), and its response
--                    rows.
--
-- Table and column names are milestones.ts's and the sign route's, checked
-- against the clone's catalog (information_schema.columns) on 2026-12-13.
-- Every table but officials and proposals is a handful of rows; officials is
-- read once (is_active), proposals by primary key for the initiatives alone.
-- =============================================================================
WITH act AS (
  SELECT o.metadata->>'level' AS level,
         o.metadata->>'state' AS state
    FROM public.officials o
   WHERE o.is_active
), sig AS (
  SELECT s.initiative_id,
         count(*)                                                AS total,
         count(*) FILTER (WHERE s.verification_tier = 'district') AS constituent
    FROM public.civic_initiative_signatures s
   GROUP BY s.initiative_id
), resp AS (
  SELECT r.initiative_id, count(*) AS n
    FROM public.civic_initiative_responses r
   GROUP BY r.initiative_id
), ini AS (
  SELECT d.proposal_id,
         d.scope::text AS scope,
         d.stage::text AS stage,
         d.target_district,
         CASE WHEN d.scope::text <> 'federal'
                AND coalesce(d.target_district, '') <> ''
                AND upper(left(d.target_district, 2)) ~ '^[A-Z]{2}$'
              THEN upper(left(d.target_district, 2)) END AS state_code
    FROM public.initiative_details d
), match AS (
  SELECT i.proposal_id,
         (SELECT count(*) FROM act a
           WHERE a.level = i.scope
             AND (i.state_code IS NULL OR a.state = i.state_code)) AS n
    FROM ini i
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'officials', jsonb_build_object(
      'active',            (SELECT count(*) FROM act),
      'active_with_level', (SELECT count(*) FROM act WHERE level IS NOT NULL),
      'active_by_level',   (SELECT coalesce(jsonb_object_agg(level, n), '{}'::jsonb)
                              FROM (SELECT level, count(*) AS n FROM act WHERE level IS NOT NULL GROUP BY level) x)),
  'initiatives', jsonb_build_object(
      'rows',     (SELECT count(*) FROM ini),
      'by_scope', (SELECT coalesce(jsonb_object_agg(scope, jsonb_build_object('n', n, 'with_target_district', td)), '{}'::jsonb)
                     FROM (SELECT scope, count(*) AS n,
                                  count(*) FILTER (WHERE coalesce(target_district, '') <> '') AS td
                             FROM ini GROUP BY scope) x),
      'by_stage', (SELECT coalesce(jsonb_object_agg(stage, n), '{}'::jsonb)
                     FROM (SELECT stage, count(*) AS n FROM ini GROUP BY stage) x)),
  'milestones_by_milestone', (SELECT coalesce(jsonb_object_agg(milestone, n), '{}'::jsonb)
                                FROM (SELECT e.milestone, count(*) AS n
                                        FROM public.civic_initiative_milestone_events e
                                       GROUP BY e.milestone) x),
  'signatures', jsonb_build_object(
      'rows',            (SELECT count(*) FROM public.civic_initiative_signatures),
      'by_tier',         (SELECT coalesce(jsonb_object_agg(t, n), '{}'::jsonb)
                            FROM (SELECT s.verification_tier::text AS t, count(*) AS n
                                    FROM public.civic_initiative_signatures s GROUP BY 1) x),
      'max_total',       (SELECT coalesce(max(total), 0) FROM sig),
      'max_constituent', (SELECT coalesce(max(constituent), 0) FROM sig)),
  'responses', jsonb_build_object(
      'by_type',                 (SELECT coalesce(jsonb_object_agg(t, n), '{}'::jsonb)
                                    FROM (SELECT r.response_type::text AS t, count(*) AS n
                                            FROM public.civic_initiative_responses r GROUP BY 1) x),
      'window_opened_at_oldest', (SELECT min(r.window_opened_at) FROM public.civic_initiative_responses r),
      'window_opened_at_newest', (SELECT max(r.window_opened_at) FROM public.civic_initiative_responses r)),
  'fired', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                     'initiative_id',     e.initiative_id,
                     'fired_at',          e.fired_at,
                     'constituent_count', e.constituent_count,
                     'total_count',       e.total_count,
                     'response_rows',     coalesce(rp.n, 0)) ORDER BY e.fired_at), '[]'::jsonb)
              FROM public.civic_initiative_milestone_events e
              LEFT JOIN resp rp ON rp.initiative_id = e.initiative_id
             WHERE e.milestone = 'response_window'),
  'per_initiative', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                              'proposal_id',     i.proposal_id,
                              'title',           p.title,
                              'scope',           i.scope,
                              'stage',           i.stage,
                              'target_district', i.target_district,
                              'state_code',      i.state_code,
                              'signatures',      coalesce(s.total, 0),
                              'constituent',     coalesce(s.constituent, 0),
                              'filter_matches',  m.n,
                              'filter_capped',   least(m.n, 50),
                              'response_rows',   coalesce(rp.n, 0)) ORDER BY i.proposal_id), '[]'::jsonb)
                       FROM ini i
                       JOIN match m ON m.proposal_id = i.proposal_id
                       LEFT JOIN public.proposals p ON p.id = i.proposal_id
                       LEFT JOIN sig s ON s.initiative_id = i.proposal_id
                       LEFT JOIN resp rp ON rp.initiative_id = i.proposal_id)
)) AS initiatives_response_windows;
