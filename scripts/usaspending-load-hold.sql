-- =============================================================================
-- scripts/usaspending-load-hold.sql — FIX-1298 (cc-503) — keep the dispatcher
-- quiet through a USASpending load by hand, and after it.
--
-- NOT RUN AS IT IS: as committed it refuses. Fill in c_until on a copy.
--
-- WHY. The dispatcher holds itself after the nightly's own landing, and for
-- nothing else (step 3b of dispatch_one_unit). A load by hand gets no hold, so the
-- crawl arms start on the rows it wrote the moment its claim goes. In October both
-- loads cost the site pages, mostly after the loader had let go. And a load in
-- sittings lets its claim go between two of them.
--
-- RUN IT TWICE.
--   before the first sitting   c_until = its start + 6 hours
--   after the last one         c_until = now + 3 × the minutes the sittings loaded,
--                              12 hours at most
-- That is the landing's own rule: a provisional hold first, then
-- landing_quiet_factor × the wall. The second instant replaces the first, also
-- when it is the earlier one.
--
-- It is the manual hold of scripts/fix1444-manual-hold-six-minutes.sql with an
-- instant in place of an interval: it writes manual_until and manual_set_by into
-- pipeline_state's dispatcher_hold and touches no other field, so a landing or a
-- stall hold that stands keeps its own, and the later of them is in force. When it
-- passes, the dispatcher starts one unit at a time for an hour. Nothing is lost:
-- what fell due under it starts then. The nightly is due at 21:00Z, so no hold may
-- reach it; the 12 hours see to that for a load of the evening.
--
-- To end it early, run a copy of the model file with its interval at 0 minutes.
--
-- Run on prod under the gate, from the PRIMARY's packages/data, on the filled copy:
--   pnpm run session:wait-for-gate:prod --expected-minutes 1 --census stop --poll-seconds 60 --max-wait-minutes 8 --reason "FIX-1298 hold the dispatcher for the USASpending load" --then "node ../../scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file <the copy>"
-- =============================================================================
DO $$
DECLARE
  c_until CONSTANT text := NULL;  -- with its zone: '2026-12-31T05:15Z'
  v_until timestamptz;
  v_key   jsonb;
BEGIN
  IF c_until IS NULL THEN
    RAISE EXCEPTION 'usaspending-load-hold: c_until is not filled in. No hold written';
  END IF;
  IF c_until !~ '(Z|[+-]\d\d(:?\d\d)?)$' THEN
    RAISE EXCEPTION 'usaspending-load-hold: % names no zone; write it in UTC with a Z. No hold written', c_until;
  END IF;
  v_until := c_until::timestamptz;
  IF v_until <= now() OR v_until > now() + interval '12 hours' THEN
    RAISE EXCEPTION 'usaspending-load-hold: % is not within the next 12 hours (now is %). No hold written', c_until, now();
  END IF;

  INSERT INTO public.pipeline_state AS ps (key, value, updated_at)
  VALUES ('dispatcher_hold',
          jsonb_build_object('manual_until', v_until,
                             'manual_set_by', 'the USASpending load (by hand, scripts/usaspending-load-hold.sql)'),
          now())
  ON CONFLICT (key) DO UPDATE SET value = ps.value || EXCLUDED.value, updated_at = now()
  RETURNING value INTO v_key;
  RAISE NOTICE 'usaspending-load-hold: held until %. The key is now %', v_until, v_key;
END $$;
