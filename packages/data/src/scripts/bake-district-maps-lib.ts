/**
 * district maps, the bake (cc-410): the pure half of bake-district-maps.ts.
 *
 * Nothing here touches the network, the database, d3-geo or topojson — the
 * unit tests import this module alone, so they run on any Node CI uses
 * (d3-geo is ESM-only). The script owns the I/O and the projection.
 */

import { createHash } from "node:crypto";

// ── layers and sources ───────────────────────────────────────────────────────

export const LAYERS = ["states", "cd", "sldu", "sldl", "counties"] as const;
export type Layer = (typeof LAYERS)[number];

/** The Census cartographic boundary file each layer is cut from (B2). */
export const SOURCE_STEM: Record<Layer, string> = {
  states: "state",
  cd: "cd119",
  sldu: "sldu",
  sldl: "sldl",
  counties: "county",
};

/** `metadata->>'chamber'` of the district rows a district layer joins to. */
export const LAYER_CHAMBER: Partial<Record<Layer, "congressional" | "upper" | "lower">> = {
  cd: "congressional",
  sldu: "upper",
  sldl: "lower",
};

export function sourceZipName(year: number, layer: Layer, resolution: "500k" | "5m" = "500k"): string {
  return `cb_${year}_us_${SOURCE_STEM[layer]}_${resolution}.zip`;
}

export function sourceUrl(year: number, zipName: string): string {
  return `https://www2.census.gov/geo/tiger/GENZ${year}/shp/${zipName}`;
}

// ── arguments ────────────────────────────────────────────────────────────────

export interface BakeArgs {
  year: number;
  out: string | null;
  only: Layer | "places" | null;
  /** Per-state files for these postal codes only (lower case); null = all. */
  states: string[] | null;
  download: boolean;
  dryRun: boolean;
  allowRemote: boolean;
  /** Print, per file, every weight on the ladder: points kept, bytes, displacement. */
  ladder: boolean;
  /** Bake only what another Congress's lines change, from the clone's loaded rows (FIX-1568); null = the yearly bake. */
  lines: number | null;
}

export function parseBakeArgs(argv: string[]): BakeArgs {
  const args: BakeArgs = { year: 2024, out: null, only: null, states: null, download: true, dryRun: false, allowRemote: false, ladder: false, lines: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--year") {
      const y = Number(next());
      if (!Number.isInteger(y) || y < 2010 || y > 2100) throw new Error(`--year: not a year`);
      args.year = y;
    } else if (a === "--out") args.out = next();
    else if (a === "--only") {
      const v = next();
      if (v !== "places" && !(LAYERS as readonly string[]).includes(v)) {
        throw new Error(`--only: one of ${[...LAYERS, "places"].join(", ")}`);
      }
      args.only = v as Layer | "places";
    } else if (a === "--state") {
      const v = next().toLowerCase().split(",").map((x) => x.trim()).filter(Boolean);
      if (v.length === 0 || v.some((x) => !/^[a-z]{2}$/.test(x))) throw new Error("--state: postal codes, comma-separated");
      args.states = v;
    } else if (a === "--no-download") args.download = false;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--allow-remote") args.allowRemote = true;
    else if (a === "--ladder") args.ladder = true;
    else if (a === "--lines") {
      const n = Number(next());
      if (!Number.isInteger(n)) throw new Error("--lines: a Congress, such as 120");
      args.lines = n;
    }
    else if (a === "--") continue;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (args.lines !== null && (args.only !== null || args.states !== null)) {
    throw new Error("--lines bakes every state on that Congress's lines; it takes no --only and no --state");
  }
  return args;
}

/** B1: the bake reads the local clone; any other host needs --allow-remote. */
export function isLocalDbUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname;
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

// ── labels ───────────────────────────────────────────────────────────────────

/** "007" → "7", "07B" → "7B", "Hillsborough 01" → "Hillsborough 1"; "000" → "0". */
export function stripLeadingZeros(s: string): string {
  return s.replace(/(^|[^0-9])0+(?=[0-9])/g, "$1");
}

// Longest first: a shorter phrase must not eat part of a longer one.
const CHAMBER_PHRASES = [
  "Legislative (Senate) District",
  "Legislative (House) District",
  "State Legislative Subdistrict",
  "State Legislative District",
  "State Representative District",
  "House of Delegates District",
  "State Assembly District",
  "State Senate District",
  "State House District",
  "General Assembly District",
  "Congressional District",
  "Senatorial District",
  "Legislative District",
  "Delegate District",
  "Assembly District",
  "Senate District",
  "House District",
  "Subdistrict",
  "District",
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PHRASE_RES = CHAMBER_PHRASES.map((p) => new RegExp(`(^|\\s)${escapeRe(p)}(?=\\s|$)`, "gi"));

/**
 * A district's short label (B5 `l`): our `jurisdictions.name` with the state's
 * name and the chamber words taken off, numbers without leading zeros —
 * "Washington Congressional District 6" → "6", "Massachusetts 9th Suffolk
 * District" → "9th Suffolk", "New Hampshire State House District Merrimack 12"
 * → "Merrimack 12", "Vermont Windsor-5 State House District" → "Windsor-5".
 * An at-large seat is "At-large". When nothing is left, the file's district
 * code without leading zeros.
 *
 * (The prompt's rule was the district code alone; in MA, NH and VT the code is
 * a Census serial — MA "131" is the 9th Suffolk — so the name is the label.)
 */
export function districtLabel(input: { name: string; stateName: string | null; code: string }): string {
  const { name, stateName, code } = input;
  if (/\bat[- ]large\b/i.test(name)) return "At-large";
  let s = name.trim();
  if (stateName && s.toLowerCase().startsWith(stateName.toLowerCase() + " ")) {
    s = s.slice(stateName.length + 1);
  }
  for (const re of PHRASE_RES) s = s.replace(re, " ");
  s = s.replace(/\s+/g, " ").trim();
  s = stripLeadingZeros(s);
  if (s === "") s = stripLeadingZeros(code);
  return s;
}

/** A county's short label (B5 `l`): its name without a trailing "County". */
export function countyLabel(name: string): string {
  const s = name.replace(/\s+County$/i, "").trim();
  return s === "" ? name.trim() : s;
}

/** The congressional district code of an at-large seat: "00", or DC's delegate "98". */
export function isAtLargeCd(geoid: string): boolean {
  const fp = geoid.slice(2);
  return fp === "00" || fp === "98";
}

// ── the per-state projection's parameters (B4) ───────────────────────────────

export interface ConicParams {
  /** d3's rotate: [-λ0, 0] puts the state's middle longitude on the central meridian. */
  rotate: [number, number];
  /** Standard parallels by the one-sixth rule: φmin + Δφ/6 and φmax − Δφ/6. */
  parallels: [number, number];
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6;
}

/**
 * From d3.geoBounds' [[west, south], [east, north]] — west > east when the
 * shape crosses the 180th meridian (Alaska's Aleutians) — the conic equal-area
 * projection's rotation and parallels for one state.
 */
export function conicParams(bounds: [[number, number], [number, number]]): ConicParams {
  const [[w, s], [e, n]] = bounds;
  let mid = w <= e ? (w + e) / 2 : (w + e + 360) / 2;
  if (mid > 180) mid -= 360;
  const dphi = n - s;
  let p1 = s + dphi / 6;
  let p2 = n - dphi / 6;
  // A state on the equator would give n = (sin φ1 + sin φ2) / 2 = 0, where d3
  // falls back to the cylindrical form; nudge the pair off symmetry so the
  // conic stays a conic (no state or territory of ours sits there today).
  if (Math.abs(p1 + p2) < 1e-6) p2 += 1e-3;
  return { rotate: [round6(-mid), 0], parallels: [round6(p1), round6(p2)] };
}

/** The share of a state's area its frame must hold (fitFrameParts). */
export const FRAME_AREA_SHARE = 0.999;

/**
 * Which polygon parts of a state's outline its projection is framed on: the
 * largest parts, by area, until they hold `share` of the whole — so a speck
 * far from the rest (the Northwestern Hawaiian Islands, ~0.05 % of Hawaii out
 * to Kure Atoll) does not shrink the state into a corner. Returns the kept
 * parts' indices in their original order; the largest part is always kept.
 */
export function fitFrameParts(areas: number[], share = FRAME_AREA_SHARE): number[] {
  const total = areas.reduce((s, a) => s + a, 0);
  const order = areas.map((a, i) => ({ a, i })).sort((x, y) => y.a - x.a || x.i - y.i);
  const kept: number[] = [];
  let sum = 0;
  for (const { a, i } of order) {
    if (kept.length > 0 && sum >= share * total) break;
    kept.push(i);
    sum += a;
  }
  return kept.sort((x, y) => x - y);
}

/**
 * Frame a state on its main parts only when the whole outline would shrink it
 * by more than a fifth: `scaleWhole / scaleMain` under FRAME_MIN_SCALE_RATIO.
 * Hawaii's Northwestern islands do that; Kentucky Bend (a Fulton County
 * exclave just past the margin) does not, and is drawn, not clipped.
 */
export const FRAME_MIN_SCALE_RATIO = 0.8;

export function frameOnMainParts(scaleWhole: number, scaleMain: number): boolean {
  return scaleMain > 0 && scaleWhole / scaleMain < FRAME_MIN_SCALE_RATIO;
}

// ── the join (B7) ────────────────────────────────────────────────────────────

export interface ShapeRef {
  /** The file's key: GEOID for districts and counties, STUSPS for states. */
  key: string;
  /** The file's own name, for the report. */
  fileName: string;
}

export interface RowRef {
  id: string;
  key: string | null;
  name: string;
}

export interface JoinResult<S extends ShapeRef, R extends RowRef> {
  joined: Array<{ shape: S; row: R }>;
  shapesWithNoRow: S[];
  rowsWithNoShape: R[];
  /** Keys held by more than one row: an error for the layer (B7). */
  duplicateKeys: Array<{ key: string; rows: R[] }>;
  /** Keys held by more than one shape in the file. */
  duplicateShapes: string[];
}

export function joinLayer<S extends ShapeRef, R extends RowRef>(shapes: S[], rows: R[]): JoinResult<S, R> {
  const byKey = new Map<string, R[]>();
  const rowsWithNoKey: R[] = [];
  for (const r of rows) {
    if (r.key == null || r.key === "") {
      rowsWithNoKey.push(r);
      continue;
    }
    const list = byKey.get(r.key);
    if (list) list.push(r);
    else byKey.set(r.key, [r]);
  }
  const duplicateKeys = [...byKey.entries()]
    .filter(([, rs]) => rs.length > 1)
    .map(([key, rs]) => ({ key, rows: rs }))
    .sort((a, b) => cmp(a.key, b.key));

  const seenShape = new Set<string>();
  const duplicateShapes: string[] = [];
  const joined: Array<{ shape: S; row: R }> = [];
  const shapesWithNoRow: S[] = [];
  const usedKeys = new Set<string>();
  for (const s of shapes) {
    if (seenShape.has(s.key)) {
      duplicateShapes.push(s.key);
      continue;
    }
    seenShape.add(s.key);
    const rs = byKey.get(s.key);
    if (!rs) {
      shapesWithNoRow.push(s);
      continue;
    }
    usedKeys.add(s.key);
    if (rs.length === 1) joined.push({ shape: s, row: rs[0]! });
  }
  const rowsWithNoShape = [
    ...rowsWithNoKey,
    ...rows.filter((r) => r.key != null && r.key !== "" && !usedKeys.has(r.key)),
  ].sort((a, b) => cmp(a.name, b.name) || cmp(a.id, b.id));
  shapesWithNoRow.sort((a, b) => cmp(a.key, b.key));
  joined.sort((a, b) => cmp(a.shape.key, b.shape.key));
  return { joined, shapesWithNoRow, rowsWithNoShape, duplicateKeys, duplicateShapes };
}

/** Code-unit order: the same on every machine, unlike localeCompare. */
export function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ── the id digest (B8) ───────────────────────────────────────────────────────

/**
 * count + md5 of `id:key` joined by commas in id order — the same string
 * scripts/district-maps-read-id-digest.sql builds with
 * `string_agg(id::text || ':' || key, ',' ORDER BY id)`. A uuid's text form
 * orders like its bytes, so code-unit order on the text is Postgres' uuid order.
 */
export function idDigest(rows: Array<{ id: string; key: string }>): { count: number; md5: string } {
  const sorted = [...rows].sort((a, b) => cmp(a.id, b.id));
  const s = sorted.map((r) => `${r.id}:${r.key}`).join(",");
  return { count: rows.length, md5: createHash("md5").update(s, "utf8").digest("hex") };
}

// ── planar rings (the projected stream's sink) ───────────────────────────────

export type Pt = [number, number];
export type Ring = Pt[];

/** Shoelace area; positive for a ring clockwise on screen (y down). */
export function ringArea(ring: Ring): number {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const [x0, y0] = ring[i]!;
    const [x1, y1] = ring[(i + 1) % n]!;
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

export function pointInRing(p: Pt, ring: Ring): boolean {
  const [x, y] = p;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!;
    const [xj, yj] = ring[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The rings one projected polygon streamed (an exterior, its holes, or more
 * than one exterior where a clip split it) → GeoJSON polygons. The exterior
 * winding is the winding of the largest ring; a ring of the other winding is a
 * hole of the smallest exterior that holds its first point. Rings with fewer
 * than three distinct points are dropped.
 */
export function ringsToPolygons(rings: Ring[]): Ring[][] {
  const clean = rings.map(closeRing).filter((r) => r.length >= 4);
  if (clean.length === 0) return [];
  const areas = clean.map(ringArea);
  let big = 0;
  for (let i = 1; i < clean.length; i++) if (Math.abs(areas[i]!) > Math.abs(areas[big]!)) big = i;
  const outerSign = Math.sign(areas[big]!) || 1;
  const outers: Array<{ ring: Ring; area: number; holes: Ring[] }> = [];
  const holes: Ring[] = [];
  clean.forEach((r, i) => {
    if (Math.sign(areas[i]!) === outerSign) outers.push({ ring: r, area: Math.abs(areas[i]!), holes: [] });
    else holes.push(r);
  });
  for (const h of holes) {
    let best: (typeof outers)[number] | null = null;
    for (const o of outers) {
      if (pointInRing(h[0]!, o.ring) && (best === null || o.area < best.area)) best = o;
    }
    // A hole no exterior holds (a clip artifact) is dropped rather than drawn as land.
    if (best) best.holes.push(h);
  }
  return outers.map((o) => [o.ring, ...o.holes]);
}

function closeRing(ring: Ring): Ring {
  const out: Ring = [];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) out.push(p);
  }
  if (out.length > 1) {
    const a = out[0]!;
    const z = out[out.length - 1]!;
    if (a[0] !== z[0] || a[1] !== z[1]) out.push([a[0], a[1]]);
  }
  return out;
}

/**
 * Drop the parts of a projected MultiPolygon too small to see — an island or a
 * hole under `minArea` square units — but never a shape's largest part, so no
 * shape disappears. Returns the parts kept and how many were dropped.
 */
export function dropSmallParts(polys: Ring[][], minArea: number): { polys: Ring[][]; dropped: number } {
  if (polys.length === 0) return { polys, dropped: 0 };
  let big = 0;
  const areas = polys.map((p) => Math.abs(ringArea(p[0]!)));
  for (let i = 1; i < polys.length; i++) if (areas[i]! > areas[big]!) big = i;
  let dropped = 0;
  const out: Ring[][] = [];
  polys.forEach((p, i) => {
    if (i !== big && areas[i]! < minArea) {
      dropped++;
      return;
    }
    const holes = p.slice(1).filter((h) => {
      const keep = Math.abs(ringArea(h)) >= minArea;
      if (!keep) dropped++;
      return keep;
    });
    out.push([p[0]!, ...holes]);
  });
  return { polys: out, dropped };
}

// ── another Congress's lines, cut to an outline (--lines) ────────────────────

const gridKey = (p: number[]): string => `${p[0]!.toFixed(6)},${p[1]!.toFixed(6)}`;

/**
 * Districts that tile an outline, without the points the cut put on its edge.
 *
 * Where a TIGER line crosses the outline the cut leaves a point on it. The
 * outline and the state next door do not have that point, so the edge would
 * not match theirs: topology could not store it once, and simplification,
 * which keeps every end of an arc, could not thin it. A point stays when it is
 * one of the outline's own or when two districts share it (a border between
 * them, or its end). The outline's own come back as the outline writes them:
 * the file carries some points past the millionth of a degree the districts
 * are rounded to. A ring left with under three points is dropped.
 */
export function dropCutPoints(districts: Ring[][][], outline: Ring[][]): Ring[][][] {
  const own = new Map(outline.flat(2).map((p) => [gridKey(p), p]));
  const holders = new Map<string, number>();
  for (const d of districts) {
    for (const k of new Set(d.flat(2).map(gridKey))) holders.set(k, (holders.get(k) ?? 0) + 1);
  }
  const kept = (p: Pt): Pt[] => {
    const mine = own.get(gridKey(p));
    return mine ? [mine] : holders.get(gridKey(p))! > 1 ? [p] : [];
  };
  return districts.map((polys) =>
    polys
      .map((rings) => rings.map((r) => closeRing(r.slice(0, -1).flatMap(kept))))
      .filter((rings) => rings[0]!.length >= 4)
      .map((rings) => rings.filter((r) => r.length >= 4)),
  );
}

// ── simplification's displacement (B3) ───────────────────────────────────────

/** Distance from p to the segment ab. */
export function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const x = a[0] + t * dx;
  const y = a[1] + t * dy;
  return Math.hypot(p[0] - x, p[1] - y);
}

/**
 * How far simplification moves a border: for an arc of weighted points
 * ([x, y, weight], endpoints Infinity) and a minimum weight, the distance from
 * each dropped point to the kept segment that replaces it. Returns every
 * distance so the caller can take the max and a percentile over a whole file.
 */
export function arcDisplacements(arc: Array<[number, number, number]>, minWeight: number, out: number[]): void {
  let prevKept = 0;
  for (let i = 1; i < arc.length; i++) {
    if (arc[i]![2] >= minWeight) {
      if (i - prevKept > 1) {
        const a: Pt = [arc[prevKept]![0], arc[prevKept]![1]];
        const b: Pt = [arc[i]![0], arc[i]![1]];
        for (let k = prevKept + 1; k < i; k++) out.push(segmentDistance([arc[k]![0], arc[k]![1]], a, b));
      }
      prevKept = i;
    }
  }
}

/** Distance from p to the polyline pts[from..to]. */
function polylineDistance(p: Pt, pts: Array<[number, number, number]>, from: number, to: number): number {
  let best = Infinity;
  for (let k = from; k < to; k++) {
    const d = segmentDistance(p, [pts[k]![0], pts[k]![1]], [pts[k + 1]![0], pts[k + 1]![1]]);
    if (d < best) best = d;
  }
  return best;
}

/**
 * How far the DRAWN line strays from the true one: for each kept segment that
 * replaces dropped points, the largest distance from a point of the segment to
 * the original polyline it replaces (sampled at the feet of the original
 * points and at the segment's midpoint). A zero-width needle the source
 * carries (a boundary up a road and back) is cut off at its base, so it moves
 * nothing here, where it would count its whole length the other way round
 * (arcDisplacements). Pushes one value per replacing segment.
 */
export function arcStray(arc: Array<[number, number, number]>, minWeight: number, out: number[]): void {
  let prevKept = 0;
  for (let i = 1; i < arc.length; i++) {
    if (arc[i]![2] < minWeight) continue;
    if (i - prevKept > 1) {
      const a: Pt = [arc[prevKept]![0], arc[prevKept]![1]];
      const b: Pt = [arc[i]![0], arc[i]![1]];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      let worst = polylineDistance([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], arc, prevKept, i);
      for (let k = prevKept + 1; k < i; k++) {
        let t = len2 === 0 ? 0 : ((arc[k]![0] - a[0]) * dx + (arc[k]![1] - a[1]) * dy) / len2;
        t = Math.max(0, Math.min(1, t));
        const d = polylineDistance([a[0] + t * dx, a[1] + t * dy], arc, prevKept, i);
        if (d > worst) worst = d;
      }
      out.push(worst);
    }
    prevKept = i;
  }
}

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[i]!;
}

// ── the county's districts (B10) ─────────────────────────────────────────────

/** The floor: kept when the overlap is at least 1 % of the smaller shape. */
export const COUNTY_DISTRICT_FLOOR = 0.01;

export function keptPair(inter: number, countyArea: number, districtArea: number): boolean {
  const small = Math.min(countyArea, districtArea);
  return small > 0 && inter / small >= COUNTY_DISTRICT_FLOOR;
}

// ── the places index (B9) ────────────────────────────────────────────────────

export type PlaceKind = "state" | "federal_district" | "territory" | "county";
export type Place = [PlaceKind, string, string, string];

/** Sorted by name, then state, then GEOID: a stable order for equal names. */
export function sortPlaces(places: Place[]): Place[] {
  return [...places].sort((a, b) => cmp(a[3], b[3]) || cmp(a[1], b[1]) || cmp(a[2], b[2]) || cmp(a[0], b[0]));
}
