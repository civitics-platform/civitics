/**
 * Which baked file and object hold a jurisdiction's shape (cc-455, K11).
 *
 * A row says it with three fields the app already has: its `type`, a district
 * row's `metadata.chamber` (`congressional`, `upper`, `lower`) and its state's
 * postal code. The shape is then the one whose `id` is the row's.
 *
 * null means no file holds it: a place outside the 56, a chamber the bake
 * wrote no file for (Nebraska's house), or a type nobody drew. A file that
 * exists can still lack the shape (New Hampshire's floterials, M12), so a
 * caller handles "not found" as well as null.
 */
import { isMapPlace, layerCount, layerFile, layerObject, type Layer } from "./layers-2024";

export interface ShapeSource {
  /** the file under `/maps/<year>/`, e.g. "wa-sldu.json" */
  file: string;
  /** the TopoJSON object in it, e.g. "sldu" */
  object: string;
  layer: Layer | "state";
}

export interface JurisdictionKeys {
  type: string | null | undefined;
  /** a district row's `metadata.chamber`; null for every other type */
  chamber: string | null | undefined;
}

const STATE_LIKE_TYPES: ReadonlySet<string> = new Set(["state", "federal_district", "unincorporated_territory"]);

/** `metadata.chamber` → the layer that draws it. */
export function chamberLayer(chamber: string | null | undefined): Layer | null {
  if (chamber === "congressional") return "cd";
  if (chamber === "upper") return "sldu";
  if (chamber === "lower") return "sldl";
  return null;
}

/** The file and object that hold a jurisdiction's shape, or null when none does. */
export function shapeSource(j: JurisdictionKeys, state: string | null | undefined): ShapeSource | null {
  if (!state || !isMapPlace(state)) return null;
  const type = j.type ?? "";
  if (STATE_LIKE_TYPES.has(type)) {
    return { file: layerFile(state, "state"), object: layerObject("state"), layer: "state" };
  }
  const layer = type === "county" ? "counties" : type === "district" ? chamberLayer(j.chamber) : null;
  if (!layer || layerCount(state, layer) === 0) return null;
  return { file: layerFile(state, layer), object: layerObject(layer), layer };
}
