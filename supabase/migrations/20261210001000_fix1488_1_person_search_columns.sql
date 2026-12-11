-- =============================================================================
-- 20261210001000_fix1488_1_person_search_columns.sql — FIX-1488 (cc-391), file 1
-- of 2. One search result a person: entity_search_index's two new columns,
-- alone in their own transaction.
--
-- WHAT IT IS. entity_search_index.alt_names text and .also_records text[],
-- nullable, no default, with their comments: cc-386's held file's section (2)
-- ALTER TABLE and COMMENT ON COLUMN statements, byte for byte. File 2
-- (20261210002000_fix1488_2_person_search_rows.sql) creates the alt_names
-- trigram index, person_search_rows() and the four bodies that read and write
-- the columns; it refuses to run before this file. Nothing reads the columns
-- until the readers prompt ships, and nothing writes them until the switch
-- row (pipeline_state 'search_index_person_rows') is written at Craig's go.
--
-- WHY ITS OWN FILE. `supabase db push` applies a file in one transaction, and
-- an ALTER TABLE holds its ACCESS EXCLUSIVE lock to that transaction's commit.
-- In one file with the CREATE INDEX, the index's scan of the heap would run
-- with every search read locked out. Split, this file's lock lasts only as
-- long as the catalog change.
--
-- CLASS: P. Two ADD COLUMN IF NOT EXISTS, nullable and with no default: a
-- catalog change, no rewrite, no row written. LOCK: ACCESS EXCLUSIVE on
-- public.entity_search_index (every search read and the daily rebuild wait on
-- it) for the instant of the change, taken under lock_timeout 5s: if a long
-- reader or the daily rebuild (refresh-derived-mvs-daily, about 06:00Z) holds
-- the table, the file fails clean with 55P03 and nothing has changed.
-- IDEMPOTENT: IF NOT EXISTS; a second run changes nothing and prints the same
-- NOTICE.
-- ROLLBACK: none needed. The columns are NULL on every row and unread. (File
-- 2's revert, scripts/fix1488-revert-person-search-rows.sql, leaves them too.)
-- =============================================================================

SET lock_timeout = '5s';

ALTER TABLE public.entity_search_index
  ADD COLUMN IF NOT EXISTS alt_names text,
  ADD COLUMN IF NOT EXISTS also_records text[];

COMMENT ON COLUMN public.entity_search_index.alt_names IS
  'FIX-1488: on a person''s one row (switch pipeline_state search_index_person_rows), the other records'' distinct full_names that differ from display_name, joined by '' · ''. get_browse_page / get_browse_facets match it beside display_name. NULL on every other row.';
COMMENT ON COLUMN public.entity_search_index.also_records IS
  'FIX-1488: on a person''s one row, every record but the header record, named as the person page names it (role, and the cycle on a candidacy), in the page''s order. NULL on every other row.';

RESET lock_timeout;

-- ── read-back ───────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'entity_search_index'
     AND ((column_name = 'alt_names' AND data_type = 'text')
       OR (column_name = 'also_records' AND data_type = 'ARRAY' AND udt_name = '_text'));
  IF v_n <> 2 THEN
    RAISE EXCEPTION '[fix1488] read-back failed: entity_search_index has % of alt_names text / also_records text[]', v_n;
  END IF;
  RAISE NOTICE '[fix1488] columns 2/2: entity_search_index.alt_names text, .also_records text[]';
END $$;
