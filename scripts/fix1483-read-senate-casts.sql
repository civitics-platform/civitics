-- =============================================================================
-- FIX-1483 (cc-359 Item 8) — READ the vote-rolls walker's Senate casts by LIS
-- id. Read-only; one statement, one jsonb_pretty row. --timeout 30s.
--
-- Reads:
--   runs          the last five congress_vote_rolls rows: status, instants,
--                 the senate host's summary and the whole `casts` block
--                 (on, the map and the feeds' Last-Modified, rolls A / B,
--                 rows inserted and from stamps, complete, refused,
--                 disagreements, stored_unreached, unresolved ids, queue B
--                 left, db_ms and the per-roll lines).
--   by_congress   vote_rolls' Senate rows by Congress: detailed, stamped,
--                 complete, refused, file errors, queue A and queue B left,
--                 the casts the stamps hold unresolved, rows inserted by the
--                 reads and from the stamps.
--   unresolved    the distinct unresolved LIS ids across the stamps, with the
--                 name the file printed, why, and on how many rolls.
--   created       the votes rows of Senate rolls whose created_at falls inside
--                 a congress_vote_rolls run that carried the casts, by run and
--                 by Congress.
--   over_count    Senate rolls a read or a stamp inserted into that now store
--                 more rows than their four counts (expected: none).
--
-- The votes walk is votes_updated_at from a LITERAL floor (2026-12-03T00:00Z,
-- before the casts code reached main; no Senate row was inserted by it before
-- then), Senate rows only, so the planner sees a small range past its
-- histogram and never a sequential scan of votes. Rows the nightly inserts
-- fall outside every walker run's span: the walker asks senate.gov nothing
-- from 15:00Z until the nightly's votes phase has closed.
--
-- Run, from the primary checkout (EXPLAIN it first on prod: cc-359 Item 8):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1483-read-senate-casts.sql
-- =============================================================================
WITH runs AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.metadata
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_vote_rolls'
   ORDER BY l.started_at DESC
   LIMIT 5
), casts_runs AS (
  SELECT l.id, l.started_at, COALESCE(l.completed_at, now()) AS ended_at
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_vote_rolls' AND l.started_at >= '2026-12-03T00:00Z' AND l.metadata ? 'casts'
), by_congress AS (
  SELECT congress,
         count(*) AS rolls,
         count(*) FILTER (WHERE detail_fetched_at IS NOT NULL) AS detailed,
         count(*) FILTER (WHERE casts_read_at IS NOT NULL) AS stamped,
         count(*) FILTER (WHERE casts_detail = '{"complete": true}'::jsonb) AS complete,
         count(*) FILTER (WHERE COALESCE(casts_detail -> 'refused', 'null'::jsonb) <> 'null'::jsonb) AS refused,
         count(*) FILTER (WHERE casts_detail ? 'error') AS file_errors,
         count(*) FILTER (WHERE detail_fetched_at IS NULL
                            AND (detail_error_at IS NULL OR detail_error_at < now() - interval '7 days')) AS queue_a_left,
         count(*) FILTER (WHERE detail_fetched_at IS NOT NULL
                            AND (casts_read_at IS NULL OR (casts_detail ? 'error' AND casts_read_at < now() - interval '7 days'))) AS queue_b_left,
         COALESCE(sum(jsonb_array_length(casts_detail -> 'unresolved')) FILTER (WHERE jsonb_typeof(casts_detail -> 'unresolved') = 'array'), 0) AS unresolved_casts,
         COALESCE(sum((casts_detail ->> 'inserted')::int) FILTER (WHERE casts_detail ? 'inserted'), 0) AS inserted_by_reads,
         COALESCE(sum((casts_detail ->> 'from_stamp')::int) FILTER (WHERE casts_detail ? 'from_stamp'), 0) AS inserted_from_stamps
    FROM public.vote_rolls
   WHERE chamber = 'Senate'
   GROUP BY congress
), unresolved AS (
  SELECT e ->> 'lis' AS lis, min(e ->> 'member_full') AS name, min(e ->> 'why') AS why, count(*) AS rolls,
         min(vr.roll_call_id) AS first_roll, max(vr.roll_call_id) AS last_roll
    FROM public.vote_rolls vr
   CROSS JOIN LATERAL jsonb_array_elements(vr.casts_detail -> 'unresolved') e
   WHERE vr.chamber = 'Senate' AND jsonb_typeof(vr.casts_detail -> 'unresolved') = 'array'
   GROUP BY 1
), sv AS MATERIALIZED (
  SELECT v.roll_call_id, v.created_at
    FROM public.votes v
   WHERE v.updated_at >= '2026-12-03T00:00Z'
     AND v.chamber = 'Senate'
     AND v.roll_call_id ~ '^senate-\d{3}-[12]-\d{5}$'
), created AS (
  SELECT r.id AS run_id, split_part(sv.roll_call_id, '-', 2) AS congress, count(*) AS n, count(DISTINCT sv.roll_call_id) AS rolls
    FROM casts_runs r
    JOIN sv ON sv.created_at >= r.started_at AND sv.created_at <= r.ended_at
   GROUP BY 1, 2
), touched AS (
  SELECT vr.roll_call_id, vr.yea + vr.nay + vr.present + vr.not_voting AS counted
    FROM public.vote_rolls vr
   WHERE vr.chamber = 'Senate'
     AND (COALESCE((vr.casts_detail ->> 'inserted')::int, 0) > 0 OR COALESCE((vr.casts_detail ->> 'from_stamp')::int, 0) > 0)
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'switch', (SELECT value FROM public.pipeline_state WHERE key = 'vote_rolls_casts'),
  'runs', (SELECT jsonb_agg(jsonb_build_object('id', r.id, 'started_at', r.started_at, 'completed_at', r.completed_at,
                                               'status', r.status, 'stop', r.metadata -> 'stop', 'senate', r.metadata -> 'senate',
                                               'rolls_detailed', r.metadata -> 'rolls_detailed', 'casts', r.metadata -> 'casts')
                            ORDER BY r.started_at DESC)
             FROM runs r),
  'by_congress', (SELECT jsonb_object_agg(congress::text, to_jsonb(b) - 'congress') FROM by_congress b),
  'unresolved', (SELECT jsonb_agg(to_jsonb(u) ORDER BY u.rolls DESC, u.lis) FROM unresolved u),
  'created', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.run_id, c.congress) FROM created c),
  'created_total', (SELECT COALESCE(sum(n), 0) FROM created),
  'over_count', (SELECT jsonb_agg(jsonb_build_object('roll', t.roll_call_id, 'counted', t.counted, 'stored', s.n))
                   FROM touched t
                  CROSS JOIN LATERAL (SELECT count(*) AS n FROM public.votes v WHERE v.roll_call_id = t.roll_call_id) s
                  WHERE s.n > t.counted),
  'touched_rolls', (SELECT count(*) FROM touched)
)) AS senate_casts;
