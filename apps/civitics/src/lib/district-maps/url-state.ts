/**
 * The URL holds the view (cc-411, P11): `?state=wa&layer=sldu&d=53026&county=53035`.
 *
 * Written with `history.replaceState`, read once after mount. The server
 * never reads it: `/districts` is one static page. Unknown values are
 * dropped, never guessed: a state not among the 56 drops everything, a layer
 * the place does not have falls back to the place's first, and a `d` or
 * `county` that names no loaded shape is ignored by the page once the file is
 * in (this module checks only their shape).
 */
import { isMapPlace, layersOf, defaultLayer, type Layer } from "./layers-2024";

export interface MapView {
  /** lower-case postal code, or null for the nation */
  state: string | null;
  layer: Layer | null;
  /** the selected shape's GEOID (`g`) in `layer` */
  d: string | null;
  /** a county GEOID the view is narrowed to */
  county: string | null;
}

export const NATION: MapView = { state: null, layer: null, d: null, county: null };

const GEOID_RE = /^[0-9A-Za-z-]{1,16}$/;
const COUNTY_RE = /^\d{5}$/;

export function parseView(search: string): MapView {
  const sp = new URLSearchParams(search);
  const rawState = (sp.get("state") ?? "").trim().toLowerCase();
  if (!rawState || !isMapPlace(rawState)) return NATION;
  const has = layersOf(rawState);
  const rawLayer = sp.get("layer") as Layer | null;
  const layer = rawLayer && has.includes(rawLayer) ? rawLayer : defaultLayer(rawState);
  const d = sp.get("d");
  const county = sp.get("county");
  return {
    state: rawState,
    layer,
    d: d && GEOID_RE.test(d) ? d : null,
    county: county && COUNTY_RE.test(county) ? county : null,
  };
}

/** The query string for a view, with its `?`; "" for the nation. */
export function serializeView(view: MapView): string {
  if (!view.state) return "";
  const sp = new URLSearchParams();
  sp.set("state", view.state);
  if (view.layer) sp.set("layer", view.layer);
  if (view.d) sp.set("d", view.d);
  if (view.county) sp.set("county", view.county);
  return `?${sp.toString()}`;
}
