# packages/maps/CLAUDE.md

Mapbox GL JS + Deck.gl utilities and the PostGIS spatial helpers. Live:
`NEXT_PUBLIC_MAPBOX_TOKEN` (public, client SDK) is set locally and in Vercel.
The pre-cc-249 file (stack and cost notes, map use cases, the Civic Health Map
design) is `docs/archive/claude-md-maps-2026-10-25.md`.

Slow request-path query? See `packages/db/CLAUDE.md` §Materialization pattern
for slow request-path aggregations.

## Privacy

**Never store precise user coordinates.** Geocode once, coarsen to ~1 km
before any write, keep only the coarsened point and district ids. A Core
Principle: `docs/ONBOARDING.md` §Core Principles.

## Spatial queries

- Every spatial predicate on `jurisdictions.boundary_geometry` must use
  `jurisdictions_boundary_gist` (0001). Confirm with `EXPLAIN ANALYZE`.
- District reads go through `query_districts(...)` (id, bbox, point, state,
  chamber, simplify, limit); `GET /api/districts` wraps it as GeoJSON. Its
  point-in-polygon, fill and id paths differ for the NH floterial overlay
  (FIX-914, FIX-1170).
- Boundaries: `pnpm --filter @civitics/data data:districts` loads Census TIGER
  SLD-U, SLD-L and the 119th Congress districts (CD119) through
  `upsert_district_jurisdiction()`, annual cadence. One Congress's lines for
  named states load with `-- --congress 120 --states …` (FIX-1568; runbook:
  `docs/OPERATIONS.md` §The 120th Congress's district lines), one state chamber's
  with `-- --chamber upper|lower --states …` (FIX-1572). TIGER SLD polygons include
  coastal water: clip to land before comparing areas
  (`docs/audits/2026-09-10-fix914-floterials-dry-run.md`). Officials are linked by
  `link_officials_to_districts()` at the end of the districts and bulk-people
  pipelines. Census shapefiles are opened through `openCensusShapefile`
  (`packages/data/src/lib/census-shapefile.ts`), which reads the `.cpg`
  beside the `.dbf`. TIGER's `.dbf` is UTF-8, and opened with no encoding the
  `shapefile` package reads it as Windows-1252: that stored 17 county names
  double-encoded (FIX-1510).
- The baked district maps under `apps/civitics/public/maps/<year>/`
  (`data:maps:bake`, cc-410) are a **picture, never a spatial answer**: screen
  coordinates simplified to about a pixel, ids from the clone. Which district
  holds a point, or which districts a county touches, is a PostGIS read; the
  counties' `d` lists are one baked copy of
  `scripts/district-maps-read-county-districts.sql`. Runbook:
  `docs/OPERATIONS.md` §District maps — the bake.
- `/districts` (cc-411, FIX-1514; the homepage's "Find your representatives")
  draws the baked files in the browser and asks who holds a seat through
  `GET /api/districts/holders`; it reads no geometry from PostGIS and calls no
  map service. `/districts/[id]` and the Desk draw the same files (cc-455,
  FIX-1528). **Mapbox loads in one place, on a press:** "Show street map" on
  `/districts/[id]` imports `SingleDistrictMap` and reads
  `GET /api/districts?id=`. Import it nowhere else, and never on a page view.
  `GET /api/districts`' other parameters and `GET /api/representatives` still
  work, but nothing in the app calls them since the homepage `DistrictMap` was
  removed (FIX-554, FIX-1119). Runbook: `docs/OPERATIONS.md` §District maps —
  the /districts page, and the district page and the Desk.

## Visual principles

- Neutral base map — never red vs. blue for political data.
- Data drives colour: spending = green scale, engagement = blue scale.
- Progressive disclosure: the simple view first, expert layers optional.
- Mobile-first, touch-friendly controls.
- A map earns its place only where WHERE changes the meaning; otherwise use a
  table.
