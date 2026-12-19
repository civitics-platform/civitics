-- scripts/fix1317-revert-sweeps-registry-cadence.sql — FIX-1317 (cc-390) ROLLBACK of
-- supabase/migrations/20261211002000_fix1317_2_sweeps_take_registry_cadence.sql
-- (held in supabase/held/ until cc-394): the five monthly sweeps' rollup_watch_overrides rows back to
-- cadence_hours 744 and the note file 1 left, exactly.
--   node scripts/db-query.mjs --local --file scripts/fix1317-revert-sweeps-registry-cadence.sql
--
-- Runs FIRST, before scripts/fix1317-revert-canary-reads-registry.sql: that
-- revert refuses while the five read NULL with the sweeps file's note.
-- Since cc-442 FIX-1516's two reverts go before it (scripts/fix1516-revert-watch-rows.sql, then scripts/fix1516-revert-canary-clock.sql): the guard below admits b0cf44e0…, not FIX-1516's 93f5950c….
-- Touches no function. Idempotent: the guard admits either body (file 1's, or
-- FIX-1221's once file 1's revert has run too) and each row in either state;
-- five rows or zero. A held row (a session's or a human's) is restored as it
-- stands: no guard reads held_since.

DO $$
DECLARE
  v_m text;
BEGIN
  SELECT md5(prosrc) INTO v_m FROM pg_proc
   WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace
     AND pg_get_function_identity_arguments(oid) = 'p_lookback_days integer';
  IF v_m IS DISTINCT FROM 'b0cf44e02c85c128ac6a644b545a1277' AND v_m IS DISTINCT FROM '56287b117254af747145384038b4b2ea' THEN
    RAISE EXCEPTION '[fix1317-sweeps-revert] list_scheduled_rollup_pipelines md5 % is neither FIX-1317''s b0cf44e02c85c128ac6a644b545a1277 nor FIX-1221''s 56287b117254af747145384038b4b2ea', v_m;
  END IF;
  RAISE NOTICE '[fix1317-sweeps-revert] guard: list_scheduled_rollup_pipelines %', v_m;
END $$;

-- (pipeline, the note file 1 left at 744, the note the sweeps file wrote)
DO $$
DECLARE
  v_bad text;
  v_n   int;
BEGIN
  WITH back(pipeline, was_note, now_note) AS (VALUES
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
  SELECT string_agg(format('%s (cadence %s, note md5 %s)', b.pipeline,
                           CASE WHEN o.pipeline IS NULL THEN 'no row' ELSE COALESCE(o.cadence_hours::text, 'NULL') END,
                           COALESCE(left(md5(o.note), 8), '-')), '; ' ORDER BY b.pipeline)
    INTO v_bad
    FROM back b
    LEFT JOIN public.rollup_watch_overrides o ON o.pipeline = b.pipeline
   WHERE o.pipeline IS NULL
      OR NOT ((o.cadence_hours IS NULL AND o.note = b.now_note)
              OR (o.cadence_hours IS NOT DISTINCT FROM 744 AND o.note = b.was_note));
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '[fix1317-sweeps-revert] neither the sweeps file''s state nor file 1''s: % — resolve by hand', v_bad;
  END IF;

  WITH back(pipeline, was_note, now_note) AS (VALUES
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
     SET cadence_hours = 744,
         note          = b.was_note,
         updated_at    = now()
    FROM back b
   WHERE o.pipeline = b.pipeline
     AND o.cadence_hours IS NULL
     AND o.note = b.now_note;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n NOT IN (0, 5) THEN
    RAISE EXCEPTION '[fix1317-sweeps-revert] restored % of the five sweeps, expected 5 (or 0 when all five are already back)', v_n;
  END IF;
  RAISE NOTICE '[fix1317-sweeps-revert] % of the five sweeps restored to 744', v_n;
END $$;

DO $$
DECLARE
  v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM public.rollup_watch_overrides
   WHERE (pipeline, cadence_hours, md5(note)) IN (('donation_edge_orphan_sweep', 744, '40f174e2defcc9699c5bd906285a51db'), ('donor_party_rollup_orphan_sweep', 744, 'e93ca819c1ff84013c9e0d3c91e4361c'), ('donor_rollup_orphan_sweep', 744, 'd82edf0ed193681d5856a28e9643dbad'), ('entity_connection_stats_orphan_sweep', 744, 'c5d2f38128796d37ae53e33dd621fba8'), ('financial_entity_totals_reconcile', 744, '7fc3804a9b60455d35926a39cab57ebc'));
  IF v_n <> 5 THEN
    RAISE EXCEPTION '[fix1317-sweeps-revert] read-back failed: % of the five sweeps at 744 with file 1''s note', v_n;
  END IF;
  RAISE NOTICE '[fix1317-sweeps-revert] read-back ok: 5 sweeps at 744 with file 1''s note';
END $$;
