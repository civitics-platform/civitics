/**
 * FIX-1464 (cc-344 Item 1) — the former-members planner: the set, the six
 * classes, the F5 mark. Pure, one fixture (`__fixtures__/legislators-former-members.json`)
 * and hand-built `officials` rows; no database, no network.
 *
 * Runs via:  tsx --test src/pipelines/congress/former-members.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildNameIndex,
  classCounts,
  CURRENT_CYCLE_FLOOR,
  districtName,
  formerMemberSet,
  isCurrentCycleStub,
  lastTerm,
  nameCollisionClass,
  parseLegislatorTerms,
  planFormerMembers,
  type ClaimRow,
  type FeedMember,
  type PlanEntry,
} from "./former-members";

const listings = parseLegislatorTerms(
  JSON.parse(readFileSync(join(__dirname, "__fixtures__", "legislators-former-members.json"), "utf8")),
);
const byBioguide = new Map(listings.map((l) => [l.bioguide, l]));

function stub(id: string, live: string, roleTitle: string, yr: number | null, extra: Record<string, unknown> = {}, cycle: number | null = 2024): ClaimRow {
  return {
    id,
    tier: "candidate",
    role_title: roleTitle,
    is_synthetic: false,
    source_ids: { fec_candidate_id: live, ...extra },
    fec_election_yr: yr,
    fec_cycle: cycle,
  };
}

const ROWS: ClaimRow[] = [
  stub("00000000-0000-0000-0000-000000000001", "H0TX01001", "Candidate for Representative", 2024),
  stub("00000000-0000-0000-0000-000000000041", "H0NY04004", "Candidate for Representative", 2022),
  stub("00000000-0000-0000-0000-000000000042", "S0NY04004", "Candidate for Senator", 2024),
  { ...stub("00000000-0000-0000-0000-000000000005", "H0OH05005", "Representative", null), tier: "elected" },
  stub("00000000-0000-0000-0000-000000000006", "H0FL06006", "Candidate for Representative", 2024, { plum_id: "usplum-1" }),
  stub("00000000-0000-0000-0000-000000000007", "H0MO07007", "Candidate for Representative", 2018),
  stub("00000000-0000-0000-0000-000000000011", "H0GA11011", "Candidate for Representative", 2026, {}, 2026),
  // Someone else's stub: claims an id no member of the fixture lists.
  stub("00000000-0000-0000-0000-000000000099", "H0ZZ99999", "Candidate for Representative", 2024),
];

/** F000010 has a bioguide-keyed row; nobody else does. */
const WITH_ROWS = new Set(["F000010"]);

function plan(rows: readonly ClaimRow[] = ROWS): Map<string, PlanEntry> {
  const set = formerMemberSet(listings, WITH_ROWS);
  return new Map(planFormerMembers(set, listings, rows).map((e) => [e.bioguide, e]));
}

test("parse: every term kept in start order; a listing with no bioguide or no term is dropped", () => {
  assert.equal(listings.length, 11);
  assert.ok(!byBioguide.has("F000012"));
  const ada = byBioguide.get("F000001")!;
  assert.deepEqual(ada.terms.map((t) => t.end), ["2021-01-03", "2023-01-03"]);
  assert.equal(ada.full, "Ada B. Adopt");
  assert.equal(lastTerm(byBioguide.get("F000007")!).type, "sen");
  assert.equal(byBioguide.get("F000003")!.fec.length, 0);
});

test("set: a member whose only term ended exactly 2021-01-03 is not in it; nor is one with a bioguide row", () => {
  const set = formerMemberSet(listings, WITH_ROWS).map((m) => m.bioguide);
  assert.ok(!set.includes("F000009"), "Carl Cross's last term ended 2021-01-03");
  assert.ok(!set.includes("F000010"), "Hana Hasrow has a row");
  assert.ok(set.includes("F000001"), "a member with one term ending 2021-01-03 and a later one is in it");
  assert.equal(set.length, 9);
});

test("adopt: one plain stub claims, its office agrees", () => {
  const e = plan().get("F000001")!;
  assert.equal(e.cls, "adopt");
  assert.equal(e.official_id, "00000000-0000-0000-0000-000000000001");
  assert.equal(e.expected_live, "H0TX01001");
  assert.equal(e.chamber, "House");
  assert.deepEqual([e.state, e.district, e.term_start, e.term_end], ["TX", 1, "2021-01-03", "2023-01-03"]);
});

test("insert: no claimant; and a member the dataset lists no FEC id for", () => {
  const p = plan();
  assert.equal(p.get("F000002")!.cls, "insert");
  assert.equal(p.get("F000002")!.reason, "no row claims a listed id");
  assert.equal(p.get("F000003")!.cls, "insert");
  assert.equal(p.get("F000003")!.reason, "the dataset lists no FEC id");
  assert.equal(p.get("F000003")!.official_id, null);
});

test("hold_multi: two stubs claim, both named, and the one holding the last chamber's id is marked", () => {
  const e = plan().get("F000004")!;
  assert.equal(e.cls, "hold_multi");
  assert.deepEqual(e.claimants.map((c) => [c.id, c.live, c.fec_election_yr, c.holds_last_chamber_id]), [
    ["00000000-0000-0000-0000-000000000041", "H0NY04004", 2022, false],
    ["00000000-0000-0000-0000-000000000042", "S0NY04004", 2024, true],
  ]);
  assert.match(e.reason, /000041.*000042/);
  assert.equal(e.official_id, null, "a hold names no row to write");
});

test("hold_not_stub: an elected claimant; a stub with a plum_id", () => {
  const p = plan();
  assert.equal(p.get("F000005")!.cls, "hold_not_stub");
  assert.match(p.get("F000005")!.reason, /tier elected/);
  assert.equal(p.get("F000006")!.cls, "hold_not_stub");
  assert.match(p.get("F000006")!.reason, /plum_id/);
});

test("hold_not_stub: a retired claim, is_synthetic, a live id not listed for the member", () => {
  const ada = "00000000-0000-0000-0000-000000000001";
  const without = ROWS.filter((r) => r.id !== ada);
  const retired = plan([...without, stub(ada, "H0TX01001", "Candidate for Representative", 2024, { merged_fec_candidate_ids: ["H0XX00000"] })]);
  assert.equal(retired.get("F000001")!.cls, "hold_not_stub");
  const synthetic = plan([...without, { ...stub(ada, "H0TX01001", "Candidate for Representative", 2024), is_synthetic: true }]);
  assert.equal(synthetic.get("F000001")!.cls, "hold_not_stub");
  const viaPrior = plan([...without, stub(ada, "H0ZZ55555", "Candidate for Representative", 2024, { prior_fec_candidate_ids: ["H0TX01001"] })]);
  assert.equal(viaPrior.get("F000001")!.cls, "hold_not_stub");
  assert.match(viaPrior.get("F000001")!.reason, /not listed/);
});

test("hold_office: an H-id stub on a member whose last term is the Senate", () => {
  const e = plan().get("F000007")!;
  assert.equal(e.cls, "hold_office");
  assert.match(e.reason, /H0MO07007.*Senate/);
});

test("hold_cross_bioguide: an id two bioguides list; a claimant carrying another bioguide", () => {
  const p = plan();
  const e = p.get("F000008")!;
  assert.equal(e.cls, "hold_cross_bioguide");
  assert.match(e.reason, /H0AZ08008 also listed for F000009/);
  // A claimant row carrying a bioguide is someone else's: the member has none.
  const ada = "00000000-0000-0000-0000-000000000001";
  const bound = plan([...ROWS.filter((r) => r.id !== ada), stub(ada, "H0TX01001", "Candidate for Representative", 2024, { congress_gov: "Z000001" })]);
  assert.equal(bound.get("F000001")!.cls, "hold_cross_bioguide");
});

test("F5: fec_election_yr 2026 marks a current-cycle adopt; 2024 does not", () => {
  assert.equal(CURRENT_CYCLE_FLOOR, 2026);
  const p = plan();
  assert.equal(p.get("F000011")!.cls, "adopt");
  assert.equal(p.get("F000011")!.current_cycle, true);
  assert.equal(p.get("F000011")!.fec_election_yr, 2026);
  assert.equal(p.get("F000001")!.current_cycle, false);
});

test("F5: a 2026 or later year on a stub minted from an older cycle's file is not current-cycle (the Rubio / Vance / Sasse shape)", () => {
  assert.equal(isCurrentCycleStub({ fec_election_yr: 2028, fec_cycle: 2024 }), false, "a sitting senator in cn24, the seat's next election");
  assert.equal(isCurrentCycleStub({ fec_election_yr: 2106, fec_cycle: 2024 }), false, "a typo year");
  assert.equal(isCurrentCycleStub({ fec_election_yr: 2026, fec_cycle: null }), false, "an IE-minted stub carries no cycle");
  assert.equal(isCurrentCycleStub({ fec_election_yr: 2026, fec_cycle: 2026 }), true);
  const cyd = "00000000-0000-0000-0000-000000000011";
  const old = plan([...ROWS.filter((r) => r.id !== cyd), stub(cyd, "H0GA11011", "Candidate for Representative", 2026, {}, 2024)]);
  assert.equal(old.get("F000011")!.cls, "adopt");
  assert.equal(old.get("F000011")!.current_cycle, false);
});

test("hold_current_candidate: an F5 stub promotion pairs today is held; a paired former stub still adopts", () => {
  const set = formerMemberSet(listings, WITH_ROWS);
  const paired = new Set(["00000000-0000-0000-0000-000000000011", "00000000-0000-0000-0000-000000000001"]);
  const p = new Map(planFormerMembers(set, listings, ROWS, paired).map((e) => [e.bioguide, e]));
  assert.equal(p.get("F000011")!.cls, "hold_current_candidate");
  assert.equal(p.get("F000011")!.official_id, null, "a hold names no row to write");
  assert.equal(p.get("F000001")!.cls, "adopt", "a former adopt leaves the candidate side, so its pairing ends with it");
});

test("every member of the set lands in exactly one class", () => {
  const set = formerMemberSet(listings, WITH_ROWS);
  const out = planFormerMembers(set, listings, ROWS);
  assert.equal(out.length, set.length);
  assert.deepEqual(classCounts(out), {
    hold_cross_bioguide: 1, hold_multi: 1, hold_not_stub: 2, hold_office: 1, hold_current_candidate: 0, adopt: 2, insert: 2,
  });
});

test("the result does not change when the rows are read in reverse id order", () => {
  const forward = planFormerMembers(formerMemberSet(listings, WITH_ROWS), listings, ROWS);
  const reversed = [...ROWS].sort((a, b) => (a.id < b.id ? 1 : -1));
  const reversedListings: FeedMember[] = [...listings].reverse();
  assert.deepEqual(planFormerMembers(formerMemberSet(reversedListings, WITH_ROWS), reversedListings, reversed), forward);
  assert.ok(forward.length > 0);
});

test("district_name is officials.ts' form: numbered House seats only", () => {
  assert.equal(districtName({ type: "rep", start: "", end: "", state: "TX", district: 7, party: null }), "District 7");
  assert.equal(districtName({ type: "rep", start: "", end: "", state: "AK", district: 0, party: null }), null);
  assert.equal(districtName({ type: "sen", start: "", end: "", state: "AK", district: null, party: null }), null);
});

test("name collision: the census's classes for every other row either key finds", () => {
  const idx = buildNameIndex([
    { id: "a", full_name: "Ada B. Adopt", first_name: "Ada", last_name: "Adopt", tier: "candidate", is_active: true, bioguide: false, plum_id: false },
    { id: "b", full_name: "ADA ADOPT", first_name: null, last_name: null, tier: "elected", is_active: true, bioguide: false, plum_id: true },
    { id: "c", full_name: "Ada Adopt", first_name: "Ada", last_name: "Adopt", tier: "elected", is_active: true, bioguide: true, plum_id: false },
  ]);
  const ada = { full: "Ada B. Adopt", first: "Ada", last: "Adopt" };
  assert.equal(nameCollisionClass(ada, "a", idx), "sitting member + plum_id row");
  assert.equal(nameCollisionClass(ada, null, idx), "sitting member + candidate stub + plum_id row");
  assert.equal(nameCollisionClass({ full: "Nobody Here", first: "Nobody", last: "Here" }, null, idx), "—");
});
