-- supabase/held/fix1317_2_sweeps_take_registry_cadence.sql — FIX-1317, the sweeps file (cc-380 H3, built by cc-390)
--
-- NOT A MIGRATION YET. Held outside supabase/migrations/ beside
-- fix1317_canary_reads_job_registry.sql (file 1), so `pnpm db:push:prod`
-- (`supabase db push`, which reads supabase/migrations/ only) cannot find it.
-- The push is a later class-P prompt: a `git mv` of each into
-- supabase/migrations/, file 1 at the lower version and this file above it.
--
-- The five monthly sweeps take the registry's cadence. File 1's C5 kept their
-- rollup_watch_overrides rows at cadence_hours 744; here they give it up
-- (NULL), so list_scheduled_rollup_pipelines() reads job_registry's
-- `by … 1 * *` rule, 730 h through cron_cadence_hours() (C2). Report moves
-- 1,116 → 1,095 h and escalate 1,860 → 1,825 h on those five. A healthy
-- month's longest gap is 744 h, under both. (cc-380's prompt, H3, ruling 6 (a).)
--
-- S1 — the guard: the function is file 1's (md5 b0cf44e0…); C2 reads 730 for
--      each of the five; each row reads cadence_hours 744 with the note file
--      1 left, or already NULL with this file's note: five rows or zero.
-- S2 — one UPDATE of the five to NULL. Each note keeps its "FIX-1383 (cc-263) — "
--      prefix byte for byte (fix1383's revert finds its row by it) and says
--      the registry is the source. File 1's notes on these five are equal on
--      prod and the clone (cc-380's read), so both texts are literals here.
-- S3 — the read-back RAISEs unless the five rows read NULL with this file's
--      note; each of the five the function lists reads cadence_hours 730 and
--      cadence_source 'registry', report 1,095 / escalate 1,825 where they
--      read a number before and NULL where they read NULL (held, retired or
--      no closure); and every other pipeline's every key is equal before and
--      after.
--
-- No guard reads held_since or hold_reason (a gated push runs under the
-- session hold, cc-253). Idempotent: a second run is a NOTICE, and so is file 1
-- after this file (file 1's C5 admits this state, cc-390 R3).
-- Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql, which runs
-- BEFORE scripts/fix1317-revert-canary-reads-registry.sql.

-- ── 0. The guard on the function, and the answer before ────────────────────
DO $$
DECLARE
  v_m text;
BEGIN
  SELECT md5(prosrc) INTO v_m FROM pg_proc
   WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace
     AND pg_get_function_identity_arguments(oid) = 'p_lookback_days integer';
  IF v_m IS DISTINCT FROM 'b0cf44e02c85c128ac6a644b545a1277' THEN
    RAISE EXCEPTION '[fix1317-sweeps] list_scheduled_rollup_pipelines md5 % is not FIX-1317''s b0cf44e02c85c128ac6a644b545a1277 — file 1 (fix1317_canary_reads_job_registry) goes first', v_m;
  END IF;
  RAISE NOTICE '[fix1317-sweeps] guard: list_scheduled_rollup_pipelines %', v_m;
END $$;

DROP TABLE IF EXISTS pg_temp.fix1317_sweeps_before;
CREATE TEMP TABLE fix1317_sweeps_before AS SELECT public.list_scheduled_rollup_pipelines() AS r;

-- ── 1. The five give up 744 (S1, S2) ───────────────────────────────────────
-- (pipeline, the note file 1 left at 744, the note this file writes)
DO $$
DECLARE
  v_bad text;
  v_n   int;
BEGIN
  WITH want(pipeline, was_note, note) AS (VALUES
    ('donation_edge_orphan_sweep',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 11 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep declaration row: its cadence is job_registry''s `by 30 11 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_party_rollup_orphan_sweep',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep declaration row: its cadence is job_registry''s `by 0 13 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_rollup_orphan_sweep',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep declaration row: its cadence is job_registry''s `by 30 12 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connection_stats_orphan_sweep',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep declaration row: its cadence is job_registry''s `by 30 13 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('financial_entity_totals_reconcile',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile declaration row: its cadence is job_registry''s `by 0 12 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql')
  ), registry AS (
      SELECT j.pipeline,
             trim_scale(ROUND(min(
               CASE
                 WHEN j.deadline_rule ~ '^by\s'
                   THEN public.cron_cadence_hours(substring(j.deadline_rule FROM '^by\s+(.+)$'))
                 WHEN j.deadline_rule ~* '^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'
                   THEN EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\s+(.+)$')::interval) / 3600.0
               END)::numeric, 2)) AS registry_h
      FROM public.job_registry j
      WHERE j.runner = 'pg_cron' AND j.pipeline IS NOT NULL
      GROUP BY j.pipeline
  )
  SELECT string_agg(format('%s (cadence %s, note md5 %s, registry %s%s)', w.pipeline,
                           CASE WHEN o.pipeline IS NULL THEN 'no row' ELSE COALESCE(o.cadence_hours::text, 'NULL') END,
                           COALESCE(left(md5(o.note), 8), '-'), COALESCE(rg.registry_h::text, 'none'),
                           CASE WHEN o.retired_at IS NOT NULL THEN ', retired' ELSE '' END), '; ' ORDER BY w.pipeline)
    INTO v_bad
    FROM want w
    LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = w.pipeline
    LEFT JOIN registry rg ON rg.pipeline = w.pipeline
   WHERE rg.registry_h IS DISTINCT FROM 730
      OR o.pipeline IS NULL
      OR o.retired_at IS NOT NULL
      OR NOT ((o.cadence_hours IS NOT DISTINCT FROM 744 AND o.note = w.was_note)
              OR (o.cadence_hours IS NULL AND o.note = w.note));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '[fix1317-sweeps] neither the row file 1 left nor this file''s state: % — read the rows and the registry, then rebuild', v_bad;
  END IF;

  WITH want(pipeline, was_note, note) AS (VALUES
    ('donation_edge_orphan_sweep',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 11 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donation-edge-orphan-sweep declaration row: its cadence is job_registry''s `by 30 11 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:07Z, complete 99.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_party_rollup_orphan_sweep',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donor-party-rollup-orphan-sweep declaration row: its cadence is job_registry''s `by 0 13 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:17Z, complete 200.6 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('donor_rollup_orphan_sweep',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — donor-rollup-orphan-sweep declaration row: its cadence is job_registry''s `by 30 12 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:11Z, complete 146.0 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('entity_connection_stats_orphan_sweep',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 30 13 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — entity-connection-stats-orphan-sweep declaration row: its cadence is job_registry''s `by 30 13 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:23Z, complete 67.4 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql'),
    ('financial_entity_totals_reconcile',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile cadence row: 744 h is the canary''s monthly cadence (report 1,116 h, escalate 1,860 h) and stays until Craig rules on it. It is not a copy: job_registry''s `by 0 12 1 * *` reads 730 h through cron_cadence_hours() (1,095 / 1,825 h), and this row comes first (FIX-1317, cc-371). Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-canary-reads-registry.sql (this note), scripts/fix1383-revert-convert-five-sweeps-holds.sql',
     'FIX-1383 (cc-263) — financial-entity-totals-reconcile declaration row: its cadence is job_registry''s `by 0 12 1 * *`, 730 h through cron_cadence_hours() (report 1,095 h, escalate 1,825 h), read by the canary since FIX-1317''s sweeps file (cc-390), so cadence_hours is NULL and the row stays for a hold or a retirement. Converted on the first dispatched run (the 11-01 slot, armed 11-07 01:09Z, complete 583.5 s, rows 0) and the rate verdict (no rated rows). Revert: scripts/fix1317-revert-sweeps-registry-cadence.sql (this note), then scripts/fix1317-revert-canary-reads-registry.sql, then scripts/fix1383-revert-convert-five-sweeps-holds.sql')
  )
  UPDATE public.rollup_watch_overrides o
     SET cadence_hours = NULL,
         note          = w.note,
         updated_at    = now()
    FROM want w
   WHERE o.pipeline = w.pipeline
     AND o.cadence_hours = 744
     AND o.note = w.was_note
     AND o.retired_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n NOT IN (0, 5) THEN
    RAISE EXCEPTION '[fix1317-sweeps] touched % of the five sweeps, expected 5 (or 0 when all five already read the registry)', v_n;
  END IF;
  RAISE NOTICE '[fix1317-sweeps] % of the five sweeps gave up 744 for the registry''s cadence', v_n;
END $$;

-- ── 2. Read-back (S3) ──────────────────────────────────────────────────────
DO $$
DECLARE
  c_five    CONSTANT text[] := ARRAY['donation_edge_orphan_sweep', 'donor_party_rollup_orphan_sweep', 'donor_rollup_orphan_sweep', 'entity_connection_stats_orphan_sweep', 'financial_entity_totals_reconcile'];
  c_moving  CONSTANT text[] := ARRAY['cadence_hours', 'cadence_source', 'report_after_hours', 'escalate_after_hours'];
  v_missing text[] := '{}';
  v_m       text;
  v_before  jsonb;
  v_after   jsonb;
  v_listed  text[] := '{}';
  e         record;
  v_n       int;
BEGIN
  SELECT md5(prosrc) INTO v_m FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace;
  IF v_m IS DISTINCT FROM 'b0cf44e02c85c128ac6a644b545a1277' THEN
    v_missing := v_missing || format('md5 %s, expected b0cf44e02c85c128ac6a644b545a1277', v_m);
  END IF;
  SELECT count(*) INTO v_n FROM public.rollup_watch_overrides
   WHERE cadence_hours IS NULL
     AND (pipeline, md5(note)) IN (('donation_edge_orphan_sweep', '7a2a7e752308b2507e8d9ea670e3f992'), ('donor_party_rollup_orphan_sweep', 'a4fa9d45bcdcb6a1f5e376babe7bb115'), ('donor_rollup_orphan_sweep', '923fd5115875113ffb099d7c73fd34de'), ('entity_connection_stats_orphan_sweep', 'a2c6e4a79fed16b5bf7d50392d27e322'), ('financial_entity_totals_reconcile', 'e3326893dd46b440bb61ff48b2266fdd'));
  IF v_n <> 5 THEN v_missing := v_missing || format('%s of the five rows read NULL with this file''s note', v_n); END IF;

  SELECT r INTO v_before FROM pg_temp.fix1317_sweeps_before;
  v_after := public.list_scheduled_rollup_pipelines();
  IF (v_before->'orphans') IS DISTINCT FROM (v_after->'orphans') THEN
    v_missing := v_missing || format('orphans %s -> %s', v_before->'orphans', v_after->'orphans');
  END IF;
  FOR e IN
    SELECT COALESCE(b.el->>'pipeline', a.el->>'pipeline') AS pipeline, b.el AS was, a.el AS now
      FROM jsonb_array_elements(v_before->'pipelines') b(el)
      FULL JOIN jsonb_array_elements(v_after->'pipelines') a(el) ON a.el->>'pipeline' = b.el->>'pipeline'
  LOOP
    IF e.was IS NULL OR e.now IS NULL THEN
      v_missing := v_missing || format('%s listed %s', e.pipeline, CASE WHEN e.was IS NULL THEN 'after only' ELSE 'before only' END);
    ELSIF e.pipeline = ANY (c_five) THEN
      v_listed := v_listed || e.pipeline;
      IF (e.was - c_moving) IS DISTINCT FROM (e.now - c_moving) THEN
        v_missing := v_missing || format('%s moved: %s -> %s', e.pipeline, e.was - c_moving, e.now - c_moving);
      END IF;
      IF (e.now->>'cadence_hours')::numeric IS DISTINCT FROM 730 OR e.now->>'cadence_source' IS DISTINCT FROM 'registry' THEN
        v_missing := v_missing || format('%s reads %s from %s, expected 730 from registry', e.pipeline, e.now->>'cadence_hours', e.now->>'cadence_source');
      END IF;
      -- Each CASE in parentheses: PL/pgSQL ends an IF's condition at its first
      -- top-level THEN.
      IF (e.now->>'report_after_hours')::numeric IS DISTINCT FROM (CASE WHEN e.was->>'report_after_hours' IS NULL THEN NULL ELSE 1095 END)
         OR (e.now->>'escalate_after_hours')::numeric IS DISTINCT FROM (CASE WHEN e.was->>'escalate_after_hours' IS NULL THEN NULL ELSE 1825 END) THEN
        v_missing := v_missing || format('%s report / escalate %s / %s -> %s / %s, expected 1,095 / 1,825 or NULL as before', e.pipeline,
          e.was->>'report_after_hours', e.was->>'escalate_after_hours', e.now->>'report_after_hours', e.now->>'escalate_after_hours');
      END IF;
    ELSIF e.was IS DISTINCT FROM e.now THEN
      v_missing := v_missing || format('%s moved: %s -> %s', e.pipeline, e.was, e.now);
    END IF;
  END LOOP;

  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1317-sweeps] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1317-sweeps] read-back ok: % pipelines listed, none other moved; % of the five listed, each 730 from registry (%)',
    jsonb_array_length(v_after->'pipelines'), cardinality(v_listed), array_to_string(v_listed, ', ');
END $$;

DROP TABLE pg_temp.fix1317_sweeps_before;
