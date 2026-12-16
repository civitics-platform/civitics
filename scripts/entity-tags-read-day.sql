-- =============================================================================
-- cc-419 Item 5 — READ what writes entity_tags each day, and the table now.
-- Read-only; two statements, each one jsonb_pretty row. Nothing here judges or
-- changes the tagger, the vacuum row or a vacuum_request key.
--
-- The question (cc-408 C1 / C2): the canary reads entity_tags' visibility map
-- at ~40 % all-visible on each 05:00Z run and 100 % after
-- entity-tags-vacuum-analyze (armed ~07:49Z, rule `dead_tuples > 60% of trigger
-- + floor 24 hours`, 20261108004000). From the tree: the nightly's rule tagger
-- (`tag_rules`, packages/data/src/pipelines/tags/rules.ts) is an authoritative
-- rebuild, three clear-then-upsert transactions (proposals, officials,
-- financial entities), and the daily / weekly `run_rule_taggers` procedure
-- merges its categories (only changed rows move).
--
--   E1 the day, window w.lo → w.hi: every data_sync_log row of tag_rules
--      (start, end, seconds, status, its counts whole) and of run_rule_taggers
--      (the pg_cron procedure, same shape); every dispatch_log row that arms or
--      reaps entity-tags-vacuum-analyze (the reason whole); every canary_check
--      row with its vm_degraded:entity_tags condition (or none) and the row's
--      start; every pipeline_state key LIKE 'vacuum_request:entity-tags%'.
--   E2 entity_tags now: relpages, relallvisible, reloptions; pg_stat_user_tables'
--      counters (ins / upd / del / hot_upd, live / dead, mod since analyze, ins
--      since vacuum, the four last-vacuum / analyze instants and their counts);
--      rows by generated_by from pg_stats' most-common values x reltuples (no
--      table scan); the heap's, the indexes' (each) and the total bytes.
--
-- To re-run: set the two literals at the top of E1. E2 names no date.
-- Run, from the primary checkout (READ ONLY is enforced by --prod):
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/entity-tags-read-day.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
-- =============================================================================

-- E1 the day ------------------------------------------------------------------
WITH w AS (SELECT '2026-12-14T00:00:00Z'::timestamptz AS lo, '2026-12-16T06:45:00Z'::timestamptz AS hi),
sl AS (
  SELECT l.pipeline, l.started_at, l.completed_at, l.status, l.rows_inserted, l.rows_updated, l.rows_failed,
         l.error_message, l.metadata
    FROM public.data_sync_log l, w
   WHERE l.pipeline IN ('tag_rules', 'run_rule_taggers')
     AND l.started_at >= w.lo AND l.started_at < w.hi
),
cn AS (
  SELECT l.started_at, l.status,
         (SELECT c FROM jsonb_array_elements(COALESCE(l.metadata->'conditions', '[]'::jsonb)) c
           WHERE c->>'key' = 'vm_degraded:entity_tags' LIMIT 1) AS cond
    FROM public.data_sync_log l, w
   WHERE l.pipeline = 'canary_check' AND l.started_at >= w.lo AND l.started_at < w.hi
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'window', (SELECT jsonb_build_object('lo', lo, 'hi', hi) FROM w),
  'sync_rows', (SELECT jsonb_agg(jsonb_build_object(
       'pipeline', pipeline, 'started_at', started_at, 'completed_at', completed_at,
       's', round(EXTRACT(epoch FROM completed_at - started_at)::numeric, 1), 'status', status,
       'rows_inserted', rows_inserted, 'rows_updated', rows_updated, 'rows_failed', rows_failed,
       'error', left(error_message, 200), 'metadata', metadata) ORDER BY started_at) FROM sl),
  'vacuum_arms_and_reaps', (SELECT jsonb_agg(jsonb_build_object('ticked_at', x.ticked_at, 'decision', x.decision,
                                                                'reason', x.reason, 'armed_jobid', x.armed_jobid,
                                                                'unit_ms', x.unit_ms) ORDER BY x.ticked_at, x.id)
                              FROM public.dispatch_log x, w
                             WHERE x.ticked_at >= w.lo AND x.ticked_at < w.hi
                               AND x.job = 'entity-tags-vacuum-analyze' AND x.decision IN ('armed', 'reaped')),
  'canary_rows', (SELECT jsonb_agg(jsonb_build_object('started_at', started_at, 'status', status,
                                                      'tier', cond->>'tier', 'detail', cond->>'detail') ORDER BY started_at) FROM cn),
  'vacuum_request_keys', (SELECT jsonb_agg(jsonb_build_object('key', key, 'value', value, 'updated_at', updated_at))
                            FROM public.pipeline_state WHERE key LIKE 'vacuum_request:entity-tags%')
)) AS e1_day;

-- E2 the table now ------------------------------------------------------------
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', now(),
  'class', (SELECT jsonb_build_object('relpages', c.relpages, 'relallvisible', c.relallvisible,
                                      'allvisible_frac', round(c.relallvisible::numeric / NULLIF(c.relpages, 0), 4),
                                      'reltuples', c.reltuples, 'reloptions', c.reloptions)
              FROM pg_class c WHERE c.oid = 'public.entity_tags'::regclass),
  'stats', (SELECT jsonb_build_object(
                'n_tup_ins', s.n_tup_ins, 'n_tup_upd', s.n_tup_upd, 'n_tup_del', s.n_tup_del, 'n_tup_hot_upd', s.n_tup_hot_upd,
                'n_live_tup', s.n_live_tup, 'n_dead_tup', s.n_dead_tup,
                'n_mod_since_analyze', s.n_mod_since_analyze, 'n_ins_since_vacuum', s.n_ins_since_vacuum,
                'last_vacuum', s.last_vacuum, 'last_autovacuum', s.last_autovacuum,
                'last_analyze', s.last_analyze, 'last_autoanalyze', s.last_autoanalyze,
                'vacuum_count', s.vacuum_count, 'autovacuum_count', s.autovacuum_count,
                'analyze_count', s.analyze_count, 'autoanalyze_count', s.autoanalyze_count)
              FROM pg_stat_user_tables s WHERE s.relid = 'public.entity_tags'::regclass),
  'generated_by_mcv', (SELECT jsonb_build_object(
                'vals', st.most_common_vals::text, 'freqs', st.most_common_freqs::text,
                'null_frac', st.null_frac, 'n_distinct', st.n_distinct,
                'rows_est', (SELECT jsonb_object_agg(v, round(f * c.reltuples))
                               FROM unnest(st.most_common_vals::text::text[], st.most_common_freqs) AS m(v, f),
                                    pg_class c WHERE c.oid = 'public.entity_tags'::regclass))
              FROM pg_stats st
             WHERE st.schemaname = 'public' AND st.tablename = 'entity_tags' AND st.attname = 'generated_by'),
  'bytes', jsonb_build_object(
      'heap', pg_relation_size('public.entity_tags'::regclass),
      'indexes', pg_indexes_size('public.entity_tags'::regclass),
      'total', pg_total_relation_size('public.entity_tags'::regclass),
      'each_index', (SELECT jsonb_object_agg(i.indexrelid::regclass::text, pg_relation_size(i.indexrelid))
                       FROM pg_index i WHERE i.indrelid = 'public.entity_tags'::regclass))
)) AS e2_table;
