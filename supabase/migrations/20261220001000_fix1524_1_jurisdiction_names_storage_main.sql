-- =============================================================================
-- supabase/migrations/20261220001000_fix1524_1_jurisdiction_names_storage_main.sql
-- — FIX-1524 (cc-441 N1; cc-443 M1 adds metadata), file 1 of 2.
-- A MIGRATION. Built and held by cc-441 and cc-443 in supabase/held/; cc-447
-- moved it here with one git mv, below file 2
-- (20261220002000_fix1524_2_jurisdiction_names_back_in_row.sql), for one
-- class-P push of both. The SQL from BEGIN; on is the held file's, byte
-- for byte.
--
-- WHAT IT IS. One transaction: public.jurisdictions.name, short_name and
-- metadata go from STORAGE EXTENDED to STORAGE MAIN, and a read-back.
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
-- WHY metadata JOINED (cc-443). The same boundary pushed metadata out: 7,249
-- values out of line on the clone, every district but one. query_districts
-- reads metadata ->> in its WHERE, its select list and its ORDER BY over
-- every district row; voting-divergence's call for PA lower read 83,381
-- buffers in 430 ms (Cowork, 12-19). metadata is small (pg_column_size 155–390
-- bytes on districts, 5 on counties), so it fits the row like a name does.
-- Repaired later on its own, it would rewrite the same 7,249 rows a second
-- time, and each rewrite appends the rows' new versions to the heap (cc-441:
-- 899 → 2,240 pages). Folded in here, prod's rows are rewritten once.
--
-- WHY MAIN. Under MAIN a value is compressed before it is moved, and is moved
-- out only when the row would still pass a whole page (about 8 kB) once every
-- EXTENDED value is out; the boundary is the bigger MAIN value, so it goes
-- first and a name or a metadata stays in the row. MAIN, not PLAIN: PLAIN can
-- never move, so a row that could not fit would fail; MAIN has no hard
-- failure. boundary_geometry's storage is not changed here.
--
-- WHAT IT DOES NOT DO. SET STORAGE changes the catalog only: a stored value
-- moves at its next write. The names and metadata already out of line stay
-- there until file 2
-- (supabase/migrations/20261220002000_fix1524_2_jurisdiction_names_back_in_row.sql)
-- rewrites them. No row is written here.
--
-- CLASS: P. ALTER TABLE … SET STORAGE takes ACCESS EXCLUSIVE on
-- public.jurisdictions for the catalog write only (milliseconds), under
-- lock_timeout 5s: a reader holding the table longer fails the file clean with
-- 55P03 and nothing changes. While it waits, new readers queue behind it for
-- up to those 5 s.
-- READ-BACK: RAISEs unless pg_attribute reads 'm' for all three columns; the
-- NOTICE prints the four storages (name, short_name, metadata,
-- boundary_geometry).
-- IDEMPOTENT: a second apply sets MAIN over MAIN and prints the same NOTICE.
-- TRANSACTION: its own BEGIN / COMMIT, so it is one transaction under the
-- migration runner and under db-query --call, and its lock is gone before
-- file 2 touches a row. Not under db-query's --single-transaction.
--   node scripts/db-query.mjs --local --call --timeout 30s --file supabase/migrations/20261220001000_fix1524_1_jurisdiction_names_storage_main.sql
--
-- ROLLBACK: scripts/fix1524-revert-names-storage.sql (all three columns back
-- to EXTENDED; it moves no row).
--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1524-revert-names-storage.sql
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.jurisdictions
  ALTER COLUMN name SET STORAGE MAIN,
  ALTER COLUMN short_name SET STORAGE MAIN,
  ALTER COLUMN metadata SET STORAGE MAIN;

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

  IF v_name IS DISTINCT FROM 'm' OR v_short IS DISTINCT FROM 'm' OR v_meta IS DISTINCT FROM 'm' THEN
    RAISE EXCEPTION '[fix1524_1] read-back: name %, short_name %, metadata % — expected m, m and m; nothing changed', v_name, v_short, v_meta;
  END IF;

  RAISE NOTICE '[fix1524_1] storage: name %, short_name %, metadata %, boundary_geometry %', v_name, v_short, v_meta, v_geom;
END
$$;

COMMIT;
