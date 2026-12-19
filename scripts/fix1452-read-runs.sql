-- =============================================================================
-- FIX-1452 (cc-353 B7) — READ the bill-details runs since the re-read merged,
-- and the dispatcher's record of them. Read-only; one statement, one
-- jsonb_pretty row.
--
-- From: cc-348's b6 (every `congress_bill_details` row: status, rows, stop,
-- stamped, not_found, failed, selected, remaining, db ms a measure, max,
-- requests, cosponsors / actions / sponsors, only, next_due_at, failures).
-- Added for cc-353: rows from 2026-12-01T04:00Z; rereads_selected,
-- rereads_done, rereads_remaining, rereads_cosponsors_inserted,
-- rereads_sponsors_set, rereads_db_ms_total; the run id; and, as cc-348's
-- b36d did in its own statement, every dispatch_log row naming bill-details
-- (its job, or its reason, as the ticks' "live (bill-details)") since the
-- same instant counted by job, decision and reason shape, each reap listed,
-- and each reap that is not `succeeded: GHA` whole.
--
-- Edited for cc-437: the floor literal (data_sync_log's started_at and
-- dispatch_log's ticked_at) moved 2026-12-01T04:00Z -> 2026-12-17T00:00Z, so
-- the row lists the runs since FIX-1464's apply of the 13 held members (00:57Z
-- 2026-12-17) and stays readable. Nothing else changed.
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1452-read-runs.sql
-- =============================================================================
WITH d AS (
  SELECT * FROM public.dispatch_log
   WHERE ticked_at >= '2026-12-17T00:00Z' AND (job = 'bill-details' OR reason ILIKE '%bill-details%')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'runs', (SELECT jsonb_agg(jsonb_build_object(
              'id', left(id::text, 8), 'status', status,
              'started', to_char(started_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS'), 'done', to_char(completed_at AT TIME ZONE 'UTC', 'HH24:MI:SS'),
              'ins', rows_inserted, 'upd', rows_updated, 'fail', rows_failed,
              'stop', metadata ->> 'stop', 'stamped', metadata ->> 'measures_stamped', 'nf', metadata ->> 'measures_not_found',
              'mfail', metadata ->> 'measures_failed', 'sel', metadata ->> 'selected', 'remaining', metadata ->> 'remaining',
              'db_ms_a_measure', round((metadata ->> 'db_ms_total')::numeric / nullif((metadata ->> 'measures_stamped')::int, 0)),
              'db_ms_max', metadata ->> 'db_ms_max', 'req', metadata ->> 'requests',
              'cos_ins', metadata ->> 'cosponsors_inserted', 'cos_unres', metadata ->> 'cosponsors_unresolved',
              'act_ins', metadata ->> 'actions_inserted', 'sp_set', metadata ->> 'sponsors_set',
              'rr_sel', metadata ->> 'rereads_selected', 'rr_done', metadata ->> 'rereads_done', 'rr_rem', metadata ->> 'rereads_remaining',
              'rr_cos_ins', metadata ->> 'rereads_cosponsors_inserted', 'rr_sp_set', metadata ->> 'rereads_sponsors_set',
              'rr_db_ms_total', metadata ->> 'rereads_db_ms_total',
              'only', metadata ->> 'only', 'next_due', metadata ->> 'next_due_at', 'gha', metadata ->> 'github_run_id',
              'failures', metadata -> 'failures', 'err', error_message) ORDER BY started_at)
             FROM public.data_sync_log
            WHERE pipeline = 'congress_bill_details' AND started_at >= '2026-12-17T00:00Z'),
  'dispatch_grouped', (SELECT jsonb_agg(jsonb_build_object('job', job, 'decision', decision, 'reason_shape', rs, 'n', n, 'first', f, 'last', l) ORDER BY job, decision, n DESC)
                         FROM (SELECT coalesce(job, '<null>') AS job, decision, left(regexp_replace(reason, '[0-9]+', '#', 'g'), 110) AS rs, count(*) AS n,
                                      to_char(min(ticked_at) AT TIME ZONE 'UTC', 'MM-DD HH24:MI') AS f, to_char(max(ticked_at) AT TIME ZONE 'UTC', 'MM-DD HH24:MI') AS l
                                 FROM d GROUP BY 1, 2, 3) g),
  'reaps', (SELECT jsonb_agg(jsonb_build_object('at', to_char(ticked_at AT TIME ZONE 'UTC', 'MM-DD HH24:MI:SS'), 'reason', left(reason, 120), 'unit_ms', unit_ms) ORDER BY id)
              FROM d WHERE job = 'bill-details' AND decision = 'reaped'),
  'reaps_not_gha_success', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM (SELECT * FROM d WHERE job = 'bill-details' AND decision = 'reaped' AND reason NOT ILIKE '%succeeded: GHA%') x),
  'missed', (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM (SELECT * FROM d WHERE job = 'bill-details' AND decision = 'missed') x)
)) AS b7;
