-- =============================================================================
-- 20261215003000_fix1510_county_names_utf8.sql — FIX-1510 (cc-413 built the
-- name half and held it at supabase/held/; cc-421 added the short names and
-- moved it here with one git mv). Seventeen county rows of public.jurisdictions
-- whose name and short_name were stored double-encoded, put back to the
-- Census file's text: Doña Ana County (35013) and 16 Puerto Rico municipios.
--
-- WHAT IT IS. One DO block: two UPDATEs on public.jurisdictions, a NOTICE, a
-- read-back.
--   1. name, from v(census_geoid, old_name, new_name), keyed on
--      type = 'county', the GEOID and the exact old name.
--   2. short_name, from s(census_geoid, old_short, new_short), the same 17
--      GEOIDs in the same order, keyed on type = 'county', the GEOID and the
--      exact old short name.
-- The two statements are independent: a database where one column is already
-- right (the local clone after cc-413) takes the other.
--
-- THE CAUSE. jurisdictions-boundary-backfill opened the TIGER county file with
-- no encoding, so the shapefile package read its UTF-8 .dbf as Windows-1252
-- and each accented letter was stored as two characters ("ñ" as "Ã±"). The
-- county level writes NAMELSAD to name and NAME to short_name, so both broke
-- on the same rows (cc-413, contradiction 2; cc-405 B8 read all 17 on prod
-- with both columns broken). The loaders now open Census files through
-- packages/data/src/lib/census-shapefile.ts, which reads the .cpg (cc-413 N1).
-- They write names only when they insert a row, so a re-run repairs nothing.
--
-- THE TEXT. Each new name is the Census file's NAMELSAD for its GEOID
-- (cb_2024_us_county_500k, read as UTF-8 as its .cpg says); each new short
-- name is its new name less the trailing " County" or " Municipio". Each old
-- value is its new value's UTF-8 bytes read as Windows-1252. The six "í" rows
-- (72045, 72075, 72083, 72087, 72091, 72119) hold "Ã" and then U+00AD, a soft
-- hyphen most editors and terminals do not show, in both old columns. The
-- short-name list was generated from the name list by code and checked byte
-- for byte against the clone's 17 stored short names (cc-421 D2);
-- packages/data/src/__tests__/fix1510-county-names-held.test.ts checks every
-- pair in CI.
--
-- CLASS: P. No DDL. Row locks on the 17 rows of a ~10,550-row table, held
-- until the file's transaction commits (supabase db push runs a file as one
-- transaction); readers go on. Taken under lock_timeout 5s: if a writer holds
-- one of the rows, the file fails clean with 55P03 and writes nothing.
-- updated_at moves on the 17 rows (the jurisdictions_updated_at trigger) and
-- on no other.
-- READ-BACK: after both statements, a county row among the 17 GEOIDs that
-- still holds U+00C3 in name or in short_name RAISEs, so the file is all or
-- nothing. The NOTICE before it prints both counts and the table-wide count
-- of rows still holding U+00C3 in each column.
-- IDEMPOTENT: the key is the exact old text, so a second run updates 0 and 0,
-- and a row holding any other text for one of these GEOIDs keeps it.
-- WHAT IT DOES NOT DO: no other column or row; no ANALYZE, no VACUUM. The
-- search index (entity_search_index) takes the new text at its daily rebuild,
-- not here. The map files need nothing: cc-413 re-baked them from the right
-- names, and the bake labels a county from name only.
-- ROLLBACK: scripts/fix1510-revert-county-names-utf8.sql (the same two
-- statements, both VALUES lists byte-identical, SET and the key swapped).
-- =============================================================================

SET lock_timeout = '5s';

DO $$
DECLARE
  v_geoids     text[] := ARRAY['35013', '72011', '72021', '72029', '72033', '72045', '72055', '72075', '72083',
                               '72087', '72091', '72097', '72111', '72117', '72119', '72125', '72131'];
  v_names      int;
  v_shorts     int;
  v_left_name  int;
  v_left_short int;
  v_bad        int;
BEGIN
  UPDATE public.jurisdictions j
     SET name = v.new_name
    FROM (VALUES
      ('35013', 'DoÃ±a Ana County', 'Doña Ana County'),
      ('72011', 'AÃ±asco Municipio', 'Añasco Municipio'),
      ('72021', 'BayamÃ³n Municipio', 'Bayamón Municipio'),
      ('72029', 'CanÃ³vanas Municipio', 'Canóvanas Municipio'),
      ('72033', 'CataÃ±o Municipio', 'Cataño Municipio'),
      ('72045', 'ComerÃ­o Municipio', 'Comerío Municipio'),
      ('72055', 'GuÃ¡nica Municipio', 'Guánica Municipio'),
      ('72075', 'Juana DÃ­az Municipio', 'Juana Díaz Municipio'),
      ('72083', 'Las MarÃ­as Municipio', 'Las Marías Municipio'),
      ('72087', 'LoÃ­za Municipio', 'Loíza Municipio'),
      ('72091', 'ManatÃ­ Municipio', 'Manatí Municipio'),
      ('72097', 'MayagÃ¼ez Municipio', 'Mayagüez Municipio'),
      ('72111', 'PeÃ±uelas Municipio', 'Peñuelas Municipio'),
      ('72117', 'RincÃ³n Municipio', 'Rincón Municipio'),
      ('72119', 'RÃ­o Grande Municipio', 'Río Grande Municipio'),
      ('72125', 'San GermÃ¡n Municipio', 'San Germán Municipio'),
      ('72131', 'San SebastiÃ¡n Municipio', 'San Sebastián Municipio')
    ) v(census_geoid, old_name, new_name)
   WHERE j.type = 'county'
     AND j.census_geoid = v.census_geoid
     AND j.name = v.old_name;
  GET DIAGNOSTICS v_names = ROW_COUNT;

  UPDATE public.jurisdictions j
     SET short_name = s.new_short
    FROM (VALUES
      ('35013', 'DoÃ±a Ana', 'Doña Ana'),
      ('72011', 'AÃ±asco', 'Añasco'),
      ('72021', 'BayamÃ³n', 'Bayamón'),
      ('72029', 'CanÃ³vanas', 'Canóvanas'),
      ('72033', 'CataÃ±o', 'Cataño'),
      ('72045', 'ComerÃ­o', 'Comerío'),
      ('72055', 'GuÃ¡nica', 'Guánica'),
      ('72075', 'Juana DÃ­az', 'Juana Díaz'),
      ('72083', 'Las MarÃ­as', 'Las Marías'),
      ('72087', 'LoÃ­za', 'Loíza'),
      ('72091', 'ManatÃ­', 'Manatí'),
      ('72097', 'MayagÃ¼ez', 'Mayagüez'),
      ('72111', 'PeÃ±uelas', 'Peñuelas'),
      ('72117', 'RincÃ³n', 'Rincón'),
      ('72119', 'RÃ­o Grande', 'Río Grande'),
      ('72125', 'San GermÃ¡n', 'San Germán'),
      ('72131', 'San SebastiÃ¡n', 'San Sebastián')
    ) s(census_geoid, old_short, new_short)
   WHERE j.type = 'county'
     AND j.census_geoid = s.census_geoid
     AND j.short_name = s.old_short;
  GET DIAGNOSTICS v_shorts = ROW_COUNT;

  SELECT count(*) FILTER (WHERE strpos(name, chr(195)) > 0),
         count(*) FILTER (WHERE strpos(short_name, chr(195)) > 0)
    INTO v_left_name, v_left_short
    FROM public.jurisdictions;
  RAISE NOTICE '[fix1510] names: % of 17 updated; short names: % of 17 updated; rows still holding U+00C3: name %, short_name %',
    v_names, v_shorts, v_left_name, v_left_short;

  -- ── read-back ───────────────────────────────────────────────────────────────
  SELECT count(*) INTO v_bad
    FROM public.jurisdictions j
   WHERE j.type = 'county'
     AND j.census_geoid = ANY (v_geoids)
     AND (strpos(j.name, chr(195)) > 0 OR strpos(j.short_name, chr(195)) > 0);
  IF v_bad > 0 THEN
    RAISE EXCEPTION '[fix1510] read-back failed: % of the 17 county rows still hold U+00C3 in name or short_name', v_bad;
  END IF;
END $$;

RESET lock_timeout;
