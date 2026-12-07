-- =============================================================================
-- FIX-1453 (cc-374 B8) — READ what the bill-details unit has not stamped, and
-- since when. Read-only; one statement, one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: fix1452-read-fill.sql counts the unstamped measures but
-- does not date them. A read between a nightly and the unit's next run always
-- finds that night's new measures unstamped (cc-363: 30 at 04:52Z 12-05), so
-- the condition is read in a form that holds at any hour: no unstamped
-- measure was created before the start of the newest run that closed with
-- nothing remaining.
--
-- Reads:
--   unstamped   every congress_gov measure ref (fix1452-read-fill.sql's
--               `refs` / `m` shape) with no detail.fetched_at: its key, the
--               ref's and the proposal's created_at, whether it is voted, and
--               whether it was created before the newest emptied run began.
--   runs        the last three congress_bill_details rows: start, end,
--               status, selected, remaining, measures stamped, rereads
--               selected / done, next_due_at.
--   emptied     the start of the newest congress_bill_details row that
--               closed complete with remaining 0.
--   nightly     the newest nightly_cron rows' starts (one per phase of the
--               newest GHA run) and the newest congress_bills / congress_votes
--               sync rows' starts.
--
-- Plan: external_source_refs by its (source, entity_type) index; proposals by
-- key; votes by votes_bill_proposal (EXISTS); data_sync_log by
-- idx_data_sync_log_pipeline.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1453-read-unstamped.sql
-- =============================================================================
WITH emptied AS (
  SELECT max(l.started_at) AS at
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_bill_details'
     AND l.status = 'complete'
     AND (l.metadata ->> 'remaining') ~ '^[0-9]+$'
     AND (l.metadata ->> 'remaining')::int = 0
), refs AS (
  SELECT x.id, x.entity_id, x.external_id, x.created_at, x.metadata -> 'detail' AS d
    FROM public.external_source_refs x
   WHERE x.source = 'congress_gov' AND x.entity_type = 'proposal'
     AND x.external_id ~ '^[0-9]+-[A-Z]+-[0-9]+$'
     AND split_part(x.external_id, '-', 2) = ANY (ARRAY['HR','S','HRES','SRES','HJRES','SJRES','HCONRES','SCONRES'])
), u AS (
  SELECT r.external_id, r.entity_id, r.created_at AS ref_created_at,
         (SELECT p.created_at FROM public.proposals p WHERE p.id = r.entity_id) AS proposal_created_at,
         EXISTS (SELECT 1 FROM public.votes v WHERE v.bill_proposal_id = r.entity_id) AS voted
    FROM refs r
   WHERE (r.d ->> 'fetched_at') IS NULL
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'measures', (SELECT count(*) FROM refs),
  'unstamped_n', (SELECT count(*) FROM u),
  'unstamped_voted_n', (SELECT count(*) FROM u WHERE voted),
  'newest_emptied_run_start', (SELECT at FROM emptied),
  'unstamped_before_emptied_run', (SELECT count(*) FROM u WHERE u.ref_created_at < (SELECT at FROM emptied)),
  'unstamped', (SELECT jsonb_agg(jsonb_build_object('key', u.external_id, 'ref_created_at', u.ref_created_at, 'proposal_created_at', u.proposal_created_at,
                                                    'voted', u.voted, 'before_emptied_run', u.ref_created_at < (SELECT at FROM emptied))
                                 ORDER BY u.ref_created_at, u.external_id) FROM u),
  'unstamped_by_ref_created_hour', (SELECT jsonb_object_agg(h, n) FROM (
                                      SELECT to_char(date_trunc('hour', ref_created_at) AT TIME ZONE 'UTC', 'MM-DD HH24:00') AS h, count(*) AS n FROM u GROUP BY 1) x),
  'last_three_runs', (SELECT jsonb_agg(jsonb_build_object(
                         'id', left(l.id::text, 8), 'status', l.status,
                         'started', l.started_at, 'completed', l.completed_at,
                         'selected', l.metadata ->> 'selected', 'remaining', l.metadata ->> 'remaining',
                         'stamped', l.metadata ->> 'measures_stamped', 'rr_sel', l.metadata ->> 'rereads_selected', 'rr_done', l.metadata ->> 'rereads_done',
                         'stop', l.metadata ->> 'stop', 'next_due_at', l.metadata ->> 'next_due_at', 'gha', l.metadata ->> 'github_run_id') ORDER BY l.started_at DESC)
                        FROM (SELECT * FROM public.data_sync_log WHERE pipeline = 'congress_bill_details' ORDER BY started_at DESC LIMIT 3) l),
  'nightly_phases_newest', (SELECT jsonb_agg(jsonb_build_object('phase', n.metadata ->> 'phase', 'status', n.status, 'started', n.started_at, 'completed', n.completed_at,
                                                               'gha', n.metadata ->> 'github_run_id') ORDER BY n.started_at)
                              FROM public.data_sync_log n
                             WHERE n.pipeline = 'nightly_cron'
                               AND n.metadata ->> 'github_run_id' = (SELECT m.metadata ->> 'github_run_id' FROM public.data_sync_log m
                                                                      WHERE m.pipeline = 'nightly_cron' AND m.started_at > now() - interval '3 days'
                                                                      ORDER BY m.started_at DESC LIMIT 1)
                               AND n.started_at > now() - interval '3 days'),
  'congress_bills_newest', (SELECT jsonb_build_object('started', started_at, 'completed', completed_at, 'status', status, 'ins', rows_inserted, 'upd', rows_updated)
                              FROM public.data_sync_log WHERE pipeline = 'congress_bills' ORDER BY started_at DESC LIMIT 1),
  'congress_votes_newest', (SELECT jsonb_build_object('started', started_at, 'completed', completed_at, 'status', status, 'ins', rows_inserted, 'upd', rows_updated)
                              FROM public.data_sync_log WHERE pipeline = 'congress_votes' ORDER BY started_at DESC LIMIT 1)
)) AS b8;
