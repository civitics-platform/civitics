-- =============================================================================
-- FIX-1484 (cc-366 Item 1) — READ the first crawl pass after a landing on the
-- pace (20261203002000 / 003000 / 004000): every cycle and unit in a window,
-- each rest beside its wall's formula, the waiver at the close, the vacuum on
-- request, `written`, the 25-minute ceiling, and the ticks. Read-only; four
-- statements, each one jsonb_pretty row.
--
-- Written for Saturday 12-05's landing (cc-366). Monday's records re-run it for
-- Sunday 12-06's landing: set the two literals at the top of EACH statement
-- (`w.lo` / `w.hi`; the same pair in all four), e.g. '2026-12-06T20:00:00Z' and
-- the read's instant, and the same pair in scripts/fix1444-read-landing-hold.sql.
-- Nothing else in the file names a date.
--
--   P1 the state: the six pinned md5s; head and count; ec_crawl and fe_crawl
--      whole; the accumulator; every vacuum_request:% row; the ec-crawl,
--      fe-crawl and ec-vacuum-analyze registry rows whole; dispatcher_hold;
--      platform_dials; pg_postmaster_start_time(); entity_connections' dead
--      tuples, trigger, last vacuum / analyze, relpages and relallvisible.
--   P2 the cycles: every cycle with a unit started inside the window, oldest
--      first: cycle_started_at, donations_target_at, first unit's start, the
--      close (or open), units, Σ wall, Σ rows, Σ written (ins / upd / del), the
--      close's next_due_at, and the seconds from the close to the next cycle's
--      first unit.
--   P3 the units: every entity_connections_rebuild row started inside the
--      window, oldest first: status, wall, closed, next_due_at, the rest it
--      wrote beside the pace for its wall (from ec_crawl as read now), the gap
--      from the previous unit's start, the cycle's written so far, and each
--      unit object whole (name, seconds, rows, written, rate / median_rate /
--      samples where carried).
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
WITH w AS (SELECT '2026-12-05T20:00:00Z'::timestamptz AS lo, '2026-12-06T20:20:00Z'::timestamptz AS hi)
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
WITH w AS (SELECT '2026-12-05T20:00:00Z'::timestamptz AS lo, '2026-12-06T20:20:00Z'::timestamptz AS hi),
u AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.metadata,
         EXTRACT(epoch FROM (l.completed_at - l.started_at)) AS wall,
         l.metadata->>'cycle_started_at' AS cyc,
         (l.status = 'complete' AND l.metadata->>'next_arm' IS NULL) AS closed
    FROM public.data_sync_log l, w
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= w.lo AND l.started_at < w.hi
     AND l.status <> 'skipped'
), obj AS (
  SELECT u.cyc, e FROM u, jsonb_array_elements(COALESCE(u.metadata->'units', '[]'::jsonb)) e
), ob AS (
  SELECT cyc, sum(COALESCE((e->>'rows')::bigint, 0)) AS rows_sum,
         sum(COALESCE((e->'written'->>'ins')::bigint, 0)) AS ins,
         sum(COALESCE((e->'written'->>'upd')::bigint, 0)) AS upd,
         sum(COALESCE((e->'written'->>'del')::bigint, 0)) AS del
    FROM obj GROUP BY cyc
), cy AS (
  SELECT u.cyc, min(u.started_at) AS first_start, count(*) AS units,
         round(sum(u.wall)::numeric, 1) AS wall_sum,
         max(u.metadata->>'donations_target_at') AS donations_target_at,
         (SELECT c.completed_at FROM u c WHERE c.cyc IS NOT DISTINCT FROM u.cyc AND c.closed ORDER BY c.started_at DESC LIMIT 1) AS closed_at,
         (SELECT c.metadata->>'next_due_at' FROM u c WHERE c.cyc IS NOT DISTINCT FROM u.cyc AND c.closed ORDER BY c.started_at DESC LIMIT 1) AS close_next_due_at,
         count(*) FILTER (WHERE u.closed) AS closes
    FROM u GROUP BY u.cyc
), cz AS (
  SELECT cy.*, lead(cy.first_start) OVER (ORDER BY cy.first_start) AS next_first_start FROM cy
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'cycles', (SELECT jsonb_agg(jsonb_build_object(
      'cycle_started_at', cz.cyc, 'donations_target_at', cz.donations_target_at,
      'first_unit_start', cz.first_start, 'closed_at', cz.closed_at, 'closes', cz.closes,
      'units', cz.units, 'wall_sum_s', cz.wall_sum,
      'rows_sum', ob.rows_sum, 'written', jsonb_build_object('ins', ob.ins, 'upd', ob.upd, 'del', ob.del),
      'close_next_due_at', cz.close_next_due_at,
      'close_to_next_first_unit_s', round(EXTRACT(epoch FROM (cz.next_first_start - cz.closed_at))::numeric, 1),
      'cycle_span_h', round((EXTRACT(epoch FROM (COALESCE(cz.closed_at, now()) - cz.cyc::timestamptz)) / 3600)::numeric, 2))
      ORDER BY cz.first_start)
     FROM cz LEFT JOIN ob ON ob.cyc IS NOT DISTINCT FROM cz.cyc)
)) AS p2_cycles;

-- P3 the units ------------------------------------------------------------------
WITH w AS (SELECT '2026-12-05T20:00:00Z'::timestamptz AS lo, '2026-12-06T20:20:00Z'::timestamptz AS hi),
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
), v AS (
  SELECT u.*,
         lag(u.started_at) OVER (ORDER BY u.started_at) AS prev_start,
         sum(u.wr_call) OVER (PARTITION BY u.metadata->>'cycle_started_at' ORDER BY u.started_at) AS cycle_written_cum
    FROM u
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
      'cycle_started_at', v.metadata->>'cycle_started_at',
      'donations_target_at', v.metadata->>'donations_target_at',
      'wr_call', v.wr_call, 'cycle_written_cum', v.cycle_written_cum,
      'units_run', v.metadata->'units_run', 'unit_capped', v.metadata->'unit_capped',
      'backoff_tripped', v.metadata->'backoff_tripped', 'budget_exhausted', v.metadata->'budget_exhausted',
      'canceled', v.metadata->'canceled', 'cancel_detail', v.metadata->'cancel_detail',
      'skip_reason', v.metadata->'skip_reason', 'error_message', v.error_message,
      'arms_banked', v.metadata->'arms_banked',
      'units', v.metadata->'units')
      ORDER BY v.started_at) FROM v CROSS JOIN cfg)
)) AS p3_units;

-- P4 the ticks ------------------------------------------------------------------
WITH w AS (SELECT '2026-12-05T20:00:00Z'::timestamptz AS lo, '2026-12-06T20:20:00Z'::timestamptz AS hi),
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
