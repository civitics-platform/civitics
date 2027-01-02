-- =============================================================================
-- supabase/held/fix1469_officers_tied_by_name_revert.sql
--
-- HELD, NOT A MIGRATION (cc-546): the way back from fix1469_officers_tied_by_name.sql.
-- It ties again exactly the irs990_officers rows that hold metadata's
-- name_tie_removed, to the official and at the confidence the key keeps, and
-- takes the key off. At the push it moves to scripts/.
--
-- It does not make the import tie again: that is code, and it left with cc-546.
-- It refuses a row that holds the key and is tied to something else since. An
-- official whose row has gone or was merged away since is counted in the NOTICE
-- and put back as it was: the column has no foreign key.
-- CLASS: P. One DO block, so a refusal writes nothing. A second run finds no key.
--
-- Apply, once the push has moved it, on the clone:
--   node scripts/db-query.mjs --local --file scripts/fix1469_officers_tied_by_name_revert.sql
-- and on prod through the gate, from the PRIMARY checkout, as
-- docs/OPERATIONS.md §What is stored of a nonprofit's officer says.
-- =============================================================================

DO $$
DECLARE
  v_keys  int;
  v_tied  int;
  v_back  int;
  v_left  int;
  v_gone  int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE num_nonnulls(matched_entity_type, matched_entity_id, match_confidence) > 0)
    INTO v_keys, v_tied
    FROM public.irs990_officers WHERE metadata ? 'name_tie_removed';
  IF v_tied > 0 THEN
    RAISE EXCEPTION '[fix1469-officers-revert] % row(s) hold name_tie_removed and are tied again: read them first', v_tied;
  END IF;

  UPDATE public.irs990_officers
     SET matched_entity_type = 'official',
         matched_entity_id   = (metadata->'name_tie_removed'->>'official_id')::uuid,
         match_confidence    = (metadata->'name_tie_removed'->>'confidence')::numeric,
         metadata            = metadata - 'name_tie_removed'
   WHERE metadata ? 'name_tie_removed';
  GET DIAGNOSTICS v_back = ROW_COUNT;

  SELECT count(*) FILTER (WHERE metadata ? 'name_tie_removed'),
         count(*) FILTER (WHERE matched_entity_type = 'official'
                            AND NOT EXISTS (SELECT 1 FROM public.officials f WHERE f.id = matched_entity_id))
    INTO v_left, v_gone
    FROM public.irs990_officers;
  IF v_left <> 0 OR v_back <> v_keys THEN
    RAISE EXCEPTION '[fix1469-officers-revert] read-back failed: % key(s) found, % row(s) tied again, % key(s) left', v_keys, v_back, v_left;
  END IF;
  RAISE NOTICE '[fix1469-officers-revert] read-back ok: % tie(s) put back, % of the tied rows name no officials row', v_back, v_gone;
END $$;
