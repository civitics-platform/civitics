-- =============================================================================
-- supabase/held/fix1469_officers_tied_by_name.sql
--
-- HELD, NOT A MIGRATION (cc-546). It is outside supabase/migrations/ so that no
-- push carries it before its own prompt, which moves it there with one git mv
-- (docs/OPERATIONS.md §What is stored of a nonprofit's officer). Its revert is
-- beside it: fix1469_officers_tied_by_name_revert.sql.
--
-- FIX-1469: the IRS 990 import tied an officer of a nonprofit to an officials
-- row when the names were equal, at match_confidence 1.0. Nothing in a 990 says
-- which person of that name the officer is. The import stopped with cc-546; this
-- file takes off the ties it had stored: 58 rows on 31 officials on prod,
-- 2027-01-02, 48 on 24 on the clone.
--
-- WHAT IT WRITES, on every irs990_officers row whose matched_entity_type is
-- 'official': the three match columns to NULL, and what they held on the row
-- itself, in metadata under one new key, name_tie_removed: {"official_id",
-- "confidence"}. No other column, no other row, no other table. A tie to a
-- financial_entity is not one of these and stays.
--
-- NO PAGE CHANGES. On prod the one routine or view that names the table is
-- promote_candidate_to_elected, which moves a tie to the promoted row: with no
-- tie it moves nothing. No edge and no page reads it.
--
-- GUARD: more than 200 tied rows is not what was read, and a row tied again
-- after its tie was taken off would lose what its key holds: both RAISE.
-- READ-BACK: no row tied to an official, and as many new keys as rows taken.
-- CLASS: P, one short UPDATE. IDEMPOTENT: a second application finds no tied row.
-- One DO block, so a refusal writes nothing. No BEGIN / COMMIT: the clone test
-- runs it in a transaction of its own and rolls it back.
-- =============================================================================

DO $$
DECLARE
  c_max    CONSTANT int := 200;
  v_tied   int;
  v_again  int;
  v_before int;
  v_taken  int;
  v_left   int;
  v_after  int;
BEGIN
  SELECT count(*) FILTER (WHERE matched_entity_type = 'official'),
         count(*) FILTER (WHERE matched_entity_type = 'official' AND metadata ? 'name_tie_removed'),
         count(*) FILTER (WHERE metadata ? 'name_tie_removed')
    INTO v_tied, v_again, v_before
    FROM public.irs990_officers;
  IF v_tied > c_max THEN
    RAISE EXCEPTION '[fix1469-officers] % rows are tied to an official, more than %: read them before taking them', v_tied, c_max;
  END IF;
  IF v_again > 0 THEN
    RAISE EXCEPTION '[fix1469-officers] % row(s) are tied again and still hold name_tie_removed: read them first', v_again;
  END IF;

  UPDATE public.irs990_officers
     SET metadata = metadata || jsonb_build_object('name_tie_removed',
           jsonb_build_object('official_id', matched_entity_id, 'confidence', match_confidence)),
         matched_entity_type = NULL,
         matched_entity_id   = NULL,
         match_confidence    = NULL
   WHERE matched_entity_type = 'official';
  GET DIAGNOSTICS v_taken = ROW_COUNT;

  SELECT count(*) FILTER (WHERE matched_entity_type = 'official'),
         count(*) FILTER (WHERE metadata ? 'name_tie_removed')
    INTO v_left, v_after
    FROM public.irs990_officers;
  IF v_left <> 0 OR v_after - v_before <> v_taken THEN
    RAISE EXCEPTION '[fix1469-officers] read-back failed: % row(s) still tied to an official; % taken, % new key(s)',
      v_left, v_taken, v_after - v_before;
  END IF;
  RAISE NOTICE '[fix1469-officers] read-back ok: % tie(s) taken, % row(s) hold name_tie_removed', v_taken, v_after;
END $$;
