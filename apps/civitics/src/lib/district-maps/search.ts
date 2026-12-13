/**
 * The search box's match and order (cc-411, P10).
 *
 * Over the names we hold: `us-places.json`'s states, DC, territories and
 * counties, and, inside an open state, that state's loaded shapes by name and
 * label. Case and accents are ignored ("dona ana" finds Doña Ana County). A
 * name that STARTS with the text ranks before one that only CONTAINS it;
 * inside a rank an open state's own shapes come first, then the state-like
 * places, then the counties, each in the order given (us-places.json is
 * sorted by name). Eight results at most.
 *
 * A result is a place to look at, never an answer: picking a county narrows
 * the map to the districts it overlaps and selects none (the page, not this
 * module, holds that rule).
 */

/** One `us-places.json` row: [kind, state postal, GEOID or postal, name]. */
export type PlaceEntry = readonly [kind: string, state: string, key: string, name: string];

export const STATE_LIKE_KINDS: ReadonlySet<string> = new Set(["state", "federal_district", "territory"]);

/** Lower-case, accents stripped, whitespace collapsed. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** 0 when `text` starts with `q`, 1 when it contains it, null when neither. Both already folded. */
export function matchRank(text: string, q: string): 0 | 1 | null {
  if (!q) return null;
  if (text.startsWith(q)) return 0;
  return text.includes(q) ? 1 : null;
}

export interface IndexedPlace {
  entry: PlaceEntry;
  folded: string;
}

/** Fold every name once; the box searches the index on each keystroke. */
export function indexPlaces(entries: readonly PlaceEntry[]): IndexedPlace[] {
  return entries.map((entry) => ({ entry, folded: fold(entry[3]) }));
}

export interface SearchShape {
  layer: string;
  g: string;
  n: string;
  l: string;
}

export type SearchResult =
  | { type: "shape"; shape: SearchShape }
  | { type: "place"; entry: PlaceEntry };

export const MAX_RESULTS = 8;

/**
 * The ordered results for `query`. `shapes` are the open state's loaded
 * shapes ([] on the nation's view). A state-like place also matches its
 * postal code exactly ("wa" → Washington, first).
 */
export function searchAll(
  places: readonly IndexedPlace[],
  shapes: readonly SearchShape[],
  query: string,
  limit: number = MAX_RESULTS,
): SearchResult[] {
  const q = fold(query);
  if (!q) return [];
  // [rank, group, order, result]; group 0 = open state's shapes, 1 = state-like, 2 = county.
  const hits: Array<[number, number, number, SearchResult]> = [];
  shapes.forEach((shape, i) => {
    const r = [matchRank(fold(shape.l), q), matchRank(fold(shape.n), q)].filter((x): x is 0 | 1 => x !== null);
    if (r.length) hits.push([Math.min(...r), 0, i, { type: "shape", shape }]);
  });
  places.forEach((p, i) => {
    const stateLike = STATE_LIKE_KINDS.has(p.entry[0]);
    let rank = matchRank(p.folded, q);
    if (stateLike && q === p.entry[1].toLowerCase()) rank = 0;
    if (rank !== null) hits.push([rank, stateLike ? 1 : 2, i, { type: "place", entry: p.entry }]);
  });
  hits.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return hits.slice(0, limit).map((h) => h[3]);
}
