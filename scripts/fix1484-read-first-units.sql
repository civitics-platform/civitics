-- =============================================================================
-- FIX-1484 (cc-364 Item 1) — READ the first crawl units on the new bodies
-- (20261203002000 / 003000 / 004000, pushed 01:12:22Z 12-05). Read-only; three
-- statements, each one jsonb_pretty row, each under the --timeout bound.
--
-- (a) the state: the six pinned md5s and proconfig; the migration head and
--     count; ec_crawl's five dials, cooldown_waived_close and skips; fe_crawl's
--     skips; the accumulator (entity_connections_rebuild_written); every
--     vacuum_request:% row; the ec-crawl, fe-crawl and ec-vacuum-analyze
--     registry rows; dispatcher_hold; platform_dials; entity_connections' dead
--     tuples, trigger (dispatch_one_unit's own expression) and last vacuum.
-- (b) the units: every entity_connections_rebuild row started at or after
--     03:21:00Z 12-05 (the end of the old body's 6 h rest), oldest first —
--     status, wall, whether it closed a cycle (complete, no next_arm), its
--     next_due_at, the rest it wrote (next_due_at − completed_at) beside the
--     pace (min(max(pace_factor × wall, pace_min), pace_max) from ec_crawl as
--     read), and each unit object's name, seconds, rows and written. Beside
--     them: fe-crawl's units (financial_entity_totals_refresh) since 01:12Z,
--     any ec/fe overlap, and the minutes since 03:21Z with a crawl unit live.
-- (c) the ticks: dispatch_log rows since 03:15Z 12-05 whose job or reason
--     names ec-crawl or fe-crawl (the reason whole); every skipped and error
--     row since 01:12Z 12-05; the decisions since 01:12Z counted.
--
-- Every range is a literal floor on an indexed column: data_sync_log
-- (pipeline, started_at DESC), dispatch_log (ticked_at DESC).
--
-- Run, from the primary checkout:
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/fix1484-read-first-units.sql
-- =============================================================================

-- (a) the state
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'md5', (SELECT jsonb_object_agg(p.proname, md5(p.prosrc))
            FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('dispatch_one_unit', 'crawl_gate', 'run_entity_connections_rebuild',
                               'get_dispatcher_status', 'box_is_saturated', 'prod_op_gate')),
  'proconfig', (SELECT jsonb_object_agg(p.proname, p.proconfig)
                  FROM pg_proc p
                 WHERE p.pronamespace = 'public'::regnamespace
                   AND p.proname IN ('dispatch_one_unit', 'crawl_gate', 'run_entity_connections_rebuild')),
  'head', (SELECT jsonb_build_object('version', max(version), 'count', count(*))
             FROM supabase_migrations.schema_migrations),
  'ec_crawl', (SELECT jsonb_build_object(
                        'pace_factor', value->'pace_factor', 'pace_min_minutes', value->'pace_min_minutes',
                        'pace_max_minutes', value->'pace_max_minutes',
                        'waive_cooldown_on_landing', value->'waive_cooldown_on_landing',
                        'vacuum_request_min_writes', value->'vacuum_request_min_writes',
                        'min_cycle_interval_minutes', value->'min_cycle_interval_minutes',
                        'cooldown_waived_close', value->'cooldown_waived_close',
                        'skips', value->'skips',
                        'keys', (SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(value) k),
                        'updated_at', updated_at)
                 FROM public.pipeline_state WHERE key = 'ec_crawl'),
  'fe_crawl', (SELECT jsonb_build_object('skips', value->'skips', 'updated_at', updated_at)
                 FROM public.pipeline_state WHERE key = 'fe_crawl'),
  'accumulator', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                    FROM public.pipeline_state WHERE key = 'entity_connections_rebuild_written'),
  'vacuum_requests', (SELECT jsonb_agg(jsonb_build_object('key', key, 'value', value, 'updated_at', updated_at) ORDER BY key)
                        FROM public.pipeline_state WHERE key LIKE 'vacuum_request:%'),
  'ec_cursor', (SELECT jsonb_build_object('key', key, 'value', value, 'updated_at', updated_at)
                  FROM public.pipeline_state WHERE key = 'entity_connections_rebuild_cursor'),
  'stats_progress', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                       FROM public.pipeline_state WHERE key = 'entity_connection_stats_progress'),
  'registry', (SELECT jsonb_agg(to_jsonb(j) ORDER BY j.job)
                 FROM public.job_registry j WHERE j.job IN ('ec-crawl', 'fe-crawl', 'ec-vacuum-analyze')),
  'dispatcher_hold', (SELECT jsonb_build_object('value', value, 'updated_at', updated_at)
                        FROM public.pipeline_state WHERE key = 'dispatcher_hold'),
  'platform_dials', (SELECT jsonb_agg(to_jsonb(d)) FROM public.platform_dials d),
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
             'reloptions', c.reloptions,
             'last_vacuum', s.last_vacuum, 'last_autovacuum', s.last_autovacuum,
             'last_analyze', s.last_analyze, 'last_autoanalyze', s.last_autoanalyze,
             'n_tup_ins', s.n_tup_ins, 'n_tup_upd', s.n_tup_upd, 'n_tup_del', s.n_tup_del)
      FROM pg_class c
      LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
     WHERE c.oid = 'public.entity_connections'::regclass)
)) AS state;

-- (b) the units
WITH cfg AS (
  SELECT (value->>'pace_factor')::numeric AS f,
         (value->>'pace_min_minutes')::numeric * 60 AS lo,
         (value->>'pace_max_minutes')::numeric * 60 AS hi
    FROM public.pipeline_state WHERE key = 'ec_crawl'
), ec AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.error_message, l.metadata,
         EXTRACT(epoch FROM (l.completed_at - l.started_at)) AS wall
    FROM public.data_sync_log l
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= '2026-12-05T03:21:00Z'
), fe AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.error_message,
         l.metadata->>'skip_reason' AS skip_reason
    FROM public.data_sync_log l
   WHERE l.pipeline = 'financial_entity_totals_refresh'
     AND l.started_at >= '2026-12-05T01:12:00Z'
), live AS (
  SELECT 'ec' AS crawl, started_at, COALESCE(completed_at, now()) AS ended_at FROM ec WHERE status <> 'skipped'
  UNION ALL
  SELECT 'fe', started_at, COALESCE(completed_at, now()) FROM fe WHERE status <> 'skipped'
), minutes AS (
  SELECT m FROM generate_series(timestamptz '2026-12-05T03:21:00Z', date_trunc('minute', now()) - interval '1 minute', interval '1 minute') m
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'pace', (SELECT jsonb_build_object('factor', f, 'min_s', lo, 'max_s', hi) FROM cfg),
  'ec_units', (SELECT jsonb_agg(jsonb_build_object(
      'id', left(ec.id::text, 8), 'started_at', ec.started_at, 'completed_at', ec.completed_at,
      'status', ec.status, 'wall_s', round(ec.wall::numeric, 3),
      'closed', ec.status = 'complete' AND ec.metadata->>'next_arm' IS NULL,
      'next_arm', ec.metadata->>'next_arm',
      'next_due_at', ec.metadata->>'next_due_at',
      'rest_s', round(EXTRACT(epoch FROM ((ec.metadata->>'next_due_at')::timestamptz - ec.completed_at))::numeric, 3),
      'pace_s', round(LEAST(GREATEST(cfg.f * ec.wall, cfg.lo), cfg.hi)::numeric, 3),
      'cycle_started_at', ec.metadata->>'cycle_started_at',
      'units_run', ec.metadata->'units_run', 'unit_capped', ec.metadata->'unit_capped',
      'backoff_tripped', ec.metadata->'backoff_tripped', 'budget_exhausted', ec.metadata->'budget_exhausted',
      'canceled', ec.metadata->'canceled', 'cancel_detail', ec.metadata->'cancel_detail',
      'skip_reason', ec.metadata->'skip_reason', 'error_message', ec.error_message,
      'arms_banked', ec.metadata->'arms_banked', 'gated_arms', ec.metadata->'gated_arms',
      'edges_total', ec.metadata->'edges_total', 'stats_upserted', ec.metadata->'stats_upserted',
      'units', (SELECT jsonb_agg(jsonb_build_object('unit', e->>'unit', 'seconds', e->'seconds',
                                                     'rows', e->'rows', 'written', e->'written'))
                  FROM jsonb_array_elements(COALESCE(ec.metadata->'units', '[]'::jsonb)) e))
      ORDER BY ec.started_at) FROM ec CROSS JOIN cfg),
  'fe_units', (SELECT jsonb_agg(jsonb_build_object('id', left(fe.id::text, 8), 'started_at', fe.started_at,
                                                   'completed_at', fe.completed_at, 'status', fe.status,
                                                   'skip_reason', fe.skip_reason, 'error_message', fe.error_message)
                                ORDER BY fe.started_at) FROM fe),
  'overlap', (SELECT jsonb_agg(jsonb_build_object('ec', a.started_at, 'fe', b.started_at))
                FROM live a JOIN live b ON a.crawl = 'ec' AND b.crawl = 'fe'
                 AND a.started_at < b.ended_at AND b.started_at < a.ended_at),
  'duty', (SELECT jsonb_build_object(
             'minutes', count(*),
             'ec_live', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM live WHERE crawl = 'ec' AND started_at < m + interval '1 minute' AND ended_at > m)),
             'fe_live', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM live WHERE crawl = 'fe' AND started_at < m + interval '1 minute' AND ended_at > m)),
             'either_live', count(*) FILTER (WHERE EXISTS (SELECT 1 FROM live WHERE started_at < m + interval '1 minute' AND ended_at > m)),
             'ec_live_s', (SELECT round(sum(EXTRACT(epoch FROM (ended_at - GREATEST(started_at, timestamptz '2026-12-05T03:21:00Z'))))::numeric, 1)
                             FROM live WHERE crawl = 'ec'))
             FROM minutes)
)) AS units;

-- (c) the ticks
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'crawl_ticks', (SELECT jsonb_agg(jsonb_build_object('ticked_at', x.ticked_at, 'decision', x.decision, 'job', x.job,
                                                      'reason', x.reason, 'armed_for', x.armed_for, 'armed_jobid', x.armed_jobid,
                                                      'unit_ms', x.unit_ms, 'unit_rows', x.unit_rows, 'live_units', x.live_units)
                                   ORDER BY x.ticked_at, x.id)
                    FROM public.dispatch_log x
                   WHERE x.ticked_at >= '2026-12-05T03:15:00Z'
                     AND (x.job IN ('ec-crawl', 'fe-crawl') OR x.reason ~ '(ec|fe)-crawl')),
  'skipped_or_error', (SELECT jsonb_agg(jsonb_build_object('ticked_at', x.ticked_at, 'decision', x.decision, 'job', x.job,
                                                           'reason', x.reason, 'box', x.box)
                                        ORDER BY x.ticked_at, x.id)
                         FROM public.dispatch_log x
                        WHERE x.ticked_at >= '2026-12-05T01:12:00Z'
                          AND x.decision IN ('skipped', 'error')),
  'by_decision', (SELECT jsonb_object_agg(d, n) FROM (
                    SELECT x.decision AS d, count(*) AS n
                      FROM public.dispatch_log x
                     WHERE x.ticked_at >= '2026-12-05T01:12:00Z'
                     GROUP BY 1) t)
)) AS ticks;
