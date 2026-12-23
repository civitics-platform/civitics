-- =============================================================================
-- FIX-1484 (cc-453 V1) — READ the newest waived close whole: the crawl close
-- that found a landing waiting and named itself in ec_crawl.cooldown_waived_close
-- (20261203003000, the header's (i) and (ii)), and what the dispatcher did until
-- the crawl's next arm. READ-ONLY. ONE statement, one jsonb_pretty row, NO
-- literal instant: every bound comes from the key, so the file re-runs unchanged
-- on the next waived close.
--
--   node scripts/db-query.mjs --prod  --timeout 15s --file scripts/fix1484-read-waived-close.sql
--   node scripts/db-query.mjs --local --timeout 15s --file scripts/fix1484-read-waived-close.sql
-- Rehearse with --local first: an empty result (a null key) is a pass, an error
-- is not.
--
-- THE KEYS.
--   key               ec_crawl.cooldown_waived_close, the row's updated_at, the
--                     waive_cooldown_on_landing dial, min_cycle_interval_minutes
--   close             the entity_connections_rebuild row whose completed_at
--                     equals the key, metadata whole; has_next_due_at; its wall
--   source_instant    the donation-source instant the unit's NOTICE names. The
--                     body only RAISEs it, so the row carries it under no key of
--                     its own: `on_row` lists any metadata key whose name holds
--                     source / target / landing, whole
--   next_unit         the first entity_connections_rebuild row started after the
--                     close (any status), without its unit objects
--   skipped_units     entity_connections_rebuild rows `skipped` between the close
--                     and the next arm (a CALL the gate refused), whole
--   next_arm          the first ec-crawl `armed` row after the close, whole
--   landing_until     the instant in the LAST `hold: landing until …` row of the
--                     span, and the later of the close and it (`count_from`)
--   ticks             the span close → next arm, by decision and reason class
--                     (P4's classes in fix1484-read-pass.sql), each with its
--                     count and its first and last instant
--   ticks_after_close the first five ticks after the close, whole
--   arm_tick_no       the arm's ordinal among the ticks after the close, and
--                     among those after count_from. A tick writes one row that is
--                     not `reaped` / `missed`; those two are written beside it
--                     and are not counted as ticks.
--   cycle_cooldown    every row of the span whose reason, or any held-off entry
--                     of it, reads `cycle_cooldown`, whole. The dispatcher's own
--                     ladder does not carry crawl_gate's reason, so
--                     skipped_units is the other place it can show.
--   held_off          the span's held-off entries naming ec-crawl, by class
--   rest              where the 6 h rest would have ended (the close +
--                     min_cycle_interval_minutes) and the minutes from the next
--                     arm to it
--   log_floor         dispatch_log's oldest row: the span is kept only when this
--                     is before the close
--
-- The close is found on (pipeline, started_at DESC) from the key − 12 h, the
-- longest a unit's budget allows and more; dispatch_log on ticked_at from the
-- close. The span's end is the next arm, or the close + 14 days without one.
-- =============================================================================
WITH cfg AS MATERIALIZED (
  SELECT ps.value, ps.updated_at,
         (ps.value->>'cooldown_waived_close')::timestamptz AS key_at,
         (ps.value->>'min_cycle_interval_minutes')::int AS gap_min
    FROM public.pipeline_state ps WHERE ps.key = 'ec_crawl'
), cl AS MATERIALIZED (
  SELECT l.*
    FROM public.data_sync_log l, cfg
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at >= cfg.key_at - interval '12 hours'
     AND l.started_at <= cfg.key_at
     AND l.completed_at = cfg.key_at
   ORDER BY l.started_at DESC LIMIT 1
), arm AS MATERIALIZED (
  SELECT d.*
    FROM public.dispatch_log d, cfg
   WHERE d.ticked_at > cfg.key_at
     AND d.job = 'ec-crawl' AND d.decision = 'armed'
   ORDER BY d.ticked_at, d.id LIMIT 1
), span AS MATERIALIZED (
  SELECT d.*,
         CASE WHEN d.reason LIKE 'hold: landing until %(provisional:%' THEN 'hold: landing (provisional)'
              WHEN d.reason LIKE 'hold: landing until %' THEN 'hold: landing'
              WHEN d.reason LIKE 'hold: %' THEN substring(d.reason FROM '^hold: [a-z]+')
              WHEN d.reason LIKE 'box: %' THEN substring(d.reason FROM '^box: [a-z_]+')
              WHEN d.decision IN ('armed', 'reaped', 'missed') THEN d.job
              ELSE left(d.reason, 40) END AS cls
    FROM public.dispatch_log d, cfg
   WHERE d.ticked_at > cfg.key_at
     AND d.ticked_at <= COALESCE((SELECT a.ticked_at FROM arm a), cfg.key_at + interval '14 days')
), hold AS (
  SELECT s.ticked_at, s.reason,
         substring(s.reason FROM '^hold: landing until (\S+ \S+)')::timestamptz AS until
    FROM span s
   WHERE s.decision = 'skipped' AND s.reason LIKE 'hold: landing until %'
   ORDER BY s.ticked_at DESC, s.id DESC LIMIT 1
), cnt AS (
  SELECT GREATEST(cfg.key_at, (SELECT h.until FROM hold h)) AS count_from FROM cfg
), tick AS (
  SELECT s.*, row_number() OVER (ORDER BY s.ticked_at, s.id) AS n_close
    FROM span s WHERE s.decision NOT IN ('reaped', 'missed')
), nxt AS (
  SELECT l.*
    FROM public.data_sync_log l, cfg
   WHERE l.pipeline = 'entity_connections_rebuild'
     AND l.started_at > cfg.key_at
   ORDER BY l.started_at LIMIT 1
), ho AS (
  SELECT s.ticked_at, e,
         CASE WHEN e LIKE 'live%' THEN 'live' ELSE substring(e FROM '^[a-z_ -]+(?:: [a-z_ -]+)?') END AS cls
    FROM span s, unnest(s.excluded) e
   WHERE e LIKE '%(ec-crawl)%'
)
SELECT jsonb_pretty(jsonb_build_object(
  'read_at', clock_timestamp(),
  'key', (SELECT jsonb_build_object('cooldown_waived_close', cfg.value->>'cooldown_waived_close', 'updated_at', cfg.updated_at,
                                    'waive_cooldown_on_landing', cfg.value->'waive_cooldown_on_landing',
                                    'min_cycle_interval_minutes', cfg.gap_min) FROM cfg),
  'close', (SELECT jsonb_build_object('id', cl.id, 'started_at', cl.started_at, 'completed_at', cl.completed_at,
                                      'equals_key', cl.completed_at = cfg.key_at,
                                      'status', cl.status, 'wall_s', round(EXTRACT(epoch FROM cl.completed_at - cl.started_at)::numeric, 1),
                                      'has_next_due_at', cl.metadata ? 'next_due_at',
                                      'error_message', cl.error_message, 'metadata', cl.metadata) FROM cl, cfg),
  'source_instant', (SELECT jsonb_build_object('on_row', (SELECT jsonb_object_agg(k.key, k.value)
                                                            FROM jsonb_each(cl.metadata) k
                                                           WHERE k.key ~ '(source|target|landing)')) FROM cl),
  'next_unit', (SELECT jsonb_build_object('id', nxt.id, 'started_at', nxt.started_at, 'completed_at', nxt.completed_at,
                                          'status', nxt.status, 'metadata', nxt.metadata - 'units') FROM nxt),
  'skipped_units', (SELECT jsonb_agg(jsonb_build_object('id', l.id, 'started_at', l.started_at, 'metadata', l.metadata) ORDER BY l.started_at)
                      FROM public.data_sync_log l, cfg
                     WHERE l.pipeline = 'entity_connections_rebuild' AND l.status = 'skipped'
                       AND l.started_at > cfg.key_at
                       AND l.started_at <= COALESCE((SELECT a.ticked_at FROM arm a), cfg.key_at + interval '14 days')),
  'next_arm', (SELECT to_jsonb(arm) - 'box' FROM arm),
  'landing_until', (SELECT jsonb_build_object('until', h.until, 'last_hold_tick', h.ticked_at, 'reason', h.reason) FROM hold h),
  'count_from', (SELECT count_from FROM cnt),
  'ticks', (SELECT jsonb_agg(jsonb_build_object('decision', q.decision, 'class', q.cls, 'n', q.n, 'first', q.f, 'last', q.la) ORDER BY q.f, q.decision)
              FROM (SELECT s.decision, s.cls, count(*) AS n, min(s.ticked_at) AS f, max(s.ticked_at) AS la
                      FROM span s GROUP BY 1, 2) q),
  'ticks_after_close', (SELECT jsonb_agg(to_jsonb(t) - 'box' - 'cls' ORDER BY t.n_close) FROM tick t WHERE t.n_close <= 5),
  'arm_tick_no', (SELECT jsonb_build_object(
                     'after_close', (SELECT t.n_close FROM tick t JOIN arm a ON a.id = t.id),
                     'after_count_from', (SELECT count(*) FROM tick t, cnt WHERE t.ticked_at > cnt.count_from),
                     'arm_minus_count_from_s', (SELECT round(EXTRACT(epoch FROM a.ticked_at - cnt.count_from)::numeric, 1) FROM arm a, cnt))),
  'cycle_cooldown', COALESCE((SELECT jsonb_agg(to_jsonb(s) - 'box' - 'cls' ORDER BY s.ticked_at, s.id)
                                FROM span s
                               WHERE s.reason LIKE '%cycle_cooldown%'
                                  OR EXISTS (SELECT 1 FROM unnest(s.excluded) e WHERE e LIKE '%cycle_cooldown%')), '[]'::jsonb),
  'held_off', (SELECT jsonb_agg(jsonb_build_object('class', q.cls, 'n', q.n, 'first', q.f, 'last', q.la) ORDER BY q.f)
                 FROM (SELECT ho.cls, count(*) AS n, min(ho.ticked_at) AS f, max(ho.ticked_at) AS la FROM ho GROUP BY 1) q),
  'rest', (SELECT jsonb_build_object('would_have_ended', cfg.key_at + make_interval(mins => cfg.gap_min),
                                     'minutes_gained', round((EXTRACT(epoch FROM cfg.key_at + make_interval(mins => cfg.gap_min) - a.ticked_at) / 60)::numeric, 1))
             FROM cfg, arm a),
  'log_floor', (SELECT min(d.ticked_at) FROM public.dispatch_log d)
)) AS waived_close;
