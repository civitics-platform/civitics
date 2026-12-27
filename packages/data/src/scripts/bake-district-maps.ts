/**
 * district maps, the bake (cc-410).
 *
 * The Census cartographic boundary files (GENZ<year>, the national 500k
 * shapefiles: state, county, cd119, sldu, sldl) become small projected
 * TopoJSON files under apps/civitics/public/maps/<year>/, each shape joined to
 * its public.jurisdictions row by GEOID (districts, counties) or postal code
 * (the state-like rows). The files are a PICTURE: screen coordinates, no
 * longitude or latitude, simplified to about a pixel. Every spatial question
 * is still PostGIS's (packages/maps/CLAUDE.md §Spatial queries).
 *
 * Run once a year, after `data:districts`, against the LOCAL clone:
 *
 *   pnpm --filter @civitics/data data:maps:bake
 *   pnpm --filter @civitics/data data:maps:bake -- --dry-run        # the join report only
 *   pnpm --filter @civitics/data data:maps:bake -- --no-download    # reuse the temp copies
 *   pnpm --filter @civitics/data data:maps:bake -- --only counties  # rewrite one layer's files
 *
 *   pnpm --filter @civitics/data data:maps:bake -- --lines 120      # only what the 120th's lines change
 *
 * `--lines <congress>` (FIX-1568, cc-506) reads the congressional shapes of the
 * states whose rows on the clone hold that Congress's lines (load them first:
 * districts-tiger/lines-load.ts), cuts each to its state's outline in the
 * cartographic file, and writes `us-cd.json`, those states' `<st>.json` and
 * `<st>-counties.json`, and a manifest, under maps/<that Congress's year>/.
 * The Census had no cartographic file for the 120th (read 2026-12-26). Its
 * TIGER shapes run out to sea; the cut draws a coast as the yearly files do.
 * A state chamber whose rows hold that same TIGER year's lines (FIX-1572,
 * cc-510) is baked with them: its `<st>-sldu.json` or `<st>-sldl.json`, and its
 * state's `<st>-counties.json`, which lists the districts. So load everything
 * the folder holds, then bake once.
 *
 * Flags: --year 2024, --out <dir> (default apps/civitics/public/maps/<year>
 * from the repo root), --only <states|cd|sldu|sldl|counties|places>,
 * --state <st[,st…]> (per-state files for those states only), --no-download, --dry-run, --allow-remote (a database that is not
 * 127.0.0.1 / localhost; never needed for the bake).
 *
 * Not part of `pnpm build`, the nightly, or any workflow. Nothing here runs at
 * request time: the app serves the committed files as static assets.
 *
 * Writes (B5):
 *   us-states.json   object `states`: the 50 states and DC (geoAlbersUsa, 975 × 610)
 *   us-cd.json       object `cd`: the congressional districts of the 50 states and DC
 *   <st>.json        objects `state` (the outline) and `cd` (its districts; an
 *                    at-large state's district is its own outline)
 *   <st>-sldu.json   object `sldu`
 *   <st>-sldl.json   object `sldl` (nh-sldl.json also carries `listed`: the
 *                    derived floterials, which have no shape)
 *   <st>-counties.json  object `counties`; each county's `d` lists its districts
 *   us-places.json   [kind, state, GEOID or postal code, name], sorted by name
 *   manifest.json    sources, per-file bytes / shapes / viewBox / join counts,
 *                    the id digests (B8)
 * Per state the projection is one conic equal-area fitted to 960 × 600 with a
 * 10-unit margin, so every file of a state lies on the others.
 * Each shape's properties: id (jurisdictions.id), g (GEOID; the postal code
 * for a state-like row), n (jurisdictions.name), l (a short label).
 *
 * No wall-clock time is written anywhere: two runs on the same inputs and the
 * same clone write byte-identical files.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as https from "node:https";
import * as zlib from "node:zlib";
import * as unzipper from "unzipper";
import { Client } from "pg";
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";
import { geoAlbersUsa, geoArea, geoBounds, geoConicEqualArea, geoPath, geoStream, type GeoProjection } from "d3-geo";
import { topology } from "topojson-server";
import { presimplify, simplify } from "topojson-simplify";
import { quantize } from "topojson-client";
import type { Topology } from "topojson-specification";
import {
  LAYERS,
  LAYER_CHAMBER,
  arcDisplacements,
  arcStray,
  cmp,
  conicParams,
  dropCutPoints,
  dropSmallParts,
  fitFrameParts,
  frameOnMainParts,
  countyLabel,
  districtLabel,
  idDigest,
  isAtLargeCd,
  isLocalDbUrl,
  joinLayer,
  keptPair,
  parseBakeArgs,
  percentile,
  ringArea,
  ringsToPolygons,
  sortPlaces,
  sourceUrl,
  sourceZipName,
  stripLeadingZeros,
  type BakeArgs,
  type JoinResult,
  type Layer,
  type Place,
  type Ring,
  type RowRef,
  type ShapeRef,
} from "./bake-district-maps-lib";
import { openCensusShapefile } from "../lib/census-shapefile";
import { chamberLinesOf, linesOf, linesFileName, type CongressLines } from "../pipelines/districts-tiger/congress-lines";

// ── constants ────────────────────────────────────────────────────────────────

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const LOCAL_DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const NATION_SIZE: [number, number] = [975, 610];
const STATE_SIZE: [number, number] = [960, 600];
const STATE_MARGIN = 10;

/** B6: no file over 400 KB uncompressed. */
const MAX_BYTES = 400_000;
/** B4: quantized to 1e4 unless a file needs more to keep its shapes. */
const QUANTIZATION = 1e4;
const QUANTIZATION_FINE = 1e5;
/**
 * B3: Visvalingam weights tried, in square screen units. The bake takes the
 * largest that keeps a border within about a unit (a pixel at the file's
 * drawing size) both ways:
 *   - the drawn line strays at most STRAY_MAX from the true border anywhere
 *     in the file (arcStray: from each kept segment to the line it replaces);
 *   - 99 % of the dropped points lie within DROPPED_P99 of the kept line
 *     (arcDisplacements).
 * The dropped points' largest distance is reported, not gated, and neither is
 * their 99.9th percentile: a zero-width needle in the source (a boundary up a
 * road and back) counts its whole length there however thin it is. Gating on
 * the max left us-cd.json unsimplified at 1.9 MB; gating on p99.9 left a dozen
 * files unsimplified (va-sldl.json at 191 KB, 50 KB at this rule's weight).
 */
const WEIGHT_LADDER = [2, 1, 0.5, 0.25, 0.125, 0.0625, 0.03125, 0];
const STRAY_MAX = 1.0;
const DROPPED_P99 = 1.0;
/** Islands and holes under half a square unit are dropped before the topology (a shape keeps its largest part). */
const MIN_PART_AREA = 0.5;

const STATE_LIKE = new Set(["state", "federal_district", "unincorporated_territory"]);
const TERRITORIES = new Set(["AS", "GU", "MP", "PR", "VI"]);
const COUNTY_DISTRICTS_SQL = path.join(REPO_ROOT, "scripts", "district-maps-read-county-districts.sql");
const ID_DIGEST_SQL = path.join(REPO_ROOT, "scripts", "district-maps-read-id-digest.sql");

// ── download (B2) ────────────────────────────────────────────────────────────

interface SourceMeta {
  file: string;
  url: string;
  last_modified: string | null;
  bytes: number;
}

function tmpDir(year: number): string {
  return path.join(os.tmpdir(), "civitics-district-maps", String(year));
}

function download(url: string, dest: string): Promise<SourceMeta> {
  return new Promise((resolve, reject) => {
    const follow = (target: string, hops: number): void => {
      https
        .get(target, (res) => {
          const { statusCode, headers } = res;
          if ((statusCode === 301 || statusCode === 302) && headers.location && hops < 5) {
            res.resume();
            follow(new URL(headers.location, target).toString(), hops + 1);
            return;
          }
          if (statusCode !== 200) {
            res.resume();
            reject(new Error(`HTTP ${statusCode} — ${target}`));
            return;
          }
          const part = `${dest}.part`;
          const file = fs.createWriteStream(part);
          res.pipe(file);
          file.on("finish", () =>
            file.close(() => {
              fs.renameSync(part, dest);
              resolve({
                file: path.basename(dest),
                url,
                last_modified: (headers["last-modified"] as string | undefined) ?? null,
                bytes: fs.statSync(dest).size,
              });
            }),
          );
          file.on("error", reject);
        })
        .on("error", reject);
    };
    follow(url, 0);
  });
}

async function fetchSource(year: number, zipName: string, doDownload: boolean): Promise<{ zip: string; meta: SourceMeta }> {
  const dir = tmpDir(year);
  fs.mkdirSync(dir, { recursive: true });
  const zip = path.join(dir, zipName);
  const metaPath = `${zip}.meta.json`;
  if (doDownload) {
    const url = sourceUrl(year, zipName);
    process.stdout.write(`  GET ${url} … `);
    const meta = await download(url, zip);
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + "\n");
    console.info(`${(meta.bytes / 1e6).toFixed(1)} MB, Last-Modified ${meta.last_modified}`);
    return { zip, meta };
  }
  if (!fs.existsSync(zip) || !fs.existsSync(metaPath)) {
    throw new Error(`--no-download: ${zip} (or its .meta.json) is not there; run once without --no-download`);
  }
  return { zip, meta: JSON.parse(fs.readFileSync(metaPath, "utf8")) as SourceMeta };
}

interface FileFeature {
  props: Record<string, string | number | null>;
  geometry: Polygon | MultiPolygon;
}

async function readShapes(zip: string): Promise<{ fields: string[]; features: FileFeature[] }> {
  const dir = zip.replace(/\.zip$/, "");
  fs.mkdirSync(dir, { recursive: true });
  const directory = await unzipper.Open.file(zip);
  let shp = "";
  let dbf = "";
  for (const entry of directory.files) {
    if (entry.type !== "File") continue;
    const base = path.basename(entry.path);
    const out = path.join(dir, base);
    fs.writeFileSync(out, await entry.buffer());
    const lower = base.toLowerCase();
    if (lower.endsWith(".shp")) shp = out;
    else if (lower.endsWith(".dbf")) dbf = out;
  }
  if (!shp || !dbf) throw new Error(`${zip}: no .shp/.dbf inside`);
  // The .cpg written beside the .dbf names its encoding (FIX-1510, cc-413).
  const source = await openCensusShapefile(shp, dbf);
  const features: FileFeature[] = [];
  let fields: string[] = [];
  for (;;) {
    const { done, value } = await source.read();
    if (done) break;
    const f = value as Feature<Polygon | MultiPolygon, Record<string, string | number | null>>;
    if (fields.length === 0) fields = Object.keys(f.properties ?? {});
    if (!f.geometry) continue;
    features.push({ props: f.properties ?? {}, geometry: f.geometry });
  }
  return { fields, features };
}

// ── the clone ────────────────────────────────────────────────────────────────

interface JRow extends RowRef {
  type: string;
  chamber: string | null;
  census_geoid: string | null;
  short_name: string | null;
  is_synthetic: boolean;
  source: string;
  parent_id: string | null;
}

function dbUrl(args: BakeArgs): string {
  const explicit = process.env["SUPABASE_DB_URL"];
  const supa = process.env["NEXT_PUBLIC_SUPABASE_URL"] ?? "";
  const url = explicit ?? (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(supa) ? LOCAL_DSN : null);
  if (!url) {
    throw new Error(
      "The bake reads the local clone. NEXT_PUBLIC_SUPABASE_URL is not local and SUPABASE_DB_URL is unset — switch .env.local to the dev template.",
    );
  }
  if (!isLocalDbUrl(url) && !args.allowRemote) {
    throw new Error(`Refusing ${new URL(url).hostname}: the bake reads 127.0.0.1 / localhost unless --allow-remote is given.`);
  }
  return url;
}

async function readRows(c: Client): Promise<JRow[]> {
  const res = await c.query<{
    id: string;
    type: string;
    chamber: string | null;
    census_geoid: string | null;
    short_name: string | null;
    name: string;
    is_synthetic: boolean;
    source: string;
    parent_id: string | null;
  }>(
    `SELECT id::text, type::text, metadata->>'chamber' AS chamber, census_geoid, short_name, name,
            is_synthetic, COALESCE(metadata->>'source', '') AS source, parent_id::text
       FROM public.jurisdictions
      WHERE type IN ('state', 'federal_district', 'unincorporated_territory', 'county')
         OR (type = 'district' AND metadata->>'chamber' IN ('congressional', 'upper', 'lower'))
      ORDER BY id`,
  );
  return res.rows.map((r) => ({ ...r, key: null }));
}

function rowsOfLayer(rows: JRow[], layer: Layer): JRow[] {
  if (layer === "states") return rows.filter((r) => STATE_LIKE.has(r.type)).map((r) => ({ ...r, key: r.short_name }));
  if (layer === "counties") return rows.filter((r) => r.type === "county").map((r) => ({ ...r, key: r.census_geoid }));
  const ch = LAYER_CHAMBER[layer]!;
  return rows.filter((r) => r.type === "district" && r.chamber === ch).map((r) => ({ ...r, key: r.census_geoid }));
}

// ── shapes of a layer ────────────────────────────────────────────────────────

interface LayerShape extends ShapeRef {
  stateFp: string;
  code: string;
  geometry: Polygon | MultiPolygon;
}

function shapesOfLayer(layer: Layer, features: FileFeature[]): LayerShape[] {
  const out: LayerShape[] = [];
  for (const f of features) {
    const p = f.props;
    const stateFp = String(p["STATEFP"] ?? "");
    const geoid = String(p["GEOID"] ?? "");
    const key = layer === "states" ? String(p["STUSPS"] ?? "") : geoid;
    const code =
      layer === "cd" ? String(p["CD119FP"] ?? geoid.slice(2))
      : layer === "sldu" ? String(p["SLDUST"] ?? geoid.slice(2))
      : layer === "sldl" ? String(p["SLDLST"] ?? geoid.slice(2))
      : layer === "counties" ? String(p["COUNTYFP"] ?? geoid.slice(2))
      : stateFp;
    const fileName = String(p["NAMELSAD"] ?? p["NAME"] ?? key);
    out.push({ key, fileName, stateFp, code, geometry: f.geometry });
  }
  return out.sort((a, b) => cmp(a.key, b.key));
}

// ── another Congress's lines (--lines) ───────────────────────────────────────

/**
 * One state's districts cut to its cartographic outline ($2), so they tile it.
 * The outline is generalized and the TIGER state line is not: where the
 * outline runs outside it, the sliver between goes to the nearest district,
 * and the two files' edges stay one line. The shapes come back rounded to a
 * millionth of a degree, so neighbours keep the same points.
 * Outer rings run clockwise, as the shapefile's do: d3 reads the other way
 * round as everything but the shape.
 *
 * Steps over temporary tables: as one statement the planner built the outline
 * and the union again for every row that read them (minutes for Florida; these
 * take a second).
 */
const CUT_TABLES = `
CREATE TEMP TABLE cut_outline (g geometry);
CREATE TEMP TABLE cut_district (geoid text, name text, g geometry);
CREATE TEMP TABLE cut_piece (geoid text, g geometry);
CREATE INDEX ON cut_piece USING gist (g);
CREATE TEMP TABLE cut_sliver (g geometry)`;

async function cutState(c: Client, fips: string, chamber: string, outline: Polygon | MultiPolygon): Promise<{ cut: Array<{ geoid: string; name: string; geojson: string; share: number }>; slivers: number }> {
  await c.query("TRUNCATE cut_outline, cut_district, cut_piece, cut_sliver");
  await c.query("INSERT INTO cut_outline SELECT ST_MakeValid(ST_GeomFromGeoJSON($1))", [JSON.stringify(outline)]);
  await c.query(
    `INSERT INTO cut_district SELECT census_geoid, name, boundary_geometry FROM public.jurisdictions
      WHERE type = 'district' AND metadata->>'chamber' = $2 AND left(census_geoid, 2) = $1`,
    [fips, chamber],
  );
  const slivers = await c.query(
    `INSERT INTO cut_sliver SELECT (ST_Dump(ST_CollectionExtract(ST_Difference(o.g, u.g), 3))).geom
       FROM cut_outline o, (SELECT ST_Union(g) AS g FROM cut_district) u`,
  );
  await c.query("UPDATE cut_district d SET g = ST_CollectionExtract(ST_Intersection(d.g, o.g), 3) FROM cut_outline o");
  await c.query("INSERT INTO cut_piece SELECT geoid, ST_Subdivide(g, 128) FROM cut_district");
  await c.query("ANALYZE cut_piece");
  const { rows } = await c.query<{ geoid: string; name: string; geojson: string; share: number }>(
    `WITH given AS MATERIALIZED (
       SELECT s.g, (SELECT p.geoid FROM cut_piece p ORDER BY p.g <-> ST_PointOnSurface(s.g) LIMIT 1) AS geoid FROM cut_sliver s),
     whole AS MATERIALIZED (
       SELECT d.geoid, d.name, ST_Multi(ST_Union(ARRAY[d.g] || ARRAY(SELECT given.g FROM given WHERE given.geoid = d.geoid))) AS g FROM cut_district d)
     SELECT geoid, name, ST_AsGeoJSON(ST_ForcePolygonCW(g), 6) AS geojson, ST_Area(g) / (SELECT ST_Area(g) FROM cut_outline) AS share FROM whole ORDER BY geoid`,
  );
  return { cut: rows, slivers: slivers.rowCount ?? 0 };
}

/** The states whose rows hold the lines being baked, by layer. */
type LinesStates = Record<"cd" | "sldu" | "sldl", string[]>;

/**
 * Puts the clone's shapes for the states on `lines`, and for the state chambers
 * on the same TIGER year's, in place of the cartographic file's.
 */
async function useLines(c: Client, lines: CongressLines, features: Record<Layer, FileFeature[]>): Promise<LinesStates> {
  const { rows } = await c.query<{ layer: keyof LinesStates; chamber: string; st: string; fips: string; n: number; loaded: number }>(
    `SELECT CASE metadata->>'chamber' WHEN 'congressional' THEN 'cd' WHEN 'upper' THEN 'sldu' ELSE 'sldl' END AS layer,
            metadata->>'chamber' AS chamber, metadata->>'state_abbr' AS st, left(census_geoid, 2) AS fips, count(*)::int AS n,
            (count(*) FILTER (WHERE metadata->>'tiger_year' = $2 AND COALESCE(metadata->>'cd_session', $1) = $1))::int AS loaded
       FROM public.jurisdictions WHERE type = 'district' AND metadata->>'chamber' IN ('congressional', 'upper', 'lower')
      GROUP BY 1, 2, 3, 4 HAVING bool_or(metadata->>'tiger_year' = $2) ORDER BY 1, 3`,
    [String(lines.congress), lines.year],
  );
  const on: LinesStates = { cd: [], sldu: [], sldl: [] };
  for (const r of rows) on[r.layer].push(r.st);
  if (on.cd.length === 0) throw new Error(`--lines ${lines.congress}: no row on the clone holds the ${lines.congress}th's lines; load them first (lines-load.ts)`);
  const partly = rows.filter((r) => r.loaded !== r.n);
  if (partly.length > 0) throw new Error(`--lines ${lines.congress}: loaded in part: ${partly.map((r) => `${r.st} ${r.layer} ${r.loaded} of ${r.n}`).join(", ")}`);
  console.info(`\n── the ${lines.congress}th's lines, and the state chambers on TIGER ${lines.year}'s, cut to the cartographic outline`);
  await c.query(CUT_TABLES);
  for (const r of rows) {
    const outline = features.states.find((f) => f.props["STATEFP"] === r.fips);
    if (!outline) throw new Error(`${r.st}: no outline`);
    const t0 = Date.now();
    const { cut, slivers } = await cutState(c, r.fips, r.chamber, outline.geometry);
    const share = cut.reduce((a, x) => a + Number(x.share), 0);
    console.info(`  ${r.st} ${r.layer}: ${cut.length} districts, ${(100 * share).toFixed(4)} % of the outline, ${slivers} slivers given to a neighbour, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (cut.length !== r.n || Math.abs(share - 1) > 1e-4) throw new Error(`${r.st} ${r.layer}: the cut districts do not tile the outline`);
    features[r.layer] = features[r.layer].filter((f) => f.props["STATEFP"] !== r.fips);
    const edge = polygonParts(outline.geometry).map((p) => p.coordinates as Ring[]);
    const shapes = dropCutPoints(cut.map((x) => (JSON.parse(x.geojson) as MultiPolygon).coordinates as Ring[][]), edge);
    cut.forEach((x, i) => {
      features[r.layer].push({
        props: { STATEFP: r.fips, GEOID: x.geoid, NAMELSAD: x.name, NAME: x.geoid.slice(2) },
        geometry: { type: "MultiPolygon", coordinates: shapes[i]! },
      });
    });
  }
  return on;
}

// ── projection: a planar MultiPolygon in screen units ────────────────────────

function r6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

/** Parts each projected geometry lost to MIN_PART_AREA, for the manifest. */
const partsDropped = new WeakMap<MultiPolygon, number>();

function projectGeometry(geom: Polygon | MultiPolygon, proj: GeoProjection): MultiPolygon | null {
  const polys: Ring[][] = [];
  let rings: Ring[] = [];
  let ring: Ring | null = null;
  let inPolygon = false;
  const sink = {
    point(x: number, y: number): void {
      if (ring) ring.push([r6(x), r6(y)]);
    },
    lineStart(): void {
      ring = [];
    },
    lineEnd(): void {
      if (ring && inPolygon) rings.push(ring);
      ring = null;
    },
    polygonStart(): void {
      inPolygon = true;
      rings = [];
    },
    polygonEnd(): void {
      inPolygon = false;
      for (const p of ringsToPolygons(rings)) polys.push(p);
      rings = [];
    },
    sphere(): void {},
  };
  geoStream(geom, proj.stream(sink));
  const kept = dropSmallParts(polys, MIN_PART_AREA);
  if (kept.polys.length === 0) return null;
  const out: MultiPolygon = { type: "MultiPolygon", coordinates: kept.polys };
  partsDropped.set(out, kept.dropped);
  return out;
}

function nationProjection(states: Array<Polygon | MultiPolygon>): GeoProjection {
  const fc: FeatureCollection = {
    type: "FeatureCollection",
    features: states.map((g) => ({ type: "Feature", properties: {}, geometry: g })),
  };
  return geoAlbersUsa().precision(0).fitSize(NATION_SIZE, fc);
}

interface StateFrame {
  proj: GeoProjection;
  params: ReturnType<typeof conicParams>;
  /**
   * `mode` is "outline" (fitted on the whole outline) or "main parts" (on the
   * parts holding 99.9 % of its area, `parts` of `of`, `area_share`, plus
   * `shapes_added` counties or districts whose largest part lay outside them).
   * `scale_ratio` is the whole outline's fitted scale over the main parts';
   * `parts_clipped` counts outline parts that reach past the canvas.
   */
  frame: {
    mode: "outline" | "main parts";
    scale_ratio: number;
    parts: number;
    of: number;
    area_share: number;
    shapes_added: number;
    parts_clipped: number;
  };
}

function polygonParts(g: Polygon | MultiPolygon): Polygon[] {
  return g.type === "Polygon" ? [g] : g.coordinates.map((c) => ({ type: "Polygon", coordinates: c }));
}

function partArea(p: Polygon): number {
  return geoArea({ type: "Feature", properties: {}, geometry: p });
}

/** A shape's largest part: the piece of it every frame must hold. */
function largestPart(g: Polygon | MultiPolygon): Polygon {
  const parts = polygonParts(g);
  let best = parts[0]!;
  let bestA = partArea(best);
  for (const p of parts.slice(1)) {
    const a = partArea(p);
    if (a > bestA) {
      best = p;
      bestA = a;
    }
  }
  return best;
}

function fitConic(frame: Feature): { proj: GeoProjection; params: ReturnType<typeof conicParams> } {
  const params = conicParams(geoBounds(frame) as [[number, number], [number, number]]);
  const proj = geoConicEqualArea()
    .parallels(params.parallels)
    .rotate(params.rotate)
    .precision(0)
    .fitExtent(
      [
        [STATE_MARGIN, STATE_MARGIN],
        [STATE_SIZE[0] - STATE_MARGIN, STATE_SIZE[1] - STATE_MARGIN],
      ],
      frame,
    );
  return { proj, params };
}

/**
 * One conic equal-area per state (B4): rotation and parallels from the
 * frame's bounds, fitted to the frame inside 960 × 600 with a 10-unit margin,
 * and clipped to 960 × 600. The frame is the whole outline, unless that would
 * draw the state at under FRAME_MIN_SCALE_RATIO of the scale its main parts
 * get (Hawaii: its Northwestern islands run out to Kure Atoll). Then the
 * frame is the outline's largest parts holding FRAME_AREA_SHARE of its area,
 * plus the largest part of every county and district drawn for the state
 * (`members`), so no shape of ours falls wholly outside it; a speck the frame
 * leaves out is cut at the canvas edge rather than drawn off it.
 */
function stateProjection(outline: Polygon | MultiPolygon, members: Array<Polygon | MultiPolygon>): StateFrame {
  const parts = polygonParts(outline);
  const areas = parts.map(partArea);
  const keep = fitFrameParts(areas);
  const total = areas.reduce((a, b) => a + b, 0);
  const keptArea = keep.reduce((a, i) => a + areas[i]!, 0);
  const frameParts: Polygon[] = keep.map((i) => parts[i]!);
  const mainOnly: Feature = { type: "Feature", properties: {}, geometry: { type: "MultiPolygon", coordinates: frameParts.map((p) => p.coordinates) } };
  // A member whose largest part has no point in the main parts' bounds joins the frame.
  const [[bw, bs], [be, bn]] = geoBounds(mainOnly);
  const inBounds = ([x, y]: number[]): boolean => y! >= bs && y! <= bn && (bw <= be ? x! >= bw && x! <= be : x! >= bw || x! <= be);
  let added = 0;
  for (const m of members) {
    const lp = largestPart(m);
    if (!lp.coordinates[0]!.some((pt) => inBounds(pt))) {
      frameParts.push(lp);
      added++;
    }
  }
  const main = fitConic({ type: "Feature", properties: {}, geometry: { type: "MultiPolygon", coordinates: frameParts.map((p) => p.coordinates) } });
  const whole = fitConic({ type: "Feature", properties: {}, geometry: outline });
  const ratio = whole.proj.scale() / main.proj.scale();
  const useMain = keep.length < parts.length && frameOnMainParts(whole.proj.scale(), main.proj.scale());
  const chosen = useMain ? main : whole;
  let clipped = 0;
  const path = geoPath(chosen.proj);
  for (const p of parts) {
    const [[x0, y0], [x1, y1]] = path.bounds(p);
    if (x0 < 0 || y0 < 0 || x1 > STATE_SIZE[0] || y1 > STATE_SIZE[1]) clipped++;
  }
  chosen.proj.clipExtent([
    [0, 0],
    [STATE_SIZE[0], STATE_SIZE[1]],
  ]);
  return {
    proj: chosen.proj,
    params: chosen.params,
    frame: {
      mode: useMain ? "main parts" : "outline",
      scale_ratio: Math.round(ratio * 1e4) / 1e4,
      parts: useMain ? keep.length : parts.length,
      of: parts.length,
      area_share: useMain ? Math.round((keptArea / (total || 1)) * 1e6) / 1e6 : 1,
      shapes_added: useMain ? added : 0,
      parts_clipped: clipped,
    },
  };
}

// ── topology: one per output file (B3) ───────────────────────────────────────

interface Props {
  id: string;
  g: string;
  n: string;
  l: string;
  d?: { cd: string[]; sldu: string[]; sldl: string[] };
}

interface Drawn {
  props: Props;
  geometry: MultiPolygon;
}

interface SimplifyStats {
  min_weight: number;
  quantization: number;
  points_in: number;
  points_kept: number;
  stray_p99: number;
  stray_max: number;
  dropped_point_shift_p99: number;
  dropped_point_shift_max: number;
  /** Rings that collapsed under simplification + quantization, taken out of their shapes. */
  rings_pruned: number;
  /** Weights a shape would have lost every ring at, with those shapes' GEOIDs. */
  stepped_down: string[];
}

type WeightedArc = Array<[number, number, number]>;

function protectClosedArcs(arcs: WeightedArc[]): void {
  // A ring that is one closed arc keeps its two heaviest interior points, so
  // no island collapses to a line and no shape loses its last ring.
  for (const arc of arcs) {
    const n = arc.length;
    if (n < 4) continue;
    const a = arc[0]!;
    const z = arc[n - 1]!;
    if (a[0] !== z[0] || a[1] !== z[1]) continue;
    let i1 = -1;
    let i2 = -1;
    for (let i = 1; i < n - 1; i++) {
      const w = arc[i]![2];
      if (i1 < 0 || w > arc[i1]![2]) {
        i2 = i1;
        i1 = i;
      } else if (i2 < 0 || w > arc[i2]![2]) i2 = i;
    }
    if (i1 > 0) arc[i1]![2] = Infinity;
    if (i2 > 0) arc[i2]![2] = Infinity;
  }
}

function shiftStats(arcs: WeightedArc[], w: number): { strayMax: number; strayP99: number; p99: number; max: number; kept: number } {
  const d: number[] = [];
  const stray: number[] = [];
  let kept = 0;
  for (const arc of arcs) {
    arcDisplacements(arc, w, d);
    arcStray(arc, w, stray);
    for (const p of arc) if (p[2] >= w) kept++;
  }
  d.sort((x, y) => x - y);
  stray.sort((x, y) => x - y);
  return {
    strayMax: stray.length ? stray[stray.length - 1]! : 0,
    strayP99: percentile(stray, 0.99),
    p99: percentile(d, 0.99),
    max: d.length ? d[d.length - 1]! : 0,
    kept,
  };
}

let LADDER_LOG: string | null = null;

/** Decode a quantized topology's arcs to absolute coordinates. */
function decodeArcs(t: Topology): Array<Array<[number, number]>> {
  const tr = t.transform;
  return (t.arcs as Array<Array<[number, number]>>).map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([dx, dy]) => {
      x += dx;
      y += dy;
      return tr ? [x * tr.scale[0] + tr.translate[0], y * tr.scale[1] + tr.translate[1]] : [dx, dy];
    });
  });
}

/**
 * Rings of every geometry with under three distinct points or no area after
 * simplification and quantization; and the shapes that lost all of theirs.
 * With `prune`, such a ring is taken out of its geometry (a polygon whose
 * exterior collapsed goes with its holes), so no file ships a ring a renderer
 * could choke on. A shape left with nothing is never pruned: the caller steps
 * down the ladder instead.
 */
function degenerateRings(t: Topology, prune = false): { rings: number; emptyShapes: string[] } {
  const arcs = decodeArcs(t);
  const ringPts = (ring: number[]): Array<[number, number]> => {
    const pts: Array<[number, number]> = [];
    for (const i of ring) {
      const a = i < 0 ? [...arcs[~i]!].reverse() : arcs[i]!;
      for (let k = pts.length ? 1 : 0; k < a.length; k++) pts.push(a[k]!);
    }
    return pts;
  };
  const ok = (ring: number[]): boolean => {
    const pts = ringPts(ring);
    return pts.length >= 4 && Math.abs(ringArea(pts)) > 0;
  };
  let bad = 0;
  const emptyShapes: string[] = [];
  for (const obj of Object.values(t.objects)) {
    const geoms = (obj as unknown as { geometries: Array<{ type: string; arcs?: number[][][]; properties?: Props }> }).geometries;
    for (const g of geoms) {
      if (g.type !== "MultiPolygon" || !g.arcs) continue;
      const kept: number[][][] = [];
      for (const poly of g.arcs) {
        if (!ok(poly[0]!)) {
          bad += poly.length;
          continue;
        }
        const holes = poly.slice(1).filter((h) => {
          if (ok(h)) return true;
          bad++;
          return false;
        });
        kept.push([poly[0]!, ...holes]);
      }
      if (kept.length === 0) emptyShapes.push(g.properties?.g ?? "?");
      else if (prune) g.arcs = kept;
    }
  }
  return { rings: bad, emptyShapes };
}

function bakeTopology(objects: Record<string, Drawn[]>): { topo: Topology; stats: SimplifyStats; json: string } {
  const fcs: Record<string, FeatureCollection> = {};
  for (const [name, drawn] of Object.entries(objects)) {
    fcs[name] = {
      type: "FeatureCollection",
      features: drawn.map((d) => ({ type: "Feature", properties: d.props as unknown as Record<string, unknown>, geometry: d.geometry })),
    };
  }
  const raw = topology(fcs as unknown as Parameters<typeof topology>[0]);
  const pre = presimplify(raw as unknown as Parameters<typeof presimplify>[0]);
  const arcs = pre.arcs as unknown as WeightedArc[];
  protectClosedArcs(arcs);
  const pointsIn = arcs.reduce((s, a) => s + a.length, 0);
  if (LADDER_LOG !== null) {
    for (const w of WEIGHT_LADDER) {
      const s = shiftStats(arcs, w);
      const bytes = JSON.stringify(quantize(simplify(pre, w), QUANTIZATION)).length;
      console.info(
        `    ladder ${LADDER_LOG.padEnd(18)} w ${String(w).padEnd(8)} kept ${String(s.kept).padStart(7)}  ${String(bytes).padStart(8)} B` +
          `  stray p99 ${s.strayP99.toFixed(3)}  max ${s.strayMax.toFixed(3)}   dropped-point shift p99 ${s.p99.toFixed(3)}  max ${s.max.toFixed(3)}`,
      );
    }
  }

  // The largest weight that passes both shift gates and loses no shape: a
  // small district whose every arc runs between junctions can collapse to a
  // line at a weight its neighbours take easily (Hawaii's HD 36, 4.9 km²);
  // then the file steps down the ladder.
  let chosen = 0;
  let st: ReturnType<typeof shiftStats> = shiftStats(arcs, 0);
  let topo: Topology | null = null;
  let q = QUANTIZATION;
  let deg = { rings: 0, emptyShapes: [] as string[] };
  const steppedDown: string[] = [];
  for (const w of WEIGHT_LADDER) {
    const s = shiftStats(arcs, w);
    if (w > 0 && !(s.strayMax <= STRAY_MAX && s.p99 <= DROPPED_P99)) continue;
    const simp = simplify(pre, w);
    let tq = QUANTIZATION;
    let t = quantize(simp, tq);
    let dg = degenerateRings(t);
    if (dg.emptyShapes.length > 0) {
      tq = QUANTIZATION_FINE;
      t = quantize(simp, tq);
      dg = degenerateRings(t);
    }
    if (dg.emptyShapes.length > 0) {
      steppedDown.push(`${w}: ${dg.emptyShapes.join(", ")}`);
      if (w === 0) throw new Error(`shapes lost every ring even unsimplified: ${dg.emptyShapes.join(", ")}`);
      continue;
    }
    dg = degenerateRings(t, true);
    chosen = w;
    st = s;
    topo = t;
    q = tq;
    deg = dg;
    break;
  }
  if (!topo) throw new Error("no weight on the ladder baked this file");
  return {
    topo,
    json: JSON.stringify(topo),
    stats: {
      min_weight: chosen,
      quantization: q,
      points_in: pointsIn,
      points_kept: st.kept,
      stray_p99: Math.round(st.strayP99 * 1000) / 1000,
      stray_max: Math.round(st.strayMax * 1000) / 1000,
      dropped_point_shift_p99: Math.round(st.p99 * 1000) / 1000,
      dropped_point_shift_max: Math.round(st.max * 1000) / 1000,
      rings_pruned: deg.rings,
      stepped_down: steppedDown,
    },
  };
}

// ── the county's districts (B10) ─────────────────────────────────────────────

interface PairRow {
  county: string;
  chamber: "congressional" | "upper" | "lower";
  district: string;
  inter: number;
  county_area: number;
  district_area: number;
  share_of_smaller: number | null;
  share_of_county: number | null;
  kept: boolean;
}

const CHAMBER_KEY: Record<PairRow["chamber"], "cd" | "sldu" | "sldl"> = { congressional: "cd", upper: "sldu", lower: "sldl" };

async function readCountyDistricts(c: Client, fips: string): Promise<{ rows: PairRow[]; ms: number }> {
  const sql = fs.readFileSync(COUNTY_DISTRICTS_SQL, "utf8");
  const t0 = Date.now();
  const res = await c.query<PairRow>(sql, [fips]);
  const rows = res.rows.map((r) => ({
    ...r,
    inter: Number(r.inter),
    county_area: Number(r.county_area),
    district_area: Number(r.district_area),
    share_of_smaller: r.share_of_smaller == null ? null : Number(r.share_of_smaller),
    share_of_county: r.share_of_county == null ? null : Number(r.share_of_county),
  }));
  for (const r of rows) {
    if (keptPair(r.inter, r.county_area, r.district_area) !== r.kept) {
      throw new Error(`B10: the SQL's floor and keptPair disagree on ${r.county} × ${r.district}`);
    }
  }
  return { rows, ms: Date.now() - t0 };
}

// ── report helpers ───────────────────────────────────────────────────────────

function kb(n: number): string {
  return `${(n / 1024).toFixed(1)} KB`;
}

function printList(label: string, items: string[], max = 60): void {
  if (items.length === 0) {
    console.info(`    ${label}: none`);
    return;
  }
  console.info(`    ${label} (${items.length}):`);
  for (const s of items.slice(0, max)) console.info(`      ${s}`);
  if (items.length > max) console.info(`      … and ${items.length - max} more`);
}

// ── main ─────────────────────────────────────────────────────────────────────

interface LayerReport {
  shapes: number;
  joined: number;
  shapes_with_no_row: Array<{ g: string; name: string }>;
  rows_with_no_shape: Array<{ id: string; name: string; why: string }>;
  stopped: string | null;
  digest: { count: number; md5: string };
}

async function main(): Promise<void> {
  const args = parseBakeArgs(process.argv.slice(2));
  const year = args.year;
  const lines = args.lines === null ? null : linesOf(args.lines);
  const outDir = path.resolve(args.out ?? path.join(REPO_ROOT, "apps", "civitics", "public", "maps", lines?.year ?? String(year)));
  const url = dbUrl(args);
  const writes = (layer: Layer | "places"): boolean =>
    !args.dryRun && (lines ? layer === "cd" || layer === "counties" : args.only === null || args.only === layer);

  console.info(`bake-district-maps — year ${year}, db ${new URL(url).host}, out ${path.relative(REPO_ROOT, outDir)}${args.dryRun ? " (dry run)" : ""}`);

  // 1. sources
  console.info(`\n── sources (${tmpDir(year)})`);
  const sources: Record<Layer, SourceMeta> = {} as Record<Layer, SourceMeta>;
  const features: Record<Layer, FileFeature[]> = {} as Record<Layer, FileFeature[]>;
  const fields: Record<Layer, string[]> = {} as Record<Layer, string[]>;
  for (const layer of LAYERS) {
    const { zip, meta } = await fetchSource(year, sourceZipName(year, layer), args.download);
    sources[layer] = meta;
    const read = await readShapes(zip);
    features[layer] = read.features;
    fields[layer] = read.fields;
    console.info(`  ${meta.file}: ${read.features.length} shapes; fields ${read.fields.join(", ")}`);
  }

  // 2. the clone
  const c = new Client({ connectionString: url, connectionTimeoutMillis: 5000 });
  await c.connect();
  // Before the read-only transaction: it makes temporary tables, and writes nothing else.
  const linesOn = lines ? await useLines(c, lines, features) : null;
  const linesStates = linesOn ? [...new Set(Object.values(linesOn).flat())].sort(cmp) : null;
  /** Whether a state's file of a layer is written: with --lines, only where its lines changed, and those states' counties. */
  const writesFor = (layer: "cd" | "sldu" | "sldl" | "counties", st: string): boolean =>
    linesOn ? !args.dryRun && (layer === "counties" || linesOn[layer].includes(st)) : writes(layer);
  await c.query("BEGIN READ ONLY");
  const allRows = await readRows(c);
  const stateRowByParent = new Map<string, JRow>();
  for (const r of allRows) if (STATE_LIKE.has(r.type)) stateRowByParent.set(r.id, r);

  // 3. the join (B7)
  const fipsToPostal = new Map<string, string>();
  for (const f of features.states) fipsToPostal.set(String(f.props["STATEFP"]), String(f.props["STUSPS"]));
  const postalToStateRow = new Map<string, JRow>();
  for (const r of allRows) if (STATE_LIKE.has(r.type) && r.short_name) postalToStateRow.set(r.short_name, r);

  const shapes: Record<Layer, LayerShape[]> = {} as Record<Layer, LayerShape[]>;
  const joins: Record<Layer, JoinResult<LayerShape, JRow>> = {} as Record<Layer, JoinResult<LayerShape, JRow>>;
  const reports: Record<Layer, LayerReport> = {} as Record<Layer, LayerReport>;
  console.info("\n── the join (B7)");
  for (const layer of LAYERS) {
    shapes[layer] = shapesOfLayer(layer, features[layer]);
    const rows = rowsOfLayer(allRows, layer);
    const j = joinLayer(shapes[layer], rows);
    joins[layer] = j;
    const considered = rows.filter((r) => r.key && !r.is_synthetic).length;
    const pct = considered ? (100 * j.joined.length) / considered : 100;
    let stopped: string | null = null;
    if (j.duplicateKeys.length > 0) stopped = `a key matches two rows: ${j.duplicateKeys.map((d) => d.key).join(", ")}`;
    else if (j.duplicateShapes.length > 0) stopped = `a key matches two shapes: ${j.duplicateShapes.join(", ")}`;
    else if (pct < 99) stopped = `${pct.toFixed(2)} % of our keyed rows found a shape (under 99 %)`;
    const why = (r: JRow): string =>
      r.source === "derived" ? "derived floterial (listed, not drawn)"
      : r.is_synthetic ? "synthetic, no boundary"
      : r.key ? "no shape with this key"
      : "no key";
    reports[layer] = {
      shapes: shapes[layer].length,
      joined: j.joined.length,
      shapes_with_no_row: j.shapesWithNoRow.map((s) => ({ g: s.key, name: s.fileName })),
      rows_with_no_shape: j.rowsWithNoShape.map((r) => ({ id: r.id, name: r.name, why: why(r) })),
      stopped,
      digest: idDigest(j.joined.map((x) => ({ id: x.row.id, key: x.row.key! }))),
    };
    const rep = reports[layer];
    console.info(
      `  ${layer.padEnd(8)} shapes ${String(rep.shapes).padStart(5)}  joined ${String(rep.joined).padStart(5)}  ` +
        `of our keyed rows ${j.joined.length}/${considered} (${pct.toFixed(2)} %)` +
        `  shapes-with-no-row ${rep.shapes_with_no_row.length}  rows-with-no-shape ${rep.rows_with_no_shape.length}` +
        (stopped ? `  ** STOPPED: ${stopped}` : ""),
    );
    printList("shapes with no row", rep.shapes_with_no_row.map((s) => `${s.g}  ${s.name}`));
    const rowsNoShape = rep.rows_with_no_shape;
    const derived = rowsNoShape.filter((r) => r.why.startsWith("derived"));
    const other = rowsNoShape.filter((r) => !r.why.startsWith("derived"));
    if (derived.length) console.info(`    rows with no shape — derived floterials (listed, not drawn): ${derived.length}`);
    printList("rows with no shape" + (derived.length ? " — other" : ""), other.map((r) => `${r.name}  (${r.why})  ${r.id}`));
  }

  // Names that differ from the Census file's (the row's name is what the files carry).
  const nameDiffs: Array<{ layer: Layer; g: string; ours: string; census: string }> = [];
  for (const { shape, row } of joins.counties.joined) {
    if (row.name !== shape.fileName) nameDiffs.push({ layer: "counties", g: shape.key, ours: row.name, census: shape.fileName });
  }
  for (const { shape, row } of joins.states.joined) {
    const censusName = String(features.states.find((f) => f.props["STUSPS"] === shape.key)?.props["NAME"] ?? "");
    if (row.name !== censusName) nameDiffs.push({ layer: "states", g: shape.key, ours: row.name, census: censusName });
  }
  console.info(`\n── names that differ from the Census file's (the files carry ours): ${nameDiffs.length}`);
  for (const d of nameDiffs) console.info(`    ${d.layer} ${d.g}: ours "${d.ours}"  census "${d.census}"`);

  // B8: the id digest, the SQL against the bake's own.
  const digestSql = fs.readFileSync(ID_DIGEST_SQL, "utf8");
  const digestRes = await c.query<{ layer: string; n: string; md5: string }>(digestSql);
  const sqlDigest: Record<string, { count: number; md5: string }> = {};
  for (const r of digestRes.rows) sqlDigest[r.layer] = { count: Number(r.n), md5: r.md5 };
  console.info("\n── id digests (B8): the bake's, over the rows it joined, and the SQL's");
  for (const layer of LAYERS) {
    const a = reports[layer].digest;
    const b = sqlDigest[layer];
    console.info(`  ${layer.padEnd(8)} ${a.count} ${a.md5}   sql ${b?.count} ${b?.md5}   ${b && a.md5 === b.md5 && a.count === b.count ? "equal" : "DIFFER"}`);
  }

  if (args.dryRun) {
    await c.query("ROLLBACK");
    await c.end();
    console.info("\n(dry run: no file written)");
    return;
  }

  // 4. projections
  const stateShapeByPostal = new Map<string, LayerShape>();
  for (const s of shapes.states) stateShapeByPostal.set(s.key, s);
  const nationalStates = joins.states.joined.filter((x) => !TERRITORIES.has(x.shape.key));
  const nation = nationProjection(nationalStates.map((x) => x.shape.geometry));

  // The state-likes we draw: every joined state-like shape (50 + DC + 5).
  const statesDrawn = joins.states.joined
    .map((x) => x.shape.key)
    .filter((st) => (args.states === null || args.states.includes(st.toLowerCase())) && (linesStates === null || linesStates.includes(st)))
    .sort(cmp);
  const stateProj = new Map<string, StateFrame>();
  for (const st of statesDrawn) {
    const fp = stateShapeByPostal.get(st)!.stateFp;
    const members = (["cd", "sldu", "sldl", "counties"] as const).flatMap((l) =>
      joins[l].joined.filter((x) => x.shape.stateFp === fp).map((x) => x.shape.geometry),
    );
    stateProj.set(st, stateProjection(stateShapeByPostal.get(st)!.geometry, members));
  }
  const framed = statesDrawn.filter((st) => stateProj.get(st)!.frame.mode === "main parts" || stateProj.get(st)!.frame.parts_clipped > 0);
  console.info(`\n── state frames: ${framed.length} of ${statesDrawn.length} framed on main parts or clipping a part (the rest: the whole outline, nothing clipped)`);
  for (const st of framed) {
    const f = stateProj.get(st)!.frame;
    console.info(
      `  ${st}: ${f.mode}, whole-outline scale ${(100 * f.scale_ratio).toFixed(1)} % of the main parts'; fitted on ${f.parts} of ${f.of} parts ` +
        `(${(100 * f.area_share).toFixed(3)} % of the area), ${f.shapes_added} shape(s) added, ${f.parts_clipped} part(s) clipped at the edge`,
    );
  }
  const stateNameOf = (fp: string): string | null => {
    const postal = fipsToPostal.get(fp);
    return postal ? postalToStateRow.get(postal)?.name ?? null : null;
  };
  const labelOf = (layer: Layer, shape: LayerShape, row: JRow): string => {
    if (layer === "states") return shape.key;
    if (layer === "counties") return countyLabel(row.name);
    if (layer === "cd" && isAtLargeCd(shape.key)) return "At-large";
    return districtLabel({ name: row.name, stateName: stateNameOf(shape.stateFp), code: shape.code });
  };
  const propsOf = (layer: Layer, shape: LayerShape, row: JRow): Props => ({
    id: row.id,
    g: shape.key,
    n: row.name,
    l: labelOf(layer, shape, row),
  });

  // The label against the Census file's own short NAME (sldu / sldl carry one).
  for (const layer of ["sldu", "sldl"] as const) {
    const diffs: string[] = [];
    for (const { shape, row } of joins[layer].joined) {
      const f = features[layer].find((x) => x.props["GEOID"] === shape.key);
      const fileName = stripLeadingZeros(String(f?.props["NAME"] ?? ""));
      const l = labelOf(layer, shape, row);
      if (fileName !== l) diffs.push(`${shape.key}: label "${l}"  file NAME "${fileName}"  (${row.name})`);
    }
    printList(`labels that differ from the file's NAME (${layer})`, diffs, 40);
  }

  // Labels unique within a state and chamber?
  for (const layer of ["cd", "sldu", "sldl", "counties"] as const) {
    const seen = new Map<string, string>();
    const dups: string[] = [];
    for (const { shape, row } of joins[layer].joined) {
      const k = `${shape.stateFp}|${labelOf(layer, shape, row)}`;
      if (seen.has(k)) dups.push(`${shape.key} and ${seen.get(k)} → "${labelOf(layer, shape, row)}"`);
      else seen.set(k, shape.key);
    }
    if (dups.length) printList(`labels repeated within a state (${layer})`, dups, 20);
  }

  // 5. B10: each county's districts
  let countyD: Map<string, { cd: string[]; sldu: string[]; sldl: string[] }> | null = null;
  const b10: Record<string, unknown> = {};
  if (writes("counties")) {
    console.info("\n── each county's districts (B10)");
    countyD = new Map();
    let kept = 0;
    let dropped = 0;
    let nearFloor = 0;
    let slowest = { st: "", ms: 0 };
    const allPairs: PairRow[] = [];
    const drawnFips = new Set(statesDrawn.map((st) => stateShapeByPostal.get(st)!.stateFp));
    const countyFips = [...new Set(joins.counties.joined.map((x) => x.shape.stateFp))].filter((fp) => drawnFips.has(fp)).sort(cmp);
    for (const fp of countyFips) {
      const { rows, ms } = await readCountyDistricts(c, fp);
      if (ms > slowest.ms) slowest = { st: fipsToPostal.get(fp) ?? fp, ms };
      if (ms > 120_000) console.info(`  ** ${fipsToPostal.get(fp)}: ${(ms / 1000).toFixed(1)} s (over 120 s)`);
      for (const r of rows) {
        allPairs.push(r);
        const s = r.share_of_smaller ?? 0;
        if (s >= 0.001 && s < 0.05) nearFloor++;
        if (!r.kept) {
          dropped++;
          continue;
        }
        kept++;
        const d = countyD.get(r.county) ?? { cd: [], sldu: [], sldl: [] };
        d[CHAMBER_KEY[r.chamber]].push(r.district);
        countyD.set(r.county, d);
      }
    }
    for (const d of countyD.values()) {
      d.cd.sort(cmp);
      d.sldu.sort(cmp);
      d.sldl.sort(cmp);
    }
    console.info(`  pairs kept ${kept}, dropped ${dropped}, between 0.1 % and 5 % of the smaller shape ${nearFloor}; slowest state ${slowest.st} ${(slowest.ms / 1000).toFixed(1)} s`);
    const kitsap = allPairs.filter((r) => r.county === "53035");
    console.info("  Kitsap County (53035), kept pairs, share of the county:");
    for (const r of kitsap.filter((x) => x.kept)) {
      console.info(`    ${r.chamber.padEnd(13)} ${r.district}  ${(100 * (r.share_of_county ?? 0)).toFixed(1)} % of the county, ${(100 * (r.share_of_smaller ?? 0)).toFixed(1)} % of the smaller`);
    }
    console.info(`    dropped: ${kitsap.filter((x) => !x.kept).length} (edge-touchers)`);
    const kd = countyD.get("53035");
    const kitsapOk =
      !drawnFips.has("53") ||
      JSON.stringify(kd) === JSON.stringify({ cd: ["5306"], sldu: ["53023", "53026", "53035"], sldl: ["53023", "53026", "53035"] });
    const la = countyD.get("06037");
    console.info(`  Los Angeles County (06037): cd ${la?.cd.length ?? 0}, sldu ${la?.sldu.length ?? 0}, sldl ${la?.sldl.length ?? 0} kept`);
    if (!kitsapOk) {
      console.info("  ** B10 STOPPED: Kitsap's kept rows are not WA-6 and LD 23 / 26 / 35 in each chamber — no county gets `d`.");
      countyD = null;
    }
    b10["pairs_kept"] = kept;
    b10["pairs_dropped"] = dropped;
    b10["pairs_between_0_1_and_5_pct"] = nearFloor;
    b10["floor"] = "intersection >= 1 % of the smaller of the county and the district";
    b10["kitsap_53035"] = kd ?? null;
    b10["los_angeles_06037"] = la ? { cd: la.cd.length, sldu: la.sldu.length, sldl: la.sldl.length } : null;
    b10["stopped"] = kitsapOk ? null : "Kitsap check failed";
  }
  await c.query("ROLLBACK");
  await c.end();

  // 6. files
  fs.mkdirSync(outDir, { recursive: true });
  const manifestPath = path.join(outDir, "manifest.json");
  const prior = fs.existsSync(manifestPath) && (args.only || args.states) ? (JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Record<string, unknown>) : null;
  const filesOut: Record<string, unknown> = { ...((prior?.["files"] as Record<string, unknown>) ?? {}) };
  const notWritten: Record<string, string> = { ...((prior?.["not_written"] as Record<string, string>) ?? {}) };
  const written: Array<{ file: string; bytes: number; gz: number }> = [];
  const nationalDropped: Record<string, string[]> = {};

  const writeFile = (
    file: string,
    objects: Record<string, Drawn[]>,
    viewBox: string,
    join: Record<string, unknown>,
    extra?: Record<string, unknown>,
  ): void => {
    if (args.ladder) LADDER_LOG = file;
    const { topo, stats } = bakeTopology(objects);
    const body = extra ? { ...topo, ...extra } : topo;
    const json = JSON.stringify(body);
    fs.writeFileSync(path.join(outDir, file), json);
    const bytes = Buffer.byteLength(json);
    const gz = zlib.gzipSync(json, { level: 9 }).length;
    written.push({ file, bytes, gz });
    const shapesN = Object.values(objects).reduce((s, o) => s + o.length, 0);
    filesOut[file] = {
      bytes,
      shapes: shapesN,
      objects: Object.fromEntries(Object.entries(objects).map(([k, v]) => [k, v.length])),
      viewBox,
      join,
      simplify: {
        ...stats,
        parts_dropped: [...new Set(Object.values(objects).flat().map((d) => d.geometry))].reduce((s, g) => s + (partsDropped.get(g) ?? 0), 0),
      },
    };
    delete notWritten[file];
    if (bytes > MAX_BYTES) console.info(`  ** ${file}: ${bytes} bytes — over ${MAX_BYTES}`);
  };

  const project = (geom: Polygon | MultiPolygon, proj: GeoProjection): MultiPolygon | null => projectGeometry(geom, proj);
  const nationVB = `0 0 ${NATION_SIZE[0]} ${NATION_SIZE[1]}`;
  const stateVB = `0 0 ${STATE_SIZE[0]} ${STATE_SIZE[1]}`;

  const stateJoinSlice = (layer: Layer, fp: string) => {
    const j = joins[layer];
    const postal = fipsToPostal.get(fp);
    const inState = (r: JRow): boolean =>
      r.key ? r.key.slice(0, 2) === fp : stateRowByParent.get(r.parent_id ?? "")?.short_name === postal;
    return {
      shapes_in_file: shapes[layer].filter((s) => s.stateFp === fp).length,
      joined: j.joined.filter((x) => x.shape.stateFp === fp).length,
      shapes_with_no_row: j.shapesWithNoRow.filter((s) => s.stateFp === fp).map((s) => s.key),
      rows_with_no_shape: j.rowsWithNoShape.filter(inState).map((r) => r.name),
    };
  };

  console.info("\n── files");
  // National files.
  if (writes("states") && !reports.states.stopped) {
    const drawn: Drawn[] = [];
    nationalDropped["us-states.json"] = [];
    for (const { shape, row } of joins.states.joined) {
      const g = TERRITORIES.has(shape.key) ? null : project(shape.geometry, nation);
      if (!g) {
        nationalDropped["us-states.json"].push(shape.key);
        continue;
      }
      drawn.push({ props: propsOf("states", shape, row), geometry: g });
    }
    writeFile("us-states.json", { states: drawn }, nationVB, {
      shapes_in_file: shapes.states.length,
      joined: joins.states.joined.length,
      not_on_the_national_map: nationalDropped["us-states.json"],
    });
  }
  if (writes("cd") && !reports.cd.stopped) {
    const drawn: Drawn[] = [];
    nationalDropped["us-cd.json"] = [];
    for (const { shape, row } of joins.cd.joined) {
      const postal = fipsToPostal.get(shape.stateFp) ?? "";
      const g = TERRITORIES.has(postal) ? null : project(shape.geometry, nation);
      if (!g) {
        nationalDropped["us-cd.json"].push(shape.key);
        continue;
      }
      drawn.push({ props: propsOf("cd", shape, row), geometry: g });
    }
    writeFile("us-cd.json", { cd: drawn }, nationVB, {
      shapes_in_file: shapes.cd.length,
      joined: joins.cd.joined.length,
      shapes_with_no_row: joins.cd.shapesWithNoRow.map((s) => s.key),
      not_on_the_national_map: nationalDropped["us-cd.json"],
    });
  }

  // Per-state files.
  for (const st of statesDrawn) {
    const stShape = stateShapeByPostal.get(st)!;
    const fp = stShape.stateFp;
    const { proj } = stateProj.get(st)!;
    const lower = st.toLowerCase();
    const stJoin = joins.states.joined.find((x) => x.shape.key === st)!;
    const outline = project(stShape.geometry, proj);
    if (!outline) throw new Error(`${st}: the outline did not project`);

    if (((!lines && writes("states")) || writesFor("cd", st)) && !reports.states.stopped && !reports.cd.stopped) {
      const cdJoined = joins.cd.joined.filter((x) => x.shape.stateFp === fp);
      let cdDrawn: Drawn[];
      if (cdJoined.length === 1 && isAtLargeCd(cdJoined[0]!.shape.key)) {
        cdDrawn = [{ props: propsOf("cd", cdJoined[0]!.shape, cdJoined[0]!.row), geometry: outline }];
      } else {
        cdDrawn = cdJoined.map(({ shape, row }) => {
          const g = project(shape.geometry, proj);
          if (!g) throw new Error(`${shape.key}: did not project`);
          return { props: propsOf("cd", shape, row), geometry: g };
        });
      }
      writeFile(
        `${lower}.json`,
        { state: [{ props: propsOf("states", stShape, stJoin.row), geometry: outline }], cd: cdDrawn },
        stateVB,
        { cd: { ...stateJoinSlice("cd", fp), at_large_drawn_as_outline: cdDrawn.length === 1 && isAtLargeCd(cdDrawn[0]!.props.g) } },
        undefined,
      );
    }

    for (const layer of ["sldu", "sldl", "counties"] as const) {
      if (!writesFor(layer, st)) continue;
      const file = `${lower}-${layer}.json`;
      if (reports[layer].stopped) {
        notWritten[file] = `layer stopped: ${reports[layer].stopped}`;
        continue;
      }
      const joined = joins[layer].joined.filter((x) => x.shape.stateFp === fp);
      const slice = stateJoinSlice(layer, fp);
      if (joined.length === 0) {
        notWritten[file] =
          slice.shapes_in_file === 0 ? "no shape in the Census file" : `no shape with a row (${slice.shapes_in_file} shapes, none joined)`;
        delete filesOut[file];
        continue;
      }
      const drawn: Drawn[] = joined.map(({ shape, row }) => {
        const g = project(shape.geometry, proj);
        if (!g) throw new Error(`${shape.key}: did not project`);
        const props = propsOf(layer, shape, row);
        if (layer === "counties" && countyD) props.d = countyD.get(shape.key) ?? { cd: [], sldu: [], sldl: [] };
        return { props, geometry: g };
      });
      let extra: Record<string, unknown> | undefined;
      if (layer === "sldl") {
        const listed = joins.sldl.rowsWithNoShape
          .filter((r) => r.source === "derived" && stateRowByParent.get(r.parent_id ?? "")?.short_name === st)
          .sort((a, b) => cmp(a.id, b.id))
          .map((r) => ({ id: r.id, n: r.name }));
        if (listed.length) extra = { listed };
      }
      writeFile(file, { [layer]: drawn }, stateVB, { [layer]: slice }, extra);
    }
  }

  // 7. places (B9)
  let placesInfo: Record<string, unknown> | null = (prior?.["places"] as Record<string, unknown>) ?? null;
  if (writes("places") || (args.only === null && !lines)) {
    const kindOf: Record<string, Place[0]> = { state: "state", federal_district: "federal_district", unincorporated_territory: "territory" };
    const places: Place[] = [];
    const excluded: string[] = [];
    for (const r of allRows) {
      if (r.is_synthetic) {
        if (STATE_LIKE.has(r.type) || r.type === "county") excluded.push(`${r.name} (synthetic)`);
        continue;
      }
      if (STATE_LIKE.has(r.type) && r.short_name) places.push([kindOf[r.type]!, r.short_name, r.short_name, r.name]);
      else if (r.type === "county" && r.census_geoid) {
        places.push(["county", fipsToPostal.get(r.census_geoid.slice(0, 2)) ?? "", r.census_geoid, r.name]);
      }
    }
    const sorted = sortPlaces(places);
    const json = JSON.stringify(sorted);
    fs.writeFileSync(path.join(outDir, "us-places.json"), json);
    const bytes = Buffer.byteLength(json);
    const gz = zlib.gzipSync(json, { level: 9 }).length;
    written.push({ file: "us-places.json", bytes, gz });
    // What districts would add (they stay out: their names are in their state's files).
    const withDistricts = [...sorted];
    for (const r of allRows) {
      if (r.type === "district" && r.census_geoid) {
        withDistricts.push([r.chamber as Place[0], fipsToPostal.get(r.census_geoid.slice(0, 2)) ?? "", r.census_geoid, r.name]);
      }
    }
    const withBytes = Buffer.byteLength(JSON.stringify(sortPlaces(withDistricts)));
    placesInfo = { entries: sorted.length, bytes, excluded, with_districts_bytes: withBytes };
    filesOut["us-places.json"] = { bytes, entries: sorted.length };
    console.info(`  us-places.json: ${sorted.length} entries, ${kb(bytes)} (gzip ${kb(gz)}); with districts it would be ${kb(withBytes)}; excluded: ${excluded.join(", ") || "none"}`);
  }

  // 8. manifest
  const layersOut: Record<string, unknown> = {};
  for (const layer of LAYERS) {
    const r = reports[layer];
    layersOut[layer] = {
      source: sources[layer].file,
      shapes: r.shapes,
      joined: r.joined,
      shapes_with_no_row: r.shapes_with_no_row,
      rows_with_no_shape: r.rows_with_no_shape,
      stopped: r.stopped,
    };
  }
  const sortedFiles = Object.fromEntries(Object.keys(filesOut).sort(cmp).map((k) => [k, filesOut[k]]));
  const sortedNotWritten = Object.fromEntries(Object.keys(notWritten).sort(cmp).map((k) => [k, notWritten[k]]));
  const manifest = {
    year,
    sources: Object.fromEntries(LAYERS.map((l) => [l, { file: sources[l].file, last_modified: sources[l].last_modified, bytes: sources[l].bytes }])),
    projection: {
      nation: { name: "geoAlbersUsa", fit: NATION_SIZE, files: ["us-states.json", "us-cd.json"] },
      state: {
        name: "geoConicEqualArea",
        fit: STATE_SIZE,
        margin: STATE_MARGIN,
        rule: "rotate [-mid longitude, 0]; parallels at 1/6 and 5/6 of the latitude span of the frame; fitted to the frame; clipped to the canvas. The frame is the whole outline unless that draws the state under 0.8 of the scale of its largest parts holding 99.9 % of its area (+ each county's and district's largest part); then those parts",
        params: Object.fromEntries(statesDrawn.map((st) => [st, { ...stateProj.get(st)!.params, frame: stateProj.get(st)!.frame }])),
      },
    },
    simplify: {
      ladder: WEIGHT_LADDER,
      rule: "the largest weight at which the drawn line strays at most stray_max units from the true border and 99 % of dropped points lie within dropped_p99 of the kept line",
      stray_max: STRAY_MAX,
      dropped_p99: DROPPED_P99,
      min_part_area: MIN_PART_AREA,
    },
    properties: { id: "jurisdictions.id", g: "census_geoid (state-like rows: short_name)", n: "jurisdictions.name", l: "short label", d: "counties only: {cd, sldu, sldl} GEOIDs" },
    layers: layersOut,
    names_differing_from_census: nameDiffs,
    digests: Object.fromEntries(LAYERS.map((l) => [l, reports[l].digest])),
    digest_sql: "scripts/district-maps-read-id-digest.sql",
    county_districts: Object.keys(b10).length ? b10 : ((prior?.["county_districts"] as unknown) ?? null),
    places: placesInfo,
    files: sortedFiles,
    not_written: sortedNotWritten,
  };
  // --lines: what differs from the yearly folder, and the join of the two layers it writes.
  const { cd, sldu, sldl, counties } = manifest.digests as Record<Layer, LayerReport["digest"]>;
  const linesManifest = lines && linesOn && {
    year: Number(lines.year),
    base_year: year,
    lines: {
      congress: lines.congress,
      states: linesOn.cd,
      source: linesOn.cd.map((st) => linesFileName(lines, stateShapeByPostal.get(st)!.stateFp)),
      chambers: (["upper", "lower"] as const).flatMap((chamber) => {
        const from = chamberLinesOf(chamber, lines.year);
        return linesOn[from.layer as "sldu" | "sldl"].map((st) => ({ state: st, layer: from.layer, source: linesFileName(from, stateShapeByPostal.get(st)!.stateFp) }));
      }),
      cut: `the Census had no cartographic file for the ${lines.congress}th Congress: these are its TIGER/Line shapes, read from the loaded rows and cut to each state's outline in ${sources.states.file}; every other state in us-cd.json is ${sources.cd.file}'s. The state chambers are cut the same way`,
    },
    sources: { states: manifest.sources["states"], cd: manifest.sources["cd"], counties: manifest.sources["counties"] },
    projection: manifest.projection,
    simplify: manifest.simplify,
    properties: manifest.properties,
    digests: { cd, sldu, sldl, counties },
    digest_sql: manifest.digest_sql,
    county_districts: manifest.county_districts,
    files: manifest.files,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(linesManifest ?? manifest, null, 1) + "\n");

  // 9. sizes (B6)
  written.sort((a, b) => cmp(a.file, b.file));
  const total = written.reduce((s, w) => s + w.bytes, 0);
  const totalGz = written.reduce((s, w) => s + w.gz, 0);
  console.info(`\n── sizes: ${written.length} files written, ${kb(total)} (gzip ${kb(totalGz)}); manifest ${kb(fs.statSync(manifestPath).size)}`);
  for (const w of written) console.info(`  ${w.file.padEnd(22)} ${String(w.bytes).padStart(8)}  gzip ${String(w.gz).padStart(7)}`);
  console.info("  five largest:");
  for (const w of [...written].sort((a, b) => b.bytes - a.bytes).slice(0, 5)) console.info(`    ${w.file} ${kb(w.bytes)} (gzip ${kb(w.gz)})`);
  const over = written.filter((w) => w.bytes > MAX_BYTES);
  if (over.length) console.info(`  ** over ${MAX_BYTES} bytes: ${over.map((w) => `${w.file} ${w.bytes}`).join(", ")}`);
  console.info(`  not written (${Object.keys(sortedNotWritten).length}):`);
  for (const [f, why] of Object.entries(sortedNotWritten)) console.info(`    ${f}: ${why}`);
  console.info(`  not on the national map: ${JSON.stringify(nationalDropped)}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
