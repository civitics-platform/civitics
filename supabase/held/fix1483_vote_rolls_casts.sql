-- supabase/held/fix1483_vote_rolls_casts.sql
--
-- NOT A MIGRATION YET. This file is held outside supabase/migrations/ on
-- purpose: a gated push applies every pending file in the workdir, and cc-360
-- will move its own files into supabase/migrations/ and push them. cc-359
-- Item 7 moves this one, with one `git mv`, to
-- supabase/migrations/<the next version above prod's head and every file on
-- main>_fix1483_vote_rolls_casts.sql, in the minute before its own push.
-- Until then nothing in the tree applies it but the clone tests (inside a
-- transaction they roll back) and the clone proof.
--
-- FIX-1483 (cc-359 D2, D5, D12) — the Senate casts by LIS id.
--
-- THE COLUMNS (D5). The vote-rolls walker's stamp of a Senate roll's casts:
--   casts_read_at  when the walker read the roll's casts from its file, or
--                  stamped the roll complete (D8)
--   casts_detail   what that read left: `inserted`, `refused` (planRoll's
--                  reason and detail, or null), `disagreements`,
--                  `stored_unreached`, `unresolved` (each unresolved member's
--                  LIS id, member_full, state, the cast as printed, a live
--                  pair's partner), `in_file`, `stored`, `from_stamp`;
--                  `{"complete": true}` for a roll that already stored its
--                  four counts; `{"error": …}` for a file that gave no roll on
--                  a second read (rested 7 days)
-- Both nullable, no default: a metadata-only ADD COLUMN, no rewrite. The
-- detail upsert's column list does not name them (vote-rolls.ts
-- DETAIL_WRITE_COLUMNS), nor does the nightly's vote_rolls upsert (it names
-- the columns of the row it builds), so a later detail keeps the stamp.
--
-- THE SWITCH (D2). `pipeline_state` key `vote_rolls_casts`, value
-- `{"enabled": true}`. The walker reads it once a run, at its start; no row,
-- or anything but `true`, is the walker before cc-359. ON CONFLICT DO NOTHING:
-- a second application changes nothing, and never undoes the revert
-- (scripts/fix1483-revert-vote-rolls-casts.sql sets it false).
--
-- No guard on a running walker: a run reads the switch once, at its start,
-- and names its columns in every write, so a run in flight at the push is the
-- walker before cc-359 to its end.
--
-- CLASS P: two ALTER TABLE … ADD COLUMN IF NOT EXISTS (nullable, no default)
-- and one row; expected wall well under a second.

ALTER TABLE public.vote_rolls ADD COLUMN IF NOT EXISTS casts_read_at timestamptz;
ALTER TABLE public.vote_rolls ADD COLUMN IF NOT EXISTS casts_detail jsonb;

COMMENT ON COLUMN public.vote_rolls.casts_read_at IS
  'FIX-1483 (cc-359): when the vote-rolls walker read this Senate roll''s casts from its file, or stamped it complete.';
COMMENT ON COLUMN public.vote_rolls.casts_detail IS
  'FIX-1483 (cc-359): the casts stamp — inserted, refused, disagreements, stored_unreached, unresolved (each with its cast); {"complete": true}; or {"error": …}.';

INSERT INTO public.pipeline_state (key, value, updated_at)
VALUES ('vote_rolls_casts', '{"enabled": true}'::jsonb, now())
ON CONFLICT (key) DO NOTHING;

-- Read-back: RAISEs on a miss, so a push that did not land rolls back.
DO $$
DECLARE
  v_cols    text;
  v_switch  jsonb;
  v_stamped bigint;
BEGIN
  SELECT string_agg(column_name || ' ' || data_type || ' ' || is_nullable, ', ' ORDER BY column_name) INTO v_cols
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'vote_rolls' AND column_name IN ('casts_read_at', 'casts_detail');
  IF v_cols IS DISTINCT FROM 'casts_detail jsonb YES, casts_read_at timestamp with time zone YES' THEN
    RAISE EXCEPTION '[fix1483] read-back failed: vote_rolls casts columns read %', v_cols;
  END IF;
  SELECT value INTO v_switch FROM public.pipeline_state WHERE key = 'vote_rolls_casts';
  IF v_switch IS NULL OR v_switch -> 'enabled' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION '[fix1483] read-back failed: pipeline_state vote_rolls_casts reads %, not {"enabled": true}', v_switch;
  END IF;
  SELECT count(*) INTO v_stamped FROM public.vote_rolls WHERE casts_read_at IS NOT NULL;
  RAISE NOTICE '[fix1483] read-back ok: vote_rolls %; pipeline_state vote_rolls_casts %; % roll(s) stamped',
    v_cols, v_switch, v_stamped;
END $$;
