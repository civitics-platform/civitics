/**
 * The map files the 120th Congress's district lines change, and when (FIX-1568,
 * cc-506), with the state chamber that turns the same morning (FIX-1572,
 * cc-510).
 *
 * Nine states elected their 120th delegation on new lines. Their files under
 * `public/maps/2026/` take the place of the ones of the same name under
 * `maps/2024/` when the 120th convenes: noon Eastern on 2027-01-03, 17:00Z,
 * the instant the nightly turns by (`congressStartMs` in packages/data's
 * congress-clock.ts; lines-2026.test.ts holds the two equal). Every other file
 * stays 2024's.
 *
 * Michigan elected its Senate on new lines on 2026-11-03; its members' terms
 * began at noon on 1 January. One instant serves both. Mississippi's two
 * chambers are not here: the Census's 2026 files hold the lines a court ordered
 * in 2025, which the state has taken back (docs/OPERATIONS.md §A state
 * chamber's new lines).
 *
 * `lines-2026.test.ts` reads `public/maps/2026/manifest.json` and fails when
 * this list and the folder differ.
 */

/** Noon Eastern on 3 January 2027: the 120th Congress convenes. */
export const LINES_2026_FROM_MS = Date.UTC(2027, 0, 3, 17);

export const LINES_2026_YEAR = 2026;

/** The states on new lines, by lower-case postal code. */
export const LINES_2026_STATES = ["al", "ca", "fl", "la", "nc", "oh", "tn", "tx", "ut"] as const;

/** The state chambers on new lines: state and layer. */
export const LINES_2026_CHAMBERS = [["mi", "sldu"]] as const;

/** The nation's districts, and each state's outline-and-districts file and its counties file (a county lists its districts); a chamber's file, and its state's counties. */
export const LINES_2026_FILES: ReadonlySet<string> = new Set([
  "us-cd.json",
  ...LINES_2026_STATES.flatMap((st) => [`${st}.json`, `${st}-counties.json`]),
  ...LINES_2026_CHAMBERS.flatMap(([st, layer]) => [`${st}-${layer}.json`, `${st}-counties.json`]),
]);

/** Whether a file is read from the 2026 folder at an instant. */
export function onLines2026(file: string, atMs: number): boolean {
  return atMs >= LINES_2026_FROM_MS && LINES_2026_FILES.has(file);
}
