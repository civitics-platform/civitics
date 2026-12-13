-- district maps (cc-410 B10): each county's districts in one state, from our
-- own boundaries. $1 = the state's two-digit FIPS ('53').
--
-- Run by packages/data/src/scripts/bake-district-maps.ts once per state, inside
-- a READ ONLY transaction; its rows become each county's `d` property in
-- <st>-counties.json. PostGIS stays the answer to every spatial question: the
-- baked files are a picture, and this statement is where `d` comes from.
--
-- A pair is a county and a district of the state whose boundaries intersect
-- (`&&` uses jurisdictions_boundary_gist). `kept` is the floor: the overlap
-- is at least 1 % of the SMALLER of the two, so a small city district inside a
-- large county is kept and a district that only touches a county's edge (or a
-- county that only touches a district's) is dropped. Areas are planar in the
-- stored SRID (4326): a ratio of two areas at one place needs no projection.
-- New Hampshire's derived floterials are left out (listed, not drawn).
--
-- Read-only, jurisdictions only.
WITH c AS (
  SELECT j.census_geoid,
         j.boundary_geometry AS geom,
         ST_Area(j.boundary_geometry) AS area
    FROM public.jurisdictions j
   WHERE j.type = 'county'
     AND left(j.census_geoid, 2) = $1
     AND j.boundary_geometry IS NOT NULL
)
SELECT c.census_geoid AS county,
       d.metadata->>'chamber' AS chamber,
       d.census_geoid AS district,
       x.inter,
       c.area AS county_area,
       x.district_area,
       x.inter / NULLIF(LEAST(c.area, x.district_area), 0) AS share_of_smaller,
       x.inter / NULLIF(c.area, 0) AS share_of_county,
       COALESCE(x.inter / NULLIF(LEAST(c.area, x.district_area), 0) >= 0.01, false) AS kept
  FROM c
  JOIN public.jurisdictions d
    ON d.boundary_geometry && c.geom
   AND d.type = 'district'
   AND left(d.census_geoid, 2) = $1
   AND d.metadata->>'chamber' IN ('congressional', 'upper', 'lower')
   AND COALESCE(d.metadata->>'source', '') <> 'derived'
   AND ST_Intersects(c.geom, d.boundary_geometry)
 CROSS JOIN LATERAL (
        SELECT ST_Area(ST_Intersection(c.geom, d.boundary_geometry)) AS inter,
               ST_Area(d.boundary_geometry) AS district_area
       ) x
 ORDER BY 1, 2, 3;
