-- =============================================================================
-- supabase/held/fix1524_1_jurisdiction_names_storage_main.sql — FIX-1524
-- (cc-441 N1), file 1 of 2. HELD: NOT A MIGRATION YET. The push prompt moves
-- it into supabase/migrations/ with one git mv, below file 2's version.
--
-- WHAT IT IS. One transaction: public.jurisdictions.name and short_name go
-- from STORAGE EXTENDED to STORAGE MAIN, and a read-back.
--
-- THE CAUSE. boundary_geometry and centroid are STORAGE MAIN (PostGIS's
-- default); name, short_name and metadata were EXTENDED. When a row passes
-- about 2 kB the toaster moves EXTENDED values over 24 bytes out of line
-- before it touches a MAIN one, and only then moves the MAIN boundary out. So
-- a row written with a large boundary shed its name to the TOAST table the
-- boundaries fill (535 MB on the clone), and then shed its boundary anyway.
-- The clone held 7,274 names and 4 short names out of line (7,249 districts,
-- 24 counties, 1 territory; cc-441 R1). The /jurisdictions list with no type
-- filter reads every row's name (the ILIKE pair and the ORDER BY): on the
-- clone 30,019 buffers against 899 for is_active alone; on prod as anon,
-- q=Mayag, 8,398 ms against the page's 3 s bound (cc-429 section 5).
--
-- WHY MAIN. Under MAIN a value is compressed before it is moved, and is moved
-- out only when the row would still pass a whole page (about 8 kB) once every
-- EXTENDED value is out; the boundary is the bigger MAIN value, so it goes
-- first and a name stays in the row. MAIN, not PLAIN: PLAIN can never move,
-- so a row that could not fit would fail; MAIN has no hard failure.
-- boundary_geometry's storage and metadata's (EXTENDED, 7,249 out of line on
-- the clone) are not changed here.
--
-- WHAT IT DOES NOT DO. SET STORAGE changes the catalog only: a stored value
-- moves at its next write. The names already out of line stay there until
-- file 2 (supabase/held/fix1524_2_jurisdiction_names_back_in_row.sql)
-- rewrites them. No row is written here.
--
-- CLASS: P. ALTER TABLE … SET STORAGE takes ACCESS EXCLUSIVE on
-- public.jurisdictions for the catalog write only (milliseconds), under
-- lock_timeout 5s: a reader holding the table longer fails the file clean with
-- 55P03 and nothing changes. While it waits, new readers queue behind it for
-- up to those 5 s.
-- READ-BACK: RAISEs unless pg_attribute reads 'm' for both columns; the NOTICE
-- prints the four storages (name, short_name, metadata, boundary_geometry).
-- IDEMPOTENT: a second apply sets MAIN over MAIN and prints the same NOTICE.
-- TRANSACTION: its own BEGIN / COMMIT, so it is one transaction under the
-- migration runner and under db-query --call, and its lock is gone before
-- file 2 touches a row. Not under db-query's --single-transaction.
--   node scripts/db-query.mjs --local --call --timeout 30s --file supabase/held/fix1524_1_jurisdiction_names_storage_main.sql
--
-- ROLLBACK: scripts/fix1524-revert-names-storage.sql (both columns back to
-- EXTENDED; it moves no row).
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1524-revert-names-storage.sql
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.jurisdictions
  ALTER COLUMN name SET STORAGE MAIN,
  ALTER COLUMN short_name SET STORAGE MAIN;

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

  IF v_name IS DISTINCT FROM 'm' OR v_short IS DISTINCT FROM 'm' THEN
    RAISE EXCEPTION '[fix1524_1] read-back: name %, short_name % — expected m and m; nothing changed', v_name, v_short;
  END IF;

  RAISE NOTICE '[fix1524_1] storage: name %, short_name %, metadata %, boundary_geometry %', v_name, v_short, v_meta, v_geom;
END
$$;

COMMIT;
