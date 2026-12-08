-- =============================================================================
-- FIX-1484 (cc-366 Item 1) — READ the first crawl pass after a landing on the
-- pace (20261203002000 / 003000 / 004000): every cycle and unit in a window,
-- each rest beside its wall's formula, the waiver at the close, the vacuum on
-- request, `written`, the 25-minute ceiling, and the ticks. Read-only; four
-- statements, each one jsonb_pretty row.
--
-- Written for Saturday 12-05's landing (cc-366); cc-372 re-runs it for Sunday
-- 12-06's landing. To re-run: set the two literals at the top of EACH statement
-- (`w.lo` / `w.hi`; the same pair in all four), and the same pair in
-- scripts/fix1444-read-landing-hold.sql. Nothing else in the file names a date.
--
--   P1 the state: the six pinned md5s; head and count; ec_crawl and fe_crawl
--      whole; the accumulator; every vacuum_request:% row; the ec-crawl,
--      fe-crawl and ec-vacuum-analyze registry rows whole; dispatcher_hold;
--      platform_dials; pg_postmaster_start_time(); entity_connections' dead
--      tuples, trigger, last vacuum / analyze, relpages and relallvisible.
--   P2 the passes (cc-372): a pass runs close to close — every unit after one
--      closing unit through the next closing unit, or through the window's end
--      while open. A donations window stamps its own cycle_started_at (cc-366
--      contradiction 2), so grouping by that id printed each window as a
--      one-unit cycle. Oldest first: the pass's first unit's start and its
--      donations_target_at, the count of distinct cycle_started_at values it
--      holds (and the closing unit's), the close (or open), units, Σ wall,
--      Σ rows, Σ written (ins / upd / del), the close's next_due_at, the
--      seconds from the close to the next pass's first unit, and the pass's
--      span from its first unit's start.
--      cc-383 (FIX-1493): `units` counts ROWS (one CALL each); `windows` counts
--      the window objects those rows carry (donations / stats apart). Under the
--      unit box (ec_crawl.unit_box_seconds) one row can carry several windows,
--      as a NULL-mode run's always could, so the two differ; `boxed_units` and
--      `stats_holds` (M3 'request' / M4 'wait') count the rows that say so.
--   P3 the units: every entity_connections_rebuild row started inside the
--      window, oldest first: status, wall, closed, next_due_at, the rest it
--      wrote beside the pace for its wall (from ec_crawl as read now), the gap
--      from the previous unit's start, the reap-to-arm seconds (cc-372: the
--      last ec-crawl `reaped` tick at or before this unit's arm, and after the
--      previous unit's start, to that arm — the last ec-crawl `armed` tick at
--      or before this unit's start), the cycle's written so far, and each
--      unit object whole (name, seconds, rows, written, rate / median_rate /
--      samples where carried).
--      cc-383 (FIX-1493): each row's `windows` (its window objects, donations /
--      stats apart) beside `units`, and its `unit_box_seconds` / `stats_hold`
--      when it carries them. The rest is still the formula on the ROW's wall.
--   P4 the ticks: dispatch_log rows inside the window that arm or reap
--      ec-crawl, fe-crawl or ec-vacuum-analyze (the reason whole); excluded
--      (held-off) entries naming them, by job and class; every skipped row by
--      class with its first and last instant; every error row whole; the
--      decisions counted.
--
-- A unit "closed" its cycle when it ended `complete` with no next_arm. Every
-- range is a literal-derived floor on an indexed column: data_sync_log
-- (pipeline, started_at DESC), dispatch_log (ticked_at DESC).
--
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/fix1484-read-pass.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

-- P1 the state ------------------------------------------------------------------
WITH w AS (SELECT '2026-12-06T20:00:00Z'::timestamptz AS lo, '2026-12-07T20:20:00Z'::timestamptz AS hi)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
            FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('dispatch_one_unit', 'crawl_gate', 'run_entity_connections_rebuild',
                               'get_dispatcher_status', 'box_is_saturated', 'prod_op_gate')),
  'head', (SELECT jsonb_build_object('version', max(version), 'count', count(*))
             FROM supabase_migrations.schema_migrations),
  'ec_crawl', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                 FROM public.pipeline_state WHERE key = 'ec_crawl'),
  'fe_crawl', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                 FROM public.pipeline_state WHERE key = 'fe_crawl'),
  'accumulator', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                    FROM public.pipeline_state WHERE key = 'entity_connections_rebuild_written'),
  'vacuum_requests', (SELECT jsonb_agg(jsonb_build_object('key', key, 'value', value, 'updated_at', updated_at) ORDER BY key)
                        FROM public.pipeline_state WHERE key LIKE 'vacuum_request:%'),
  'registry', (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.job)
                 FROM public.job_registry j WHERE j.job IN ('ec-crawl', 'fe-crawl', 'ec-vacuum-analyze')),
  'dispatcher_hold', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                        FROM public.pipeline_state WHERE key = 'dispatcher_hold'),
  'platform_dials', (SELECT jsonb_agg(to_jsonb(d)) FROM public.platform_dials d),
  'postmaster_start', pg_postmaster_start_time(),
  'entity_connections', (
    SELECT jsonb_build_object(
             'n_dead_tup', s.n_dead_tup, 'n_live_tup', s.n_live_tup, 'reltuples', c.reltuples,
             'trigger', round(
               COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(c.reloptions) o
                          WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_threshold'),
                        current_setting('autovacuum_vacuum_threshold')::numeric)
               + COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(c.reloptions) o
                            WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_scale_factor'),
                          current_setting('autovacuum_vacuum_scale_factor')::numeric)
                 * GREATEST(c.reltuples, 0)::numeric),
             'last_vacuum', s.last_vacuum, 'last_autovacuum', s.last_autovacuum,
             'last_analyze', s.last_analyze, 'last_autoanalyze', s.last_autoanalyze,
             'relpages', c.relpages, 'relallvisible', c.relallvisible,
             'allvisible_frac', round((c.relallvisible::numeric / NULLIF(c.relpages, 0)), 4))
      FROM pg_class c
      LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
     WHERE c.oid = 'public.entity_connections'::regclass)
)) AS p1_state;

-- P2 the cycles -----------------------------------------------------------------
WITH w AS (SELECT '2026-12-06T20:00:00Z'::timestamptz AS lo, '2026-12-07T20:20:00Z'::timestamptz AS hi),
u AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.metadata,
         EXTRACT(epoch FROM (l.completed_at - l.started_at)) AS wall,
         l.metadata->>'cycle_started_at' AS cyc,
         (l.status = 'complete' AND l.metadata->>'next_arm' IS NULL) AS closed
    FROM public.data_sync_log l, w
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= w.lo AND l.started_at < w.hi
     AND l.status <> 'skipped'
), p AS (
  -- cc-372: the pass number is the count of closing units started before this
  -- one, so a closing unit ends its pass and the unit after it opens the next.
  SELECT u.*, COALESCE(sum(u.closed::int) OVER (ORDER BY u.started_at, u.id
                                               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS pass_no
    FROM u
), obj AS (
  SELECT p.pass_no, e FROM p, jsonb_array_elements(COALESCE(p.metadata->'units', '[]'::jsonb)) e
), ob AS (
  SELECT pass_no, sum(COALESCE((e->>'rows')::bigint, 0)) AS rows_sum,
         sum(COALESCE((e->'written'->>'ins')::bigint, 0)) AS ins,
         sum(COALESCE((e->'written'->>'upd')::bigint, 0)) AS upd,
         sum(COALESCE((e->'written'->>'del')::bigint, 0)) AS del,
         -- cc-383: window objects, apart from the rows that carry them
         count(*) FILTER (WHERE e->>'unit' ~ '^donations_\w+_windows window \d+/16$') AS don_windows,
         count(*) FILTER (WHERE e->>'unit' ~ '^entity_connection_stats_windows window \d+/16$') AS stats_windows
    FROM obj GROUP BY pass_no
), cy AS (
  SELECT p.pass_no, min(p.started_at) AS first_start, count(*) AS units,
         round(sum(p.wall)::numeric, 1) AS wall_sum,
         count(DISTINCT p.cyc) AS n_cycle_started_at,
         (SELECT f.metadata->>'donations_target_at' FROM p f WHERE f.pass_no = p.pass_no ORDER BY f.started_at, f.id LIMIT 1) AS donations_target_at,
         (SELECT f.cyc FROM p f WHERE f.pass_no = p.pass_no ORDER BY f.started_at DESC, f.id DESC LIMIT 1) AS last_cyc,
         (SELECT c.completed_at FROM p c WHERE c.pass_no = p.pass_no AND c.closed ORDER BY c.started_at DESC LIMIT 1) AS closed_at,
         (SELECT c.metadata->>'next_due_at' FROM p c WHERE c.pass_no = p.pass_no AND c.closed ORDER BY c.started_at DESC LIMIT 1) AS close_next_due_at,
         count(*) FILTER (WHERE p.closed) AS closes,
         count(*) FILTER (WHERE p.metadata ? 'unit_box_seconds') AS boxed_units,   -- cc-383
         count(*) FILTER (WHERE p.metadata ? 'stats_hold') AS stats_holds          -- cc-383
    FROM p GROUP BY p.pass_no
), cz AS (
  SELECT cy.*, lead(cy.first_start) OVER (ORDER BY cy.first_start) AS next_first_start FROM cy
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'passes', (SELECT jsonb_agg(jsonb_build_object(
      'pass_no', cz.pass_no, 'first_unit_start', cz.first_start,
      'donations_target_at', cz.donations_target_at,
      'n_cycle_started_at', cz.n_cycle_started_at, 'last_cycle_started_at', cz.last_cyc,
      'closed_at', cz.closed_at, 'closes', cz.closes,
      'units', cz.units,
      'windows', jsonb_build_object('donations', COALESCE(ob.don_windows, 0), 'stats', COALESCE(ob.stats_windows, 0)),
      'boxed_units', cz.boxed_units, 'stats_holds', cz.stats_holds,
      'wall_sum_s', cz.wall_sum,
      'rows_sum', ob.rows_sum, 'written', jsonb_build_object('ins', ob.ins, 'upd', ob.upd, 'del', ob.del),
      'close_next_due_at', cz.close_next_due_at,
      'close_to_next_first_unit_s', round(EXTRACT(epoch FROM (cz.next_first_start - cz.closed_at))::numeric, 1),
      'pass_span_h', round((EXTRACT(epoch FROM (COALESCE(cz.closed_at, now()) - cz.first_start)) / 3600)::numeric, 2))
      ORDER BY cz.first_start)
     FROM cz LEFT JOIN ob ON ob.pass_no = cz.pass_no)
)) AS p2_passes;

-- P3 the units ------------------------------------------------------------------
WITH w AS (SELECT '2026-12-06T20:00:00Z'::timestamptz AS lo, '2026-12-07T20:20:00Z'::timestamptz AS hi),
cfg AS (
  SELECT (value->>'pace_factor')::numeric AS f,
         (value->>'pace_min_minutes')::numeric * 60 AS lo,
         (value->>'pace_max_minutes')::numeric * 60 AS hi
    FROM public.pipeline_state WHERE key = 'ec_crawl'
), u AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.error_message, l.metadata,
         EXTRACT(epoch FROM (l.completed_at - l.started_at)) AS wall,
         (l.status = 'complete' AND l.metadata->>'next_arm' IS NULL) AS closed,
         (SELECT COALESCE(sum(COALESCE((e->'written'->>'ins')::bigint, 0) + COALESCE((e->'written'->>'upd')::bigint, 0)
                              + COALESCE((e->'written'->>'del')::bigint, 0)), 0)
            FROM jsonb_array_elements(COALESCE(l.metadata->'units', '[]'::jsonb)) e) AS wr_call
    FROM public.data_sync_log l, w
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= w.lo AND l.started_at < w.hi
), dl AS (
  -- cc-372: the crawl's arms and reaps, from an hour before the window so its
  -- first unit's arm and the reap before it are in reach.
  SELECT x.ticked_at, x.decision FROM public.dispatch_log x, w
   WHERE x.ticked_at >= w.lo - interval '1 hour' AND x.ticked_at < w.hi
     AND x.job = 'ec-crawl' AND x.decision IN ('armed', 'reaped')
), v0 AS (
  SELECT u.*,
         lag(u.started_at) OVER (ORDER BY u.started_at) AS prev_start,
         sum(u.wr_call) OVER (PARTITION BY u.metadata->>'cycle_started_at' ORDER BY u.started_at) AS cycle_written_cum,
         (SELECT max(a.ticked_at) FROM dl a WHERE a.decision = 'armed' AND a.ticked_at <= u.started_at) AS arm_at
    FROM u
), v AS (
  SELECT v0.*,
         (SELECT max(r.ticked_at) FROM dl r
           WHERE r.decision = 'reaped' AND r.ticked_at <= v0.arm_at AND r.ticked_at > v0.prev_start) AS prev_reap_at
    FROM v0
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'pace', (SELECT jsonb_build_object('factor', f, 'min_s', lo, 'max_s', hi) FROM cfg),
  'n_units', (SELECT count(*) FROM v),
  'units', (SELECT jsonb_agg(jsonb_build_object(
      'id', left(v.id::text, 8), 'started_at', v.started_at, 'completed_at', v.completed_at,
      'status', v.status, 'wall_s', round(v.wall::numeric, 3), 'closed', v.closed,
      'next_arm', v.metadata->>'next_arm', 'next_due_at', v.metadata->>'next_due_at',
      'rest_s', round(EXTRACT(epoch FROM ((v.metadata->>'next_due_at')::timestamptz - v.completed_at))::numeric, 3),
      'pace_s', round(LEAST(GREATEST(cfg.f * v.wall, cfg.lo), cfg.hi)::numeric, 3),
      'off_s', CASE WHEN NOT v.closed AND v.metadata ? 'next_due_at' THEN
                 round((EXTRACT(epoch FROM ((v.metadata->>'next_due_at')::timestamptz - v.completed_at))
                        - LEAST(GREATEST(cfg.f * v.wall, cfg.lo), cfg.hi))::numeric, 3) END,
      'gap_from_prev_start_s', round(EXTRACT(epoch FROM (v.started_at - v.prev_start))::numeric, 1),
      'arm_at', v.arm_at, 'prev_reap_at', v.prev_reap_at,
      'reap_to_arm_s', round(EXTRACT(epoch FROM (v.arm_at - v.prev_reap_at))::numeric, 1),
      'cycle_started_at', v.metadata->>'cycle_started_at',
      'donations_target_at', v.metadata->>'donations_target_at',
      'wr_call', v.wr_call, 'cycle_written_cum', v.cycle_written_cum,
      'units_run', v.metadata->'units_run', 'unit_capped', v.metadata->'unit_capped',
      'backoff_tripped', v.metadata->'backoff_tripped', 'budget_exhausted', v.metadata->'budget_exhausted',
      'canceled', v.metadata->'canceled', 'cancel_detail', v.metadata->'cancel_detail',
      'skip_reason', v.metadata->'skip_reason', 'error_message', v.error_message,
      'arms_banked', v.metadata->'arms_banked',
      -- cc-383: the row's window objects, apart from the row
      'windows', (SELECT jsonb_build_object(
                    'donations', count(*) FILTER (WHERE e->>'unit' ~ '^donations_\w+_windows window \d+/16$'),
                    'stats', count(*) FILTER (WHERE e->>'unit' ~ '^entity_connection_stats_windows window \d+/16$'))
                    FROM jsonb_array_elements(COALESCE(v.metadata->'units', '[]'::jsonb)) e),
      'unit_box_seconds', v.metadata->'unit_box_seconds', 'stats_hold', v.metadata->'stats_hold',
      'units', v.metadata->'units')
      ORDER BY v.started_at) FROM v CROSS JOIN cfg)
)) AS p3_units;

-- P4 the ticks ------------------------------------------------------------------
WITH w AS (SELECT '2026-12-06T20:00:00Z'::timestamptz AS lo, '2026-12-07T20:20:00Z'::timestamptz AS hi),
l AS (SELECT x.* FROM public.dispatch_log x, w WHERE x.ticked_at >= w.lo AND x.ticked_at < w.hi),
ex AS (SELECT l.ticked_at, e FROM l, unnest(l.excluded) e
        WHERE e ~ '(ec-crawl|fe-crawl|ec-vacuum-analyze)'),
sk AS (SELECT l.*, CASE WHEN reason LIKE 'hold: landing until %(provisional:%' THEN 'hold: landing (provisional)'
                        WHEN reason LIKE 'hold: landing until %' THEN 'hold: landing'
                        WHEN reason LIKE 'hold: %' THEN substring(reason FROM '^hold: [a-z]+')
                        WHEN reason LIKE 'box: %' THEN substring(reason FROM '^box: [a-z_]+')
                        ELSE left(reason, 40) END AS cls
         FROM l WHERE decision = 'skipped')
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'crawl_arms_and_reaps', (SELECT jsonb_agg(jsonb_build_object('ticked_at', l.ticked_at, 'decision', l.decision, 'job', l.job,
                                                               'reason', l.reason, 'armed_for', l.armed_for, 'unit_ms', l.unit_ms,
                                                               'unit_rows', l.unit_rows, 'live_units', l.live_units)
                                            ORDER BY l.ticked_at, l.id)
                             FROM l
                            WHERE l.decision IN ('armed', 'reaped')
                              AND (l.job IN ('ec-crawl', 'fe-crawl', 'ec-vacuum-analyze')
                                   OR l.reason ~ '(ec-crawl|fe-crawl|ec-vacuum-analyze)')),
  'held_off_by_job_class', (SELECT jsonb_agg(jsonb_build_object('job', job, 'class', cls, 'n', n, 'first', f, 'last', la) ORDER BY job, cls) FROM (
       SELECT substring(e FROM '(ec-crawl|fe-crawl|ec-vacuum-analyze)') AS job,
              CASE WHEN e LIKE 'live%' THEN 'live'
                   WHEN e ~ '^units: .*\(ramp\)' THEN 'units (ramp)'
                   ELSE substring(e FROM '^[a-z_ -]+') END AS cls,
              count(*) AS n, min(ticked_at) AS f, max(ticked_at) AS la
         FROM ex GROUP BY 1, 2) t),
  'skipped_by_class', (SELECT jsonb_agg(jsonb_build_object('class', cls, 'n', n, 'first', f, 'last', la) ORDER BY f) FROM (
       SELECT cls, count(*) AS n, min(ticked_at) AS f, max(ticked_at) AS la FROM sk GROUP BY cls) t),
  'error_rows', (SELECT jsonb_agg(to_jsonb(l) - 'box' ORDER BY l.ticked_at, l.id) FROM l WHERE l.decision = 'error'),
  'by_decision', (SELECT jsonb_object_agg(d, n) FROM (SELECT decision AS d, count(*) AS n FROM l GROUP BY 1) t)
)) AS p4_ticks;
