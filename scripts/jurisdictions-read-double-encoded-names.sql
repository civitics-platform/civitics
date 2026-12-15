-- jurisdictions: names stored double-encoded (cc-413 N2; cc-405 runs it on prod as B8).
--
-- A UTF-8 accented letter read as Windows-1252 and stored again becomes two
-- characters, the first of them "Ã" (U+00C3) for every letter from À to ÿ:
-- "Doña Ana County" is stored as "DoÃ±a Ana County". The two TIGER loaders
-- opened Census shapefiles with no encoding until cc-413, so the shapefile
-- package read their UTF-8 .dbf as Windows-1252.
--
--   node scripts/db-query.mjs --local --file scripts/jurisdictions-read-double-encoded-names.sql
--   node scripts/db-query.mjs --prod  --file scripts/jurisdictions-read-double-encoded-names.sql
--
-- Two result sets: every row whose name contains U+00C3, in census_geoid
-- order; then the count by type. The character is written chr(195) so the
-- statement reads the same whatever encoding a client sends this file in.
-- Expected after the repair
-- (supabase/migrations/20261215003000_fix1510_county_names_utf8.sql): no rows,
-- and no counts. scripts/fix1510-read-county-names.sql reads short_name and
-- the search index too. The local clone reads
-- that since cc-413's rehearsal.
--
-- Read-only, jurisdictions only, no geometry column read.
SELECT type, census_geoid, short_name, name
  FROM public.jurisdictions
 WHERE strpos(name, chr(195)) > 0
 ORDER BY census_geoid, name;

SELECT type, count(*) AS n
  FROM public.jurisdictions
 WHERE strpos(name, chr(195)) > 0
 GROUP BY type
 ORDER BY type;
