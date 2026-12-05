-- =============================================================================
-- FIX-1455 (cc-364 Item 2) — READ the CRS walker's week in its box (cc-318's
-- owed line): 2026-11-27T00:00Z → the read's instant. Read-only; two
-- statements, each one jsonb_pretty row.
--
-- (1) the runs: every congress_crs_summaries data_sync_log row in the window
--     (status, stop, selected / remaining, asked, written, requests, failed,
--     next_due_at); by UTC day: runs, statuses, asked, written, requests; the
--     crs-summaries dispatch_log arms and reaps in the window (reason whole),
--     reap reasons by day.
-- (2) the measures: the walker's own candidate set (congress_gov proposal refs
--     of the eight bill types, joined to proposals with summary_plain NULL —
--     backfill-crs-summaries.ts CANDIDATES_SQL with BILL_TYPES inlined): how
--     many have no asked_at, and of those how many were created before the
--     newest run started (a measure a run could have taken and did not:
--     starved); stamps (metadata.crs.asked_at) by UTC day and result; and per
--     advancing run, the stamps it reported (asked + unparseable) beside the
--     refs whose asked_at still falls inside its span. A stamp re-asked later
--     is overwritten, so a run whose count is short had measures asked again;
--     the selection takes a measure only when its asked_at is over 7 days old,
--     so a shortfall in a run that started under 7 days before the read is a
--     re-ask inside 7 days.
--
-- The refs read is one MATERIALIZED pass over source = 'congress_gov' (the
-- (source, external_id) unique index); EXPLAIN it on prod first (it joins
-- proposals).
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/fix1455-read-crs-walker-week.sql
-- =============================================================================

-- (1) the runs
WITH r AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.error_message, l.metadata
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_crs_summaries'
     AND l.started_at >= '2026-11-27T00:00Z'
), d AS (
  SELECT x.id, x.ticked_at, x.decision, x.reason, x.armed_for, x.armed_jobid, x.unit_ms
    FROM public.dispatch_log x
   WHERE x.ticked_at >= '2026-11-27T00:00Z'
     AND x.job = 'crs-summaries'
     AND x.decision IN ('armed', 'reaped', 'skipped', 'error')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'runs', (SELECT jsonb_agg(jsonb_build_object(
             'id', left(r.id::text, 8), 'started_at', r.started_at, 'completed_at', r.completed_at,
             'status', r.status, 'error', r.error_message,
             'stop', r.metadata->>'stop', 'stop_detail', r.metadata->>'stop_detail',
             'selected', r.metadata->'selected', 'remaining', r.metadata->'remaining',
             'asked', r.metadata->'asked', 'written', r.metadata->'written',
             'already_filled', r.metadata->'already_filled', 'none', r.metadata->'none',
             'not_found', r.metadata->'not_found', 'unparseable', r.metadata->'unparseable',
             'failed', r.metadata->'failed', 'requests', r.metadata->'requests',
             'max_minutes', r.metadata->'max_minutes', 'elapsed_ms', r.metadata->'elapsed_ms',
             'next_due_at', r.metadata->>'next_due_at') ORDER BY r.started_at) FROM r),
  'by_day', (SELECT jsonb_object_agg(day, o ORDER BY day) FROM (
               SELECT to_char(r.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                      jsonb_build_object(
                        'runs', count(*),
                        'complete', count(*) FILTER (WHERE r.status = 'complete'),
                        'partial', count(*) FILTER (WHERE r.status = 'partial'),
                        'skipped', count(*) FILTER (WHERE r.status = 'skipped'),
                        'failed_runs', count(*) FILTER (WHERE r.status = 'failed'),
                        'running', count(*) FILTER (WHERE r.status = 'running'),
                        'asked', sum((r.metadata->>'asked')::int),
                        'written', sum((r.metadata->>'written')::int),
                        'requests', sum((r.metadata->>'requests')::int),
                        'failed', sum((r.metadata->>'failed')::int)) AS o
                 FROM r GROUP BY 1) t),
  'ticks', (SELECT jsonb_agg(jsonb_build_object('ticked_at', d.ticked_at, 'decision', d.decision, 'reason', d.reason,
                                                'armed_for', d.armed_for, 'jobid', d.armed_jobid, 'unit_ms', d.unit_ms)
                             ORDER BY d.ticked_at, d.id) FROM d),
  'reaps_by_day', (SELECT jsonb_object_agg(day || ' ' || reason, n ORDER BY day, reason) FROM (
                     SELECT to_char(d.ticked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, d.reason, count(*) AS n
                       FROM d WHERE d.decision = 'reaped' GROUP BY 1, 2) t)
)) AS runs;

-- (2) the measures
WITH refs AS MATERIALIZED (
  SELECT x.id, x.entity_id, x.created_at,
         CASE WHEN x.metadata->'crs'->>'asked_at' ~ '^\d{4}-\d\d-\d\d[ T]'
              THEN (x.metadata->'crs'->>'asked_at')::timestamptz END AS asked_at,
         x.metadata->'crs'->>'result' AS result
    FROM public.external_source_refs x
   WHERE x.source = 'congress_gov'
     AND x.entity_type = 'proposal'
     AND x.external_id ~ '^[0-9]+-[A-Z]+-[0-9]+$'
     AND split_part(x.external_id, '-', 2) = ANY ('{HR,S,HRES,SRES,HJRES,SJRES,HCONRES,SCONRES}'::text[])
), cand AS MATERIALIZED (
  SELECT refs.* FROM refs JOIN public.proposals p ON p.id = refs.entity_id WHERE p.summary_plain IS NULL
), runs AS (
  SELECT l.started_at, COALESCE(l.completed_at, now()) AS ended_at, l.status,
         COALESCE((l.metadata->>'asked')::int, 0) + COALESCE((l.metadata->>'unparseable')::int, 0) AS stamps
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_crs_summaries'
     AND l.started_at >= '2026-11-27T00:00Z'
     AND l.status IN ('complete', 'partial')
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'refs', (SELECT count(*) FROM refs),
  'candidates', (SELECT jsonb_build_object(
                   'no_summary', count(*),
                   'never_asked', count(*) FILTER (WHERE asked_at IS NULL),
                   'never_asked_created_before_newest_run',
                     count(*) FILTER (WHERE asked_at IS NULL AND created_at < (SELECT max(started_at) FROM runs)),
                   'never_asked_created_min', min(created_at) FILTER (WHERE asked_at IS NULL),
                   'never_asked_created_max', max(created_at) FILTER (WHERE asked_at IS NULL),
                   'asked_inside_7d', count(*) FILTER (WHERE asked_at >= now() - interval '7 days'),
                   'takeable_now', count(*) FILTER (WHERE COALESCE(asked_at, '-infinity'::timestamptz) < now() - interval '7 days'),
                   'oldest_asked_at', min(asked_at))
                   FROM cand),
  'stamps_by_day', (SELECT jsonb_object_agg(day, o ORDER BY day) FROM (
                      SELECT to_char(asked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                             jsonb_build_object('n', count(*),
                                                'summary', count(*) FILTER (WHERE result = 'summary'),
                                                'none', count(*) FILTER (WHERE result = 'none'),
                                                'not_found', count(*) FILTER (WHERE result = 'not_found'),
                                                'unparseable', count(*) FILTER (WHERE result = 'unparseable')) AS o
                        FROM refs WHERE asked_at >= '2026-11-27T00:00Z' GROUP BY 1) t),
  'per_run', (SELECT jsonb_agg(jsonb_build_object(
                'started_at', ru.started_at, 'status', ru.status, 'stamps', ru.stamps,
                'still_stamped', (SELECT count(*) FROM refs WHERE refs.asked_at >= ru.started_at AND refs.asked_at <= ru.ended_at),
                'inside_7d_of_read', ru.started_at > now() - interval '7 days') ORDER BY ru.started_at)
                FROM runs ru)
)) AS measures;
