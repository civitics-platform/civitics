-- =============================================================================
-- FIX-1487 (cc-376 B1) — READ the first nightly that wrote term dates from the
-- congress-legislators feeds, and the rows it left. Read-only; one statement,
-- one jsonb_pretty row. --timeout 30s.
--
-- Why a new file: no committed read prints the `congress_officials` sync row's
-- `metadata.term_dates` block (cc-375's T4), and none reads the bioguide rows'
-- term dates back against the plan cc-375 read on prod at 23:58:43Z 12-07
-- (docs/audits/2026-12-07-fix1487-term-dates-plan.tsv). The dry run
-- (`data:term-dates:prod`) plans the NEXT write; it does not say what the last
-- one did.
--
-- Reads:
--   runs       every `congress_officials` row of data_sync_log started after
--              2026-12-08T00:51Z (cc-375's landing): start, end, status, rows
--              inserted / updated / failed, and metadata.term_dates whole.
--   named      the thirteen rows cc-376's table names, by bioguide
--              (source_ids->>'congress_gov'): role_title, is_active,
--              term_start, term_end, updated_at, and the plan file's after
--              cells beside them with `as_planned`.
--   by_class   bioguide rows by is_active and role_title.
--   active_rep_end_not_20270103   active Representatives whose term_end is
--              not 2027-01-03, named.
--   active_sen_with_end           active Senators holding a term_end, named.
--   inactive_member_null_end      inactive Senator / Representative rows with
--              a null term_end, named.
--   inactive_future_end           inactive bioguide rows whose term_end is
--              after the read's day (UTC), named.
--
-- Plan: data_sync_log by idx_data_sync_log_pipeline from a literal floor;
-- officials read once (no index on source_ids->>'congress_gov'; a sequential
-- scan of about 39k rows, as cc-374's B11), materialized in `b`.
--
-- Run, from the primary checkout (EXPLAIN it first on prod):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1487-read-first-nightly.sql
-- =============================================================================
WITH runs AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.rows_inserted, l.rows_updated, l.rows_failed, l.metadata -> 'term_dates' AS td
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_officials'
     AND l.started_at > '2026-12-08T00:51Z'
), b AS MATERIALIZED (
  SELECT o.id, o.source_ids ->> 'congress_gov' AS bioguide, o.full_name, o.role_title, o.is_active,
         o.term_start, o.term_end, o.updated_at
    FROM public.officials o
   WHERE o.source_ids ? 'congress_gov'
     AND (o.source_ids ->> 'congress_gov') IS NOT NULL
), want (bioguide, planned_start, planned_end) AS (
  VALUES ('G000608', '2026-07-14'::date, NULL::date),
         ('G000359', '2003-01-07', '2026-07-11'),
         ('M001165', '2007-01-04', '2023-12-31'),
         ('F000062', '1992-11-04', '2023-09-28'),
         ('S001157', '2003-01-07', '2026-04-21'),
         ('C001127', '2022-01-18', '2026-04-21'),
         ('G000585', '2017-07-11', NULL),
         ('H001082', '2026-11-30', NULL),
         ('A000383', '2026-03-24', NULL),
         ('S001201', '2024-02-13', '2027-01-03'),
         ('W000831', '2025-09-10', '2027-01-03'),
         ('K000394', '2024-12-09', NULL),
         ('S001150', '2024-12-09', NULL)
), today AS (
  SELECT (now() AT TIME ZONE 'UTC')::date AS d
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'runs', (SELECT jsonb_agg(jsonb_build_object(
              'id', left(r.id::text, 8), 'status', r.status,
              'started', r.started_at, 'completed', r.completed_at,
              'ins', r.rows_inserted, 'upd', r.rows_updated, 'fail', r.rows_failed,
              'term_dates', r.td) ORDER BY r.started_at)
             FROM runs r),
  'named', (SELECT jsonb_agg(jsonb_build_object(
               'bioguide', w.bioguide, 'id', left(b.id::text, 8), 'name', b.full_name, 'role', b.role_title, 'active', b.is_active,
               'term_start', b.term_start, 'term_end', b.term_end, 'updated_at', b.updated_at,
               'planned_start', w.planned_start, 'planned_end', w.planned_end,
               'as_planned', (b.term_start IS NOT DISTINCT FROM w.planned_start AND b.term_end IS NOT DISTINCT FROM w.planned_end))
               ORDER BY w.bioguide, b.id)
              FROM want w LEFT JOIN b ON b.bioguide = w.bioguide),
  'bioguide_rows', (SELECT count(*) FROM b),
  'by_class', (SELECT jsonb_object_agg(k, n) FROM (
                 SELECT CASE WHEN b.is_active THEN 'active' ELSE 'inactive' END || ' ' || coalesce(b.role_title, '<null>') AS k, count(*) AS n
                   FROM b GROUP BY 1) s),
  'active_rep_end_not_20270103', (SELECT jsonb_agg(jsonb_build_object('bioguide', b.bioguide, 'name', b.full_name, 'term_start', b.term_start, 'term_end', b.term_end, 'updated_at', b.updated_at) ORDER BY b.bioguide)
                                    FROM b WHERE b.is_active AND b.role_title = 'Representative' AND b.term_end IS DISTINCT FROM '2027-01-03'::date),
  'active_sen_with_end', (SELECT jsonb_agg(jsonb_build_object('bioguide', b.bioguide, 'name', b.full_name, 'term_start', b.term_start, 'term_end', b.term_end, 'updated_at', b.updated_at) ORDER BY b.bioguide)
                            FROM b WHERE b.is_active AND b.role_title = 'Senator' AND b.term_end IS NOT NULL),
  'inactive_member_null_end', (SELECT jsonb_agg(jsonb_build_object('bioguide', b.bioguide, 'name', b.full_name, 'role', b.role_title, 'term_start', b.term_start, 'updated_at', b.updated_at) ORDER BY b.bioguide)
                                 FROM b WHERE NOT b.is_active AND b.role_title IN ('Senator', 'Representative') AND b.term_end IS NULL),
  'inactive_future_end', (SELECT jsonb_agg(jsonb_build_object('bioguide', b.bioguide, 'name', b.full_name, 'role', b.role_title, 'term_start', b.term_start, 'term_end', b.term_end, 'updated_at', b.updated_at) ORDER BY b.bioguide)
                            FROM b, today WHERE NOT b.is_active AND b.term_end > today.d),
  'active_null_start', (SELECT count(*) FROM b WHERE b.is_active AND b.term_start IS NULL)
)) AS b1;
