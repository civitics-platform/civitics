-- scripts/fix1510-revert-county-names-utf8.sql — FIX-1510 ROLLBACK of
-- supabase/migrations/20261215003000_fix1510_county_names_utf8.sql (cc-413
-- wrote the name half, cc-421 added the short names): the 17 county names and
-- their 17 short names back to the double-encoded text they held.
--
--   node scripts/db-query.mjs --local --file scripts/fix1510-revert-county-names-utf8.sql
--
-- The migration's two statements with the text swapped: both VALUES lists are
-- byte-identical to the migration's, SET takes the old text, and each key is
-- the exact new text. A second run updates 0 and 0; a row holding any other
-- text keeps it. updated_at moves on the rows updated. Under the migration's
-- lock_timeout 5s. On prod only on Craig's word.

SET lock_timeout = '5s';

DO $$
DECLARE
  v_names  int;
  v_shorts int;
BEGIN
  UPDATE public.jurisdictions j
     SET name = v.old_name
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
     AND j.name = v.new_name;
  GET DIAGNOSTICS v_names = ROW_COUNT;

  UPDATE public.jurisdictions j
     SET short_name = s.old_short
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
     AND j.short_name = s.new_short;
  GET DIAGNOSTICS v_shorts = ROW_COUNT;

  RAISE NOTICE '[fix1510-revert] names: % of 17 put back; short names: % of 17 put back', v_names, v_shorts;
END $$;

RESET lock_timeout;
