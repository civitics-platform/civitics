/**
 * The outer edge of one object's shapes, as a path: a layer that tiles its
 * state gives the state's outline without a second file (cc-455).
 *
 * Its own module, not decode.ts: only the district page needs `merge`, and
 * /districts should not carry it.
 */
import { merge } from "topojson-client";
import type { GeometryCollection, MultiPolygon, Polygon, Topology } from "topojson-specification";
import { geometryToPath } from "./decode";

export function outlineOf(topology: Topology, objectName: string): string {
  const object = topology.objects[objectName] as GeometryCollection | undefined;
  if (!object || !Array.isArray(object.geometries) || object.geometries.length === 0) return "";
  const polygons = object.geometries.filter((g) => g.type === "Polygon" || g.type === "MultiPolygon");
  return geometryToPath(merge(topology, polygons as Array<Polygon | MultiPolygon>)).path;
}
