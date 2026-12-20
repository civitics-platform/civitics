-- =============================================================================
-- cc-422 H4 — READ the canary's runs whole over a window, and the crs row it
-- now judges on (FIX-1516's 72 h override, cc-420). Read-only; three
-- statements, each one jsonb_pretty row (C3 added by cc-430 Q4, made a list by
-- cc-434 C3).
--
-- To re-run: set the two literals at the top of C1 and C2 (`w.lo` / `w.hi`,
-- the same pair in both) and C3's pipeline list (the literal array in `p`).
-- Nothing else in the file names a date.
--
--   C1  every canary_check row in the window: its start, end and seconds; its
--       status, `escalated` and `alert_tier`; each condition's key, tier,
--       severity, unchanged-run counter and the first 200 characters of its
--       detail; the `rollup_registry` stamp whole (FIX-1497: `source`
--       'registry' or 'fallback_literal', `pipelines`, `read_ms`, `attempts`);
--       whether `rollup:congress_crs_summaries` is among the conditions; and
--       entity_tags' entry in `visibility_map` (relpages, relallvisible,
--       pct_all_visible). cc-438 K4 (FIX-1521) adds two keys a run: the meta
--       row's `vacuum_left` object whole (canary-check.ts:2189-2191: keys,
--       over, superseded, malformed; null = the read failed) and every
--       condition whose key starts `vacuum_left:`, whole (tier report,
--       canary-check.ts:2036). `fallbacks` repeats, whole, any row whose stamp reads
--       'fallback_literal' (metadata entire). `newest_dispatch` is the newest
--       three dispatch_log rows at the read, so the read says what was live.
--   C2  list_scheduled_rollup_pipelines()'s congress_crs_summaries entry whole,
--       the function's md5(prosrc) and pipeline count; the crs row in
--       rollup_watch_overrides (md5(note), not the note); the walker's newest
--       five data_sync_log rows, each with metadata->>'next_due_at' and
--       `requests`.
--   C3  C2's shape for each pipeline in the literal array `p` (cc-430 read
--       `fec_bulk` alone; cc-434 sets congress_vote_rolls,
--       congress_bill_details, edgar_daily, fec_bulk, donor_rollup_refresh).
--       list_scheduled_rollup_pipelines() is called ONCE (f, MATERIALIZED);
--       its md5 and pipeline count print once, at the top. `pipelines` holds
--       one object a pipeline, in the array's order: its entry whole; its
--       rollup_watch_overrides row (md5(note)) or "none"; its newest five
--       data_sync_log rows (start, end, seconds, status, rows, the first 200
--       characters of the error, the metadata's keys — not its values). A
--       name the function does not list reads `entry` null.
--
-- Every range is a literal-derived floor on an indexed column: data_sync_log
-- (pipeline, started_at), dispatch_log (ticked_at DESC).
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/canary-read-runs.sql
-- or one statement alone (<s> a scratch directory):
--   C1  awk '/^-- C1 /,/^-- C2 /' scripts/canary-read-runs.sql > <s>/c1.sql
--   C2  awk '/^-- C2 /,/^-- C3 /' scripts/canary-read-runs.sql > <s>/c2.sql
--   C3  awk '/^-- C3 /,0' scripts/canary-read-runs.sql > <s>/c3.sql
-- Statements C2 and C3 call list_scheduled_rollup_pipelines(), which took over 15 s on prod
-- while refresh-derived-mvs-weekly ran (cc-420; ~1 s otherwise): give each 30s,
-- or run it apart from that job. Rehearse with --local first: an empty result
-- is a pass, an error is not.
-- =============================================================================

-- C1 every canary_check row in the window --------------------------------------
WITH w AS (SELECT '2026-12-19T08:18:00Z'::timestamptz AS lo, '2026-12-20T23:30:00Z'::timestamptz AS hi),
r AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.metadata
    FROM public.data_sync_log l, w
   WHERE l.pipeline = 'canary_check'
     AND l.started_at >= w.lo AND l.started_at < w.hi
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'newest_dispatch', (SELECT jsonb_agg(jsonb_build_object('id', d.id, 'ticked_at', d.ticked_at, 'decision', d.decision,
                                                         'job', d.job, 'reason', left(d.reason, 160)) ORDER BY d.ticked_at DESC)
                        FROM (SELECT * FROM public.dispatch_log ORDER BY ticked_at DESC LIMIT 3) d),
  'n_runs', (SELECT count(*) FROM r),
  'runs', (SELECT jsonb_agg(jsonb_build_object(
       'id', r.id, 'started_at', r.started_at, 'completed_at', r.completed_at,
       'seconds', round(EXTRACT(epoch FROM (r.completed_at - r.started_at))::numeric, 1),
       'status', r.status, 'escalated', r.metadata->'escalated', 'alert_tier', r.metadata->'alert_tier',
       'rollup_registry', r.metadata->'rollup_registry',
       'vacuum_left', r.metadata->'vacuum_left',
       'vacuum_left_conditions', (SELECT jsonb_agg(c ORDER BY x.ord)
                                    FROM jsonb_array_elements(COALESCE(r.metadata->'conditions', '[]'::jsonb)) WITH ORDINALITY AS x(c, ord)
                                   WHERE c->>'key' LIKE 'vacuum\_left:%'),
       'crs_key_present', EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(r.metadata->'conditions', '[]'::jsonb)) c
                                   WHERE c->>'key' = 'rollup:congress_crs_summaries'),
       'entity_tags_vm', (SELECT e FROM jsonb_array_elements(COALESCE(r.metadata->'visibility_map', '[]'::jsonb)) e
                           WHERE e->>'relname' = 'entity_tags' LIMIT 1),
       'conditions', (SELECT jsonb_agg(jsonb_build_object('key', c->>'key', 'tier', c->>'tier', 'severity', c->'severity',
                                                          'unchanged_runs', c->'unchangedRuns', 'detail', left(c->>'detail', 200))
                                       ORDER BY x.ord)
                        FROM jsonb_array_elements(COALESCE(r.metadata->'conditions', '[]'::jsonb)) WITH ORDINALITY AS x(c, ord)))
       ORDER BY r.started_at) FROM r),
  'fallbacks', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'started_at', r.started_at, 'completed_at', r.completed_at,
                                                             'status', r.status, 'metadata', r.metadata) ORDER BY r.started_at)
                           FROM r WHERE r.metadata->'rollup_registry'->>'source' = 'fallback_literal'), '[]'::jsonb)
)) AS c1_canary_runs;

-- C2 the crs entry, its row and the walker ---------------------------------------
WITH w AS (SELECT '2026-12-19T08:18:00Z'::timestamptz AS lo, '2026-12-20T23:30:00Z'::timestamptz AS hi),
f AS MATERIALIZED (SELECT public.list_scheduled_rollup_pipelines() AS a)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'fn_md5', (SELECT md5(p.prosrc) FROM pg_proc p
              WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'list_scheduled_rollup_pipelines'),
  'pipeline_count', (SELECT f.a->'pipeline_count' FROM f),
  'orphans', (SELECT f.a->'orphans' FROM f),
  'crs_entry', (SELECT e FROM f, jsonb_array_elements(f.a->'pipelines') e WHERE e->>'pipeline' = 'congress_crs_summaries'),
  'override_row', (SELECT jsonb_build_object('pipeline', o.pipeline, 'cadence_hours', o.cadence_hours,
                                             'retired_at', o.retired_at, 'held_since', o.held_since,
                                             'hold_reason', o.hold_reason, 'note_md5', md5(o.note), 'updated_at', o.updated_at)
                     FROM public.rollup_watch_overrides o WHERE o.pipeline = 'congress_crs_summaries'),
  'walker_newest5', (SELECT jsonb_agg(jsonb_build_object('id', l.id, 'started_at', l.started_at, 'completed_at', l.completed_at,
                                                         'status', l.status, 'requests', l.metadata->'requests',
                                                         'written', l.metadata->'written', 'next_due_at', l.metadata->>'next_due_at')
                                      ORDER BY l.started_at DESC)
                       FROM (SELECT * FROM public.data_sync_log
                              WHERE pipeline = 'congress_crs_summaries'
                              ORDER BY started_at DESC LIMIT 5) l),
  'walker_rows_in_window', (SELECT jsonb_build_object('n', COALESCE(sum(n), 0), 'by_status', jsonb_object_agg(status, n))
                              FROM (SELECT l.status, count(*) AS n FROM public.data_sync_log l, w
                                     WHERE l.pipeline = 'congress_crs_summaries' AND l.started_at >= w.lo AND l.started_at < w.hi
                                     GROUP BY 1) s)
)) AS c2_crs;

-- C3 each listed pipeline's entry, its row and its runs ---------------------------
WITH p AS (SELECT x.pipeline, x.ord
             FROM unnest(ARRAY['congress_vote_rolls', 'congress_bill_details', 'edgar_daily',
                               'fec_bulk', 'donor_rollup_refresh']::text[]) WITH ORDINALITY AS x(pipeline, ord)),
f AS MATERIALIZED (SELECT public.list_scheduled_rollup_pipelines() AS a)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'fn_md5', (SELECT md5(pr.prosrc) FROM pg_proc pr
              WHERE pr.pronamespace = 'public'::regnamespace AND pr.proname = 'list_scheduled_rollup_pipelines'),
  'pipeline_count', (SELECT f.a->'pipeline_count' FROM f),
  'pipelines', (SELECT jsonb_agg(jsonb_build_object(
       'pipeline', p.pipeline,
       'entry', (SELECT e FROM f, jsonb_array_elements(f.a->'pipelines') e WHERE e->>'pipeline' = p.pipeline),
       'override_row', COALESCE((SELECT jsonb_build_object('pipeline', o.pipeline, 'cadence_hours', o.cadence_hours,
                                                           'retired_at', o.retired_at, 'held_since', o.held_since,
                                                           'hold_reason', o.hold_reason, 'note_md5', md5(o.note), 'updated_at', o.updated_at)
                                   FROM public.rollup_watch_overrides o WHERE o.pipeline = p.pipeline), '"none"'::jsonb),
       'newest5', (SELECT jsonb_agg(jsonb_build_object('id', l.id, 'started_at', l.started_at, 'completed_at', l.completed_at,
                                                       'seconds', round(EXTRACT(epoch FROM (l.completed_at - l.started_at))::numeric, 1),
                                                       'status', l.status, 'rows_inserted', l.rows_inserted,
                                                       'rows_updated', l.rows_updated, 'error', left(l.error_message, 200),
                                                       'metadata_keys', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(COALESCE(l.metadata, '{}'::jsonb)) k))
                                    ORDER BY l.started_at DESC)
                     FROM (SELECT d.* FROM public.data_sync_log d
                            WHERE d.pipeline = p.pipeline
                            ORDER BY d.started_at DESC LIMIT 5) l))
     ORDER BY p.ord) FROM p)
)) AS c3_pipelines;
