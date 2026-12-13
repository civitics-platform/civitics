-- district maps (cc-410 B8): which database the baked files' ids came from.
--
-- The files under apps/civitics/public/maps/<year>/ carry jurisdictions ids
-- read from the local clone. An id is only right on the database it came from,
-- so the bake writes this statement's answer into manifest.json ("digests"),
-- and a prompt that ships a page reading the files first runs this statement
-- on prod and compares:
--
--   node scripts/db-query.mjs --local --file scripts/district-maps-read-id-digest.sql
--   node scripts/db-query.mjs --prod  --file scripts/district-maps-read-id-digest.sql
--
-- One row per layer: the count and md5 of `id:key` joined by commas in id
-- order, where key is census_geoid (districts, counties) or short_name (the
-- state-like rows). These are the rows the bake joins to a shape: districts
-- with a census_geoid (New Hampshire's 39 derived floterials have none and are
-- listed, not drawn) and the non-synthetic state-like rows (the synthetic
-- State of Franklin has no shape). The bake computes the same digest over the
-- rows it joined (bake-district-maps-lib.ts idDigest); equal digests mean the
-- same ids for the same shapes.
--
-- Read-only, jurisdictions only, no geometry column read.
SELECT layer,
       count(*) AS n,
       md5(string_agg(id::text || ':' || key, ',' ORDER BY id)) AS md5
  FROM (
        SELECT 'cd'::text AS layer, id, census_geoid AS key
          FROM public.jurisdictions
         WHERE type = 'district' AND metadata->>'chamber' = 'congressional' AND census_geoid IS NOT NULL
        UNION ALL
        SELECT 'sldu', id, census_geoid
          FROM public.jurisdictions
         WHERE type = 'district' AND metadata->>'chamber' = 'upper' AND census_geoid IS NOT NULL
        UNION ALL
        SELECT 'sldl', id, census_geoid
          FROM public.jurisdictions
         WHERE type = 'district' AND metadata->>'chamber' = 'lower' AND census_geoid IS NOT NULL
        UNION ALL
        SELECT 'counties', id, census_geoid
          FROM public.jurisdictions
         WHERE type = 'county' AND census_geoid IS NOT NULL
        UNION ALL
        SELECT 'states', id, short_name
          FROM public.jurisdictions
         WHERE type IN ('state', 'federal_district', 'unincorporated_territory') AND NOT is_synthetic
       ) x
 GROUP BY layer
 ORDER BY layer;
