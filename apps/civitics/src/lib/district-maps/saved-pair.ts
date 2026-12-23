/**
 * A congressional shape ↔ the pair the Desk saves (cc-455, K11).
 *
 * `user_preferences` holds `home_state` and `home_district`: a postal code and
 * a number, no jurisdiction id. A numbered shape's label is its number; an
 * at-large seat ("At-large": the six single-seat states and DC) saves the
 * state with no district, as the dropdowns do. A territory has no
 * congressional shape at all, so its pair is the state alone too.
 */
import { placeName } from "../us-places-list";
import { layerCount } from "./layers-2024";

export interface SavedPair {
  home_state: string;
  home_district: number | null;
}

/** The district number a congressional shape's label holds, or null for an at-large seat. */
export function districtOfLabel(label: string): number | null {
  return /^[1-9]\d*$/.test(label) ? parseInt(label, 10) : null;
}

/** The pair a pick of `shape` in `state` saves. */
export function pairOfShape(state: string, shape: { l: string }): SavedPair {
  return { home_state: state.toUpperCase(), home_district: districtOfLabel(shape.l) };
}

/**
 * The shape a saved pair names among its state's congressional shapes: the
 * only one where there is one, else the one whose label is the number. null
 * when the pair names none (no district picked yet, or a territory).
 */
export function shapeOfPair<T extends { l: string }>(shapes: readonly T[], district: number | null): T | null {
  if (shapes.length === 1) return shapes[0]!;
  if (district === null) return null;
  return shapes.find((s) => districtOfLabel(s.l) === district) ?? null;
}

/**
 * Whether a click on a state is already the whole pick: it has one
 * congressional shape or none, so there is no district to choose.
 */
export function stateIsWholePick(state: string): boolean {
  return layerCount(state, "cd") <= 1;
}

/** The line under the user's name on the Desk: "WA-6", "AK" for a state with no district, null with no pair. */
export function homeLine(pair: SavedPair | null): string | null {
  if (!pair) return null;
  return pair.home_district ? `${pair.home_state}-${pair.home_district}` : pair.home_state;
}

/** A saved pair in words: "WA-6", "Alaska, at large", "Puerto Rico", "Washington, no district picked". */
export function pairLabel(state: string, district: number | null): string {
  const name = placeName(state) ?? state.toUpperCase();
  const seats = layerCount(state, "cd");
  if (seats === 1) return `${name}, at large`;
  if (district !== null) return `${state.toUpperCase()}-${district}`;
  return seats === 0 ? name : `${name}, no district picked`;
}
