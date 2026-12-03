-- scripts/fix1483-revert-vote-rolls-casts.sql
-- FIX-1483 OFF (cc-359) — turns the vote-rolls walker's Senate casts off: sets
-- pipeline_state `vote_rolls_casts` to {"enabled": false}. The next run reads
-- it at its start and is the walker before cc-359; a run in flight finishes
-- on the switch it read (gh run cancel stops it: each roll is one
-- transaction, and the mark-killed step closes the row).
--
-- It drops nothing. The two vote_rolls columns and their stamps stay; the
-- votes rows the walker inserted stay. Their undo is a DELETE of the Senate
-- rolls' rows created inside the runs' spans, written as its own file and run
-- only on Craig's word. Turning it back on is the same UPDATE with true.
--
-- Apply:  node scripts/db-query.mjs --local --file scripts/fix1483-revert-vote-rolls-casts.sql
-- prod, under the gate, from the PRIMARY checkout (cc-359's STOP table):
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1483-revert-vote-rolls-casts.sql

DO $$
DECLARE
  v_before jsonb;
  v_after  jsonb;
BEGIN
  SELECT value INTO v_before FROM public.pipeline_state WHERE key = 'vote_rolls_casts';
  IF NOT FOUND THEN
    RAISE NOTICE '[fix1483 revert] no vote_rolls_casts row — the casts are already off';
    RETURN;
  END IF;
  UPDATE public.pipeline_state
     SET value = jsonb_set(value, '{enabled}', 'false'::jsonb, true), updated_at = now()
   WHERE key = 'vote_rolls_casts';
  SELECT value INTO v_after FROM public.pipeline_state WHERE key = 'vote_rolls_casts';
  IF v_after -> 'enabled' IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION '[fix1483 revert] read-back failed: vote_rolls_casts reads %', v_after;
  END IF;
  RAISE NOTICE '[fix1483 revert] vote_rolls_casts % -> %', v_before, v_after;
END $$;
