-- =============================================================================
-- scripts/fix1524-revert-names-storage.sql — FIX-1524 (cc-441 N4; cc-443 M3
-- adds metadata) ROLLBACK of file 1
-- (supabase/migrations/20261220001000_fix1524_1_jurisdiction_names_storage_main.sql,
-- held in supabase/held/ until cc-447 moved it): public.jurisdictions.name,
-- short_name and metadata back to STORAGE EXTENDED, and a read-back.
--
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1524-revert-names-storage.sql
--   node scripts/db-query.mjs --local --call --timeout 30s --file scripts/fix1524-revert-names-storage.sql
--
-- IT MOVES NO ROW. SET STORAGE changes the catalog only. The names and
-- metadata file 2 put back in the row stay there until their row's next
-- write; a write that carries a new large boundary then moves them out again
-- (EXTENDED values go before a MAIN one), which is the bug as it stood. File
-- 2 needs no revert: it changed no value and no updated_at.
--
-- CLASS: P. ACCESS EXCLUSIVE for the catalog write only, under lock_timeout
-- 5s (a reader holding the table longer fails it clean with 55P03).
-- READ-BACK: RAISEs unless pg_attribute reads 'x' for all three columns; the
-- NOTICE prints the four storages. A second run is the same NOTICE.
-- TRANSACTION: its own BEGIN / COMMIT (run it with --call, not under
-- --single-transaction).
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.jurisdictions
  ALTER COLUMN name SET STORAGE EXTENDED,
  ALTER COLUMN short_name SET STORAGE EXTENDED,
  ALTER COLUMN metadata SET STORAGE EXTENDED;

DO $$
DECLARE
  v_name  text;
  v_short text;
  v_meta  text;
  v_geom  text;
BEGIN
  SELECT max(a.attstorage::text) FILTER (WHERE a.attname = 'name'),
         max(a.attstorage::text) FILTER (WHERE a.attname = 'short_name'),
         max(a.attstorage::text) FILTER (WHERE a.attname = 'metadata'),
         max(a.attstorage::text) FILTER (WHERE a.attname = 'boundary_geometry')
    INTO v_name, v_short, v_meta, v_geom
    FROM pg_attribute a
   WHERE a.attrelid = 'public.jurisdictions'::regclass
     AND a.attname IN ('name', 'short_name', 'metadata', 'boundary_geometry')
     AND NOT a.attisdropped;

  IF v_name IS DISTINCT FROM 'x' OR v_short IS DISTINCT FROM 'x' OR v_meta IS DISTINCT FROM 'x' THEN
    RAISE EXCEPTION '[fix1524-revert] read-back: name %, short_name %, metadata % — expected x, x and x; nothing changed', v_name, v_short, v_meta;
  END IF;

  RAISE NOTICE '[fix1524-revert] storage: name %, short_name %, metadata %, boundary_geometry %', v_name, v_short, v_meta, v_geom;
END
$$;

COMMIT;
