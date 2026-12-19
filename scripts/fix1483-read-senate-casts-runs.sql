-- =============================================================================
-- FIX-1483 (cc-363 B2) — READ every vote-rolls run on the casts switch, one
-- line a run, scalars only. Read-only; one statement, one jsonb_pretty row.
-- --timeout 30s.
--
-- Why not fix1483-read-senate-casts.sql: that file returns the last FIVE runs,
-- each with its whole `casts` block (map, per-roll lines, unresolved list). A
-- day holds about twelve runs, and the record needs every run since the merge
-- (2026-12-03T05:12:45Z), side by side, without the per-roll lines.
--
-- Reads:
--   runs            every congress_vote_rolls row started after the merge:
--                   start, end, status, the run's stop, the senate host's
--                   stop and window, rolls detailed, Senate rolls remaining,
--                   and from its `casts` block only the scalars: on, the
--                   map's sitting / sitting_resolved, rolls from queue A and
--                   B, rows inserted, rows (and rolls) from stamps, rolls
--                   stamped complete, refused (count), disagreements (sum of
--                   n), stored_unreached (official ids, summed), unresolved
--                   ids (the LIS ids alone), queue B left, casts db ms.
--   totals          those scalars summed over the runs, casts db ms a roll
--                   read (A + B), and the runs by status and by stop.
--   no_casts        runs with no `casts` block, split by whether the run's
--                   own senate window reads quiet (senate_window 'quiet…').
--   stamps_by_congress
--                   vote_rolls' Senate rows stamped since the merge, by
--                   Congress: rolls read (the stamp carries in_file), rows
--                   inserted by those reads (sum / min / max), rolls stamped
--                   complete with no read, file errors, refused.
--   held            the stamps' unresolved casts by LIS id: name, why, rolls,
--                   and the casts as printed (Yea / Nay / Not Voting / …).
--
-- Edited for cc-437: the floor literal (runs' started_at, stamps' casts_read_at
-- and the 'floor' key) moved 2026-12-03T05:12:45Z -> 2026-12-17T00:00Z, so the
-- row lists the runs since FIX-1464's apply of the 13 held members (00:57Z
-- 2026-12-17) and stays readable; every run since the merge no longer fits
-- one row. Nothing else changed.
--
-- Plan: data_sync_log by idx_data_sync_log_pipeline (pipeline, started_at)
-- from a literal floor; vote_rolls (about 4,800 rows) whole. No votes read.
--
-- Run, from the primary checkout (EXPLAIN it first on prod: cc-363 Item 1):
--   node scripts/db-query.mjs --prod --timeout 30s --file <abs path>/scripts/fix1483-read-senate-casts-runs.sql
-- =============================================================================
WITH r AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.metadata AS m, l.metadata -> 'casts' AS c
    FROM public.data_sync_log l
   WHERE l.pipeline = 'congress_vote_rolls'
     AND l.started_at > '2026-12-17T00:00Z'
), line AS (
  SELECT r.id, r.started_at, r.completed_at, r.status,
         r.m ->> 'stop' AS stop,
         r.m -> 'senate' ->> 'stop' AS senate_stop,
         r.m ->> 'senate_window' AS senate_window,
         (r.m ->> 'senate_window') LIKE 'quiet%' AS quiet,
         (r.m ->> 'rolls_detailed')::int AS rolls_detailed,
         r.m ->> 'remaining_senate' AS senate_left,
         r.c IS NOT NULL AS has_casts,
         (r.c ->> 'on')::boolean AS casts_on,
         (r.c -> 'map' ->> 'sitting')::int AS sitting,
         (r.c -> 'map' ->> 'sitting_resolved')::int AS sitting_resolved,
         r.c ->> 'refused_run' AS refused_run,
         (r.c ->> 'rolls_a')::int AS rolls_a,
         (r.c ->> 'rolls_b')::int AS rolls_b,
         (r.c ->> 'rows_inserted')::int AS rows_inserted,
         (r.c ->> 'rows_from_stamps')::int AS rows_from_stamps,
         (r.c ->> 'rolls_from_stamps')::int AS rolls_from_stamps,
         (r.c ->> 'stamped_complete')::int AS stamped_complete,
         CASE WHEN jsonb_typeof(r.c -> 'refused') = 'array' THEN jsonb_array_length(r.c -> 'refused') END AS refused,
         (SELECT COALESCE(sum((d ->> 'n')::int), 0) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.c -> 'disagreements') = 'array' THEN r.c -> 'disagreements' ELSE '[]'::jsonb END) d) AS disagreements,
         (SELECT COALESCE(sum(jsonb_array_length(u -> 'official_ids')), 0) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.c -> 'stored_unreached') = 'array' THEN r.c -> 'stored_unreached' ELSE '[]'::jsonb END) u) AS stored_unreached,
         (SELECT jsonb_agg(u ->> 'lis' ORDER BY u ->> 'lis') FROM jsonb_array_elements(CASE WHEN jsonb_typeof(r.c -> 'unresolved') = 'array' THEN r.c -> 'unresolved' ELSE '[]'::jsonb END) u) AS unresolved_ids,
         (r.c ->> 'queue_b_left')::int AS queue_b_left,
         (r.c ->> 'db_ms')::int AS casts_db_ms,
         r.m ->> 'github_run_id' AS gha
    FROM r
), st AS (
  SELECT vr.congress, vr.casts_detail AS d
    FROM public.vote_rolls vr
   WHERE vr.chamber = 'Senate' AND vr.casts_read_at > '2026-12-17T00:00Z'
), held AS (
  SELECT e ->> 'lis' AS lis, min(e ->> 'member_full') AS name, min(e ->> 'why') AS why, count(*) AS rolls
    FROM public.vote_rolls vr
   CROSS JOIN LATERAL jsonb_array_elements(vr.casts_detail -> 'unresolved') e
   WHERE vr.chamber = 'Senate' AND jsonb_typeof(vr.casts_detail -> 'unresolved') = 'array'
   GROUP BY 1
), held_casts AS (
  SELECT e ->> 'lis' AS lis, COALESCE(e ->> 'cast', '(none)') AS cast_printed, count(*) AS n
    FROM public.vote_rolls vr
   CROSS JOIN LATERAL jsonb_array_elements(vr.casts_detail -> 'unresolved') e
   WHERE vr.chamber = 'Senate' AND jsonb_typeof(vr.casts_detail -> 'unresolved') = 'array'
   GROUP BY 1, 2
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'floor', '2026-12-17T00:00Z',
  'runs', (SELECT jsonb_agg(jsonb_strip_nulls(to_jsonb(line) - 'id') || jsonb_build_object('id', left(line.id::text, 8)) ORDER BY line.started_at) FROM line),
  'totals', (SELECT jsonb_build_object(
                'runs', count(*),
                'by_status', (SELECT jsonb_object_agg(status, n) FROM (SELECT status, count(*) AS n FROM line GROUP BY 1) x),
                'by_stop', (SELECT jsonb_object_agg(COALESCE(stop, '(null)'), n) FROM (SELECT stop, count(*) AS n FROM line GROUP BY 1) x),
                'by_senate_stop', (SELECT jsonb_object_agg(COALESCE(senate_stop, '(null)'), n) FROM (SELECT senate_stop, count(*) AS n FROM line GROUP BY 1) x),
                'casts_on_runs', count(*) FILTER (WHERE casts_on),
                'min_sitting_resolved_outside_quiet', min(sitting_resolved) FILTER (WHERE NOT COALESCE(quiet, false)),
                'rolls_a', sum(rolls_a), 'rolls_b', sum(rolls_b),
                'rows_inserted', sum(rows_inserted), 'rows_from_stamps', sum(rows_from_stamps), 'rolls_from_stamps', sum(rolls_from_stamps),
                'stamped_complete', sum(stamped_complete),
                'refused', sum(refused), 'disagreements', sum(disagreements), 'stored_unreached', sum(stored_unreached),
                'refused_run', count(*) FILTER (WHERE refused_run IS NOT NULL),
                'casts_db_ms', sum(casts_db_ms),
                'casts_db_ms_a_roll_read', round(sum(casts_db_ms)::numeric / nullif(sum(rolls_a) + sum(rolls_b), 0)),
                'last_queue_b_left', (SELECT queue_b_left FROM line WHERE has_casts ORDER BY started_at DESC LIMIT 1),
                'last_senate_left', (SELECT senate_left FROM line ORDER BY started_at DESC LIMIT 1))
               FROM line),
  'no_casts', (SELECT jsonb_build_object(
                  'quiet', count(*) FILTER (WHERE NOT has_casts AND COALESCE(quiet, false)),
                  'outside_quiet', count(*) FILTER (WHERE NOT has_casts AND NOT COALESCE(quiet, false)))
                 FROM line),
  'stamps_by_congress', (SELECT jsonb_object_agg(congress::text, x) FROM (
                           SELECT congress, jsonb_build_object(
                                    'stamped', count(*),
                                    'read', count(*) FILTER (WHERE d ? 'in_file'),
                                    'inserted', COALESCE(sum((d ->> 'inserted')::int) FILTER (WHERE d ? 'in_file'), 0),
                                    'inserted_min', min((d ->> 'inserted')::int) FILTER (WHERE d ? 'in_file'),
                                    'inserted_max', max((d ->> 'inserted')::int) FILTER (WHERE d ? 'in_file'),
                                    'rows_a_roll_read', round(avg((d ->> 'inserted')::int) FILTER (WHERE d ? 'in_file'), 1),
                                    'from_stamp', COALESCE(sum((d ->> 'from_stamp')::int) FILTER (WHERE d ? 'from_stamp'), 0),
                                    'complete_no_read', count(*) FILTER (WHERE d = '{"complete": true}'::jsonb),
                                    'file_errors', count(*) FILTER (WHERE d ? 'error'),
                                    'refused', count(*) FILTER (WHERE COALESCE(d -> 'refused', 'null'::jsonb) <> 'null'::jsonb)) AS x
                             FROM st GROUP BY congress) s),
  'held', (SELECT jsonb_agg(jsonb_build_object('lis', h.lis, 'name', h.name, 'why', h.why, 'rolls', h.rolls,
                                               'casts', (SELECT jsonb_object_agg(hc.cast_printed, hc.n) FROM held_casts hc WHERE hc.lis = h.lis))
                            ORDER BY h.rolls DESC, h.lis)
             FROM held h)
)) AS b2;
