---
slug: district-maps
title: District maps — static pictures of the Census cartographic shapes, baked once a year, joined to our rows by GEOID
lanes: [app]
status: active
plan: "design-district-maps-as-static-svg-…-2026-12-11 (Cowork project doc; M1–M12, §6 prompts, §8 facts)"
goal: "P1 · Maps"
steps:
  - {id: s1, kind: cc, ref: "cc-407", title: "a user's districts are read from the live constituent grants first; the delegation gains state legislators (FIX-1508)", done: 2026-12-12}
  - {id: s2, kind: cc, ref: "cc-410", title: "the bake: the GENZ2024 national 500k files become projected TopoJSON under apps/civitics/public/maps/2024/, joined by GEOID; us-places.json and each county's districts", done: 2026-12-13}
  - {id: s2a, kind: cc, ref: "cc-413", title: "FIX-1510, the 17 double-encoded county names: the loaders and the bake open Census shapefiles through one helper that reads the .cpg; the repair HELD (now supabase/migrations/20261215003000_fix1510_county_names_utf8.sql, keyed on GEOID and the exact old name) and rehearsed on the clone, which stays repaired; nm-counties, pr-counties, us-places and the manifest re-baked, the five digests unmoved", done: 2026-12-13}
  - {id: s2b, kind: cc, ref: "cc-421", title: "FIX-1510 on prod (class P, after cc-405's B8 reads prod's rows): the held file into supabase/migrations/ above prod's head, with the 17 short names added; prod's census first, Craig's go, the push, the census again; the FIX closes on that read", done: 2026-12-15}
  - {id: s3, kind: cc, ref: "cc-411", title: "/districts and the homepage link (design §6, 2) — its first read is the B8 id digest on prod (scripts/district-maps-read-id-digest.sql) against manifest.json", done: 2026-12-13}
  - {id: s4, kind: cc, ref: "cc-455", title: "the Desk and the district page draw from the baked files (FIX-1528)", done: 2026-12-22}
  - {id: s4a, kind: cc, ref: "cc-458", title: "the district page names its member through the holders' plan; the leftovers of cc-455", done: 2026-12-22}
  - {id: s4b, kind: cc, ref: "cc-465", title: "a district has one page; the nav and the jurisdictions pages reach the map; the Desk's Back button", done: 2026-12-23}
  - {id: s4c, kind: cc, ref: "cc-506", title: "the 120th's lines, built; the maps turn on 2027-01-03", done: 2026-12-26}
  - {id: s4d, kind: op, ref: "FIX-1568", title: "the 120th's lines (FIX-1568) and the Michigan Senate's (FIX-1572) loaded on prod, the morning of 2027-01-03"}
  - {id: s4e, kind: cc, ref: "cc-510", title: "the Michigan Senate's new lines, built; loaded with the 120th's (FIX-1572). Mississippi's two chambers left out: the 2026 files hold lines the state has taken back", done: 2026-12-27}
  - {id: s5, kind: decision, ref: "", title: "the first painted layer (M8: nothing is painted until this is decided)"}
---

# District maps

The district pages and the Desk draw a district, its state and its counties
from small static files, not from a map service and not from PostGIS at
request time. The files are a **picture**: screen coordinates, simplified to
about a pixel, no longitude or latitude. Every spatial question (which
district holds this address, which districts touch this county) stays
PostGIS's (`packages/maps/CLAUDE.md` §Spatial queries).

- **The source** is the Census cartographic boundary files (GENZ, the
  national 500k shapefiles: state, county, cd119, sldu, sldl), joined to
  `jurisdictions` by `census_geoid` + chamber (districts, counties) and by
  postal code (the state-like rows). Our rows are TIGER 2024, so the bake
  reads GENZ2024.
- **The bake** is `pnpm --filter @civitics/data data:maps:bake`
  (`packages/data/src/scripts/bake-district-maps.ts`), run once a year after
  `data:districts`, against the local clone. It is not in `pnpm build`, the
  nightly, or any workflow. Runbook: `docs/OPERATIONS.md` §District maps.
- **The files** are committed under `apps/civitics/public/maps/<year>/`:
  `us-states.json`, `us-cd.json` (geoAlbersUsa, 975 × 610); per state,
  DC and territory `<st>.json` (objects `state`, `cd`), `<st>-sldu.json`,
  `<st>-sldl.json`, `<st>-counties.json` (one conic equal-area per state,
  960 × 600); `us-places.json`; `manifest.json`.
- **The ids are prod's as of the clone's restore.** A file keyed by an id is
  only right on the database the id came from. The page prompt reads the
  digest on prod before anything uses the files.
- **Not drawn:** the territories on the national map (geoAlbersUsa has no
  place for them), New Hampshire's 39 derived floterials (listed in
  `nh-sldl.json`, M12), and every Census shape we hold no row for (the
  territories' delegate districts, DC's wards, Puerto Rico's legislature, the
  `ZZZ` areas). `manifest.json` names each one.
- **The first reader** is `/districts` (cc-411, FIX-1514): a static page that
  draws the nation, then a state's layers, names who holds the selected seat
  through `GET /api/districts/holders`, and narrows to a searched county's
  districts without selecting one. Runbook: `docs/OPERATIONS.md` §District
  maps — the /districts page.
- **The second and third** are `/districts/[id]` and the Desk (cc-455,
  FIX-1528): the district's outline at once with the street map on a button; a
  user's districts with a picture each; and, for a user who has not verified,
  a pick on the map that saves the state and the congressional district.
  Runbook: §District maps — the district page and the Desk.
