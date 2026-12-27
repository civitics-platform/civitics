-- =============================================================================
-- 20261227002000_fix1520_daily_refreshes_page_stores.sql — FIX-1520 (cc-504)
-- The 06:00Z daily refreshes the three page caches and the sitemap's officials.
--
-- jurisdiction_page_cache, agency_page_cache, gb_page_cache and
-- official_content_ids lost their scheduled owner on 2026-06-28, when FIX-688
-- moved the connections rebuild into pg_cron and left their four refreshers in
-- the post-steps of the script it replaced. Since then they moved only by hand
-- (cc-432, cc-436, cc-502). Craig ruled a scheduled owner on 2026-12-15 (4a),
-- held until FIX-1522 and FIX-1523 repaired what two of them would write; both
-- are live since 2026-12-19.
--
-- THE CHANGE (cc-504 A, B): four units join the daily branch's two arrays,
-- after rebuild_all_primary_sources and before the three prunes, each labelled
-- with its function's name. 13 units become 17. Nothing else in the body
-- moves: not the weekly branch, the budget (3,300 s), the per-unit budget
-- (900 s, watched by enforce_derived_mvs_unit_budget) or the gate. No
-- registry, cron or dispatcher row changes.
--
-- A REFRESHER THAT FAILS marks the run 'failed' and the later units still run,
-- as every unit does (cc-504 C): a stale store is then on the canary.
--
-- PINS:
--   refresh_derived_mvs   1779de0bb3db75b4a782b9ea97ffaa4a
--                         -> c79ebb6c771fc76ccba6e6af1e8e97c6
-- packages/data/src/__tests__/fix1520-daily-page-stores.test.ts pins this body
-- against 20261004075000's as a line multiset and pairs labels with commands.
--
-- CLASS: P. One CREATE OR REPLACE PROCEDURE: a catalog lock on the procedure
-- only. No lock on any table, no row written, no refresh called. A daily
-- already running keeps the body it started on. proconfig stays NULL: the
-- procedure COMMITs.
-- COST: about 57 s more a day by cc-432's and cc-436's walls on prod.
-- IDEMPOTENT: the guard admits 20261004075000's body or this file's.
-- ROLLBACK: scripts/fix1520-revert-daily-page-stores.sql.
-- =============================================================================

-- (1) the guard — the live body is 20261004075000's or this file's; (2) the
-- body; (3) the read-back — RAISE on any miss, NOTICE the new md5
DO $$
DECLARE
  v_d text;
BEGIN
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'refresh_derived_mvs' AND pronamespace = 'public'::regnamespace;
  RAISE NOTICE '[fix1520] guard: refresh_derived_mvs %', COALESCE(v_d, '(no function)');
  IF v_d IS DISTINCT FROM '1779de0bb3db75b4a782b9ea97ffaa4a' AND v_d IS DISTINCT FROM 'c79ebb6c771fc76ccba6e6af1e8e97c6' THEN
    RAISE EXCEPTION '[fix1520] refresh_derived_mvs md5 % is not 1779de0bb3db75b4a782b9ea97ffaa4a or c79ebb6c771fc76ccba6e6af1e8e97c6', COALESCE(v_d, '(no function)');
  END IF;
END $$;

CREATE OR REPLACE PROCEDURE public.refresh_derived_mvs(IN p_cadence text)
 LANGUAGE plpgsql
AS $procedure$
DECLARE
  c_lock_key bigint := hashtext('refresh_derived_mvs')::bigint;  -- shared by both cadences: never two at once
  v_log_id   uuid;
  v_units    text[];   -- SQL command per unit
  v_labels   text[];   -- human label per unit (data_sync_log / NOTICE)
  v_cmd      text;
  v_label    text;
  v_ok       int := 0;
  v_failures text[] := ARRAY[]::text[];
  i          int;
  -- FIX-1021 additions
  c_budget     double precision;         -- seconds; per-cadence, GUC-overridable
  v_budget_cfg int;
  v_started    timestamptz := clock_timestamp();
  v_unit_beg   timestamptz;
  v_unit_secs  double precision;
  v_max_unit   double precision := 0;
  v_elapsed    double precision := 0;
  v_unit_times jsonb := '{}'::jsonb;     -- label -> seconds, ALWAYS written
  v_skipped    text[] := ARRAY[]::text[];
  v_budget_hit boolean := false;
  v_canceled   text := NULL;             -- non-NULL = query_canceled caught
  v_status     text;
  -- FIX-1030 addition
  c_unit_budget int;                     -- seconds; per-UNIT, enforced externally
  -- FIX-1152 addition
  v_vm          jsonb;                   -- visibility-map state this run ran against
  -- FIX-1124 addition
  v_gate        jsonb;                   -- peer_wait_gate() verdict (daily only)
BEGIN
  IF p_cadence NOT IN ('daily', 'weekly') THEN
    RAISE EXCEPTION 'refresh_derived_mvs: invalid p_cadence %, expected ''daily'' or ''weekly''', p_cadence;
  END IF;

  -- FIX-1124 — the daily waits up to 600 s for an in-flight crawl unit, then
  -- PROCEEDS whatever the answer (D2): a skip would cost the day's freshness
  -- (FIX-1140 counts only `complete`), and this is the belt. What keeps a unit
  -- from STARTING inside the 1,800 s before 06:00 is the crawls' own yield_to
  -- (crawl_gate, peer_due). Before the lock, so a waiting firing holds nothing;
  -- the wait holds a snapshot for at most 600 s (box_backoff_gate's trade-off,
  -- FIX-1194). v_started is already set, so the predictive budget counts the
  -- wait. The weekly is not gated.
  IF p_cadence = 'daily' THEN
    v_gate := public.peer_wait_gate(
                ARRAY['entity_connections_rebuild', 'financial_entity_totals_refresh'], 600);
  END IF;
  -- Session advisory lock (survives the per-unit COMMITs below). Stampede guard.
  IF NOT pg_try_advisory_lock(c_lock_key) THEN
    INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
    VALUES ('refresh_derived_mvs', 'skipped', now(), now(),
            jsonb_build_object('cadence', p_cadence,
                               'skip_reason', 'advisory lock held by a concurrent refresh_derived_mvs',
                               'source', 'pg_cron'));
    RAISE NOTICE '[derived-mvs] advisory lock held — skipping (cadence=%)', p_cadence;
    RETURN;
  END IF;
  -- FIX-950 — a supervised prod session holds the box. Stand down and say so.
  -- This sits after our own advisory lock and before any write, so the skip is
  -- free and leaves nothing held. `skipped` + `skip_reason` is the vocabulary
  -- this procedure already uses for its own lock contention, so the FIX-1011
  -- census and check_rollup_freshness need no teaching.
  IF (public.prod_session_state()->>'defer')::boolean THEN
    INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
    VALUES ('refresh_derived_mvs', 'skipped', now(), now(),
            jsonb_build_object(
              'skip_reason', 'prod session held: ' ||
                COALESCE(public.prod_session_state()->>'reason', '(no label)'),
              'source', 'pg_cron',
              'held_by', public.prod_session_state()->>'claimed_by'));
    RAISE NOTICE '[derived-mvs] prod session held — skipping (FIX-950)';
    PERFORM pg_advisory_unlock(c_lock_key);  -- release what we just took
    RETURN;
  END IF;


  -- Bounded per-unit memory. Plain SET (not SET LOCAL) survives the COMMITs.
  SET work_mem = '128MB';

  -- FIX-1109 finding 2 / FIX-1129: parallel workers OFF for the weekly cadence.
  -- The weekly's units 1 and 2 both build a hash over the whole of
  -- financial_entities (3.06M rows; width 16 for unit 1, width 26 for unit 2).
  -- Under a Parallel Hash Join that build lives in a DYNAMIC SHARED MEMORY
  -- segment, and on 2026-08-25 unit 2's segment could not grow:
  --   could not resize shared memory segment "/PostgreSQL.3323093180"
  --   to 134217728 bytes: No space left on device
  -- 134217728 = 128MB = exactly the work_mem set above, and 3.06M x 26 bytes
  -- plus tuple overhead is what asks for it. Reproduced on the prod-scale clone
  -- (2026-09-03): unit 2 at max_parallel_workers_per_gather=1 fails with the
  -- same error, and at 0 completes in 32.2s.
  --
  -- With no parallelism the same join becomes a plain Hash Join whose build is
  -- PRIVATE backend memory, bounded by work_mem x hash_mem_multiplier
  -- (128MB x 2 = 256MB) and permitted to spill to disk in batches instead of
  -- failing. Measured on the clone, this is not a speed trade: unit 1 ran
  -- 24.2s at 0 against 57.3s at 1, and units 3-6 plan identically either way.
  --
  -- Weekly ONLY. The daily cadence is untouched: none of its units joins
  -- financial_entities and it has never hit this failure class.
  IF p_cadence = 'weekly' THEN
    SET max_parallel_workers_per_gather = 0;
  END IF;

  -- FIX-1021: per-cadence budget. Measured 2026-08-12: work_mem is NOT the
  -- lever here (unit 1 measured 185 s at 256MB vs 198 s at 128MB, identical
  -- plan), so this stays as FIX-748 set it.
  c_budget := CASE p_cadence WHEN 'weekly' THEN 4200 ELSE 3300 END;
  v_budget_cfg := NULLIF(current_setting('civitics.derived_mvs_budget_seconds', true), '')::int;
  IF COALESCE(v_budget_cfg, 0) > 0 THEN
    c_budget := v_budget_cfg;
  END IF;

  -- FIX-1030: per-UNIT budget. Published for enforce_derived_mvs_unit_budget(),
  -- which runs in a different session and cannot read this session's GUC.
  -- NOTE: this procedure cannot enforce it itself — statement_timeout is armed
  -- once at CALL time and neither SET nor SET LOCAL re-arms it across a
  -- procedure's COMMIT (verified on PG 17; see the header and FIX-703).
  c_unit_budget := COALESCE(
    NULLIF(current_setting('civitics.derived_mvs_unit_budget_seconds', true), '')::int, 900);

  IF p_cadence = 'daily' THEN
    -- proposal/vote/comment/engagement-derived + co-located daily maintenance.
    -- FIX-748: rebuild_entity_search_index appended (daily superset — new
    -- entities land on the nightly ingest; TRUNCATE+INSERT is atomic per unit).
    v_labels := ARRAY[
      'proposal_trending_24h', 'proposal_popularity_24h', 'homepage_stats_mv',
      'official_homepage_stats_mv', 'entity_engagement_rollup_mv',
      'homepage_agency_counts_mv', 'commons_active_threads', 'pipeline_runtime_stats_mv',
      'rebuild_entity_search_index',
      'rebuild_all_primary_sources',
      'refresh_jurisdiction_page_cache', 'refresh_agency_page_cache',
      'refresh_gb_page_cache', 'refresh_official_content_ids',
      'prune_platform_usage_snapshot',
      'prune_kill_switch_events', 'prune_status_snapshot'
    ];
    v_units := ARRAY[
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.proposal_trending_24h',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.proposal_popularity_24h',
      'REFRESH MATERIALIZED VIEW public.homepage_stats_mv',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.official_homepage_stats_mv',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.entity_engagement_rollup_mv',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.homepage_agency_counts_mv',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.commons_active_threads',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.pipeline_runtime_stats_mv',
      'SELECT public.rebuild_entity_search_index()',
      'SELECT public.rebuild_all_primary_sources()',
      'SELECT public.refresh_jurisdiction_page_cache()',
      'SELECT public.refresh_agency_page_cache()',
      'SELECT public.refresh_gb_page_cache()',
      'SELECT public.refresh_official_content_ids()',
      'SELECT public.prune_platform_usage_snapshot()',
      'SELECT public.prune_kill_switch_events()',
      'SELECT public.prune_status_snapshot()'
    ];
  ELSE  -- weekly (donation-derived)
    v_labels := ARRAY[
      'chord_industry_flows_mv', 'chord_donor_type_party_flows_mv',
      'chord_donor_state_party_flows_mv', 'chord_subject_party_flows_mv',
      'official_sector_dollars_mv', 'refresh_spending_totals'
    ];
    v_units := ARRAY[
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.chord_industry_flows_mv',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.chord_donor_type_party_flows_mv',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.chord_donor_state_party_flows_mv',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.chord_subject_party_flows_mv',
      'REFRESH MATERIALIZED VIEW CONCURRENTLY public.official_sector_dollars_mv',
      'SELECT public.refresh_spending_totals()'
    ];
  END IF;

  -- FIX-1152 — record the visibility map this run ran against.
  --
  -- A vacuum receipt is a RATE, not a reading: the search unit measured 202.5s
  -- (2026-09-02, 4h after a vacuum), 1017.4s / 1015.0s / 1012.0s on the three
  -- days after it, then 234.8s and 236.0s on the two days following the next
  -- one. Reconstructing which visibility-map state each of those ran against
  -- took a Cowork pass over pg_class every time, and pg_class only ever holds
  -- NOW -- the state at 06:00 three days ago is not recoverable from anything.
  -- So the run records it itself, and from here every unit_seconds reading is
  -- paired with the heap state that produced it.
  --
  -- entity_connections and financial_entities specifically: those are the two
  -- relations rebuild_entity_search_index scans, and the two whose all-visible
  -- fraction the FIX-884 index-only-scan degradation keys on.
  --
  -- Taken at RUN START rather than immediately before the search unit, which is
  -- both simpler and strictly more useful: neither relation is written by any
  -- of the eight units that precede it, so the value is the same, and taking it
  -- here means a run that dies BEFORE reaching the search unit still carries the
  -- reading -- which is exactly the 'partial' case this exists to explain.
  --
  -- Catalog-only: pg_class and pg_stat_user_tables, two index lookups each. It
  -- mirrors the vm[] shape check_rebuild_autovacuum_status() publishes (FIX-885)
  -- so both can be read with the same expression.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'relation',        t.relname,
           'relpages',        t.relpages,
           'relallvisible',   t.relallvisible,
           'pct_all_visible', CASE WHEN t.relpages > 0
                                   THEN round(100.0 * t.relallvisible / t.relpages, 1)
                                   ELSE 100.0 END,
           'n_dead_tup',      t.n_dead_tup,
           'n_live_tup',      t.n_live_tup,
           'last_vacuum',     t.last_vacuum,
           'last_autovacuum', t.last_autovacuum
         ) ORDER BY t.relname), '[]'::jsonb)
    INTO v_vm
    FROM (
      SELECT c.relname, c.relpages, c.relallvisible,
             s.n_dead_tup, s.n_live_tup, s.last_vacuum, s.last_autovacuum
      FROM pg_class c
      JOIN pg_stat_user_tables s ON s.relid = c.oid
      WHERE c.relname IN ('entity_connections', 'financial_entities')
    ) t;

  INSERT INTO public.data_sync_log (pipeline, status, started_at, metadata)
  VALUES ('refresh_derived_mvs', 'running', now(),
          jsonb_build_object('cadence', p_cadence,
                             'units', array_length(v_units, 1),
                             'budget_seconds', c_budget,
                             'unit_budget_seconds', c_unit_budget,
                             'vm_before', v_vm,
                             'source', 'pg_cron'))
  RETURNING id INTO v_log_id;
  -- FIX-1124 — the gate lands in the running row only when it shaped the run.
  IF v_gate IS NOT NULL
     AND (NOT (v_gate->>'clear')::boolean OR (v_gate->>'waited_s')::int > 0) THEN
    UPDATE public.data_sync_log
       SET metadata = metadata || jsonb_build_object('gate', v_gate)
     WHERE id = v_log_id;
  END IF;
  COMMIT;  -- publish the running row; keep the first unit's txn short

  FOR i IN 1 .. array_length(v_units, 1) LOOP
    v_cmd   := v_units[i];
    v_label := v_labels[i];

    -- FIX-1021 PREDICTIVE budget check (FIX-944 idiom): stop when the slowest
    -- unit observed so far, plus 25% headroom, would not fit in what remains.
    -- Deliberately BETWEEN units — playbook C3, a REFRESH cannot be interrupted
    -- from inside.
    v_elapsed := EXTRACT(epoch FROM (clock_timestamp() - v_started));
    IF v_max_unit > 0 AND v_elapsed + (v_max_unit * 1.25) > c_budget THEN
      v_budget_hit := true;
      -- Everything from here on is skipped; name each one so the log says what
      -- is stale rather than just that something is.
      v_skipped := v_skipped || v_labels[i : array_length(v_labels, 1)];
      RAISE WARNING '[derived-mvs] budget guard — stopping before % (elapsed %s of %s budget, slowest unit %s); % unit(s) skipped',
        v_label, round(v_elapsed)::int, round(c_budget)::int, round(v_max_unit)::int,
        array_length(v_skipped, 1);
      EXIT;
    END IF;

    v_unit_beg := clock_timestamp();

    -- FIX-1030: publish the in-flight unit and COMMIT, so
    -- enforce_derived_mvs_unit_budget() — running in another session, on its
    -- own pg_cron cadence — can see WHICH unit is running, since when, and in
    -- which backend. Without this commit the watchdog sees nothing: everything
    -- this transaction writes is invisible to it until the unit ends, which is
    -- exactly the case it exists to handle.
    UPDATE public.data_sync_log
    SET metadata = metadata || jsonb_build_object(
                     'current_unit',            v_label,
                     'current_unit_index',      i,
                     'current_unit_started_at', v_unit_beg,
                     'backend_pid',             pg_backend_pid())
    WHERE id = v_log_id;
    COMMIT;

    BEGIN
      EXECUTE v_cmd;
      v_ok := v_ok + 1;
      RAISE NOTICE '  [derived-mvs] % — ok', v_label;
    EXCEPTION
      -- FIX-1021: query_canceled is NOT matched by OTHERS (PL/pgSQL trapping
      -- rules), and statement_timeout raises exactly that. Trapping it by name
      -- is the only way this procedure can close its own row. The docs' caution
      -- about swallowing user cancels is answered by the EXIT below: we stop the
      -- whole loop immediately and do nothing but bookkeeping afterwards, so a
      -- deliberate pg_cancel_backend still ends the run — it just ends it
      -- tidily instead of leaving a stranded 'running' row behind.
      -- FIX-1030: this is now also the landing point for the unit watchdog's
      -- cancel, which is why that watchdog needs no error path of its own.
      WHEN query_canceled THEN
        v_canceled := format('%s: %s', v_label, SQLERRM);
        RAISE WARNING '  [derived-mvs] % — CANCELED (statement_timeout, unit watchdog, or operator cancel): %', v_label, SQLERRM;
      WHEN OTHERS THEN
        v_failures := v_failures || format('%s: %s', v_label, SQLERRM);
        RAISE WARNING '  [derived-mvs] % — FAILED: %', v_label, SQLERRM;
    END;

    -- Timing is recorded for EVERY outcome (ok, failed, canceled) — a unit that
    -- died at 6 h is the single most interesting number in the run.
    v_unit_secs  := EXTRACT(epoch FROM (clock_timestamp() - v_unit_beg));
    v_unit_times := v_unit_times || jsonb_build_object(v_label, round(v_unit_secs::numeric, 1));
    IF v_unit_secs > v_max_unit THEN
      v_max_unit := v_unit_secs;
    END IF;

    COMMIT;

    IF v_canceled IS NOT NULL THEN
      -- The timer that fired is disarmed once it has thrown, so the bookkeeping
      -- UPDATE below still runs. Continuing the loop would not: the next unit
      -- would be starting on a box that has already proven it cannot finish one.
      IF i < array_length(v_units, 1) THEN
        v_skipped := v_skipped || v_labels[i + 1 : array_length(v_labels, 1)];
      END IF;
      EXIT;
    END IF;
  END LOOP;

  v_elapsed := EXTRACT(epoch FROM (clock_timestamp() - v_started));

  v_status := CASE
                WHEN v_canceled IS NOT NULL THEN 'partial'
                WHEN array_length(v_failures, 1) > 0 THEN 'failed'
                WHEN v_budget_hit THEN 'partial'
                ELSE 'complete'
              END;

  UPDATE public.data_sync_log
  SET status        = v_status,
      completed_at  = now(),
      rows_inserted = v_ok,
      rows_failed   = COALESCE(array_length(v_failures, 1), 0),
      error_message = CASE
                        WHEN v_canceled IS NOT NULL
                          THEN left(format('canceled mid-unit — %s; %s unit(s) skipped',
                                           v_canceled, COALESCE(array_length(v_skipped, 1), 0)), 1000)
                        WHEN array_length(v_failures, 1) > 0
                          THEN left(array_to_string(v_failures, '; '), 1000)
                        WHEN v_budget_hit
                          THEN left(format('budget exhausted after %ss of %ss — %s unit(s) skipped: %s',
                                           round(v_elapsed)::int, round(c_budget)::int,
                                           COALESCE(array_length(v_skipped, 1), 0),
                                           array_to_string(v_skipped, ', ')), 1000)
                        ELSE NULL
                      END,
      -- FIX-1030: strip the in-flight publish keys, so a terminal row never
      -- looks like it is mid-unit to the watchdog or to a human reading it.
      metadata      = (metadata
                        - 'current_unit' - 'current_unit_index'
                        - 'current_unit_started_at' - 'backend_pid')
                      || jsonb_build_object(
                        'units_ok', v_ok,
                        'unit_failures', COALESCE(array_length(v_failures, 1), 0),
                        'unit_seconds', v_unit_times,
                        'elapsed_seconds', round(v_elapsed::numeric, 1),
                        'slowest_unit_seconds', round(v_max_unit::numeric, 1),
                        'budget_hit', v_budget_hit,
                        'canceled', v_canceled IS NOT NULL,
                        'skipped_units', to_jsonb(v_skipped))
  WHERE id = v_log_id;

  RAISE NOTICE '[derived-mvs] % (cadence=%) — %/% units ok (% failures, % skipped, %ss elapsed)',
    upper(v_status), p_cadence, v_ok, array_length(v_units, 1),
    COALESCE(array_length(v_failures, 1), 0), COALESCE(array_length(v_skipped, 1), 0),
    round(v_elapsed)::int;

  -- FIX-1109 finding 1: a failed unit must fail the CALL.
  -- Until now this procedure returned normally on EVERY path, so a run whose
  -- own data_sync_log row said 'failed' was recorded by pg_cron as
  -- 'succeeded' (prod, jobid 10, 2026-08-25: runid 15272 succeeded / 1361.9s,
  -- while the sync row for the same run says failed on
  -- chord_donor_type_party_flows_mv). That hid the failure from
  -- cron.job_run_details, from check_cron_job_health() and from FIX-1073's
  -- escalation tiers -- every consumer that keys on pg_cron's own verdict.
  --
  -- Order matters: COMMIT makes the terminal row durable, and the advisory
  -- unlock is session-scoped (not transactional), so both survive the raise.
  -- Raising before either would roll the terminal UPDATE back and strand the
  -- lock, which is the failure mode this is meant to end, not start.
  COMMIT;
  PERFORM pg_advisory_unlock(c_lock_key);

  -- 'partial' deliberately does NOT raise: a budget stop and a watchdog cancel
  -- are this system's own decisions, already recorded in the row, and pg_cron
  -- should not be told that its job errored when the bound worked as designed.
  IF v_status = 'failed' THEN
    RAISE EXCEPTION '[derived-mvs] % of % unit(s) FAILED (cadence=%): %',
      COALESCE(array_length(v_failures, 1), 0), array_length(v_units, 1),
      p_cadence, array_to_string(v_failures, '; ');
  END IF;
END;
$procedure$;

REVOKE ALL ON PROCEDURE public.refresh_derived_mvs(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON PROCEDURE public.refresh_derived_mvs(text) TO service_role;

DO $$
DECLARE
  v_md5 text;
  v_cfg text;
  v_sec boolean;
  v_acl text;
BEGIN
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef, proacl::text
    INTO v_md5, v_cfg, v_sec, v_acl
    FROM pg_proc WHERE proname = 'refresh_derived_mvs' AND pronamespace = 'public'::regnamespace;
  IF v_md5 IS DISTINCT FROM 'c79ebb6c771fc76ccba6e6af1e8e97c6'
     OR v_cfg IS DISTINCT FROM NULL
     OR v_sec IS DISTINCT FROM false
     OR v_acl IS DISTINCT FROM '{postgres=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION '[fix1520] read-back failed: md5 % (expected c79ebb6c771fc76ccba6e6af1e8e97c6), proconfig %, prosecdef %, proacl %',
      v_md5, v_cfg, v_sec, v_acl;
  END IF;
  RAISE NOTICE '[fix1520] refresh_derived_mvs % (was 1779de0bb3db75b4a782b9ea97ffaa4a)', v_md5;
END $$;
