-- =============================================================================
-- FIX-1521 (file 1 of 2) — dispatch_one_unit: a reap stamps what a succeeded
-- vacuum left, and a table left over its line waits for its floor (cc-431, G1–G3).
-- A PIN MOVE: dispatch_one_unit
-- af6f430d6bfe9805eed5a14e2ca837fa → e5fa4a400dffff3b0eb0a0a4c63d68b7.
--
-- A MIGRATION SINCE cc-435. Written by cc-431 as
-- supabase/held/fix1521_1_dispatch_one_unit_vacuum_left.sql (code only, no
-- prod contact). cc-435 moved it here with one `git mv`, the SQL below this
-- header unchanged, and pushed it with file 2
-- (20261218002000_fix1521_2_odr_row_index_cleanup_on.sql) as one class-P push,
-- this file first. PIN_LINEAGE (packages/data/src/__tests__/lib/migration-text.ts)
-- carries af6f430d… → e5fa4a40… from the same commit; withCurrentPins(),
-- docs/cc/PROMPT_TEMPLATE.md's pin paragraph and the pin in
-- scripts/vacuum-loop-read.sql's header follow it.
--
-- WHY (FIX-1521; docs/audits/2026-12-16-odr-vacuum-loop.md). Step 3 reaps a
--   finished one-shot and the same tick's step 6 reads n_dead_tup again. The
--   dead_tuples branch's pct term is due whenever the count is at or over the
--   rule's line, whatever the last vacuum did, so a vacuum that leaves the count
--   over the line is due again in the tick that reaps it. odr did that 745
--   times from 19:55Z 12-14 to 04:19Z 12-17: under INDEX_CLEANUP AUTO a VACUUM
--   skips the index pass when dead line pointers sit on under 2 % of the pages,
--   and ANALYZE counts each pointer as a dead row (cc-430 measured it: BYPASS
--   CONFIRMED). This guard does not depend on that cause.
--
-- G1 — the reap stamps what the vacuum left. Step 3, for a one-shot whose run
--   `succeeded` and whose registry row carries a dead_tuples rule and a vac_rel:
--   pipeline_state `vacuum_left:<job>` = {at, job, rel, n_dead_tup, trigger,
--   pct, line, over, relpages, relallvisible, run_end, armed_jobname}.
--   `at` is the reaped row's own ticked_at (its INSERT's RETURNING), so step 6's
--   comparison is exact. `trigger` is the branch's v_trigger lines, copied
--   character for character (a text case pins the two copies equal), `line` is
--   trigger x pct / 100 and `over` is n_dead_tup >= line, the branch's own >=.
--   Every succeeded reap of such a row writes the key, over or not, so a clean
--   vacuum replaces an old `over` stamp. A failed run writes nothing and leaves
--   an existing key as it is; so do a NULL n_dead_tup (no stats row), a rule
--   the regex does not match and a NULL vac_rel. The read sits in its own
--   BEGIN … EXCEPTION block before the INSERT (so the reason can carry it) and
--   the write in another after it: a stamp that fails RAISEs a WARNING and never
--   fails a reap, an unschedule or the tick. When `over` is true the reaped
--   row's reason ends `; left <n_dead_tup> dead, line <line rounded>` (after
--   `; closed N running row(s)`, which only a failed run carries, so the two
--   never meet). Not over: the reason is byte for byte today's.
-- G2 — a table left over its line waits for the floor. Step 6's dead_tuples
--   branch, after v_lastvac is final and v_pct_ttd is computed, before the
--   floor: read vacuum_left:<job> (in its own BEGIN … EXCEPTION block, as the
--   request key is read; unreadable, not an object, or no `at` is no key). The
--   row is HELD when the key's `over` is true and v_lastvac is not later than
--   its `at`: v_pct_ttd is NULL, and v_floor_ttd, v_ttd and v_term are the
--   lines that are there today. Any later vacuum releases the hold (an
--   autovacuum or a hand VACUUM moves v_lastvac past `at`; the next dispatched
--   vacuum's reap writes a new key). A held row with no floor (none exists
--   today) gets its pct term back at `at` + 24 hours. No new term and no new
--   reason text on an arm: a held row that arms, arms on `floor`.
-- G3 — a request still arms a held row: cc-357's request lines are not
--   touched (a vacuum_request:<job> newer than v_lastvac and under 6 hours old
--   makes a held row due, term `request`).
-- G4 — nothing else reads the key but the canary (canary-check.ts,
--   `vacuum_left:<table>`, tier report). get_dispatcher_status,
--   box_is_saturated, prod_op_gate, the census, the pick's order, the io cap,
--   the rule text, its regex and the registry's CHECK do not change; the
--   read-back pins the three routines.
--
-- THE HUNKS, the whole change against af6f430d… (the clone's
-- pg_get_functiondef, LF, 2026-12-18; prod's is the same md5, cc-427 P1),
-- 2 lines changed and 105 added (103 net), six diff hunks:
--   + DECLARE (step 3): v_left, v_left_rule, v_left_rel, v_left_name,
--     v_left_line, v_left_pages, v_left_allvis, v_left_at
--   + DECLARE (step 6): v_left_over, v_left_key_at
--   + step 3 reap: G1's read, before the reap's INSERT
--   ~ step 3 reap's INSERT: the reason gains G1's suffix; RETURNING ticked_at
--   + step 3 reap: G1's write, after the INSERT
--   + step 6 dead_tuples: G2's hold, after v_pct_ttd, before the floor
-- Same signature, header, SECURITY DEFINER and SET clause; owner and grants
-- restated as FIX-1484 states them.
--
-- ROLLBACK, in this order (file 2's first):
--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-odr-row.sql
--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-dispatch-one-unit.sql
--      (→ af6f430d…, and every vacuum_left:% key deleted, the count printed)
--
-- CLASS: P. One CREATE OR REPLACE, its grants, a read-back.
-- IDEMPOTENT: the guard admits the old body or this one; the body is replaced
-- in place; the read-back only reads.
-- =============================================================================

-- ═══════════════════════════════════════════════════════════════════════════
-- (1) the guard — the body this file replaces is FIX-1484's, or this file's
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  v_d text;
BEGIN
  SELECT md5(prosrc) INTO v_d FROM pg_proc
   WHERE proname = 'dispatch_one_unit' AND pronamespace = 'public'::regnamespace;
  IF v_d IS DISTINCT FROM 'af6f430d6bfe9805eed5a14e2ca837fa' AND v_d IS DISTINCT FROM 'e5fa4a400dffff3b0eb0a0a4c63d68b7' THEN
    RAISE EXCEPTION '[fix1521-1] dispatch_one_unit md5 % is neither FIX-1484''s af6f430d6bfe9805eed5a14e2ca837fa nor this file''s e5fa4a400dffff3b0eb0a0a4c63d68b7 — the pin moved; rebuild this file on the live body',
      COALESCE(v_d, '(no function)');
  END IF;
  IF v_d = 'e5fa4a400dffff3b0eb0a0a4c63d68b7' THEN
    RAISE NOTICE '[fix1521-1] guard: dispatch_one_unit is already this file''s body % — re-applied in place, a no-op', v_d;
  ELSE
    RAISE NOTICE '[fix1521-1] guard: dispatch_one_unit % → this file''s body', v_d;
  END IF;
END $$;

-- ═══════════════════════════════════════════════════════════════════════════
-- (2) dispatch_one_unit() — FIX-1484's af6f430d… body + G1 and G2
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.dispatch_one_unit(p_source text DEFAULT 'pg_cron'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog', 'cron'
AS $function$
DECLARE
  c_lock_key    CONSTANT bigint   := hashtext('dispatcher_tick')::bigint;
  c_retention   CONSTANT interval := interval '14 days';
  c_running_win CONSTANT interval := interval '6 hours';
  c_cap_default CONSTANT int      := 64;
  c_tick_job    CONSTANT text     := 'dispatcher-tick';
  c_gha_fire_lapse CONSTANT interval := interval '20 minutes';  -- N2 (FIX-1336): no route answer by arm + this → missed
  c_gha_quiet   CONSTANT interval := interval '10 minutes';      -- N2: a non-tail terminal row this old, nothing running → failed
  c_gha_tail    CONSTANT text     := 'enrichment-tail';          -- N2: the nightly's last phase (nightly.yml --phase=)
  c_sweep_note  CONSTANT text     := 'FIX-1177/1172 — set by claimProdSession(); cleared by release(); a row with this note and no hold is inert';
  -- FIX-1444 (cc-303): the dispatcher's own hold. Its dials are platform_dials
  -- landing_after_minutes / landing_quiet_factor / stall_hold_minutes / ramp_minutes
  -- (0 = that part off); these are the body's fixed bounds.
  c_hold_key    CONSTANT text     := 'dispatcher_hold';      -- D1: the one pipeline_state key
  c_landing_job CONSTANT text     := 'nightly';              -- D3: L reads this registry row only
  c_landing_cap CONSTANT interval := interval '12 hours';    -- D3: a landing's quiet is at most this
  c_stall_cap   CONSTANT int      := 480;                    -- D5: a stall hold is at most this many minutes
  c_strike_win  CONSTANT interval := interval '24 hours';    -- D5: a strike this soon after the last is the next one
  c_skip_n      CONSTANT int      := 2;                      -- D5 (ii): this tick's skip and this many earlier ones …
  c_skip_win    CONSTANT interval := interval '10 minutes';  -- D5 (ii): … inside this window
  c_io_recent   CONSTANT interval := interval '5 minutes';   -- D7: a box: io_throttled skip this recent starts a ramp
  -- D5 (i): the stall classes of a one-shot's run message, lower case (never `server restarted`)
  c_stall_re    CONSTANT text     := '(job startup timeout|canceling statement due to user request|transaction timeout|statement timeout|ssl connection has been closed unexpectedly|server closed the connection unexpectedly)';
  v_now        timestamptz := clock_timestamp();
  v_source     text := COALESCE(p_source, 'pg_cron');
  v_dials      public.platform_dials%ROWTYPE;
  v_have_dials boolean := false;
  v_row        public.dispatch_log%ROWTYPE;
  -- the final row
  v_decision   text;
  v_job        text;
  v_reason     text;
  v_box_out    jsonb;
  v_armed_id   bigint;
  v_armed_name text;
  v_armed_for  timestamptz;
  -- step 2b
  v_purged     int := 0;
  -- step 3
  r            record;
  v_gha_jobs   text[] := '{}';  -- N2 (FIX-1336): GHA requests not yet reaped (occupants)
  v_gha_names  text[] := '{}';
  v_g_status   text;
  v_g_http     text;
  v_g_running  boolean;
  v_g_first    timestamptz;
  v_g_phase    text;
  v_g_st       text;
  v_g_end      timestamptz;
  v_g_dec      text;
  v_g_why      text;
  v_g_ms       int;
  v_swept      int;           -- D-h (FIX-1337): leftover session holds cleared by the reap
  v_closed     int;           -- FIX-1421 (cc-292): a failed unit's running rows the reap closed
  v_run_end    timestamptz;   -- FIX-1445 (cc-303): the run's end; a restarted run's is the postmaster's start
  v_left       jsonb;         -- FIX-1521 (cc-431 G1): what a succeeded vacuum left, for vacuum_left:<job>
  v_left_rule  text;          -- FIX-1521 G1: the reaped job's deadline_rule
  v_left_rel   regclass;      -- FIX-1521 G1: its vac_rel
  v_left_name  text;          -- FIX-1521 G1: <schema>.<table>, from its stats row
  v_left_line  numeric;       -- FIX-1521 G1: trigger x pct / 100
  v_left_pages int;           -- FIX-1521 G1: relpages
  v_left_allvis int;          -- FIX-1521 G1: relallvisible
  v_left_at    timestamptz;   -- FIX-1521 G1: the reaped row's own ticked_at (RETURNING)
  v_strike_why text;          -- FIX-1444 D5: this tick's strike trigger (at most one)
  v_land_start timestamptz;   -- FIX-1444 D3: the nightly's first phase start, else its request
  v_land_wall  numeric;       -- FIX-1444 D3: its wall at the reap, seconds
  v_land_until timestamptz;
  v_land_by    text;
  -- step 4
  v_box        jsonb;
  v_mem_avail  int;           -- FIX-1354 (D2): step 4's MemAvailable (MB); NULL = stale / absent mirror
  v_hold       jsonb;         -- FIX-1444: pipeline_state dispatcher_hold, as step 4 read or wrote it
  v_strikes    int;
  v_strike_box boolean := false;  -- D5 (ii): this tick's own box skip struck
  v_hold_kind  text;
  v_hold_until timestamptz;
  v_hold_last  timestamptz;   -- D7: E, the latest *_until (all past)
  v_ramp_until timestamptz;
  v_max_units  int;           -- D7: the pick's units ceiling, LEAST(dial, 1) under a ramp
  -- step 5
  v_armed_jobs  text[] := '{}';
  v_armed_names text[] := '{}';
  v_live_units  int;
  v_live_caps   int;
  v_live_jobs   text[] := '{}';
  v_busy_groups text[] := '{}';
  v_held        boolean;
  -- step 6
  v_cron_last   jsonb := '{}'::jsonb;
  v_last        timestamptz;
  v_ttd         interval;
  v_iv          interval;
  v_bad         text;
  v_why         text;
  v_m           text[];
  v_slot_next   timestamptz;
  v_slot_prev   timestamptz;
  v_reltuples   double precision;
  v_relopts     text[];
  v_dead        bigint;
  v_lastvac     timestamptz;
  v_trigger     numeric;
  v_blackout    boolean;
  v_pick_job    text;
  v_pick_pri    smallint;
  v_pick_ttd    interval;
  v_pick_call   text;
  v_pick_rule   text;
  v_pick_budget int;
  v_better      boolean;
  v_blk_job     text;
  v_blk_pri     smallint;
  v_blk_ttd     interval;
  v_blk_why     text;
  v_next_job    text;
  v_next_ttd    interval;
  v_rows        int := 0;
  v_adv         timestamptz;  -- I6 (FIX-1316): the row's last advancing completion
  v_cd_n        int;
  v_cd_at       timestamptz;
  v_cd_reason   text;
  v_cd_until    timestamptz;
  v_cd_bo       timestamptz;  -- D-f (FIX-1332): the unit's own backoff_until
  v_adv_start   timestamptz;  -- D-b (FIX-1323): the last advancing unit's START
  v_locked      boolean;      -- D-b: it started on time after phase_due_at
  v_term        text;         -- D-b: stale_after | floor | pct | null_anchor | by
  v_pct_ttd     interval;     -- D-b / D-c: the dead_tuples terms, apart
  v_floor_ttd   interval;
  v_req_at      timestamptz;  -- cc-357 D2 (i): pipeline_state vacuum_request:<job>, its requested_at
  v_req_ttd     interval;     -- cc-357 D2 (i): the request term, apart
  v_pick_req    timestamptz;  -- cc-357 D2 (i): the picked row's request, for its reason
  v_left_over   boolean;      -- FIX-1521 (cc-431 G2): vacuum_left:<job>, its over
  v_left_key_at timestamptz;  -- FIX-1521 G2: … and its at
  v_pick_term   text;
  v_pick_lock   boolean;
  v_vacuum_live text;         -- D-a (FIX-1322): the VACUUM occupant, once per tick
  v_excluded    text[] := '{}';  -- D-e (FIX-1333): every due row not armed
  v_next_due    text;         -- FIX-1330: the newest advancing unit's own metadata.next_due_at
  v_ttds        jsonb := '{}'::jsonb;  -- FIX-1331: every looped row's ttd, read by the yield
  v_yield       text;
  -- step 7
  v_req_key     text;         -- N2 (FIX-1336): the request stamp a GHA arm writes
  v_fire        timestamptz;
  v_fire_utc    timestamp;
  v_sched       text;
  v_floor       bigint;       -- I2 (FIX-1316): max(runid) at ARM
BEGIN
  IF v_source NOT IN ('pg_cron', 'vercel', 'manual') THEN
    RAISE EXCEPTION 'dispatch_one_unit: p_source must be pg_cron, vercel or manual, got %', p_source;
  END IF;

  -- ── 1. the lock ───────────────────────────────────────────────────────────
  IF NOT pg_try_advisory_xact_lock(c_lock_key) THEN
    v_decision := 'lock_busy';
    v_reason   := 'another tick holds the dispatcher lock';
  ELSE
    BEGIN
      <<body>>
      BEGIN
        -- ── 2. the dials ──────────────────────────────────────────────────
        SELECT * INTO v_dials FROM public.platform_dials WHERE id;
        IF NOT FOUND THEN
          v_decision := 'no_dials';
          v_reason   := 'platform_dials has no row';
          EXIT body;
        END IF;
        v_have_dials := true;
        IF v_dials.pause THEN
          v_decision := 'paused';
          v_reason   := 'platform_dials.pause = true';
          EXIT body;
        END IF;

        -- ── 2b. retention (C4) ────────────────────────────────────────────
        IF extract(hour FROM v_now AT TIME ZONE 'UTC') = 1
           AND extract(minute FROM v_now AT TIME ZONE 'UTC') BETWEEN 45 AND 59 THEN
          DELETE FROM public.dispatch_log WHERE ticked_at < v_now - c_retention;
          GET DIAGNOSTICS v_purged = ROW_COUNT;
        END IF;

        -- ── 3. reap ───────────────────────────────────────────────────────
        IF EXISTS (
          SELECT 1 FROM public.dispatch_log a
           WHERE a.armed_jobid IS NOT NULL AND a.decision = 'armed'
             AND NOT EXISTS (SELECT 1 FROM public.dispatch_log x
                              WHERE x.armed_jobid = a.armed_jobid
                                AND x.decision IN ('reaped', 'missed'))
        ) THEN
          FOR r IN
            WITH armed AS (
              SELECT a.id, a.job, a.armed_jobid, a.armed_jobname, a.armed_for, a.runid_floor
                FROM public.dispatch_log a
               WHERE a.armed_jobid IS NOT NULL AND a.decision = 'armed'
                 AND NOT EXISTS (SELECT 1 FROM public.dispatch_log x
                                  WHERE x.armed_jobid = a.armed_jobid
                                    AND x.decision IN ('reaped', 'missed'))
            ), runs AS (
              SELECT DISTINCT ON (d.jobid)
                     d.jobid, d.status, d.start_time, d.end_time, d.return_message
                FROM cron.job_run_details d
               WHERE d.jobid = ANY (ARRAY(SELECT armed_jobid FROM armed))
                 AND d.runid > (SELECT min(COALESCE(a.runid_floor, 0)) FROM armed a)
               ORDER BY d.jobid, d.runid DESC
            )
            SELECT armed.*,
                   runs.status         AS run_status,
                   runs.start_time     AS run_start,
                   runs.end_time       AS run_end,
                   runs.return_message AS run_message,
                   EXISTS (SELECT 1 FROM cron.job c WHERE c.jobid = armed.armed_jobid) AS job_exists,
                   (SELECT j.pipeline FROM public.job_registry j WHERE j.job = armed.job) AS pipeline,  -- FIX-1421
                   (SELECT j.idempotent_refire FROM public.job_registry j WHERE j.job = armed.job) AS refire
              FROM armed
              LEFT JOIN runs ON runs.jobid = armed.armed_jobid
             ORDER BY armed.id
          LOOP
            IF r.run_status IN ('succeeded', 'failed') THEN
              IF r.job_exists THEN PERFORM cron.unschedule(r.armed_jobid); END IF;
              DELETE FROM public.cron_job_budget WHERE jobname = r.armed_jobname;
              -- FIX-1421 (cc-292): a FAILED unit's run is over, so its pipeline's
              -- rows still `running` that started inside that run are its own
              -- orphans. Close them as reap_stale_sync_log() closes one, with
              -- completed_at = the run's end (cron.job_run_details.end_time, the
              -- true end). Left alone, step 5 reads them live for c_running_win.
              -- FIX-1445 (cc-303): a run the restart killed is `failed` with no
              -- end_time. Its end is the postmaster's start when it began before it,
              -- else now; the close, completed_at and unit_ms read that end.
              v_run_end := r.run_end;
              IF r.run_status = 'failed' AND r.run_end IS NULL THEN
                v_run_end := CASE WHEN r.run_start < pg_postmaster_start_time()
                                  THEN pg_postmaster_start_time() ELSE v_now END;
              END IF;
              v_closed := 0;
              IF r.run_status = 'failed' AND r.pipeline IS NOT NULL THEN
                UPDATE public.data_sync_log l
                   SET status        = 'reaped',
                       completed_at  = v_run_end,
                       error_message = 'reaped_orphan — the unit''s cron run ended failed: '
                                       || left(COALESCE(r.run_message, ''), 200),
                       metadata      = COALESCE(l.metadata, '{}'::jsonb) || jsonb_build_object(
                                         'reaped', true, 'reaped_at', v_now,
                                         'reaped_by', 'dispatch_one_unit', 'armed_jobname', r.armed_jobname)
                 WHERE l.pipeline = r.pipeline AND l.status = 'running'
                   AND l.started_at >= r.run_start AND l.started_at <= v_run_end;
                GET DIAGNOSTICS v_closed = ROW_COUNT;
              END IF;
              -- FIX-1521 (cc-431 G1): what a succeeded vacuum left. A one-shot of a
              -- dead_tuples row whose run succeeded reads its table's dead tuples
              -- now, the trigger as step 6's branch computes it (the same lines),
              -- and the line, trigger x pct / 100; over is the branch's own >=.
              -- A failed run, a rule the regex does not match, no vac_rel or no
              -- stats row reads nothing. Read here so the reap's reason can say
              -- it; written after the INSERT, so `at` is the row's own ticked_at.
              -- Each half in its own block: a stamp that fails never fails the reap.
              v_left := NULL;
              IF r.run_status = 'succeeded' THEN
                BEGIN
                  SELECT j.deadline_rule,
                         CASE WHEN j.unit_shape = 'bare'
                              THEN to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))
                         END
                    INTO v_left_rule, v_left_rel
                    FROM public.job_registry j
                   WHERE j.job = r.job;
                  v_m := regexp_match(v_left_rule,
                           '^dead_tuples > ([0-9]+(?:\.[0-9]+)?)% of trigger(?:\s*\+\s*floor\s+(.+))?$');
                  IF v_m IS NOT NULL AND v_left_rel IS NOT NULL THEN
                    SELECT c.reltuples, c.reloptions, s.n_dead_tup, c.relpages, c.relallvisible,
                           s.schemaname || '.' || s.relname
                      INTO v_reltuples, v_relopts, v_dead, v_left_pages, v_left_allvis, v_left_name
                      FROM pg_class c
                      LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
                     WHERE c.oid = v_left_rel;
                    IF v_dead IS NOT NULL THEN
                      -- step 6's v_trigger lines, character for character (a text case pins it)
                v_trigger :=
                  COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(v_relopts) o
                             WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_threshold'),
                           current_setting('autovacuum_vacuum_threshold')::numeric)
                  + COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(v_relopts) o
                               WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_scale_factor'),
                             current_setting('autovacuum_vacuum_scale_factor')::numeric)
                    * GREATEST(v_reltuples, 0)::numeric;
                      v_left_line := v_trigger * v_m[1]::numeric / 100;
                      v_left := jsonb_build_object(
                        'job', r.job, 'rel', v_left_name, 'n_dead_tup', v_dead,
                        'trigger', v_trigger, 'pct', v_m[1]::numeric, 'line', v_left_line,
                        'over', v_dead >= v_left_line,
                        'relpages', v_left_pages, 'relallvisible', v_left_allvis,
                        'run_end', v_run_end, 'armed_jobname', r.armed_jobname);
                    END IF;
                  END IF;
                EXCEPTION WHEN OTHERS THEN
                  RAISE WARNING '[dispatcher] vacuum_left read for % failed: % %', r.job, SQLSTATE, SQLERRM;
                  v_left := NULL;
                END;
              END IF;
              INSERT INTO public.dispatch_log
                (source, job, decision, reason, armed_jobid, armed_jobname, armed_for, unit_ms)
              VALUES
                (v_source, r.job, 'reaped',
                 r.run_status || ': ' || left(COALESCE(r.run_message, ''), 200)
                   || CASE WHEN v_closed > 0 THEN format('; closed %s running row(s)', v_closed) ELSE '' END
                   -- FIX-1521 (cc-431 G1): a vacuum that left its table over the line says so
                   || CASE WHEN (v_left->>'over')::boolean
                           THEN format('; left %s dead, line %s', v_left->>'n_dead_tup', round(v_left_line)) ELSE '' END,
                 r.armed_jobid, r.armed_jobname, r.armed_for,
                 round(EXTRACT(epoch FROM (v_run_end - r.run_start)) * 1000)::int)
              RETURNING ticked_at INTO v_left_at;
              -- FIX-1521 (cc-431 G1): the stamp, on every succeeded reap of such a
              -- row, over or not, so a clean vacuum replaces an old `over` stamp.
              -- Read by step 6's dead_tuples branch (G2) and by the canary.
              IF v_left IS NOT NULL THEN
                BEGIN
                  INSERT INTO public.pipeline_state (key, value, updated_at)
                  VALUES ('vacuum_left:' || r.job, jsonb_build_object('at', v_left_at) || v_left, now())
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at;
                EXCEPTION WHEN OTHERS THEN
                  RAISE WARNING '[dispatcher] vacuum_left stamp for % failed: % %', r.job, SQLSTATE, SQLERRM;
                END;
              END IF;
              -- FIX-1444 D5 (i): a one-shot that failed on a stall class struck the
              -- box, not its job; step 4 writes the strike. Never `server restarted`.
              IF r.run_status = 'failed' AND v_strike_why IS NULL
                 AND lower(COALESCE(r.run_message, '')) NOT LIKE '%server restarted%' THEN
                v_strike_why := r.job || ': ' || substring(lower(COALESCE(r.run_message, '')) FROM c_stall_re);
              END IF;
            ELSIF r.run_status IS NOT NULL THEN
              NULL;  -- starting / connecting / sending / running: an occupant (step 5)
            ELSIF NOT r.job_exists THEN
              DELETE FROM public.cron_job_budget WHERE jobname = r.armed_jobname;
              INSERT INTO public.dispatch_log
                (source, job, decision, reason, armed_jobid, armed_jobname, armed_for)
              VALUES
                (v_source, r.job, 'reaped',
                 'job row gone — unscheduled by hand before any run row',
                 r.armed_jobid, r.armed_jobname, r.armed_for);
            ELSIF r.armed_for + make_interval(secs => 3 * v_dials.tick_seconds) < v_now THEN
              PERFORM cron.unschedule(r.armed_jobid);
              DELETE FROM public.cron_job_budget WHERE jobname = r.armed_jobname;
              INSERT INTO public.dispatch_log
                (source, job, decision, reason, armed_jobid, armed_jobname, armed_for)
              VALUES
                (v_source, r.job, 'missed',
                 format('no job_run_details row by %s — pg_cron dropped the firing (D1); '
                        'idempotent_refire %s; the row stays eligible',
                        r.armed_for + make_interval(secs => 3 * v_dials.tick_seconds),
                        COALESCE(r.refire::text, 'unknown')),
                 r.armed_jobid, r.armed_jobname, r.armed_for);
            END IF;
          END LOOP;
        END IF;

        -- ── 3b. reap a GHA arm (N2, FIX-1336) ─────────────────────────────
        -- A github_actions row arms a REQUEST STAMP (pipeline_state
        -- gha_dispatch_request_<stem>), not a one-shot: the */5 nightly-request
        -- route fires workflow_dispatch on it and consumes it. Live = a stamp
        -- with no reaped_at. The run is read from the row's pipeline rows
        -- started at or after the request (the nightly's four phases).
        FOR r IN
          SELECT j.job, j.pipeline, j.budget_seconds, j.idempotent_refire,
                 ps.key AS req_key, ps.value AS req,
                 (ps.value->>'requested_at')::timestamptz AS req_at,
                 'gha_dispatch_' || substring(j.unit_call FROM '^gha-dispatch:([a-z0-9-]+)$') AS stamp_key
            FROM public.job_registry j
            JOIN public.pipeline_state ps
              ON ps.key = 'gha_dispatch_request_' || substring(j.unit_call FROM '^gha-dispatch:([a-z0-9-]+)$')
           WHERE j.runner = 'github_actions' AND j.unit_call ~ '^gha-dispatch:[a-z0-9-]+$'
             AND ps.value->>'reaped_at' IS NULL
           ORDER BY j.job
        LOOP
          -- the route's answer: the request's own outcome (consumed), else the
          -- gha_dispatch_<stem> stamp when it was written at or after the request
          SELECT COALESCE(r.req->>'outcome',
                          CASE WHEN (s.value->>'at')::timestamptz >= r.req_at THEN s.value->>'status' END),
                 COALESCE(r.req->>'http_status',
                          CASE WHEN (s.value->>'at')::timestamptz >= r.req_at THEN s.value->>'http_status' END)
            INTO v_g_status, v_g_http
            FROM (SELECT 1) one
            LEFT JOIN public.pipeline_state s ON s.key = r.stamp_key;
          SELECT bool_or(l.status = 'running'), min(l.started_at)
            INTO v_g_running, v_g_first
            FROM public.data_sync_log l
           WHERE l.pipeline = r.pipeline AND l.started_at >= r.req_at;
          SELECT l.metadata->>'phase', l.status, l.completed_at
            INTO v_g_phase, v_g_st, v_g_end
            FROM public.data_sync_log l
           WHERE l.pipeline = r.pipeline AND l.started_at >= r.req_at AND l.status <> 'running'
           ORDER BY l.completed_at DESC NULLS LAST, l.started_at DESC
           LIMIT 1;
          v_g_dec := NULL;
          v_g_why := NULL;
          v_g_ms  := NULL;
          IF v_g_status IN ('refused', 'error') THEN
            v_g_dec := 'reaped';
            v_g_why := format('failed: dispatch %s %s', v_g_status, COALESCE(v_g_http, 'no-http'));
          ELSIF r.job <> c_landing_job AND COALESCE(v_g_running, false)
                AND v_now > r.req_at + make_interval(secs => COALESCE(r.budget_seconds, 18000)) THEN
            -- FIX-1454 D1 (a) (cc-318): a run still `running` past its request's
            -- budget was abandoned by its runner (killed at timeout-minutes, or a
            -- runner lost). Its rows close as reap_stale_sync_log() closes one:
            -- completed_at left as it is (FIX-944), so the reap instant is never
            -- read as a runtime. Never the nightly: its phases run for hours.
            UPDATE public.data_sync_log l
               SET status        = 'reaped',
                   error_message = format('reaped_orphan — still running %s s past the GHA request''s budget; '
                                          'started_at..reap time is NOT a runtime (FIX-944)',
                                          COALESCE(r.budget_seconds, 18000)),
                   metadata      = COALESCE(l.metadata, '{}'::jsonb) || jsonb_build_object(
                                     'reaped', true, 'reaped_at', v_now,
                                     'reaped_by', 'dispatch_one_unit', 'armed_jobname', r.req_key)
             WHERE l.pipeline = r.pipeline AND l.status = 'running' AND l.started_at >= r.req_at;
            GET DIAGNOSTICS v_closed = ROW_COUNT;
            v_g_dec := 'reaped';
            v_g_why := format('failed: GHA running past its budget (%s s); closed %s running row(s)',
                              COALESCE(r.budget_seconds, 18000), v_closed);
          ELSIF COALESCE(v_g_running, false) THEN
            NULL;  -- a phase is running: an occupant (step 5)
          ELSIF v_g_phase = c_gha_tail THEN
            v_g_dec := 'reaped';
            v_g_why := CASE WHEN v_g_st = 'failed' THEN 'failed: GHA ' || c_gha_tail || ' failed'
                            ELSE 'succeeded: GHA' END;
            v_g_ms  := round(EXTRACT(epoch FROM (v_g_end - v_g_first)) * 1000)::int;
          ELSIF r.job <> c_landing_job AND v_g_st IS NOT NULL AND v_g_phase IS NULL THEN
            -- FIX-1454 D1 (b) (cc-318): a one-row workflow ends on its own row.
            -- Nothing is running (the branch above) and its terminal row carries
            -- no phase: reaped now, not after c_gha_quiet. complete | partial is
            -- a clean stop (the row advances its stale_after anchor).
            v_g_dec := 'reaped';
            v_g_why := CASE WHEN v_g_st IN ('complete', 'partial') THEN 'succeeded: GHA'
                            ELSE 'failed: GHA ' || v_g_st END;
            v_g_ms  := round(EXTRACT(epoch FROM (COALESCE(v_g_end, v_now) - v_g_first)) * 1000)::int;
          ELSIF v_g_end IS NOT NULL AND v_g_end < v_now - c_gha_quiet THEN
            v_g_dec := 'reaped';
            v_g_why := format('failed: GHA %s %s', COALESCE(v_g_phase, '(no phase)'), v_g_st);
          ELSIF v_g_first IS NULL AND v_g_status IS NULL AND v_now > r.req_at + c_gha_fire_lapse THEN
            v_g_dec := 'missed';
            v_g_why := format('no dispatch by %s — the request route did not fire (N2); idempotent_refire %s; '
                              'the row stays due inside its window',
                              date_trunc('second', r.req_at + c_gha_fire_lapse), r.idempotent_refire);
          ELSIF v_g_first IS NULL AND v_now > r.req_at + make_interval(secs => COALESCE(r.budget_seconds, 18000)) THEN
            v_g_dec := 'reaped';
            v_g_why := format('failed: GHA no %s row within %s s of the request', r.pipeline,
                              COALESCE(r.budget_seconds, 18000));
          END IF;
          IF v_g_dec IS NULL THEN
            -- FIX-1444 D3 (L): the nightly live past landing_after_minutes is a
            -- landing. Until it reaps, hold to its start + its budget: a PROVISIONAL
            -- cap, for a request that never reaps. Here the cap only moves later.
            IF r.job = c_landing_job AND v_dials.landing_after_minutes > 0 AND v_dials.landing_quiet_factor > 0
               AND v_now - COALESCE(v_g_first, r.req_at) > make_interval(mins => v_dials.landing_after_minutes) THEN
              v_land_start := COALESCE(v_g_first, r.req_at);
              v_land_until := v_land_start + make_interval(secs => COALESCE(r.budget_seconds, 18000));
              IF NOT COALESCE((SELECT (ps.value->>'landing_until')::timestamptz >= v_land_until
                                 FROM public.pipeline_state ps WHERE ps.key = c_hold_key), false) THEN
                INSERT INTO public.pipeline_state AS ps (key, value, updated_at)
                VALUES (c_hold_key, jsonb_build_object(
                          'landing_until', v_land_until,
                          'landing_set_by', format('provisional: nightly live since %s; its start + %s s budget',
                                                   date_trunc('second', v_land_start), COALESCE(r.budget_seconds, 18000))), now())
                ON CONFLICT (key) DO UPDATE SET value = ps.value || EXCLUDED.value, updated_at = now();
              END IF;
            END IF;
            v_gha_jobs  := v_gha_jobs  || r.job;
            v_gha_names := v_gha_names || r.req_key;
            CONTINUE;
          END IF;
          -- D-h (FIX-1337): the kill-path sweep. A SIGTERM'd claimant leaves
          -- its session hold rows; with no session HELD (the lock, not the
          -- label) they are leftovers. The clearGuardedHolds SQL verbatim
          -- (prod-session.ts) — never a human hold, never a cadence row.
          v_swept := NULL;
          IF (EXISTS (SELECT 1 FROM public.rollup_watch_overrides o
                       WHERE o.hold_reason LIKE 'prod session held: %' OR o.note = c_sweep_note)
              OR EXISTS (SELECT 1 FROM public.pipeline_state WHERE key = 'prod_session'))
             AND NOT COALESCE((public.prod_session_state()->>'held')::boolean, true) THEN
            UPDATE public.rollup_watch_overrides
               SET held_since = NULL, hold_reason = NULL, updated_at = now()
             WHERE hold_reason LIKE 'prod session held: %';
            GET DIAGNOSTICS v_swept = ROW_COUNT;
            DELETE FROM public.rollup_watch_overrides
             WHERE note = c_sweep_note AND held_since IS NULL AND retired_at IS NULL AND cadence_hours IS NULL;
            DELETE FROM public.pipeline_state WHERE key = 'prod_session';
          END IF;
          INSERT INTO public.dispatch_log
            (source, job, decision, reason, armed_jobname, armed_for, unit_ms)
          VALUES
            (v_source, r.job, v_g_dec,
             left(v_g_why || CASE WHEN v_swept IS NOT NULL THEN format('; swept %s hold(s)', v_swept) ELSE '' END, 400),
             r.req_key, r.req_at, v_g_ms);
          UPDATE public.pipeline_state
             SET value = value || jsonb_build_object('reaped_at', v_now, 'reap', v_g_dec || ': ' || left(v_g_why, 200)),
                 updated_at = now()
           WHERE key = r.req_key;
          -- FIX-1444 D3 (L): at the nightly's reap (any `reaped`), a wall of at least
          -- landing_after_minutes holds to now + LEAST(landing_quiet_factor × wall,
          -- c_landing_cap), REPLACING the provisional cap (so it may move earlier).
          -- Under the threshold, a provisional cap still standing ends now. The wall
          -- is v_g_ms, else now − its first phase start; no phase row, no spend: 0.
          -- A `missed` request sets nothing.
          IF r.job = c_landing_job AND v_g_dec = 'reaped'
             AND v_dials.landing_after_minutes > 0 AND v_dials.landing_quiet_factor > 0 THEN
            v_land_wall  := COALESCE(v_g_ms / 1000.0, EXTRACT(epoch FROM (v_now - v_g_first)), 0);
            v_land_until := NULL;
            IF v_land_wall >= v_dials.landing_after_minutes * 60 THEN
              v_land_until := v_now + LEAST(make_interval(secs => (v_dials.landing_quiet_factor * v_land_wall)::float8), c_landing_cap);
              v_land_by    := format('nightly wall %s s × %s from its reap%s', round(v_land_wall), v_dials.landing_quiet_factor,
                                     CASE WHEN v_land_until = v_now + c_landing_cap THEN ', capped at 12 h' ELSE '' END);
            ELSIF (SELECT ps.value->>'landing_set_by' LIKE 'provisional:%'
                          AND (ps.value->>'landing_until')::timestamptz > v_now
                     FROM public.pipeline_state ps WHERE ps.key = c_hold_key) THEN
              v_land_until := v_now;
              v_land_by    := format('nightly reaped at wall %s s, under %s min: its provisional cap ends',
                                     round(v_land_wall), v_dials.landing_after_minutes);
            END IF;
            IF v_land_until IS NOT NULL THEN
              INSERT INTO public.pipeline_state AS ps (key, value, updated_at)
              VALUES (c_hold_key, jsonb_build_object('landing_until', v_land_until, 'landing_set_by', v_land_by), now())
              ON CONFLICT (key) DO UPDATE SET value = ps.value || EXCLUDED.value, updated_at = now();
            END IF;
          END IF;
        END LOOP;

        -- ── 4. the box ────────────────────────────────────────────────────
        v_box := public.box_is_saturated(p_include_watchdog_wall := false);
        -- FIX-1444 D5 (cc-303): S, the stall, at most one strike per tick: (i) a
        -- one-shot's stall-class failure, recorded by the reap above, or (ii) this
        -- tick's stale / fork_failures skip with c_skip_n more inside c_skip_win and
        -- after the last strike. A strike: strikes + 1 (1 past c_strike_win) and
        -- stall_until = now + LEAST(stall_hold_minutes × 2^(strikes − 1), c_stall_cap)
        -- minutes. The box skip below is logged exactly as before.
        SELECT value INTO v_hold FROM public.pipeline_state WHERE key = c_hold_key;
        IF v_strike_why IS NULL AND COALESCE((v_box->>'saturated')::boolean, true)
           AND v_box->>'reason' IN ('stale', 'fork_failures')
           AND (SELECT count(*) FROM public.dispatch_log x
                 WHERE x.decision = 'skipped'
                   AND (x.reason LIKE 'box: stale%' OR x.reason LIKE 'box: fork_failures%')
                   AND x.ticked_at > v_now - c_skip_win
                   AND x.ticked_at > COALESCE((v_hold->>'strike_at')::timestamptz, '-infinity'::timestamptz)) >= c_skip_n THEN
          v_strike_why := format('%s box skips', c_skip_n + 1);
          v_strike_box := true;
        END IF;
        IF v_strike_why IS NOT NULL AND v_dials.stall_hold_minutes > 0 THEN
          v_strikes := CASE WHEN (v_hold->>'strike_at')::timestamptz > v_now - c_strike_win
                            THEN COALESCE((v_hold->>'strikes')::int, 0) + 1 ELSE 1 END;
          INSERT INTO public.pipeline_state AS ps (key, value, updated_at)
          VALUES (c_hold_key, jsonb_build_object(
                    'strikes', v_strikes, 'strike_at', v_now,
                    'stall_until', v_now + make_interval(mins =>
                      LEAST(v_dials.stall_hold_minutes * 2 ^ LEAST(v_strikes - 1, 30), c_stall_cap)::int),
                    'stall_set_by', format('strike %s: %s', v_strikes, v_strike_why)), now())
          ON CONFLICT (key) DO UPDATE SET value = ps.value || EXCLUDED.value, updated_at = now()
          RETURNING value INTO v_hold;
        ELSE
          v_strike_box := false;
        END IF;
        IF COALESCE((v_box->>'saturated')::boolean, true) THEN
          v_decision := 'skipped';
          v_reason   := 'box: ' || COALESCE(v_box->>'reason', 'unknown');
          v_box_out  := v_box->'readings';
          EXIT body;
        END IF;
        -- FIX-1354 (D2): the mirror, read ONCE per tick: step 4's own readings,
        -- never pipeline_state per row. A stale or absent mirror leaves it NULL
        -- and step 6's headroom test is skipped (fail-open; mem_stale counts it).
        IF NOT COALESCE((v_box->'readings'->'thresholds'->'memory'->>'mem_stale')::boolean, true) THEN
          v_mem_avail := (v_box->'readings'->'memory'->>'mem_available_mb')::int;
        END IF;

        -- ── 4b. the hold (FIX-1444, cc-303) ───────────────────────────────
        -- D4: with the box clear, the hold in force (D1: the latest *_until still
        -- in the future; its kind names the row) skips the tick as `hold: <kind>
        -- until <instant> (<set_by>)`, the box readings attached as on a box skip.
        -- The reaps (3, 3b) ran under it; pause (2) still precedes them.
        SELECT h.kind, h.until INTO v_hold_kind, v_hold_until
          FROM (VALUES ('landing', (v_hold->>'landing_until')::timestamptz),
                       ('stall',   (v_hold->>'stall_until')::timestamptz),
                       ('manual',  (v_hold->>'manual_until')::timestamptz)) AS h(kind, until)
         WHERE h.until > v_now
         ORDER BY h.until DESC
         LIMIT 1;
        IF v_hold_kind IS NOT NULL THEN
          v_decision := 'skipped';
          v_reason   := format('hold: %s until %s (%s)', v_hold_kind, date_trunc('second', v_hold_until),
                               COALESCE(v_hold->>(v_hold_kind || '_set_by'), 'set_by not recorded'));
          v_box_out  := v_box->'readings';
          EXIT body;
        END IF;
        -- D7: the ramp. A hold that has expired (E, its latest *_until) ramps to
        -- E + ramp_minutes, anchored on the expiry (one long past is inert); a
        -- box: io_throttled skip inside c_io_recent ramps to now + ramp_minutes.
        -- Under a ramp the pick's units ceiling is LEAST(max_concurrent_units, 1).
        IF v_dials.ramp_minutes > 0 THEN
          v_hold_last  := GREATEST((v_hold->>'landing_until')::timestamptz, (v_hold->>'stall_until')::timestamptz,
                                   (v_hold->>'manual_until')::timestamptz);
          v_ramp_until := (v_hold->>'ramp_until')::timestamptz;
          IF v_hold_last IS NOT NULL
             AND (v_ramp_until IS NULL OR v_ramp_until < v_hold_last + make_interval(mins => v_dials.ramp_minutes)) THEN
            v_ramp_until := v_hold_last + make_interval(mins => v_dials.ramp_minutes);
          END IF;
          IF EXISTS (SELECT 1 FROM public.dispatch_log x
                      WHERE x.decision = 'skipped' AND x.reason LIKE 'box: io_throttled%'
                        AND x.ticked_at > v_now - c_io_recent) THEN
            v_ramp_until := GREATEST(v_ramp_until, v_now + make_interval(mins => v_dials.ramp_minutes));
          END IF;
          IF v_ramp_until IS DISTINCT FROM (v_hold->>'ramp_until')::timestamptz THEN
            INSERT INTO public.pipeline_state AS ps (key, value, updated_at)
            VALUES (c_hold_key, jsonb_build_object('ramp_until', v_ramp_until), now())
            ON CONFLICT (key) DO UPDATE SET value = ps.value || EXCLUDED.value, updated_at = now();
          END IF;
        END IF;
        v_max_units := CASE WHEN v_ramp_until > v_now THEN LEAST(v_dials.max_concurrent_units, 1)
                            ELSE v_dials.max_concurrent_units END;

        -- ── 5. the census ─────────────────────────────────────────────────
        SELECT COALESCE(array_agg(a.job ORDER BY a.id), '{}'),
               COALESCE(array_agg(a.armed_jobname ORDER BY a.id), '{}')
          INTO v_armed_jobs, v_armed_names
          FROM public.dispatch_log a
         WHERE a.armed_jobid IS NOT NULL AND a.decision = 'armed'
           AND NOT EXISTS (SELECT 1 FROM public.dispatch_log x
                            WHERE x.armed_jobid = a.armed_jobid
                              AND x.decision IN ('reaped', 'missed'));
        v_armed_jobs  := v_armed_jobs  || v_gha_jobs;   -- N2 (FIX-1336): a GHA request not yet reaped
        v_armed_names := v_armed_names || v_gha_names;  -- is an occupant, as an armed one-shot is

        WITH reg AS (
          SELECT j.job, j.pipeline, j.cap_mb, j.exclusion_group, j.anchor_cadence,  -- FIX-1367 (cc-357 D5)
                 substring(j.unit_call FROM '^\s*(?:CALL|SELECT)\s+public\.([a-zA-Z0-9_]+)\s*\(') AS routine,
                 lower(regexp_replace(j.unit_call, '^\s+|\s*;?\s*$', '', 'g')) AS unit_stmt,  -- FIX-1367 (cc-362 E3)
                 CASE WHEN j.unit_shape = 'bare'
                      THEN to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))
                 END AS vac_rel,
                 EXISTS (SELECT 1 FROM cron.job c WHERE c.jobname = j.job AND c.active) AS cron_active
            FROM public.job_registry j
           WHERE j.job <> c_tick_job
        ), obs AS (
          SELECT 'armed:' || a.armed_jobname AS unit_key, a.job
            FROM unnest(v_armed_jobs, v_armed_names) AS a(job, armed_jobname)
          UNION ALL
          SELECT 'pipeline:' || l.pipeline, reg.job
            FROM (SELECT DISTINCT d.pipeline, d.metadata->>'cadence' AS cadence FROM public.data_sync_log d
                   WHERE d.status = 'running' AND d.started_at > v_now - c_running_win) l
            -- FIX-1367 (cc-357 D5): a running row maps to the registry row whose
            -- anchor_cadence is its metadata.cadence. A row with no cadence, a
            -- registry row with no anchor_cadence, or a cadence no row on the
            -- pipeline anchors to, maps as before: to every row on the pipeline.
            JOIN reg ON reg.pipeline = l.pipeline
                    AND (l.cadence IS NULL OR reg.anchor_cadence IS NULL OR reg.anchor_cadence = l.cadence
                         OR NOT EXISTS (SELECT 1 FROM reg r2
                                         WHERE r2.pipeline = l.pipeline AND r2.anchor_cadence = l.cadence))
          UNION ALL
          SELECT 'routine:' || reg.routine, reg.job
            FROM pg_stat_activity s
            JOIN reg ON reg.routine IS NOT NULL
                    AND reg.exclusion_group IS NOT NULL
                    AND s.query ~* ('(CALL|SELECT)\s+(public\.)?' || reg.routine || '\s*\(')
                    -- FIX-1367 (cc-362 E3): where two or more rows name the routine, a
                    -- statement maps to the row or rows whose own unit_call (less its
                    -- trailing semicolon and outer whitespace, any case) it contains.
                    -- Containing none of them, or a routine two of whose rows share one
                    -- unit_call, maps as before: to every row on the routine.
                    AND (strpos(lower(s.query), reg.unit_stmt) > 0
                         OR NOT EXISTS (SELECT 1 FROM reg r2
                                         WHERE r2.routine = reg.routine AND r2.exclusion_group IS NOT NULL
                                           AND strpos(lower(s.query), r2.unit_stmt) > 0)
                         OR EXISTS (SELECT 1 FROM reg r2 JOIN reg r3 ON r3.routine = r2.routine AND r3.job > r2.job
                                     WHERE r2.routine = reg.routine
                                       AND r2.exclusion_group IS NOT NULL AND r3.exclusion_group IS NOT NULL
                                       AND r3.unit_stmt = r2.unit_stmt))
           WHERE s.state <> 'idle'
             AND s.backend_type = 'client backend'
             AND s.pid <> pg_backend_pid()
          UNION ALL
          SELECT 'vacuum:' || p.relid::text, reg.job
            FROM pg_stat_progress_vacuum p
            LEFT JOIN reg ON reg.vac_rel = p.relid
           WHERE p.datname = current_database()
        ), units AS (
          SELECT o.unit_key,
                 array_agg(DISTINCT o.job) FILTER (WHERE o.job IS NOT NULL) AS jobs
            FROM obs o
           GROUP BY o.unit_key
        ), rep AS (
          SELECT u.unit_key, u.jobs,
                 (SELECT reg.job FROM reg
                   WHERE reg.job = ANY (u.jobs)
                   ORDER BY (reg.job = ANY (v_armed_jobs)) DESC, reg.cron_active DESC,
                            reg.cap_mb DESC NULLS LAST, reg.job
                   LIMIT 1) AS rep_job
            FROM units u
        )
        SELECT
          (SELECT count(DISTINCT rep_job) FROM rep WHERE rep_job IS NOT NULL)::int,
          (SELECT COALESCE(sum(COALESCE(reg.cap_mb, c_cap_default)), 0)
             FROM (SELECT DISTINCT rep_job FROM rep WHERE rep_job IS NOT NULL) d
             JOIN reg ON reg.job = d.rep_job)::int
            + (SELECT count(*) FROM rep WHERE rep_job IS NULL)::int * c_cap_default,
          COALESCE((SELECT array_agg(DISTINCT j) FROM rep, unnest(rep.jobs) j), '{}'),
          COALESCE((SELECT array_agg(DISTINCT reg.exclusion_group)
                      FROM rep, unnest(rep.jobs) j JOIN reg ON reg.job = j
                     WHERE reg.exclusion_group IS NOT NULL), '{}')
          INTO v_live_units, v_live_caps, v_live_jobs, v_busy_groups;

        v_held := COALESCE((public.prod_session_state()->>'held')::boolean, true);

        -- D-a (FIX-1322): the VACUUM occupant, once per tick — a VACUUM running
        -- in this database (autovacuum included), else an armed VACUUM
        -- one-shot not yet reaped. NULL when neither. Read by `io:` below.
        SELECT 'vacuum:' || COALESCE(c.relname::text, p.relid::text, 'pid ' || p.pid)
          INTO v_vacuum_live
          FROM pg_stat_progress_vacuum p
          LEFT JOIN pg_class c ON c.oid = p.relid
         WHERE p.datname = current_database()
         ORDER BY p.pid
         LIMIT 1;
        IF v_vacuum_live IS NULL THEN
          SELECT j.job INTO v_vacuum_live
            FROM public.job_registry j
           WHERE j.job = ANY (v_armed_jobs) AND j.unit_call ~* '^\s*VACUUM'
           ORDER BY j.job
           LIMIT 1;
        END IF;

        -- ── 6. pick ───────────────────────────────────────────────────────
        -- The pipeline-less rows' own cron history, one scan, only when needed.
        IF EXISTS (SELECT 1 FROM public.job_registry j
                    WHERE j.runner = 'pg_cron' AND j.pipeline IS NULL AND j.job <> c_tick_job
                      AND j.deadline_rule ~ '^(stale_after|by) ') THEN
          SELECT COALESCE(jsonb_object_agg(x.jobname, x.last_end), '{}'::jsonb) INTO v_cron_last
            FROM (SELECT c.jobname, max(d.end_time) AS last_end
                    FROM cron.job_run_details d
                    JOIN cron.job c ON c.jobid = d.jobid
                   WHERE d.status = 'succeeded'
                     AND c.jobname IN (SELECT j.job FROM public.job_registry j
                                        WHERE j.runner = 'pg_cron' AND j.pipeline IS NULL
                                          AND j.deadline_rule ~ '^(stale_after|by) ')
                   GROUP BY c.jobname) x;
        END IF;

        FOR r IN
          SELECT j.job, j.pipeline, j.unit_shape, j.unit_call, j.priority, j.deadline_rule,
                 j.cap_mb, j.exclusion_group, j.budget_seconds, j.gates,
                 j.phase_lock, j.phase_due_at,
                 j.runner, j.by_window_minutes, j.yield_to, j.yield_lead_seconds,
                 j.anchor_cadence,
                 CASE WHEN j.unit_shape = 'bare'
                      THEN to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))
                 END AS vac_rel
            FROM public.job_registry j
           WHERE (j.runner = 'pg_cron'
                  OR (j.runner = 'github_actions' AND j.unit_call ~ '^gha-dispatch:[a-z0-9-]+$'))  -- N2 (FIX-1336)
             AND j.deadline_rule NOT LIKE 'at %'
             AND j.job <> c_tick_job
           -- FIX-1331: a row that yields is visited after every peer, so the
           -- peers' ttds are in v_ttds when its yield is read. The pick ranks
           -- by (priority, ttd, job) explicitly; the order moves nothing else.
           ORDER BY cardinality(j.yield_to) > 0, j.priority, j.job
        LOOP
          v_rows := v_rows + 1;
          v_ttd := NULL;
          v_bad := NULL;
          v_last := NULL;
          v_term := NULL;
          v_adv_start := NULL;
          v_locked := false;
          v_next_due := NULL;

          IF r.deadline_rule ~ '^(stale_after|by) ' THEN
            IF r.pipeline IS NOT NULL THEN
              -- FIX-1330: the newest advancing row, and the next-due it reported
              -- (one read: max(completed_at) and its metadata.next_due_at).
              -- FIX-1361: a row that shares its pipeline (anchor_cadence set)
              -- anchors on its OWN cadence's rows, so a sibling's completion
              -- never satisfies its slot.
              SELECT l.completed_at, l.metadata->>'next_due_at' INTO v_last, v_next_due
                FROM public.data_sync_log l
               WHERE l.pipeline = r.pipeline AND l.status IN ('complete', 'partial')
                 AND l.completed_at IS NOT NULL
                 AND (r.anchor_cadence IS NULL OR l.metadata->>'cadence' = r.anchor_cadence)
               ORDER BY l.completed_at DESC
               LIMIT 1;
            ELSE
              v_last := GREATEST(
                (v_cron_last->>r.job)::timestamptz,
                (SELECT max(x.ticked_at) FROM public.dispatch_log x
                  WHERE x.armed_jobid IS NOT NULL AND x.job = r.job
                    AND x.decision = 'reaped' AND x.reason LIKE 'succeeded%'));
            END IF;
          END IF;

          -- D-b (FIX-1323): the phase lock, a per-row opt-in. Only a
          -- phase_lock row with a recorded due reads its last advancing
          -- unit's START: a pipeline's newest complete|partial row (the row
          -- v_last came from), a bare row's newest `reaped succeeded`
          -- one-shot's armed_for. On time = it started inside the arm window
          -- after that due (due → the next odd tick <= 2 min → +2 min to the
          -- one-shot, +2 more on a :15/:45 skip <= 6 min; 4 ticks covers it).
          IF r.phase_lock AND r.phase_due_at IS NOT NULL THEN
            IF r.pipeline IS NOT NULL THEN
              SELECT max(l.started_at) INTO v_adv_start
                FROM public.data_sync_log l
               WHERE l.pipeline = r.pipeline AND l.status IN ('complete', 'partial')
                 AND l.completed_at = v_last
                 AND (r.anchor_cadence IS NULL OR l.metadata->>'cadence' = r.anchor_cadence);  -- FIX-1361
            ELSE
              SELECT x.armed_for INTO v_adv_start
                FROM public.dispatch_log x
               WHERE x.armed_jobid IS NOT NULL AND x.job = r.job
                 AND x.decision = 'reaped' AND x.reason LIKE 'succeeded%'
               ORDER BY x.ticked_at DESC
               LIMIT 1;
            END IF;
            v_locked := COALESCE(v_adv_start >= r.phase_due_at
                                 AND v_adv_start < r.phase_due_at + make_interval(secs => 4 * v_dials.tick_seconds),
                                 false);
          END IF;

          BEGIN
            IF r.deadline_rule LIKE 'stale_after %' THEN
              v_iv  := substring(r.deadline_rule FROM '^stale_after\s+(.+)$')::interval;
              -- FIX-1330 (D-f): a unit that reported its own next-due holds the
              -- row until then — GREATEST(last + interval, next_due_at).
              v_ttd := CASE WHEN v_last IS NULL THEN interval '-1 second'
                            WHEN v_locked THEN GREATEST(r.phase_due_at + v_iv,
                              CASE WHEN v_next_due ~ '^\d{4}-\d\d-\d\d[ T]' THEN v_next_due::timestamptz END) - v_now
                            ELSE GREATEST(v_last + v_iv,
                              CASE WHEN v_next_due ~ '^\d{4}-\d\d-\d\d[ T]' THEN v_next_due::timestamptz END) - v_now END;
              v_term := CASE WHEN v_last IS NULL THEN 'null_anchor' ELSE 'stale_after' END;

            ELSIF r.deadline_rule LIKE 'by %' THEN
              -- D-d (FIX-1329): daily, weekly and monthly slots.
              v_slot_prev := public.cron_prev_slot(substring(r.deadline_rule FROM '^by\s+(.+)$'), v_now);
              v_slot_next := public.cron_next_slot(substring(r.deadline_rule FROM '^by\s+(.+)$'), v_now);
              IF v_slot_prev IS NULL OR v_slot_next IS NULL THEN
                v_bad := 'by: unsupported schedule (daily M H * * *, weekly M H * * D, monthly M H D * * only)';
              ELSE
                -- D-b (N2): with by_window_minutes, a slot not met is due only
                -- inside [slot, slot + window); past it the row waits for the
                -- next slot, and the lapse writes no row of its own.
                v_ttd := CASE WHEN v_last IS NULL OR v_last < v_slot_prev
                              THEN CASE WHEN r.by_window_minutes IS NOT NULL
                                         AND v_now >= v_slot_prev + make_interval(mins => r.by_window_minutes)
                                        THEN v_slot_next - v_now
                                        ELSE v_slot_prev - v_now END
                              ELSE v_slot_next - v_now END;
                v_term := 'by';
              END IF;

            ELSIF r.deadline_rule LIKE 'dead_tuples > %' THEN
              v_m := regexp_match(r.deadline_rule,
                       '^dead_tuples > ([0-9]+(?:\.[0-9]+)?)% of trigger(?:\s*\+\s*floor\s+(.+))?$');
              IF v_m IS NULL THEN
                v_bad := 'dead_tuples: expected ''dead_tuples > <pct>% of trigger [+ floor <interval>]''';
              ELSIF r.vac_rel IS NULL THEN
                v_bad := 'dead_tuples: unit_call names no VACUUM table that exists';
              ELSE
                SELECT c.reltuples, c.reloptions, s.n_dead_tup,
                       GREATEST(s.last_vacuum, s.last_autovacuum)
                  INTO v_reltuples, v_relopts, v_dead, v_lastvac
                  FROM pg_class c
                  LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
                 WHERE c.oid = r.vac_rel;
                v_trigger :=
                  COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(v_relopts) o
                             WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_threshold'),
                           current_setting('autovacuum_vacuum_threshold')::numeric)
                  + COALESCE((SELECT split_part(o, '=', 2)::numeric FROM unnest(v_relopts) o
                               WHERE split_part(o, '=', 1) = 'autovacuum_vacuum_scale_factor'),
                             current_setting('autovacuum_vacuum_scale_factor')::numeric)
                    * GREATEST(v_reltuples, 0)::numeric;
                v_lastvac := GREATEST(v_lastvac,
                  (SELECT max(x.ticked_at) FROM public.dispatch_log x
                    WHERE x.armed_jobid IS NOT NULL AND x.job = r.job
                      AND x.decision = 'reaped' AND x.reason LIKE 'succeeded%'));
                v_pct_ttd := CASE WHEN v_dead >= v_trigger * v_m[1]::numeric / 100
                                  THEN interval '-1 second' END;
                -- FIX-1521 (cc-431 G2): a table its last dispatched vacuum left over
                -- its line waits for the floor. pipeline_state vacuum_left:<job>
                -- (step 3's stamp) with over true holds the row while v_lastvac is
                -- not later than its at: the pct term is NULL, and the floor, the
                -- ttd and the term are the lines below. Any later vacuum releases
                -- it (an autovacuum or a hand VACUUM moves v_lastvac past at; the
                -- next dispatched one's reap writes a new key). A rule with no floor
                -- is held until at + 24 hours. A request still arms a held row
                -- (cc-357's lines, unchanged). An unreadable key is no key.
                v_left_over   := NULL;
                v_left_key_at := NULL;
                BEGIN
                  SELECT (ps.value->>'over')::boolean, (ps.value->>'at')::timestamptz
                    INTO v_left_over, v_left_key_at
                    FROM public.pipeline_state ps
                   WHERE ps.key = 'vacuum_left:' || r.job
                     AND jsonb_typeof(ps.value) = 'object';
                EXCEPTION WHEN OTHERS THEN
                  v_left_over   := NULL;
                  v_left_key_at := NULL;
                END;
                IF v_left_over AND v_left_key_at IS NOT NULL
                   AND COALESCE(v_lastvac <= v_left_key_at, true)
                   AND (v_m[2] IS NOT NULL OR v_now < v_left_key_at + interval '24 hours') THEN
                  v_pct_ttd := NULL;
                END IF;
                -- D-c (FIX-1326): a floor with no anchor (no last_vacuum, no
                -- last_autovacuum, no reaped succeeded row) is DUE, as a
                -- stale_after with no v_last is. D-b: a phase-locked floor
                -- anchors to the previous due.
                v_floor_ttd := CASE WHEN v_m[2] IS NULL THEN NULL
                                    WHEN v_lastvac IS NULL THEN interval '-1 second'
                                    WHEN v_locked THEN (r.phase_due_at + v_m[2]::interval) - v_now
                                    ELSE (v_lastvac + v_m[2]::interval) - v_now END;
                v_ttd := LEAST(v_pct_ttd, v_floor_ttd);
                v_term := CASE WHEN v_floor_ttd IS NOT NULL AND v_floor_ttd <= COALESCE(v_pct_ttd, v_floor_ttd)
                               THEN CASE WHEN v_lastvac IS NULL THEN 'null_anchor' ELSE 'floor' END
                               WHEN v_pct_ttd IS NOT NULL THEN 'pct' END;
                -- cc-357 D2 (i): a request. pipeline_state vacuum_request:<job>
                -- whose requested_at is after the table's last vacuum (v_lastvac
                -- above: last_vacuum / last_autovacuum, or a reaped succeeded
                -- one-shot) and under 6 hours old makes a row that is not
                -- otherwise due due now, term request. A row already due on its
                -- floor or its pct keeps that term and ttd; the vacuum it arms
                -- consumes the request all the same. An unreadable instant is no
                -- request. The rule text and its regex do not change.
                v_req_at  := NULL;
                v_req_ttd := NULL;
                BEGIN
                  SELECT (ps.value->>'requested_at')::timestamptz INTO v_req_at
                    FROM public.pipeline_state ps
                   WHERE ps.key = 'vacuum_request:' || r.job;
                EXCEPTION WHEN OTHERS THEN
                  v_req_at := NULL;
                END;
                IF v_req_at > COALESCE(v_lastvac, '-infinity'::timestamptz)
                   AND v_req_at > v_now - interval '6 hours' THEN
                  v_req_ttd := interval '-1 second';
                END IF;
                IF v_req_ttd IS NOT NULL AND (v_ttd IS NULL OR v_ttd > interval '0') THEN
                  v_ttd  := v_req_ttd;
                  v_term := 'request';
                END IF;
              END IF;

            ELSE
              v_bad := 'unknown deadline form';
            END IF;
          EXCEPTION WHEN OTHERS THEN
            v_bad := SQLERRM;
            v_ttd := NULL;
          END;
          v_ttds := v_ttds || jsonb_build_object(r.job, v_ttd);  -- FIX-1331: the peers' ttds, once per tick

          IF v_bad IS NOT NULL THEN
            INSERT INTO public.dispatch_log (source, job, decision, reason)
            VALUES (v_source, r.job, 'unsupported_deadline',
                    left(format('deadline_rule %L: %s — excluded', r.deadline_rule, v_bad), 400));
            CONTINUE;
          END IF;
          CONTINUE WHEN v_ttd IS NULL;  -- no deadline applies: not due

          IF v_ttd > interval '0' THEN
            IF v_next_job IS NULL OR v_ttd < v_next_ttd THEN
              v_next_job := r.job;
              v_next_ttd := v_ttd;
            END IF;
            CONTINUE;
          END IF;

          -- DUE. Exclusions, first reason wins.
          -- D8 (FIX-1354): the headroom test is the ladder's third rung, below
          -- (after the cooldown and 'live' since FIX-1362).
          v_why := NULL;
          -- I6 (FIX-1316): the re-arm cooldown, before 'live'. n = this job's
          -- `reaped` rows armed after its last ADVANCING completion: a
          -- pipeline's complete|partial row (v_last's source), or for a bare
          -- row the newest `reaped succeeded`, so only its non-succeeded reaps
          -- count. `missed` never counts. In cooldown until the newest such
          -- reap + LEAST(dial x 2^(n-1), 24 h); dial 0 = off. It self-clears on
          -- the first advancing completion.
          IF v_dials.rearm_cooldown_seconds > 0 THEN
            v_adv := CASE WHEN r.pipeline IS NOT NULL
              THEN COALESCE(v_last,
                     (SELECT max(l.completed_at) FROM public.data_sync_log l
                       WHERE l.pipeline = r.pipeline AND l.status IN ('complete', 'partial')))
              ELSE GREATEST(v_last,
                     (SELECT max(x.ticked_at) FROM public.dispatch_log x
                       WHERE x.armed_jobid IS NOT NULL AND x.job = r.job
                         AND x.decision = 'reaped' AND x.reason LIKE 'succeeded%'))
            END;
            SELECT count(*), max(x.ticked_at), (array_agg(x.reason ORDER BY x.ticked_at DESC))[1]
              INTO v_cd_n, v_cd_at, v_cd_reason
              FROM public.dispatch_log x
             WHERE x.armed_jobid IS NOT NULL AND x.job = r.job AND x.decision = 'reaped'
               AND (v_adv IS NULL OR x.armed_for > v_adv)
               AND (r.pipeline IS NOT NULL OR x.reason NOT LIKE 'succeeded%');
            IF r.runner = 'github_actions' THEN
              -- N2 (FIX-1336): a GHA reap carries no jobid; its request key links it.
              SELECT count(*), max(x.ticked_at), (array_agg(x.reason ORDER BY x.ticked_at DESC))[1]
                INTO v_cd_n, v_cd_at, v_cd_reason
                FROM public.dispatch_log x
               WHERE x.armed_jobid IS NULL AND x.armed_jobname LIKE 'gha_dispatch_request_%'
                 AND x.job = r.job AND x.decision = 'reaped' AND x.ticked_at > v_now - interval '1 day'
                 AND (v_adv IS NULL OR x.armed_for > v_adv);
            END IF;
            IF v_cd_n >= 1 THEN
              v_cd_until := v_cd_at + make_interval(secs =>
                LEAST(v_dials.rearm_cooldown_seconds * 2 ^ LEAST(v_cd_n - 1, 30), 86400));
              -- D-f (FIX-1332): a unit that WROTE when it clears is honoured.
              -- The newest `skipped` row since the last advance carrying
              -- metadata.gate.backoff_until (crawl_gate's backoff /
              -- peer_backoff exits) sets the re-arm to that + 60 s; the ladder
              -- is not consulted then. An unreadable instant leaves the ladder.
              v_cd_bo := NULL;
              IF r.pipeline IS NOT NULL THEN
                BEGIN
                  SELECT (l.metadata->'gate'->>'backoff_until')::timestamptz INTO v_cd_bo
                    FROM public.data_sync_log l
                   WHERE l.pipeline = r.pipeline AND l.status = 'skipped'
                     AND l.started_at > COALESCE(v_adv, '-infinity'::timestamptz)
                   ORDER BY l.started_at DESC
                   LIMIT 1;
                EXCEPTION WHEN OTHERS THEN
                  v_cd_bo := NULL;
                END;
              END IF;
              IF v_cd_bo IS NOT NULL THEN
                v_cd_until := GREATEST(v_cd_bo + interval '60 seconds', v_now);
              END IF;
              IF v_cd_until > v_now AND v_cd_bo IS NOT NULL THEN
                v_why := format('backoff: %s (unit says until %s; %s non-advancing reap(s))',
                                r.job, date_trunc('second', v_cd_bo), v_cd_n);
              ELSIF v_cd_until > v_now THEN
                v_why := format('cooldown: %s (%s non-advancing reap(s), last %L at %s; re-arm at %s)',
                                r.job, v_cd_n, left(v_cd_reason, 40),
                                date_trunc('second', v_cd_at), date_trunc('second', v_cd_until));
              END IF;
            END IF;
          END IF;
          -- FIX-1331 (D-e): the yield, in the pick. A yield_to peer that is
          -- live (the census), or whose own ttd is within ± yield_lead_seconds
          -- (the lead before its slot; the same span past it, as crawl_gate's
          -- peer grace bounded a peer that never starts). Only a peer this
          -- tick looped (eligible) is in v_ttds: an `at …` peer never yields.
          v_yield := NULL;
          IF cardinality(r.yield_to) > 0 THEN
            SELECT CASE WHEN y.job = ANY (v_live_jobs) THEN format('yield: %s live', y.job)
                        ELSE format('yield: %s due in %s', y.job, date_trunc('second', (v_ttds->>y.job)::interval)) END
              INTO v_yield
              FROM unnest(r.yield_to) WITH ORDINALITY AS y(job, ord)
             WHERE v_ttds ? y.job
               AND (y.job = ANY (v_live_jobs)
                    OR abs(EXTRACT(epoch FROM (v_ttds->>y.job)::interval)) <= r.yield_lead_seconds)
             ORDER BY (y.job = ANY (v_live_jobs)) DESC, y.ord
             LIMIT 1;
          END IF;
          IF v_why IS NOT NULL THEN
            NULL;  -- the cooldown (I6) is the first reason
          ELSIF r.job = ANY (v_live_jobs) THEN
            v_why := 'live';  -- FIX-1362: above the headroom rung, so a running unit reads live
          ELSIF v_mem_avail IS NOT NULL
                AND v_mem_avail - COALESCE(r.cap_mb, c_cap_default) < v_dials.headroom_target_mb THEN
            -- D8 (FIX-1354): MemAvailable less this row's cap must leave the
            -- headroom dial, or the row waits. After 'live' (FIX-1362); every runner.
            v_why := format('headroom: %s MB avail − %s MB cap < %s MB', v_mem_avail,
                            COALESCE(r.cap_mb, c_cap_default), v_dials.headroom_target_mb);
          ELSIF r.unit_shape = 'bare' AND r.unit_call ~* '^\s*VACUUM' AND v_vacuum_live IS NOT NULL THEN
            v_why := 'io: vacuum live (' || v_vacuum_live || ')';  -- D-a (FIX-1322): one VACUUM at a time
          ELSIF v_yield IS NOT NULL THEN
            v_why := v_yield;
          ELSIF r.exclusion_group IS NOT NULL AND r.exclusion_group = ANY (v_busy_groups) THEN
            v_why := 'group busy: ' || r.exclusion_group;
          ELSIF v_live_units >= v_max_units THEN
            -- FIX-1444 D7: under a ramp the ceiling is LEAST(max_concurrent_units, 1)
            v_why := format('units: %s live of %s', v_live_units, v_max_units)
                     || CASE WHEN v_ramp_until > v_now THEN ' (ramp)' ELSE '' END;
          ELSIF v_live_caps + COALESCE(r.cap_mb, c_cap_default) > v_dials.max_live_caps_mb THEN
            v_why := format('caps: %s MB live + %s MB > %s MB', v_live_caps,
                            COALESCE(r.cap_mb, c_cap_default), v_dials.max_live_caps_mb);
          ELSIF 'prod_session' = ANY (r.gates) AND v_held THEN
            v_why := 'gated: prod_session';
          ELSIF 'blackout' = ANY (r.gates) THEN
            IF v_blackout IS NULL THEN v_blackout := public.in_blackout('ec_crawl', v_now); END IF;
            IF v_blackout THEN v_why := 'gated: blackout'; END IF;
          END IF;
          IF v_why IS NULL AND 'peer' = ANY (r.gates)
             AND NOT COALESCE((public.peer_wait_gate(ARRAY[r.pipeline], 0)->>'clear')::boolean, false) THEN
            v_why := 'gated: peer';
          END IF;

          IF v_why IS NULL THEN
            IF v_pick_job IS NULL THEN
              v_better := true;
            ELSE
              v_better := (r.priority, v_ttd, r.job) < (v_pick_pri, v_pick_ttd, v_pick_job);
            END IF;
            IF v_better THEN
              -- D-e (FIX-1333): the row it outranks is queued.
              IF v_pick_job IS NOT NULL THEN
                v_excluded := v_excluded || ('queued (' || v_pick_job || ')');
              END IF;
              v_pick_job    := r.job;
              v_pick_pri    := r.priority;
              v_pick_ttd    := v_ttd;
              v_pick_call   := r.unit_call;
              v_pick_rule   := r.deadline_rule;
              v_pick_budget := r.budget_seconds;
              v_pick_term   := v_term;
              v_pick_lock   := r.phase_lock;
              v_pick_req    := CASE WHEN v_term = 'request' THEN v_req_at END;  -- cc-357 D2 (i)
            ELSE
              v_excluded := v_excluded || ('queued (' || r.job || ')');
            END IF;
          ELSE
            v_excluded := v_excluded || (v_why || ' (' || r.job || ')');  -- D-e: every blocked due row
            IF v_blk_job IS NULL THEN
              v_better := true;
            ELSE
              v_better := (r.priority, v_ttd, r.job) < (v_blk_pri, v_blk_ttd, v_blk_job);
            END IF;
            IF v_better THEN
              v_blk_job := r.job;
              v_blk_pri := r.priority;
              v_blk_ttd := v_ttd;
              v_blk_why := v_why;
            END IF;
          END IF;
        END LOOP;

        IF v_pick_job IS NULL THEN
          v_decision := 'nothing_due';
          v_job      := v_blk_job;
          v_reason   := concat_ws('; ',
            CASE WHEN v_blk_job IS NOT NULL THEN v_blk_why || ' (' || v_blk_job || ')' END,
            CASE WHEN v_next_job IS NOT NULL
                 THEN 'next: ' || v_next_job || ' in ' || date_trunc('second', v_next_ttd)::text END,
            CASE WHEN v_rows = 0 THEN 'no eligible rows' END);
          IF v_reason = '' THEN
            v_reason := format('%s eligible row(s), none with a deadline that applies', v_rows);
          END IF;
          EXIT body;
        END IF;

        -- ── 7. ARM ────────────────────────────────────────────────────────
        -- N2 (FIX-1336): a github_actions row arms a REQUEST STAMP. The route
        -- (*/5 21-23 * * *, /api/cron/gha-dispatch/nightly-request) fires on
        -- it; a fresh arm replaces a stale unconsumed one. No one-shot, no
        -- cron_job_budget row (the workflow's timeout-minutes is the bound).
        IF v_pick_call ~ '^gha-dispatch:[a-z0-9-]+$' THEN
          v_req_key := 'gha_dispatch_request_' || substring(v_pick_call FROM '^gha-dispatch:([a-z0-9-]+)$');
          INSERT INTO public.pipeline_state (key, value, updated_at)
          VALUES (v_req_key,
                  jsonb_build_object('job', v_pick_job, 'requested_at', v_now, 'dispatch_log_id', NULL,
                                     'consumed_at', NULL, 'outcome', NULL, 'http_status', NULL, 'reaped_at', NULL),
                  now())
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
          v_decision   := 'armed';
          v_job        := v_pick_job;
          v_armed_name := v_req_key;
          v_armed_for  := v_now;
          v_floor      := (SELECT COALESCE(max(runid), 0) FROM cron.job_run_details);
          v_box_out    := v_box->'readings';
          v_reason     := v_pick_rule || ' → ' || date_trunc('second', v_pick_ttd)::text || '; request ' || v_req_key;
          EXIT body;
        END IF;
        -- The next ODD minute >= now + 60 s that is not :15 / :45, in UTC
        -- (cron.timezone = GMT, read on prod 2026-10-13).
        v_fire := date_trunc('minute', v_now + interval '60 seconds');
        IF v_fire < v_now + interval '60 seconds' THEN
          v_fire := v_fire + interval '1 minute';
        END IF;
        FOR i IN 1..4 LOOP
          EXIT WHEN extract(minute FROM v_fire AT TIME ZONE 'UTC')::int % 2 = 1
                AND extract(minute FROM v_fire AT TIME ZONE 'UTC')::int NOT IN (15, 45);
          v_fire := v_fire + interval '1 minute';
        END LOOP;
        v_fire_utc   := v_fire AT TIME ZONE 'UTC';
        v_armed_name := 'disp-' || v_pick_job || '-' || floor(EXTRACT(epoch FROM v_now))::bigint;
        v_sched      := format('%s %s %s %s *',
                               extract(minute FROM v_fire_utc)::int, extract(hour  FROM v_fire_utc)::int,
                               extract(day    FROM v_fire_utc)::int, extract(month FROM v_fire_utc)::int);

        IF v_pick_budget IS NOT NULL THEN
          INSERT INTO public.cron_job_budget (jobname, budget_seconds, note)
          VALUES (v_armed_name, v_pick_budget,
                  'disp one-shot for ' || v_pick_job || ' armed ' || v_now::text)
          ON CONFLICT (jobname) DO NOTHING;
        END IF;
        -- I2 (FIX-1316): the runid floor. Every run row this one-shot gets is
        -- above it, so the reap and the status LATERAL start their scan here.
        v_floor := (SELECT COALESCE(max(runid), 0) FROM cron.job_run_details);
        v_armed_id := cron.schedule(v_armed_name, v_sched, v_pick_call);
        -- D-b (FIX-1323): the due this arm came from, for a phase_lock row armed
        -- from its stale_after or floor term; NULL for every other arm (pct, a
        -- NULL anchor, by, phase_lock false). Written only on change, so an
        -- unlocked row's arm writes nothing.
        UPDATE public.job_registry
           SET phase_due_at = CASE WHEN v_pick_lock AND v_pick_term IN ('stale_after', 'floor')
                                   THEN v_now + v_pick_ttd END
         WHERE job = v_pick_job
           AND phase_due_at IS DISTINCT FROM (CASE WHEN v_pick_lock AND v_pick_term IN ('stale_after', 'floor')
                                                   THEN v_now + v_pick_ttd END);

        v_decision  := 'armed';
        v_job       := v_pick_job;
        v_armed_for := v_fire;
        v_box_out   := v_box->'readings';
        v_reason    := v_pick_rule || ' → ' || date_trunc('second', v_pick_ttd)::text
                       -- cc-357 D2 (i): an arm on a vacuum request says so
                       || CASE WHEN v_pick_term = 'request' THEN '; on request ' || v_pick_req::text ELSE '' END;
      END body;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[dispatcher] tick failed: % %', SQLSTATE, SQLERRM;
      v_decision   := 'error';
      v_job        := NULL;
      v_reason     := left(SQLSTATE || ': ' || SQLERRM, 400);
      v_armed_id   := NULL;
      v_armed_name := NULL;
      v_armed_for  := NULL;
      v_floor      := NULL;
      v_excluded   := '{}';
      v_box_out    := NULL;
      v_purged     := 0;
      v_live_units := NULL;
      v_live_caps  := NULL;
    END;
  END IF;

  IF v_purged > 0 THEN
    v_reason := concat_ws(' ', v_reason, format('(retention: %s rows older than 14 days deleted)', v_purged));
  END IF;
  -- FIX-1444 D7 (cc-303): an arm under a ramp ends `; ramp until <instant>`.
  IF v_decision = 'armed' AND v_ramp_until > v_now THEN
    v_reason := v_reason || format('; ramp until %s', date_trunc('second', v_ramp_until));
  END IF;

  INSERT INTO public.dispatch_log
    (source, job, decision, reason, live_caps_mb, live_units, box,
     armed_jobid, armed_jobname, armed_for, runid_floor, excluded)
  VALUES
    (v_source, v_job, v_decision, v_reason, v_live_caps, v_live_units, v_box_out,
     v_armed_id, v_armed_name, v_armed_for, v_floor, NULLIF(v_excluded, '{}'))
  RETURNING * INTO v_row;
  -- FIX-1444 D5 (ii): a box-skip strike is dated by its own row (ticked_at is the
  -- row's clock, after v_now), so that skip never counts toward the next strike.
  IF v_strike_box AND v_decision = 'skipped' THEN
    UPDATE public.pipeline_state
       SET value = value || jsonb_build_object('strike_at', v_row.ticked_at), updated_at = now()
     WHERE key = c_hold_key;
  END IF;
  IF v_decision = 'armed' AND v_req_key IS NOT NULL THEN  -- N2: the stamp names its armed row
    UPDATE public.pipeline_state
       SET value = value || jsonb_build_object('dispatch_log_id', v_row.id)
     WHERE key = v_req_key;
  END IF;

  RETURN jsonb_build_object(
    'id',            v_row.id,
    'ticked_at',     v_row.ticked_at,
    'source',        v_row.source,
    'decision',      v_row.decision,
    'job',           v_row.job,
    'reason',        v_row.reason,
    'live_units',    v_row.live_units,
    'live_caps_mb',  v_row.live_caps_mb,
    'armed_jobid',   v_row.armed_jobid,
    'armed_jobname', v_row.armed_jobname,
    'armed_for',     v_row.armed_for);
END;
$function$;
ALTER FUNCTION public.dispatch_one_unit(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.dispatch_one_unit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_one_unit(text) TO service_role;

-- ═══════════════════════════════════════════════════════════════════════════
-- (3) read-back — RAISE on any miss
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  c_new_d CONSTANT text := 'e5fa4a400dffff3b0eb0a0a4c63d68b7';
  c_old_d CONSTANT text := 'af6f430d6bfe9805eed5a14e2ca837fa';
  v_missing text[] := '{}';
  v_md5_d   text;
  v_md5_g   text;
  v_md5_b   text;
  v_md5_p   text;
  v_cfg     text;
  v_def     boolean;
BEGIN
  SELECT md5(prosrc), array_to_string(proconfig, ','), prosecdef INTO v_md5_d, v_cfg, v_def FROM pg_proc
   WHERE proname = 'dispatch_one_unit' AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_md5_g FROM pg_proc WHERE proname = 'get_dispatcher_status' AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_md5_b FROM pg_proc WHERE proname = 'box_is_saturated'      AND pronamespace = 'public'::regnamespace;
  SELECT md5(prosrc) INTO v_md5_p FROM pg_proc WHERE proname = 'prod_op_gate'          AND pronamespace = 'public'::regnamespace;
  IF v_md5_d IS DISTINCT FROM c_new_d THEN
    v_missing := v_missing || format('dispatch_one_unit md5 %s, expected %s (was %s)', v_md5_d, c_new_d, c_old_d)::text;
  END IF;
  IF v_md5_g IS DISTINCT FROM 'd6bb02aab3eb8c9625275227f564c5c9' THEN
    v_missing := v_missing || format('get_dispatcher_status md5 %s moved (pin d6bb02aab3eb8c9625275227f564c5c9)', v_md5_g)::text;
  END IF;
  IF v_md5_b IS DISTINCT FROM 'b05961ca6d1cf7e56874071bfe334da1' THEN
    v_missing := v_missing || format('box_is_saturated md5 %s moved (pin b05961ca6d1cf7e56874071bfe334da1)', v_md5_b)::text;
  END IF;
  IF v_md5_p IS DISTINCT FROM '70a799ab3df2484fc424fe2762ffa797' THEN
    v_missing := v_missing || format('prod_op_gate md5 %s moved (pin 70a799ab3df2484fc424fe2762ffa797)', v_md5_p)::text;
  END IF;
  IF v_cfg IS DISTINCT FROM 'search_path=public, pg_catalog, cron' OR v_def IS DISTINCT FROM true THEN
    v_missing := v_missing || format('dispatch_one_unit proconfig %L, security definer %s', v_cfg, v_def)::text;
  END IF;
  IF cardinality(v_missing) > 0 THEN
    RAISE EXCEPTION '[fix1521-1] read-back failed: %', array_to_string(v_missing, '; ');
  END IF;
  RAISE NOTICE '[fix1521-1] read-back ok: dispatch_one_unit % (was %) · unchanged get_dispatcher_status % / box_is_saturated % / prod_op_gate %',
    v_md5_d, c_old_d, v_md5_g, v_md5_b, v_md5_p;
END $$;
