-- =============================================================================
-- scripts/fix1521-read-keys.sql — FIX-1521 (cc-438 K1): every vacuum_left:<job>
-- key beside the reap that wrote it, since the push of
-- 20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql.
-- READ-ONLY. ONE statement (R2), one jsonb_pretty row. Its one fixed instant is
-- the push's claim end, 2026-12-18T06:47:09Z (cc-435); nothing else in the file
-- names a date, so it re-runs as it stands.
--
--   node scripts/db-query.mjs --prod --timeout 15s --file <abs path>/scripts/fix1521-read-keys.sql
--   node scripts/db-query.mjs --local --file scripts/fix1521-read-keys.sql
-- Rehearse with --local first: an empty result is a pass, an error is not.
--
-- The keys:
--   reaps      every dispatch_log row with decision 'reaped', an armed_jobid, a
--              job among the `dead_tuples > ` registry rows and ticked_at at or
--              after the push: id, ticked_at, job, the reason whole, and
--              newest_succeeded (true on the job's newest row whose reason
--              starts `succeeded`).
--   jobs       each `dead_tuples` registry row: its reaps since the push, its
--              succeeded ones, the newest succeeded instant, and has_key.
--   keys       every pipeline_state key LIKE 'vacuum\_left:%', value whole, with
--              at_is_newest_reap (the key's at equals the job's newest succeeded
--              reap's ticked_at), over_by_its_numbers (n_dead_tup >= line from
--              the key's own fields), suffix_on_reap (that reap's reason
--              carries `; left `) and checks_agree (the first true, the other
--              two equal to the key's own `over`).
--   counts     succeeded reaps since the push; jobs with one; jobs with a key;
--              keys; keys whose three checks agree; keys with over true;
--              dispatch_log rows with decision 'error' since the push.
--   errors     those error rows whole (at most 20).
--   over_true  for each key whose over is true: every `armed` row of that job
--              after the key's at, whole; the table's last_vacuum /
--              last_autovacuum; its vacuum_request:<job> row whole, or null
--              (G2 at 20261218001000:1017-1021 holds such a row to its floor
--              until a later vacuum; G3: a request still arms it).
--
-- Every dispatch_log range is a literal-derived floor on ticked_at (indexed,
-- ticked_at DESC); the over_true arm reads after each key's own at.
-- =============================================================================

-- R2 every key beside its reap ----------------------------------------------------
WITH w AS (SELECT '2026-12-18T06:47:09Z'::timestamptz AS push),
reg AS MATERIALIZED (
  SELECT j.job FROM public.job_registry j WHERE j.deadline_rule LIKE 'dead_tuples > %'
),
rp AS MATERIALIZED (
  SELECT d.id, d.ticked_at, d.job, d.reason
    FROM public.dispatch_log d, w
   WHERE d.ticked_at >= w.push
     AND d.decision = 'reaped' AND d.armed_jobid IS NOT NULL
     AND d.job IN (SELECT job FROM reg)
),
newest AS (
  SELECT DISTINCT ON (rp.job) rp.job, rp.id, rp.ticked_at, rp.reason
    FROM rp WHERE rp.reason LIKE 'succeeded%'
   ORDER BY rp.job, rp.ticked_at DESC, rp.id DESC
),
k AS MATERIALIZED (
  SELECT ps.key, ps.value, ps.updated_at,
         substr(ps.key, length('vacuum_left:') + 1) AS job,
         CASE WHEN jsonb_typeof(ps.value) = 'object' THEN ps.value END AS v
    FROM public.pipeline_state ps
   WHERE ps.key LIKE 'vacuum\_left:%'
),
kc AS (
  SELECT k.key, k.value, k.updated_at, k.job, k.v,
         n.id AS reap_id, n.ticked_at AS reap_at, n.reason AS reap_reason,
         CASE WHEN jsonb_typeof(k.v->'over') = 'boolean' THEN (k.v->>'over')::boolean END AS over,
         (k.v->>'at')::timestamptz = n.ticked_at AS at_is_newest_reap,
         CASE WHEN jsonb_typeof(k.v->'n_dead_tup') = 'number' AND jsonb_typeof(k.v->'line') = 'number'
              THEN (k.v->>'n_dead_tup')::numeric >= (k.v->>'line')::numeric END AS over_by_its_numbers,
         n.reason LIKE '%; left %' AS suffix_on_reap
    FROM k LEFT JOIN newest n ON n.job = k.job
),
kd AS (
  SELECT kc.*,
         COALESCE(kc.at_is_newest_reap, false)
           AND kc.over IS NOT NULL
           AND kc.over_by_its_numbers IS NOT DISTINCT FROM kc.over
           AND kc.suffix_on_reap IS NOT DISTINCT FROM kc.over AS checks_agree
    FROM kc
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'push', (SELECT push FROM w),
  'reaps', (SELECT jsonb_agg(jsonb_build_object(
       'id', rp.id, 'ticked_at', rp.ticked_at, 'job', rp.job, 'reason', rp.reason,
       'newest_succeeded', rp.id IS NOT DISTINCT FROM (SELECT n.id FROM newest n WHERE n.job = rp.job))
     ORDER BY rp.ticked_at, rp.id) FROM rp),
  'jobs', (SELECT jsonb_agg(jsonb_build_object(
       'job', g.job,
       'reaps', (SELECT count(*) FROM rp WHERE rp.job = g.job),
       'succeeded', (SELECT count(*) FROM rp WHERE rp.job = g.job AND rp.reason LIKE 'succeeded%'),
       'newest_succeeded_at', (SELECT n.ticked_at FROM newest n WHERE n.job = g.job),
       'has_key', EXISTS (SELECT 1 FROM k WHERE k.job = g.job))
     ORDER BY g.job) FROM reg g),
  'keys', (SELECT jsonb_agg(jsonb_build_object(
       'key', kd.key, 'value', kd.value, 'updated_at', kd.updated_at,
       'reap_id', kd.reap_id, 'reap_at', kd.reap_at, 'reap_reason', kd.reap_reason,
       'at_is_newest_reap', kd.at_is_newest_reap, 'over', kd.over,
       'over_by_its_numbers', kd.over_by_its_numbers, 'suffix_on_reap', kd.suffix_on_reap,
       'checks_agree', kd.checks_agree)
     ORDER BY kd.v->>'at', kd.key) FROM kd),
  'counts', jsonb_build_object(
       'succeeded_reaps', (SELECT count(*) FROM rp WHERE rp.reason LIKE 'succeeded%'),
       'jobs_with_succeeded_reap', (SELECT count(*) FROM newest),
       'jobs_with_key', (SELECT count(DISTINCT k.job) FROM k WHERE k.job IN (SELECT job FROM reg)),
       'keys', (SELECT count(*) FROM k),
       'keys_checks_agree', (SELECT count(*) FROM kd WHERE kd.checks_agree),
       'keys_over_true', (SELECT count(*) FROM kd WHERE kd.over),
       'jobs_with_succeeded_reap_no_key', (SELECT jsonb_agg(n.job ORDER BY n.job) FROM newest n
                                            WHERE NOT EXISTS (SELECT 1 FROM k WHERE k.job = n.job)),
       'errors_since_push', (SELECT count(*) FROM public.dispatch_log d, w
                              WHERE d.ticked_at >= w.push AND d.decision = 'error')),
  'errors', (SELECT jsonb_agg(to_jsonb(e) ORDER BY e.ticked_at, e.id)
               FROM (SELECT d.* FROM public.dispatch_log d, w
                      WHERE d.ticked_at >= w.push AND d.decision = 'error'
                      ORDER BY d.ticked_at, d.id LIMIT 20) e),
  'over_true', (SELECT jsonb_agg(jsonb_build_object(
       'key', kd.key, 'at', kd.v->>'at',
       'armed_after', (SELECT jsonb_agg(to_jsonb(d) ORDER BY d.ticked_at, d.id)
                         FROM public.dispatch_log d
                        WHERE d.ticked_at > (kd.v->>'at')::timestamptz
                          AND d.job = kd.job AND d.decision = 'armed'),
       'last_vacuum', s.last_vacuum, 'last_autovacuum', s.last_autovacuum,
       'request', (SELECT jsonb_build_object('value', q.value, 'updated_at', q.updated_at)
                     FROM public.pipeline_state q WHERE q.key = 'vacuum_request:' || kd.job))
     ORDER BY kd.key)
     FROM kd
     LEFT JOIN pg_stat_user_tables s ON s.schemaname || '.' || s.relname = kd.v->>'rel'
    WHERE kd.over)
)) AS r2_keys;
