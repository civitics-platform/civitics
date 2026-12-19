-- =============================================================================
-- scripts/fix1516-read-push.sql — FIX-1516 (cc-442 R1): the push of
-- 20261219003000_fix1516_1_canary_judges_on_what_starts_a_pipeline.sql and
-- 20261219004000_fix1516_2_fec_bulk_declared_crs_row_deleted.sql, read before
-- it and after it, and the canary's runs on either side.
-- READ-ONLY. ONE statement, one jsonb_pretty row. No literal instant: it
-- re-runs as it stands.
--
--   node scripts/db-query.mjs --prod --timeout 30s --file scripts/fix1516-read-push.sql
--   node scripts/db-query.mjs --local --file scripts/fix1516-read-push.sql
--
-- The keys:
--   md5             md5(prosrc) of check_rollup_freshness(text, integer),
--                   list_scheduled_rollup_pipelines(integer) and
--                   check_rollup_freshness_batch, keyed by signature
--   head            supabase_migrations.schema_migrations: max(version), count(*)
--   override_rows   the rollup_watch_overrides rows of congress_crs_summaries and
--                   fec_bulk, whole (null = no row)
--   list            list_scheduled_rollup_pipelines() whole, called ONCE (f,
--                   MATERIALIZED); by_source counts its pipelines by
--                   cadence_source
--   items / batch   check_rollup_freshness_batch over the canary's own items
--                   built from that answer, as canary-check.ts builds them
--                   (mapRollupRegistry: max(1, round(report_after_hours, else
--                   48))), in the shape file 1's fix1516_before uses
--   would_raise     DERIVED, not a canary run: from each entry and its batch
--                   answer, the rollup: conditions a canary run at this instant
--                   would raise (canary-check.ts fetchRollupFreshness: reports =
--                   stale and a report threshold and neither held nor retired;
--                   escalates = an escalate threshold, neither held nor retired,
--                   and hours_since_complete NULL or past it), each with its
--                   tier, hours, thresholds, clock_at / clock_source
--   gha_registry    every job_registry row with runner = 'github_actions', whole
--   canary_newest3  the newest three canary_check rows: id, started_at,
--                   completed_at, status, the rollup_registry stamp, the
--                   rollup_freshness length, every rollup: condition whole
--
-- Ranges: data_sync_log (pipeline, started_at) for the canary's rows; the list
-- and the batch are the functions' own cost (about 1 s on prod, cc-394).
-- =============================================================================

WITH f AS MATERIALIZED (SELECT public.list_scheduled_rollup_pipelines() AS a),
i AS MATERIALIZED (
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'pipeline', e->>'pipeline',
           'cadence_hours', GREATEST(1, round(COALESCE((e->>'report_after_hours')::numeric, 48)))::int)
         ORDER BY e->>'pipeline'), '[]'::jsonb) AS items
    FROM f, jsonb_array_elements(f.a->'pipelines') e
),
b AS MATERIALIZED (SELECT public.check_rollup_freshness_batch(i.items) AS batch FROM i),
j AS (
  SELECT e AS el, x AS fr,
         (x->>'stale')::boolean IS TRUE AS stale,
         (e->>'held')::boolean IS TRUE OR x->>'status' = 'held' AS held,
         (e->>'retired')::boolean IS TRUE OR x->>'status' = 'retired' AS retired,
         (e->>'report_after_hours')::numeric AS rep,
         (e->>'escalate_after_hours')::numeric AS esc,
         (x->>'hours_since_complete')::numeric AS hrs
    FROM f, b,
         jsonb_array_elements(f.a->'pipelines') e
         JOIN jsonb_array_elements(b.batch) x ON x->>'pipeline' = e->>'pipeline'
),
w AS (
  SELECT j.*,
         j.stale AND j.rep IS NOT NULL AND NOT j.held AND NOT j.retired AS reports,
         CASE WHEN j.esc IS NULL OR j.held OR j.retired THEN false
              WHEN j.hrs IS NULL THEN true
              ELSE j.hrs > j.esc END AS escalates
    FROM j
),
c AS (
  SELECT l.id, l.started_at, l.completed_at, l.status, l.metadata
    FROM public.data_sync_log l
   WHERE l.pipeline = 'canary_check'
   ORDER BY l.started_at DESC
   LIMIT 3
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'md5', (SELECT jsonb_object_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', md5(p.prosrc))
            FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('check_rollup_freshness', 'list_scheduled_rollup_pipelines', 'check_rollup_freshness_batch')),
  'head', (SELECT jsonb_build_object('version', max(m.version), 'count', count(*))
             FROM supabase_migrations.schema_migrations m),
  'override_rows', (SELECT jsonb_object_agg(p.pipeline,
                             (SELECT to_jsonb(o) FROM public.rollup_watch_overrides o WHERE o.pipeline = p.pipeline))
                      FROM unnest(ARRAY['congress_crs_summaries', 'fec_bulk']::text[]) AS p(pipeline)),
  'pipeline_count', (SELECT jsonb_array_length(f.a->'pipelines') FROM f),
  'by_source', (SELECT jsonb_object_agg(s.src, s.n)
                  FROM (SELECT COALESCE(e->>'cadence_source', 'null') AS src, count(*) AS n
                          FROM f, jsonb_array_elements(f.a->'pipelines') e GROUP BY 1) s),
  'would_raise', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                             'key', 'rollup:' || (w.el->>'pipeline'),
                             'tier', CASE WHEN w.escalates THEN 'escalate' ELSE 'report' END,
                             'hours_since_complete', w.hrs,
                             'status', w.fr->>'status',
                             'clock_at', w.fr->'clock_at', 'clock_source', w.fr->'clock_source',
                             'cadence', w.el->'cadence_hours', 'cadence_source', w.el->'cadence_source',
                             'report_after_hours', w.rep, 'escalate_after_hours', w.esc)
                           ORDER BY w.el->>'pipeline')
                            FROM w WHERE w.reports OR w.escalates), '[]'::jsonb),
  'list', (SELECT f.a FROM f),
  'items', (SELECT i.items FROM i),
  'batch', (SELECT b.batch FROM b),
  'gha_registry', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.job)
                     FROM public.job_registry r WHERE r.runner = 'github_actions'),
  'canary_newest3', (SELECT jsonb_agg(jsonb_build_object(
                        'id', c.id, 'started_at', c.started_at, 'completed_at', c.completed_at, 'status', c.status,
                        'rollup_registry', c.metadata->'rollup_registry',
                        'rollup_freshness_length', jsonb_array_length(COALESCE(c.metadata->'rollup_freshness', '[]'::jsonb)),
                        'rollup_conditions', COALESCE((SELECT jsonb_agg(x.cond ORDER BY x.ord)
                                                         FROM jsonb_array_elements(COALESCE(c.metadata->'conditions', '[]'::jsonb))
                                                              WITH ORDINALITY AS x(cond, ord)
                                                        WHERE x.cond->>'key' LIKE 'rollup:%'), '[]'::jsonb))
                      ORDER BY c.started_at DESC) FROM c)
)) AS fix1516_read_push;
