/**
 * A baked map object → SVG path strings (cc-411, design P3).
 *
 * The files under `public/maps/<year>/` are TopoJSON whose coordinates are
 * already SCREEN units (projected and fitted at bake time, cc-410), quantized
 * with a `transform`. `topojson-client`'s `feature` undoes the quantization
 * and stitches the arcs; what is left is writing each ring as move-to,
 * line-to, close. No projection, no d3.
 *
 * Coordinates are rounded to a tenth of a unit: the quantization step is
 * about 0.1 at 960 wide, so nothing a viewer can see moves, and a path string
 * is about half the length it would be at full precision.
 */
import { feature, merge } from "topojson-client";
import type { GeometryCollection, MultiPolygon, Polygon, Topology } from "topojson-specification";

/** The properties every baked shape carries (manifest `properties`). */
export interface ShapeProps {
  /** jurisdictions.id */
  id: string;
  /** census_geoid; a state-like row's postal code */
  g: string;
  /** jurisdictions.name */
  n: string;
  /** short label: "6", "At-large", "Belknap 1", "Kitsap" */
  l: string;
  /** counties only: the GEOIDs of the districts the county overlaps, by layer */
  d?: { cd: string[]; sldu: string[]; sldl: string[] };
}

export interface Shape extends ShapeProps {
  /** the SVG `d` attribute, in the file's screen units */
  path: string;
  /** [minX, minY, maxX, maxY] of the drawn rings */
  bbox: [number, number, number, number];
}

type Position = number[];
type Ring = Position[];

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

/**
 * Polygons (each a list of rings, each a list of [x, y]) as one SVG path:
 * `M x,y x,y …Z` per ring (pairs after a move-to are implicit line-tos), with
 * repeated points after rounding dropped. Returns the path and its bbox.
 */
export function polygonsToPath(polygons: Ring[][]): { path: string; bbox: [number, number, number, number] } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const parts: string[] = [];
  for (const rings of polygons) {
    for (const ring of rings) {
      const pts: string[] = [];
      let lastX = NaN;
      let lastY = NaN;
      for (const p of ring) {
        const x = round1(p[0]!);
        const y = round1(p[1]!);
        if (x === lastX && y === lastY) continue;
        lastX = x;
        lastY = y;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        pts.push(`${x},${y}`);
      }
      // A closed GeoJSON ring repeats its first point; Z closes it instead.
      if (pts.length > 1 && pts[0] === pts[pts.length - 1]) pts.pop();
      if (pts.length < 3) continue;
      parts.push(`M${pts.join(" ")}Z`);
    }
  }
  if (parts.length === 0) return { path: "", bbox: [0, 0, 0, 0] };
  return { path: parts.join(""), bbox: [minX, minY, maxX, maxY] };
}

/** One GeoJSON geometry (Polygon / MultiPolygon; anything else draws nothing) as a path. */
export function geometryToPath(
  geometry: { type: string; coordinates?: unknown } | null | undefined,
): { path: string; bbox: [number, number, number, number] } {
  if (!geometry) return { path: "", bbox: [0, 0, 0, 0] };
  if (geometry.type === "Polygon") return polygonsToPath([geometry.coordinates as Ring[]]);
  if (geometry.type === "MultiPolygon") return polygonsToPath(geometry.coordinates as Ring[][]);
  return { path: "", bbox: [0, 0, 0, 0] };
}

/**
 * Every shape of one object in a baked topology, with its path. An object
 * the file does not hold, or an empty one (a territory's `cd`), is [].
 */
export function decodeObject(topology: Topology, objectName: string): Shape[] {
  const object = topology.objects[objectName] as GeometryCollection<ShapeProps> | undefined;
  if (!object || !Array.isArray(object.geometries) || object.geometries.length === 0) return [];
  const collection = feature(topology, object);
  const out: Shape[] = [];
  for (const f of collection.features) {
    const props = f.properties as ShapeProps | null;
    if (!props) continue;
    const { path, bbox } = geometryToPath(f.geometry as { type: string; coordinates?: unknown } | null);
    if (!path) continue;
    out.push({ ...props, path, bbox });
  }
  return out;
}

/**
 * The outer edge of one object's shapes, as a path: a layer that tiles its
 * state gives the state's outline without a second file (cc-455).
 */
export function outlineOf(topology: Topology, objectName: string): string {
  const object = topology.objects[objectName] as GeometryCollection<ShapeProps> | undefined;
  if (!object || !Array.isArray(object.geometries) || object.geometries.length === 0) return "";
  const polygons = object.geometries.filter((g) => g.type === "Polygon" || g.type === "MultiPolygon");
  return geometryToPath(merge(topology, polygons as Array<Polygon | MultiPolygon>)).path;
}

const LABEL_ORDER = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Shapes in natural order of their label: 1, 2, … 10; "Belknap 1" before "Belknap 10". */
export function sortByLabel<T extends { l: string; n: string }>(shapes: readonly T[]): T[] {
  return [...shapes].sort((a, b) => LABEL_ORDER.compare(a.l, b.l) || LABEL_ORDER.compare(a.n, b.n));
}
