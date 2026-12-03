/**
 * FIX-1483 (cc-359 Item 1) — the Senate casts' key, the file's members by LIS id,
 * the plan and the stamp. Pure; no database, no network.
 *
 * The feeds stand in as `__fixtures__/lis-member-ids.json`: every LIS id the
 * lis-senate-*.xml fixtures carry, with its bioguide and name, read from the
 * live congress-legislators feeds 2026-12-03 (cc-359 read 2). The officials
 * rows are made here: one row a bioguide, except the members a test holds out.
 * Two fixtures are whole roll files, fetched 2026-12-03T04:02Z:
 *   senate-117-1-00477  On Passage of the Bill (H.R. 6119), 69-28: 22 former senators
 *   senate-119-1-00372  the tie-breaker roll, 50-50: Graham (left 2026-07-11) and Mullin
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FeedMember } from "./former-members";
import {
  SITTING_RESOLVED_FLOOR,
  buildLisKey,
  castsPlan,
  keyRefusal,
  mergeStamp,
  planFromStamp,
  readStamp,
  resolveLis,
  senateFileMembersByLis,
  storedUnreached,
  type LisKey,
} from "./senate-casts";
import type { StoredVote } from "./votes-reread";

const fixture = (name: string) => readFileSync(join(__dirname, "__fixtures__", name), "utf8");
const WHOLE_117 = "lis-senate-117-1-00477-whole.xml";
const WHOLE_119 = "lis-senate-119-1-00372-whole.xml";
const LIVE_PAIR = "lis-senate-115-2-00223-live-pair.xml";

type Pair = { bioguide: string; name: string; sitting: boolean };
const PAIRS: Record<string, Pair> = JSON.parse(fixture("lis-member-ids.json")).pairs;

/** The six former senators cc-345 held with no row. */
export const HELD = { Sinema: "S001191", Romney: "R000615", Menendez: "M000639", Inhofe: "I000024", Mullin: "M001190", Loeffler: "L000594" } as const;

const term = (type: "sen" | "rep") => ({ type, start: "2021-01-03", end: "2027-01-03", state: "XX", district: null, party: null });
/** The feeds as parseLegislatorTerms would give them, from the pairs: a sitting senator in the current file, the rest historical. */
export function feedsFromPairs(pairs: Record<string, Pair> = PAIRS): { current: FeedMember[]; historical: FeedMember[] } {
  const current: FeedMember[] = [];
  const historical: FeedMember[] = [];
  for (const [lis, p] of Object.entries(pairs)) {
    const m: FeedMember = { bioguide: p.bioguide, first: null, last: null, full: p.name, fec: [], lis, terms: [term("sen")] };
    (p.sitting ? current : historical).push(m);
  }
  return { current, historical };
}
export const officialOf = (bioguide: string) => `official-${bioguide}`;
/** One officials row a bioguide of the pairs, but the ones held out. */
export function officialsFromPairs(heldOut: readonly string[] = Object.values(HELD), pairs: Record<string, Pair> = PAIRS) {
  return Object.values(pairs)
    .filter((p) => !heldOut.includes(p.bioguide))
    .map((p) => ({ id: officialOf(p.bioguide), source_ids: { congress_gov: p.bioguide } }));
}
const REFS = {
  current: { url: "https://unitedstates.github.io/congress-legislators/legislators-current.json", last_modified: "Wed, 02 Dec 2026 19:24:00 GMT" },
  historical: { url: "https://unitedstates.github.io/congress-legislators/legislators-historical.json", last_modified: "Wed, 02 Dec 2026 19:24:02 GMT" },
};
export function keyFromPairs(heldOut: readonly string[] = Object.values(HELD), pairs: Record<string, Pair> = PAIRS): LisKey {
  const f = feedsFromPairs(pairs);
  return buildLisKey(f.current, f.historical, officialsFromPairs(heldOut, pairs), REFS);
}

/** Stored rows for a roll: `who` by official id, each with the roll-level fields the plan compares. */
function storedRows(roll: string, who: Array<[string, string]>): StoredVote[] {
  return who.map(([official_id, vote]) => ({
    official_id, vote, bill_proposal_id: "proposal-1", voted_at: "2021-12-03T02:05:00.000Z",
    vote_question: "On Passage of the Bill", session: "1", chamber: "Senate",
    source_url: `https://www.senate.gov/${roll}.xml`, metadata: { vote_result: "Bill Passed" },
  }));
}

test("D1: the key — every fixture LIS id resolves through the feeds and the bioguide map; the held six have no row", () => {
  const key = keyFromPairs();
  assert.equal(key.lisToBioguide.size, Object.keys(PAIRS).length);
  assert.deepEqual(key.ambiguous, []);
  assert.deepEqual(resolveLis(key, "S354"), { officialId: officialOf(PAIRS["S354"]!.bioguide), bioguide: PAIRS["S354"]!.bioguide, why: null });
  assert.deepEqual(resolveLis(key, "S403"), { officialId: null, bioguide: HELD.Sinema, why: "no_row" });
  assert.deepEqual(resolveLis(key, "S999"), { officialId: null, bioguide: null, why: "lis_not_in_feeds" });
  assert.deepEqual(resolveLis(key, null), { officialId: null, bioguide: null, why: "no_lis" });
  assert.equal(key.sitting, Object.values(PAIRS).filter((p) => p.sitting).length);
  assert.equal(key.sittingResolved, key.sitting, "no sitting senator is held");
  assert.equal(keyRefusal(key), null);
  assert.deepEqual(key.feeds.current, { ...REFS.current, listings: key.sitting });
});

test("D1: an LIS id the feeds list for two bioguides resolves to neither", () => {
  const pairs = { ...PAIRS };
  const f = feedsFromPairs(pairs);
  f.historical.push({ bioguide: "X000001", first: null, last: null, full: "Someone Else", fec: [], lis: "S354", terms: [term("sen")] });
  const key = buildLisKey(f.current, f.historical, [...officialsFromPairs(), { id: "official-X000001", source_ids: { congress_gov: "X000001" } }], REFS);
  assert.deepEqual(key.ambiguous, ["S354"]);
  assert.deepEqual(resolveLis(key, "S354"), { officialId: null, bioguide: null, why: "lis_ambiguous" });
  // Baldwin is sitting: the ambiguous id costs her resolution, and the count says so.
  assert.equal(key.sittingResolved, key.sitting - 1);
  assert.deepEqual(key.sittingMissing.map((m) => m.lis), ["S354"]);
});

test(`D3: fewer than ${SITTING_RESOLVED_FLOOR} sitting senators resolving refuses the key`, () => {
  const sittingBioguides = Object.values(PAIRS).filter((p) => p.sitting).map((p) => p.bioguide);
  const key = keyFromPairs(sittingBioguides.slice(0, sittingBioguides.length - SITTING_RESOLVED_FLOOR + 1));
  assert.equal(key.sittingResolved, SITTING_RESOLVED_FLOOR - 1);
  assert.match(keyRefusal(key)!, new RegExp(`^${SITTING_RESOLVED_FLOOR - 1} of ${key.sitting} sitting senators resolve .* \\(floor ${SITTING_RESOLVED_FLOOR}\\)$`));
  assert.equal(keyRefusal(keyFromPairs(sittingBioguides.slice(0, key.sitting - SITTING_RESOLVED_FLOOR))), null);
});

test("the 117th roll: 100 members by LIS id; its former senators resolve, the four held ones do not", () => {
  const members = senateFileMembersByLis(fixture(WHOLE_117), keyFromPairs())!;
  assert.equal(members.length, 100);
  assert.ok(members.every((m) => m.lis && m.key === m.lis));
  const unresolved = members.filter((m) => !m.officialId);
  assert.deepEqual(unresolved.map((m) => [m.memberFull, m.lis, m.bioguide, m.why, m.cast]), [
    ["Inhofe (R-OK)", "S236", HELD.Inhofe, "no_row", "Not Voting"],
    ["Menendez (D-NJ)", "S306", HELD.Menendez, "no_row", "Yea"],
    ["Romney (R-UT)", "S401", HELD.Romney, "no_row", "Nay"],
    ["Sinema (D-AZ)", "S403", HELD.Sinema, "no_row", "Yea"],
  ]);
  // Brown, Portman and Toomey are former senators with rows: resolved by LIS id, no name in the path.
  for (const lis of ["S307", "S349", "S351"]) {
    assert.equal(members.find((m) => m.lis === lis)!.officialId, officialOf(PAIRS[lis]!.bioguide), lis);
  }
});

test("a live pair keeps its partner; a member with no LIS id, an id the feeds lack and a bioguide with no row are each unresolved", () => {
  const key = keyFromPairs([...Object.values(HELD), PAIRS["S288"]!.bioguide]);
  const body = fixture(LIVE_PAIR)
    .replace("<lis_member_id>S289</lis_member_id>", "")
    .replace("<lis_member_id>S354</lis_member_id>", "<lis_member_id>S999</lis_member_id>");
  const members = senateFileMembersByLis(body, key)!;
  const murkowski = members.find((m) => m.memberFull === "Murkowski (R-AK)")!;
  assert.deepEqual([murkowski.livePairWith, murkowski.officialId, murkowski.why], ["S375", null, "no_row"]);
  const alexander = members.find((m) => m.memberFull === "Alexander (R-TN)")!;
  assert.deepEqual([alexander.lis, alexander.key, alexander.why], [null, "(no lis) Alexander (R-TN)", "no_lis"]);
  assert.equal(members.find((m) => m.memberFull === "Baldwin (D-WI)")!.why, "lis_not_in_feeds");

  const { stamp } = castsPlan("senate-115-2-00223", storedRows("senate-115-2-00223", []), members);
  assert.deepEqual(stamp.unresolved.find((u) => u.member_full === "Murkowski (R-AK)"), {
    lis: "S288", member_full: "Murkowski (R-AK)", state: "AK", cast: "Present, Giving Live Pair",
    live_pair_with: "S375", why: "no_row", bioguide: PAIRS["S288"]!.bioguide,
  });
  assert.deepEqual(stamp.refused, { reason: "not_stored", detail: "no stored rows" });
});

test("D4–D7: the plan inserts resolvable less stored; stored + inserted + unresolved is the file; a stored row no LIS id reaches is named", () => {
  const key = keyFromPairs();
  const members = senateFileMembersByLis(fixture(WHOLE_117), key)!;
  // 78 stored, as the clone stores this roll: the sitting senators but one (Baldwin), and one row no member reaches.
  const resolved = members.filter((m) => m.officialId && PAIRS[m.lis!]!.sitting && m.lis !== "S354");
  const stored = storedRows("senate-117-1-00477", [
    ...resolved.map((m) => [m.officialId!, m.cast === "Yea" ? "yes" : m.cast === "Nay" ? "no" : "not_voting"] as [string, string]),
    ["official-stub", "yes"],
  ]);
  const { plan, stamp } = castsPlan("senate-117-1-00477", stored, members);
  assert.equal(plan.skip, null, plan.skipDetail ?? "");
  assert.equal(plan.resolvable, 96);
  assert.equal(plan.insert.length, plan.resolvable - (stored.length - 1));
  assert.equal(stored.length - 1 + plan.insert.length + stamp.unresolved.length, 100);
  assert.deepEqual(stamp.stored_unreached, ["official-stub"]);
  assert.deepEqual([stamp.in_file, stamp.stored, stamp.inserted, stamp.refused], [100, stored.length, plan.insert.length, null]);
  assert.deepEqual(stamp.unresolved.map((u) => u.lis), ["S236", "S306", "S401", "S403"]);
  // Every inserted row is the roll's: the stored rows' fields, the member's cast.
  const brown = plan.insert.find((r) => r.official_id === officialOf("B000944"))!;
  assert.deepEqual([brown.vote, brown.bill_proposal_id, brown.vote_question, brown.chamber], ["yes", "proposal-1", "On Passage of the Bill", "Senate"]);
});

test("D6: a roll the plan refuses inserts nothing; the stamp carries the reason (a stored row outside the file: insert_exceeds_gap)", () => {
  const key = keyFromPairs();
  const members = senateFileMembersByLis(fixture(WHOLE_119), key)!;
  // 98 stored: every member but Graham and Mullin, plus two rows no LIS id reaches.
  const stored = storedRows("senate-119-1-00372", [
    ...members.filter((m) => m.officialId && m.lis !== "S293").map((m) => [m.officialId!, "yes"] as [string, string]),
    ["official-stub-1", "yes"], ["official-stub-2", "no"],
  ]);
  const { plan, stamp } = castsPlan("senate-119-1-00372", stored, members);
  assert.equal(plan.skip, "insert_exceeds_gap");
  assert.deepEqual([stamp.inserted, stamp.refused?.reason], [0, "insert_exceeds_gap"]);
  assert.deepEqual(stamp.stored_unreached, ["official-stub-1", "official-stub-2"]);
  assert.deepEqual(stamp.unresolved.map((u) => u.lis), ["S419"], "Mullin: no row");
  assert.equal(storedUnreached(stored, members).length, 2);
});

test("D10: a stamp's entry that now resolves is planned with no request; it leaves the stamp; the file's size still bounds the insert", () => {
  const before = keyFromPairs();
  const members = senateFileMembersByLis(fixture(WHOLE_117), before)!;
  const stored = storedRows("senate-117-1-00477", members.filter((m) => m.officialId).map((m) => [m.officialId!, "yes"]));
  const first = castsPlan("senate-117-1-00477", stored, members);
  assert.deepEqual([first.plan.insert.length, first.stamp.unresolved.length], [0, 4]);
  const stamp = readStamp(JSON.parse(JSON.stringify(first.stamp)))!;
  assert.deepEqual(stamp, first.stamp, "the stamp reads back as it was written");
  assert.equal(readStamp({ complete: true }), null);

  // Sinema gains a row.
  const after = keyFromPairs(Object.values(HELD).filter((b) => b !== HELD.Sinema));
  const { plan, resolving } = planFromStamp("senate-117-1-00477", stored, stamp, after);
  assert.deepEqual(resolving.map((u) => u.lis), ["S403"]);
  assert.equal(plan.skip, null, plan.skipDetail ?? "");
  assert.deepEqual(plan.insert.map((r) => [r.official_id, r.vote]), [[officialOf(HELD.Sinema), "yes"]]);
  assert.equal(plan.inFile, 100);
  const merged = mergeStamp(stamp, plan, resolving, 1, after);
  assert.deepEqual(merged.unresolved.map((u) => u.lis), ["S236", "S306", "S401"]);
  assert.equal(merged.from_stamp, 1);

  // A roll already full to its file refuses the stamp's insert, and the refusal is recorded.
  const full = storedRows("senate-117-1-00477", [...stored.map((r) => [r.official_id, r.vote] as [string, string]), ["a", "yes"], ["b", "yes"], ["c", "yes"], ["d", "yes"]]);
  const again = planFromStamp("senate-117-1-00477", full, stamp, after);
  assert.equal(again.plan.skip, "insert_exceeds_gap");
  assert.deepEqual(mergeStamp(stamp, again.plan, again.resolving, 0, after).refused?.reason, "insert_exceeds_gap");
});
