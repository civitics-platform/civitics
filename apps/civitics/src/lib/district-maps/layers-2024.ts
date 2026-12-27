/**
 * Which layers each place's baked map has (cc-411, design P4): per place, by
 * lower-case postal code, the shape count of `cd` (in `<st>.json`), `sldu`,
 * `sldl` and `counties`, in that order; 0 where the bake wrote no file (the
 * manifest's `not_written`: Nebraska's and DC's house, DC's and Puerto Rico's
 * legislature, every legislature of AS, GU, MP and VI) or where the file's
 * object is empty (the territories' `cd`: their delegate districts have no
 * row, so the bake drew none).
 *
 * Committed, not fetched: the page decides its tabs without reading the
 * 163 KB manifest. `layers-2024.test.ts` reads `public/maps/2024/manifest.json`
 * and fails when a count here differs, so a re-bake that adds or drops a
 * layer cannot ship without this file moving with it.
 */

import { LINES_2026_YEAR, onLines2026 } from "./lines-2026";

/** The bake year every map URL is built from, but for the files lines-2026.ts lists. */
export const MAP_YEAR = 2024;

/** The four layers a place's map can show, in tab order. */
export const LAYERS = ["cd", "sldu", "sldl", "counties"] as const;
export type Layer = (typeof LAYERS)[number];

export const LAYER_LABEL: Record<Layer, string> = {
  cd: "Congressional",
  sldu: "State Senate",
  sldl: "State House",
  counties: "Counties",
};

/** [cd, sldu, sldl, counties] shape counts, keyed by lower-case postal code. */
export const LAYER_COUNTS_2024: Readonly<Record<string, readonly [number, number, number, number]>> = {
  ak: [  1,  20,  40,  30],
  al: [  7,  35, 105,  67],
  ar: [  4,  35, 100,  75],
  as: [  0,   0,   0,   5],
  az: [  9,  30,  30,  15],
  ca: [ 52,  40,  80,  58],
  co: [  8,  35,  65,  64],
  ct: [  5,  36, 151,   9],
  dc: [  1,   0,   0,   1],
  de: [  1,  21,  41,   3],
  fl: [ 28,  40, 120,  67],
  ga: [ 14,  56, 180, 159],
  gu: [  0,   0,   0,   1],
  hi: [  2,  25,  51,   5],
  ia: [  4,  50, 100,  99],
  id: [  2,  35,  35,  44],
  il: [ 17,  59, 118, 102],
  in: [  9,  50, 100,  92],
  ks: [  4,  40, 125, 105],
  ky: [  6,  38, 100, 120],
  la: [  6,  39, 105,  64],
  ma: [  9,  40, 160,  14],
  md: [  8,  47,  71,  24],
  me: [  2,  35, 151,  16],
  mi: [ 13,  38, 110,  83],
  mn: [  8,  67, 134,  87],
  mo: [  8,  34, 163, 115],
  mp: [  0,   0,   0,   4],
  ms: [  4,  52, 122,  82],
  mt: [  2,  50, 100,  56],
  nc: [ 14,  50, 120, 100],
  nd: [  1,  47,  48,  53],
  ne: [  3,  49,   0,  93],
  nh: [  2,  24, 164,  10],
  nj: [ 12,  40,  40,  21],
  nm: [  3,  42,  70,  33],
  nv: [  4,  21,  42,  17],
  ny: [ 26,  63, 150,  62],
  oh: [ 15,  33,  99,  88],
  ok: [  5,  48, 101,  77],
  or: [  6,  30,  60,  36],
  pa: [ 17,  50, 203,  67],
  pr: [  0,   0,   0,  78],
  ri: [  2,  38,  75,   5],
  sc: [  7,  46, 124,  46],
  sd: [  1,  35,  37,  66],
  tn: [  9,  33,  99,  95],
  tx: [ 38,  31, 150, 254],
  ut: [  4,  29,  75,  29],
  va: [ 11,  40, 100, 133],
  vi: [  0,   0,   0,   3],
  vt: [  1,  16, 109,  14],
  wa: [ 10,  49,  49,  39],
  wi: [  8,  33,  99,  72],
  wv: [  2,  17, 100,  55],
  wy: [  1,  31,  62,  23],
};

/** Whether a code (either case) names one of the 56 baked places. */
export function isMapPlace(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(LAYER_COUNTS_2024, code.toLowerCase());
}

/** The shape count of one layer for one place; 0 for a place or layer not baked. */
export function layerCount(code: string, layer: Layer): number {
  const row = LAYER_COUNTS_2024[code.toLowerCase()];
  return row ? row[LAYERS.indexOf(layer)]! : 0;
}

/** The layers a place has, in tab order: those with at least one shape. */
export function layersOf(code: string): Layer[] {
  return LAYERS.filter((l) => layerCount(code, l) > 0);
}

/** The layer a place opens on: Congressional when it has one, else its first. */
export function defaultLayer(code: string): Layer | null {
  return layersOf(code)[0] ?? null;
}

/**
 * The file holding a layer: `cd` rides in `<st>.json` beside the outline
 * (`state`); the others have a file each.
 */
export function layerFile(code: string, layer: Layer | "state"): string {
  const st = code.toLowerCase();
  return layer === "cd" || layer === "state" ? `${st}.json` : `${st}-${layer}.json`;
}

/** The TopoJSON object a layer is stored under in its file. */
export function layerObject(layer: Layer | "state"): string {
  return layer;
}

/**
 * A baked file's URL at an instant: `/maps/<year>/<file>`. From noon Eastern on
 * 2027-01-03 the files lines-2026.ts lists are 2026's (FIX-1568).
 */
export function mapUrl(file: string, atMs: number): string {
  return `/maps/${onLines2026(file, atMs) ? LINES_2026_YEAR : MAP_YEAR}/${file}`;
}
