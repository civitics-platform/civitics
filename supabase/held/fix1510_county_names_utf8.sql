-- supabase/held/fix1510_county_names_utf8.sql — FIX-1510, seventeen county names stored double-encoded (cc-413 N4)
--
-- NOT A MIGRATION YET. Held outside supabase/migrations/, so `pnpm db:push:prod`
-- (`supabase db push`, which reads supabase/migrations/ only) cannot find it.
-- The push is a later class-P prompt, after cc-405's B8 reads prod's rows: a
-- `git mv` of this file into supabase/migrations/ under a version above prod's
-- head; prod's census first (scripts/jurisdictions-read-double-encoded-names.sql),
-- Craig's go, the push, the census again.
--
-- The cause: jurisdictions-boundary-backfill opened the TIGER county file with
-- no encoding, so the shapefile package read its UTF-8 .dbf as Windows-1252 and
-- each accented letter was stored as two characters ("ñ" as "Ã±"). On the clone
-- that is 17 rows, all type county: Doña Ana County (35013) and 16 Puerto Rico
-- municipios. The loaders now open Census files through
-- packages/data/src/lib/census-shapefile.ts, which reads the .cpg (cc-413 N1).
--
-- The new names are the Census file's NAMELSAD for the same GEOID
-- (cb_2024_us_county_500k, read as UTF-8 as its .cpg says). Each old name, its
-- characters taken as Windows-1252 bytes and read as UTF-8, is the new name
-- exactly (cc-413 N3; fix1510-county-names-held.test.ts checks every pair). The
-- four old names with "í" hold "Ã" and then U+00AD, a soft hyphen most editors
-- do not show.
--
-- One UPDATE keyed on type, census_geoid and the exact old name: a second run
-- updates 0 rows, and a database that holds any other name for one of these
-- GEOIDs keeps it. updated_at moves on the rows updated (the
-- jurisdictions_updated_at trigger). jurisdictions.name only: short_name holds
-- the same two characters on the same 17 rows and is not touched here (cc-413
-- N2); entity_search_index takes the new names at its daily rebuild.
--
-- Class P: 17 row UPDATEs on a 10,548-row table, no DDL, wall well under 1 s.
-- No guard reads held_since or hold_reason.
-- Revert: scripts/fix1510-revert-county-names-utf8.sql (the same statement,
-- the two names swapped).
--
--   node scripts/db-query.mjs --local --file supabase/held/fix1510_county_names_utf8.sql

DO $$
DECLARE
  v_n    int;
  v_left int;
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
  GET DIAGNOSTICS v_n = ROW_COUNT;

  SELECT count(*) INTO v_left FROM public.jurisdictions WHERE strpos(name, chr(195)) > 0;
  RAISE NOTICE '[fix1510] county names: % of 17 updated; % jurisdictions rows still hold U+00C3 in name', v_n, v_left;
END $$;
