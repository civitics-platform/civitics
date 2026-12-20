-- =============================================================================
-- supabase/migrations/20261220002000_fix1524_2_jurisdiction_names_back_in_row.sql
-- — FIX-1524 (cc-441 N2; cc-443 M2 adds metadata), file 2 of 2.
-- A MIGRATION. Built and held by cc-441 and cc-443 in supabase/held/; cc-447
-- moved it here with one git mv, above file 1
-- (20261220001000_fix1524_1_jurisdiction_names_storage_main.sql), for one
-- class-P push of both. The SQL from BEGIN; on is the held file's, byte
-- for byte, so the guard's message in step 1 still names file 1's held path,
-- supabase/held/fix1524_1_jurisdiction_names_storage_main.sql; file 1 is the
-- migration named above.
--
-- WHAT IT IS. One transaction, one DO block: every public.jurisdictions row
-- whose name, short_name or metadata is stored out of line
-- (pg_column_toast_chunk_id IS NOT NULL) gets a new datum of the same value in
-- all three, so that under file 1's STORAGE MAIN the toaster puts each back in
-- the row. updated_at does not move.
--   1. RAISE unless name, short_name and metadata read STORAGE MAIN (file 1
--      first) and jurisdictions_updated_at reads enabled (a trigger someone
--      disabled is theirs; this file never enables one it did not disable).
--   2. The before: rows, max(updated_at), and md5 of every row's id, name,
--      short_name, updated_at and metadata::text in id order; names, short
--      names and metadata out of line.
--   3. ALTER TABLE … DISABLE TRIGGER jurisdictions_updated_at.
--   4. One UPDATE of the rows holding any of the three out of line:
--      name = name || '', short_name = short_name || '',
--      metadata = metadata::text::jsonb. A new datum each (an unchanged value
--      keeps its TOAST pointer); no other column is named. metadata goes
--      through text, not metadata || '{}': on a value that is not an object
--      the concatenation changes the value (cc-443 read 2: all 10,548 are
--      objects, and metadata::text::jsonb equals metadata on every row).
--   5. ALTER TABLE … ENABLE TRIGGER jurisdictions_updated_at.
--   6. RAISE unless 0 names, 0 short names and 0 metadata are out of line,
--      the md5, max(updated_at) and the row count are the before's, and the
--      trigger reads enabled ('O').
--   7. NOTICE: [fix1524] rows rewritten <n>; names out of line <a> → 0; short
--      names <b> → 0; metadata <c> → 0; updated_at unmoved
--
-- WHY metadata (cc-443). The boundary that pushed a district's name out
-- pushed its metadata out too (7,249 on the clone). query_districts reads
-- metadata ->> over every district row; a later repair of its own would
-- rewrite the same rows a second time, and every rewrite appends the rows' new
-- versions to the heap. In one UPDATE, prod's rows are rewritten once.
--
-- WHY updated_at MUST NOT MOVE. The trigger (BEFORE UPDATE, set_updated_at(),
-- NOW() with no bypass) would stamp every rewritten row with the push's
-- instant. rebuild_entity_search_index copies jr.updated_at into a
-- jurisdiction's activity_at, so on its next run 7,274 districts would read
-- as active on the night of the push; listJurisdictionsUpdatedAfter
-- (packages/db, the institutional API's ?updated_after=) would return them as
-- changed. The values are the same, so nothing changed.
-- session_replication_role is superuser-only and postgres is not a superuser;
-- DISABLE TRIGGER is the owner's (postgres owns the table), and it rolls back
-- with its transaction.
--
-- CLASS: P as sized on the clone (cc-441 Item 4 and cc-443 Item 4: the
-- reports give the rows, the wall, the WAL and the buffers). Locks: DISABLE /
-- ENABLE TRIGGER take SHARE ROW EXCLUSIVE until COMMIT — writers to
-- jurisdictions wait, readers do not, and no other session ever sees the
-- trigger disabled (the catalog change is invisible until COMMIT, and ENABLE
-- comes first). The UPDATE takes row locks on the rewritten rows.
-- lock_timeout 5s: a writer holding the table fails the file clean with
-- 55P03. statement_timeout 120s bounds the DO block, which is one statement.
-- WHAT IT LEAVES. The rewritten rows' old versions and their old TOAST chunks
-- are dead tuples: the push vacuums after the commit with
-- scripts/fix1524-vacuum-jurisdictions.sql (VACUUM (ANALYZE), never FULL).
-- No DELETE, INSERT, VACUUM or ANALYZE here; no column but name, short_name
-- and metadata is written.
-- IDEMPOTENT: a second apply finds 0 rows out of line, rewrites 0 and prints
-- the same line with 0.
-- TRANSACTION: its own BEGIN / COMMIT (one transaction under the migration
-- runner and under db-query --call). Not under --single-transaction.
--   node scripts/db-query.mjs --local --call --timeout 5min --file supabase/migrations/20261220002000_fix1524_2_jurisdiction_names_back_in_row.sql
--
-- ROLLBACK: none needed for the rows (the values are unchanged). The
-- storage's revert is scripts/fix1524-revert-names-storage.sql; it moves no
-- row.
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE
  c_trigger  CONSTANT text := 'jurisdictions_updated_at';
  v_name_st  text;
  v_short_st text;
  v_meta_st  text;
  v_tg0      text;
  v_tg1      text;
  v_rows0    bigint;
  v_rows1    bigint;
  v_max0     timestamptz;
  v_max1     timestamptz;
  v_md5_0    text;
  v_md5_1    text;
  v_names0   bigint;
  v_names1   bigint;
  v_shorts0  bigint;
  v_shorts1  bigint;
  v_metas0   bigint;
  v_metas1   bigint;
  v_n        bigint;
BEGIN
  -- 1. File 1 first, and the trigger as it stands.
  SELECT max(a.attstorage::text) FILTER (WHERE a.attname = 'name'),
         max(a.attstorage::text) FILTER (WHERE a.attname = 'short_name'),
         max(a.attstorage::text) FILTER (WHERE a.attname = 'metadata')
    INTO v_name_st, v_short_st, v_meta_st
    FROM pg_attribute a
   WHERE a.attrelid = 'public.jurisdictions'::regclass
     AND a.attname IN ('name', 'short_name', 'metadata')
     AND NOT a.attisdropped;
  IF v_name_st IS DISTINCT FROM 'm' OR v_short_st IS DISTINCT FROM 'm' OR v_meta_st IS DISTINCT FROM 'm' THEN
    RAISE EXCEPTION '[fix1524] name %, short_name %, metadata % — expected m, m and m: apply supabase/held/fix1524_1_jurisdiction_names_storage_main.sql first; nothing written',
      v_name_st, v_short_st, v_meta_st;
  END IF;
  SELECT t.tgenabled::text INTO v_tg0
    FROM pg_trigger t
   WHERE t.tgrelid = 'public.jurisdictions'::regclass AND t.tgname = c_trigger;
  IF v_tg0 IS DISTINCT FROM 'O' THEN
    RAISE EXCEPTION '[fix1524] % reads tgenabled % before the rewrite — expected O; nothing written', c_trigger, v_tg0;
  END IF;

  -- 2. The before.
  SELECT count(*),
         max(j.updated_at),
         md5(string_agg(format('%s|%s|%s|%s|%s', j.id, j.name, j.short_name, j.updated_at, j.metadata::text), E'\n' ORDER BY j.id)),
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.name) IS NOT NULL),
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.short_name) IS NOT NULL),
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.metadata) IS NOT NULL)
    INTO v_rows0, v_max0, v_md5_0, v_names0, v_shorts0, v_metas0
    FROM public.jurisdictions j;

  -- 3.
  ALTER TABLE public.jurisdictions DISABLE TRIGGER jurisdictions_updated_at;

  -- 4. A new datum in each of the three for every row holding one out of
  --    line; nothing else is named.
  UPDATE public.jurisdictions j
     SET name = j.name || '',
         short_name = j.short_name || '',
         metadata = j.metadata::text::jsonb
   WHERE pg_column_toast_chunk_id(j.name) IS NOT NULL
      OR pg_column_toast_chunk_id(j.short_name) IS NOT NULL
      OR pg_column_toast_chunk_id(j.metadata) IS NOT NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  -- 5.
  ALTER TABLE public.jurisdictions ENABLE TRIGGER jurisdictions_updated_at;

  -- 6. The read-back.
  SELECT count(*),
         max(j.updated_at),
         md5(string_agg(format('%s|%s|%s|%s|%s', j.id, j.name, j.short_name, j.updated_at, j.metadata::text), E'\n' ORDER BY j.id)),
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.name) IS NOT NULL),
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.short_name) IS NOT NULL),
         count(*) FILTER (WHERE pg_column_toast_chunk_id(j.metadata) IS NOT NULL)
    INTO v_rows1, v_max1, v_md5_1, v_names1, v_shorts1, v_metas1
    FROM public.jurisdictions j;
  SELECT t.tgenabled::text INTO v_tg1
    FROM pg_trigger t
   WHERE t.tgrelid = 'public.jurisdictions'::regclass AND t.tgname = c_trigger;

  IF v_names1 <> 0
     OR v_shorts1 <> 0
     OR v_metas1 <> 0
     OR v_md5_1 IS DISTINCT FROM v_md5_0
     OR v_max1 IS DISTINCT FROM v_max0
     OR v_rows1 <> v_rows0
     OR v_tg1 IS DISTINCT FROM 'O' THEN
    RAISE EXCEPTION '[fix1524] read-back: names out of line % (expected 0), short names % (expected 0), metadata % (expected 0), md5 % → %, max(updated_at) % → %, rows % → %, % tgenabled % (expected O); nothing written',
      v_names1, v_shorts1, v_metas1, v_md5_0, v_md5_1, v_max0, v_max1, v_rows0, v_rows1, c_trigger, v_tg1;
  END IF;

  -- 7.
  RAISE NOTICE '[fix1524] rows rewritten %; names out of line % → 0; short names % → 0; metadata % → 0; updated_at unmoved',
    v_n, v_names0, v_shorts0, v_metas0;
END
$$;

COMMIT;
