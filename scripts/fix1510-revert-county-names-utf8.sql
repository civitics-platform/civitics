-- scripts/fix1510-revert-county-names-utf8.sql — FIX-1510 (cc-413) ROLLBACK of
-- supabase/held/fix1510_county_names_utf8.sql (or the migration it becomes):
-- the 17 county names back to the double-encoded text they held.
--
--   node scripts/db-query.mjs --local --file scripts/fix1510-revert-county-names-utf8.sql
--
-- The held file's statement with the two names swapped: the VALUES list is
-- byte-identical to the held file's, SET takes old_name, and the key is the
-- exact new name. A second run updates 0 rows; a row holding any other name
-- keeps it. updated_at moves on the rows updated.

DO $$
DECLARE
  v_n int;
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
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RAISE NOTICE '[fix1510-revert] county names: % of 17 put back', v_n;
END $$;
