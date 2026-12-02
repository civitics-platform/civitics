-- =============================================================================
-- FIX-1448 / FIX-1467 (cc-353 B5) — READ the nightly's rolls: whether a new
-- roll came, whether the nightly wrote its vote_rolls row, and what
-- short_rolls read. Read-only; one statement, one jsonb_pretty row.
--
-- From: cc-348's b1 (every `congress_votes` row with short_rolls and
-- vote_rolls_written / _failed / _unbuilt) and b2's `per_chamber` (detailed,
-- listed, left). Added for cc-353: b1 from 2026-11-30T20:00Z with
-- skipped_rolls, insert_failures and the run id; the newest stored roll of
-- each chamber (votes_chamber_voted_at, one probe a chamber) with its
-- vote_rolls row; every roll with a vote date after 2026-11-20, from votes
-- (votes_chamber_voted_at) and from vote_rolls, its stored member rows beside
-- the row's own totals, detail_source and created_at; the Senate's details by
-- day since 2026-11-30T20:00Z (the trickle's rate).
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1448-read-nightly-rolls.sql
-- =============================================================================
WITH nv AS (
  SELECT v.chamber, v.roll_call_id, count(*) AS stored, min(v.created_at) AS first_created, max(v.voted_at) AS voted_at
    FROM public.votes v
   WHERE v.chamber IN ('House', 'Senate') AND v.voted_at >= '2026-11-21T00:00Z'
   GROUP BY 1, 2
), newest AS (
  SELECT c.chamber, n.roll_call_id, n.voted_at, n.created_at
    FROM (VALUES ('House'), ('Senate')) c(chamber)
   CROSS JOIN LATERAL (SELECT v.roll_call_id, v.voted_at, v.created_at FROM public.votes v
                        WHERE v.chamber = c.chamber AND v.voted_at IS NOT NULL ORDER BY v.voted_at DESC, v.created_at DESC LIMIT 1) n
), after AS (
  SELECT roll_call_id FROM nv
  UNION
  SELECT roll_call_id FROM public.vote_rolls WHERE vote_date > '2026-11-20'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'congress_votes_runs', (SELECT jsonb_agg(jsonb_build_object('id', left(id::text, 8), 'started_at', started_at, 'completed_at', completed_at, 'status', status,
                                                              'inserted', rows_inserted, 'updated', rows_updated, 'failed', rows_failed,
                                                              'short_rolls', metadata -> 'short_rolls', 'vote_rolls_written', metadata ->> 'vote_rolls_written',
                                                              'vote_rolls_failed', metadata ->> 'vote_rolls_failed', 'vote_rolls_unbuilt', metadata ->> 'vote_rolls_unbuilt',
                                                              'skipped_rolls', metadata -> 'skipped_rolls', 'insert_failures', metadata -> 'insert_failures',
                                                              'gha', metadata ->> 'github_run_id', 'error', error_message) ORDER BY started_at)
                            FROM public.data_sync_log WHERE pipeline = 'congress_votes' AND started_at >= '2026-11-30T20:00Z'),
  'newest_stored', (SELECT jsonb_agg(jsonb_build_object('chamber', n.chamber, 'id', n.roll_call_id, 'voted_at', n.voted_at, 'stored_at', n.created_at,
                                                        'vote_rolls', (SELECT to_jsonb(vr) - 'by_party' - 'metadata' FROM public.vote_rolls vr WHERE vr.roll_call_id = n.roll_call_id)))
                      FROM newest n),
  'rolls_after_1120', (SELECT jsonb_agg(jsonb_build_object('id', a.roll_call_id,
                                                           'stored', (SELECT count(*) FROM public.votes v WHERE v.roll_call_id = a.roll_call_id),
                                                           'yea', vr.yea, 'nay', vr.nay, 'present', vr.present, 'not_voting', vr.not_voting,
                                                           'source_total', vr.yea + vr.nay + vr.present + vr.not_voting,
                                                           'vote_date', vr.vote_date, 'result', vr.result, 'detail_source', vr.detail_source,
                                                           'row_created_at', vr.created_at, 'votes_first_created', nv.first_created) ORDER BY a.roll_call_id)
                         FROM after a
                         LEFT JOIN public.vote_rolls vr ON vr.roll_call_id = a.roll_call_id
                         LEFT JOIN nv ON nv.roll_call_id = a.roll_call_id),
  'per_chamber', (SELECT jsonb_agg(jsonb_build_object('chamber', chamber, 'rolls', rolls, 'detailed', detailed, 'listed', listed, 'errors', errors,
                                                      'neither', neither, 'list_only', list_only))
                    FROM (SELECT chamber, count(*) AS rolls,
                                 count(*) FILTER (WHERE detail_fetched_at IS NOT NULL) AS detailed,
                                 count(*) FILTER (WHERE list_fetched_at IS NOT NULL) AS listed,
                                 count(*) FILTER (WHERE detail_error IS NOT NULL) AS errors,
                                 count(*) FILTER (WHERE detail_fetched_at IS NULL AND list_fetched_at IS NULL) AS neither,
                                 count(*) FILTER (WHERE detail_fetched_at IS NULL AND list_fetched_at IS NOT NULL) AS list_only
                            FROM public.vote_rolls GROUP BY chamber) c),
  'senate_detailed_by_day_since_1130', (SELECT jsonb_object_agg(d, n) FROM (SELECT (detail_fetched_at AT TIME ZONE 'UTC')::date::text AS d, count(*) AS n
                                                                              FROM public.vote_rolls WHERE chamber = 'Senate' AND detail_fetched_at >= '2026-11-30T20:00Z' GROUP BY 1) s)
)) AS b5;
