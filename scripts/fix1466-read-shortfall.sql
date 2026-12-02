-- =============================================================================
-- FIX-1466 (cc-353 B3) — READ the House vote shortfall by Congress after
-- Write 2. Read-only; one statement, one jsonb_pretty row. --timeout 60s.
--
-- From: the audit's Read 5 (docs/audits/2026-11-28-members-with-no-officials-row.md):
-- per chamber and Congress, the rolls, the official casts (yea + nay + present
-- + not_voting), the stored rows, the shortfall and the median stored a roll,
-- over vote_rolls rows that carry all four counts. The audit quotes no SQL,
-- only its plan: stored rows per roll from `Index Only Scan using
-- votes_roll_call on votes v` under a GroupAggregate, merge-joined to
-- vote_rolls_pkey. This statement is built to that plan; EXPLAIN it before it
-- runs, and run it only if that is the plan.
-- Added for cc-353: the 119th House rolls storing under 90 % of their casts
-- (ids); Steny Hoyer's (H000874) stored votes by Congress, with his officials
-- id (a probe of votes_official; vote_rolls joined for the Congress).
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 60s --file <abs path>/scripts/fix1466-read-shortfall.sql
-- =============================================================================
WITH stored AS (
  SELECT v.roll_call_id, count(*) AS n
    FROM public.votes v
   GROUP BY v.roll_call_id
), r AS (
  SELECT vr.roll_call_id, vr.chamber, vr.congress,
         (vr.yea + vr.nay + vr.present + vr.not_voting) AS casts,
         s.n AS stored
    FROM public.vote_rolls vr
    JOIN stored s ON s.roll_call_id = vr.roll_call_id
   WHERE vr.yea IS NOT NULL AND vr.nay IS NOT NULL AND vr.present IS NOT NULL AND vr.not_voting IS NOT NULL
), hoyer AS (
  SELECT o.id FROM public.officials o WHERE o.source_ids ->> 'congress_gov' = 'H000874'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'by_chamber_congress', (SELECT jsonb_agg(jsonb_build_object('chamber', chamber, 'congress', congress, 'rolls', rolls, 'casts', casts, 'stored', stored,
                                                              'shortfall', casts - stored, 'median_stored', med) ORDER BY chamber, congress)
                            FROM (SELECT chamber, congress, count(*) AS rolls, sum(casts) AS casts, sum(stored) AS stored,
                                         percentile_cont(0.5) WITHIN GROUP (ORDER BY stored) AS med
                                    FROM r GROUP BY chamber, congress) g),
  'house_119_under_90pct', (SELECT jsonb_agg(jsonb_build_object('id', roll_call_id, 'stored', stored, 'casts', casts) ORDER BY roll_call_id)
                              FROM r WHERE chamber = 'House' AND congress = 119 AND stored < 0.9 * casts),
  'house_over_source', (SELECT count(*) FROM r WHERE chamber = 'House' AND stored > casts),
  'hoyer_ids', (SELECT jsonb_agg(id) FROM hoyer),
  'hoyer_by_congress', (SELECT jsonb_object_agg(coalesce(c::text, '<no vote_rolls row>'), n)
                          FROM (SELECT vr.congress AS c, count(*) AS n
                                  FROM public.votes v
                                  LEFT JOIN public.vote_rolls vr ON vr.roll_call_id = v.roll_call_id
                                 WHERE v.official_id = ANY (ARRAY(SELECT id FROM hoyer))
                                 GROUP BY 1) h),
  'hoyer_by_year', (SELECT jsonb_object_agg(y, n)
                      FROM (SELECT extract(year FROM v.voted_at)::int::text AS y, count(*) AS n
                              FROM public.votes v WHERE v.official_id = ANY (ARRAY(SELECT id FROM hoyer)) GROUP BY 1) h)
)) AS b3;
