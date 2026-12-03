/**
 * FIX-1483 (cc-359) — fixtures for the Senate casts' tests: the feeds and the
 * officials rows, made from `__fixtures__/lis-member-ids.json` (every LIS id
 * the lis-senate-*.xml fixtures carry, with its bioguide and name, read from
 * the live congress-legislators feeds 2026-12-03, cc-359 read 2). Not a test
 * file: senate-casts.test.ts and vote-rolls-casts.test.ts import it.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FeedMember } from "./former-members";
import type { FeedOf } from "./legislator-ids-report";
import { buildLisKey, type LisKey } from "./senate-casts";
import type { BioguideRow } from "./votes-maps";

export const fixture = (name: string) => readFileSync(join(__dirname, "__fixtures__", name), "utf8");

export type Pair = { bioguide: string; name: string; sitting: boolean };
export const PAIRS: Record<string, Pair> = JSON.parse(fixture("lis-member-ids.json")).pairs;

/** The six former senators cc-345 held with no row. */
export const HELD = { Sinema: "S001191", Romney: "R000615", Menendez: "M000639", Inhofe: "I000024", Mullin: "M001190", Loeffler: "L000594" } as const;

const term = (type: "sen" | "rep") => ({ type, start: "2021-01-03", end: "2027-01-03", state: "XX", district: null, party: null });

/** The feeds as parseLegislatorTerms would give them: a sitting senator in the current file, the rest historical. */
export function feedsFromPairs(pairs: Record<string, Pair> = PAIRS): { current: FeedMember[]; historical: FeedMember[] } {
  const current: FeedMember[] = [];
  const historical: FeedMember[] = [];
  for (const [lis, p] of Object.entries(pairs)) {
    const m: FeedMember = { bioguide: p.bioguide, first: null, last: null, full: p.name, fec: [], lis, terms: [term("sen")] };
    (p.sitting ? current : historical).push(m);
  }
  return { current, historical };
}

export function feedMember(bioguide: string, lis: string, full: string): FeedMember {
  return { bioguide, first: null, last: null, full, fec: [], lis, terms: [term("sen")] };
}

export const officialOf = (bioguide: string) => `official-${bioguide}`;

/** One officials row a bioguide of the pairs, but the ones held out. */
export function officialsFromPairs(heldOut: readonly string[] = Object.values(HELD), pairs: Record<string, Pair> = PAIRS): BioguideRow[] {
  return Object.values(pairs)
    .filter((p) => !heldOut.includes(p.bioguide))
    .map((p) => ({ id: officialOf(p.bioguide), source_ids: { congress_gov: p.bioguide } }));
}

export const REFS = {
  current: { url: "https://unitedstates.github.io/congress-legislators/legislators-current.json", last_modified: "Wed, 02 Dec 2026 19:24:00 GMT" },
  historical: { url: "https://unitedstates.github.io/congress-legislators/legislators-historical.json", last_modified: "Wed, 02 Dec 2026 19:24:02 GMT" },
};

export function keyFromPairs(heldOut: readonly string[] = Object.values(HELD), pairs: Record<string, Pair> = PAIRS): LisKey {
  const f = feedsFromPairs(pairs);
  return buildLisKey(f.current, f.historical, officialsFromPairs(heldOut, pairs), REFS);
}

/** The walker's `loadFeeds`, from the pairs, with the refs' instants. */
export function feedsOf(pairs: Record<string, Pair> = PAIRS): { current: FeedOf<FeedMember>; historical: FeedOf<FeedMember> } {
  const f = feedsFromPairs(pairs);
  return {
    current: { listings: f.current, ref: { ...REFS.current, etag: null } },
    historical: { listings: f.historical, ref: { ...REFS.historical, etag: null } },
  };
}
