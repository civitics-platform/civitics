/**
 * FIX-1464 (cc-344 Item 1, cc-349 R3′, cc-415 F1–F3) — the former-members
 * planner: the set and the six classes; a stub's year and cycle decide
 * nothing; R2′ (two or more stubs); a plum_id stub and the reviewed list; PLUM's
 * facts; H4's role line (cc-426). Pure, one
 * fixture (`__fixtures__/legislators-former-members.json`) and hand-built
 * `officials` rows; no database, no network.
 *
 * Runs via:  tsx --test src/pipelines/congress/former-members.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildNameIndex,
  CANDIDATE_ROLE_OF,
  classCounts,
  districtName,
  FORMER_CLASSES,
  formerMemberSet,
  lastTerm,
  nameCollisionClass,
  parseLegislatorTerms,
  planFormerMembers,
  roleLineFor,
  type ClaimRow,
  type FeedMember,
  type PlanEntry,
} from "./former-members";
import { fecOfficePrefixFor } from "../fec-bulk/electable-role";
import {
  FORMER_REVIEWED_COLUMNS,
  FORMER_REVIEWED_FILE_NAME,
  FORMER_REVIEWED_FORMAT,
  FormerReviewedListError,
  parseFormerReviewedList,
  reviewedVerdictFor,
  type FormerReviewedLine,
} from "./former-members-reviewed";
import { parsePlumDataset, plumFactFor, renderPlumFact, splitPositionAgency } from "./former-members-plum";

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

test("R2′ (cc-415 F1): two stubs, one holding the last chamber's id — adopt it; the other is a sibling, named, never written", () => {
  const e = plan().get("F000004")!;
  assert.equal(e.cls, "adopt");
  assert.deepEqual(e.claimants.map((c) => [c.id, c.live, c.fec_election_yr, c.holds_last_chamber_id]), [
    ["00000000-0000-0000-0000-000000000041", "H0NY04004", 2022, false],
    ["00000000-0000-0000-0000-000000000042", "S0NY04004", 2024, true],
  ]);
  assert.equal(e.official_id, "00000000-0000-0000-0000-000000000042");
  assert.equal(e.expected_live, "S0NY04004");
  assert.equal(e.expected_plum, null);
  assert.deepEqual(e.siblings, [{ id: "00000000-0000-0000-0000-000000000041", live: "H0NY04004", updated_at: null }]);
  assert.match(e.reason, /000042 holds S0NY04004 \(the last chamber's id\); not written: .*000041 H0NY04004/);
});

test("hold_not_stub: an elected claimant; a stub with a plum_id and no reviewed line", () => {
  const p = plan();
  assert.equal(p.get("F000005")!.cls, "hold_not_stub");
  assert.match(p.get("F000005")!.reason, /tier elected/);
  assert.equal(p.get("F000006")!.cls, "hold_not_stub");
  assert.equal(p.get("F000006")!.reason, "00000000-0000-0000-0000-000000000006: carries a plum_id, not reviewed");
  assert.deepEqual(p.get("F000006")!.claimants.map((c) => c.plum_id), ["usplum-1"]);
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

test("R3′: a stub minted from the 2026 file for a 2026 election is adopt, and its entry carries no current-cycle mark", () => {
  const e = plan().get("F000011")!;
  assert.equal(e.cls, "adopt");
  assert.equal(e.official_id, "00000000-0000-0000-0000-000000000011");
  assert.equal(e.expected_live, "H0GA11011");
  assert.deepEqual([e.fec_election_yr, e.fec_cycle], [2026, 2026], "the year and cycle ride as facts");
  assert.ok(!("current_cycle" in e), "no current-cycle field on a plan entry");
  const all = [...plan().values()];
  assert.equal(all.length, 9);
  assert.ok(all.every((x) => !("current_cycle" in x)), "nor on any other entry");
});

test("R3′: the year and cycle decide nothing — the Rubio / Vance / Sasse shape, a typo year, no cycle, a 2024 re-runner all adopt", () => {
  const cyd = "00000000-0000-0000-0000-000000000011";
  const without = ROWS.filter((r) => r.id !== cyd);
  for (const [yr, cycle] of [[2028, 2024], [2106, 2024], [2026, null], [2024, 2024], [null, null]] as Array<[number | null, number | null]>) {
    const e = plan([...without, stub(cyd, "H0GA11011", "Candidate for Representative", yr, {}, cycle)]).get("F000011")!;
    assert.equal(e.cls, "adopt", `yr ${yr} cycle ${cycle}`);
    assert.deepEqual([e.fec_election_yr, e.fec_cycle], [yr, cycle]);
  }
});

test("the seven classes, in their precedence order (cc-415 F5: adopt_after_release before adopt)", () => {
  assert.deepEqual([...FORMER_CLASSES], ["hold_cross_bioguide", "hold_multi", "hold_not_stub", "hold_office", "adopt_after_release", "adopt", "insert"]);
});

test("every member of the set lands in exactly one class", () => {
  const set = formerMemberSet(listings, WITH_ROWS);
  const out = planFormerMembers(set, listings, ROWS);
  assert.equal(out.length, set.length);
  assert.deepEqual(classCounts(out), {
    hold_cross_bioguide: 1, hold_multi: 0, hold_not_stub: 2, hold_office: 1, adopt_after_release: 0, adopt: 3, insert: 2,
  });
});

// ---------------------------------------------------------------------------
// cc-415 F1 (R2′) — two or more stubs, built inline
// ---------------------------------------------------------------------------

/** A former senator from OK, House then Senate, with the ids given (the last chamber's id is the S id for OK). */
function member(bioguide: string, fec: string[], last: Partial<FeedMember["terms"][number]> = {}): FeedMember {
  return {
    bioguide, first: "Test", last: "Member", full: `Test Member ${bioguide}`, fec, lis: null,
    terms: [
      { type: "rep", start: "2013-01-03", end: "2023-01-03", state: "OK", district: 2, party: "Republican" },
      { type: "sen", start: "2023-01-03", end: "2026-03-23", state: "OK", district: null, party: "Republican", ...last },
    ],
  };
}

const H = "00000000-0000-0000-0000-00000000a001";
const S = "00000000-0000-0000-0000-00000000a002";
const T = "00000000-0000-0000-0000-00000000a003";

function planOne(m: FeedMember, rows: ClaimRow[], reviewed: FormerReviewedLine[] = [], listings: FeedMember[] = [m]): PlanEntry {
  return planFormerMembers([m], listings, rows, reviewed)[0]!;
}

test("R2′: the adopt names every sibling with its live id and the updated_at it was read with", () => {
  const m = member("Z000001", ["H2OK02083", "S2OK00186"]);
  const e = planOne(m, [
    { ...stub(H, "H2OK02083", "Candidate for Representative", 2022), updated_at: "2026-12-01T00:00:00.000001Z" },
    stub(S, "S2OK00186", "Candidate for Senator", 2026),
  ]);
  assert.equal(e.cls, "adopt");
  assert.equal(e.official_id, S);
  assert.deepEqual(e.siblings, [{ id: H, live: "H2OK02083", updated_at: "2026-12-01T00:00:00.000001Z" }]);
});

test("R2′: two stubs with no last-chamber id, or two holding one, stay hold_multi with the condition named", () => {
  const none = planOne(member("Z000002", ["H2OK02083", "S2OK00186"]), [
    stub(H, "H2OK02083", "Candidate for Representative", 2022),
    stub(T, "H2OK03093", "Candidate for Representative", 2020, { prior_fec_candidate_ids: ["S2OK00186"] }),
  ]);
  assert.equal(none.cls, "hold_multi");
  assert.match(none.reason, /^no claimant holds the last chamber's id — /);
  assert.equal(none.official_id, null);
  assert.deepEqual(none.siblings, []);
  // Two S ids for OK: the dataset cannot say which is current (ambiguous), and both stubs hold one.
  const two = planOne(member("Z000003", ["S2OK00186", "S4OK00083"], { state: "TX" }), [
    stub(S, "S2OK00186", "Candidate for Senator", 2026),
    stub(T, "S4OK00083", "Candidate for Senator", 2020),
  ]);
  assert.equal(two.cls, "hold_multi");
  assert.match(two.reason, /^2 claimants hold a last chamber's id — /);
});

test("R2′: a sibling that carries a bioguide is the cross class, first", () => {
  const e = planOne(member("Z000004", ["H2OK02083", "S2OK00186"]), [
    stub(H, "H2OK02083", "Candidate for Representative", 2022, { congress_gov: "Q000009" }),
    stub(S, "S2OK00186", "Candidate for Senator", 2026),
  ]);
  assert.equal(e.cls, "hold_cross_bioguide");
  assert.match(e.reason, /bioguide Q000009/);
});

test("R2′: a sibling with a plum_id does not stop the adopt — the sibling is not written", () => {
  const e = planOne(member("Z000005", ["H2OK02083", "S2OK00186"]), [
    stub(H, "H2OK02083", "Candidate for Representative", 2022, { plum_id: "usplum-9361860f" }),
    stub(S, "S2OK00186", "Candidate for Senator", 2026),
  ]);
  assert.equal(e.cls, "adopt");
  assert.equal(e.official_id, S);
  assert.equal(e.expected_plum, null, "the adopted stub carries none");
  assert.deepEqual(e.siblings.map((s) => s.id), [H]);
  assert.deepEqual(e.claimants.map((c) => [c.id, c.plum_id]), [[H, "usplum-9361860f"], [S, null]]);
});

test("R2′: a sibling that is not candidate tier, or whose live id is not listed, holds; so does a last-chamber stub that fails the lone-stub test", () => {
  const m = member("Z000006", ["H2OK02083", "S2OK00186"]);
  const nomination = planOne(m, [
    { ...stub(H, "H2OK02083", "Representative", null), tier: "elected" },
    stub(S, "S2OK00186", "Candidate for Senator", 2026),
  ]);
  assert.equal(nomination.cls, "hold_multi");
  assert.match(nomination.reason, /^sibling .*a001 is tier elected, not candidate — /);
  const viaPrior = planOne(m, [
    stub(H, "H9ZZ99999", "Candidate for Representative", 2022, { prior_fec_candidate_ids: ["H2OK02083"] }),
    stub(S, "S2OK00186", "Candidate for Senator", 2026),
  ]);
  assert.equal(viaPrior.cls, "hold_multi");
  assert.match(viaPrior.reason, /^sibling .*a001's live id H9ZZ99999 is not listed for Z000006 — /);
  const plumPrimary = planOne(m, [
    stub(H, "H2OK02083", "Candidate for Representative", 2022),
    stub(S, "S2OK00186", "Candidate for Senator", 2026, { plum_id: "usplum-x" }),
  ]);
  assert.equal(plumPrimary.cls, "hold_multi");
  assert.match(plumPrimary.reason, /a002 holds the last chamber's id, but carries a plum_id, not reviewed — /);
});

// ---------------------------------------------------------------------------
// cc-415 F4 — FIX-1480's shape: a release, then an adopt
// ---------------------------------------------------------------------------

const X = "H2NJ13075";
const SON = "00000000-0000-0000-0000-00000000b001";
const DAD_S = "00000000-0000-0000-0000-00000000b002";
const DAD_H = "00000000-0000-0000-0000-00000000b003";

/** The father (House then Senate, NJ) and the son, who sits; prod's shape: the son's row holds the father's House id as a prior id. */
function menendez(sonFec: string[] = ["H2NJ08232"]): { dad: FeedMember; son: FeedMember } {
  const dad: FeedMember = {
    bioguide: "Z000639", first: "Robert", last: "Elder", full: "Robert Elder", fec: [X, "S6NJ00289"], lis: "S306",
    terms: [
      { type: "rep", start: "1993-01-05", end: "2006-01-17", state: "NJ", district: 13, party: "Democrat" },
      { type: "sen", start: "2019-01-03", end: "2024-08-20", state: "NJ", district: null, party: "Democrat" },
    ],
  };
  const son: FeedMember = {
    bioguide: "Z001226", first: "Robert", last: "Younger", full: "Robert Younger", fec: sonFec, lis: null,
    terms: [{ type: "rep", start: "2025-01-03", end: "2027-01-03", state: "NJ", district: 8, party: "Democrat" }],
  };
  return { dad, son };
}

function sonRow(extra: Record<string, unknown> = {}): ClaimRow {
  return {
    ...stub(SON, "H2NJ08232", "Representative", 2026, { congress_gov: "Z001226", prior_fec_candidate_ids: [X], ...extra }),
    tier: "elected",
  };
}

function planDad(rows: ClaimRow[], sonFec?: string[], reviewed: FormerReviewedLine[] = []): PlanEntry {
  const { dad, son } = menendez(sonFec);
  return planFormerMembers([dad], [dad, son], rows, reviewed)[0]!;
}

test("F4: the prod shape — the son's row gives up the prior id, the father's Senate stub is adopted, the id goes onto its prior ids", () => {
  const e = planDad([sonRow(), stub(DAD_S, "S6NJ00289", "Candidate for Senator", 2024)]);
  assert.equal(e.cls, "adopt_after_release");
  assert.deepEqual(e.release, { official_id: SON, fec_id: X, bioguide: "Z001226", live: "H2NJ08232", to: "adopted" });
  assert.deepEqual([e.official_id, e.expected_live, e.siblings], [DAD_S, "S6NJ00289", []]);
  assert.equal(e.reason, `release ${X} from ${SON} (bioguide Z001226, live H2NJ08232), then ${DAD_S} holds S6NJ00289; ${X} → ${DAD_S}'s prior ids`);
});

test("F4: a remaining claimant that already holds the id keeps it (the clone's shape plus prod's); R2′ names it a sibling", () => {
  const e = planDad([sonRow(), stub(DAD_S, "S6NJ00289", "Candidate for Senator", 2024), stub(DAD_H, X, "Candidate for Representative", 2020)]);
  assert.equal(e.cls, "adopt_after_release");
  assert.equal(e.release!.to, `kept:${DAD_H}`);
  assert.deepEqual(e.siblings.map((s) => s.id), [DAD_H]);
  // Two remaining claimants of the id: the release would leave two — hold.
  const two = planDad([
    sonRow(), stub(DAD_S, "S6NJ00289", "Candidate for Senator", 2024, { prior_fec_candidate_ids: [X] }),
    stub(DAD_H, X, "Candidate for Representative", 2020),
  ]);
  assert.equal(two.cls, "hold_cross_bioguide");
  assert.match(two.reason, new RegExp(`releasable ${SON}:${X}, but 2 other rows claim ${X}$`));
  assert.equal(two.release, null);
});

test("F4: every way it is not the only cross claim stays hold_cross_bioguide", () => {
  const dadS = stub(DAD_S, "S6NJ00289", "Candidate for Senator", 2024);
  const held = (e: PlanEntry, re?: RegExp): void => {
    assert.equal(e.cls, "hold_cross_bioguide");
    assert.equal(e.release, null);
    assert.equal(e.official_id, null);
    if (re) assert.match(e.reason, re);
  };
  // The id is the son's LIVE id, not a prior one.
  held(planDad([{ ...stub(SON, X, "Representative", 2026, { congress_gov: "Z001226" }), tier: "elected" }, dadS]), /claimed by .*b001 \(bioguide Z001226\)$/);
  // The son's row claims two of the father's ids.
  held(planDad([sonRow({ prior_fec_candidate_ids: [X, "S6NJ00289"] }), stub(DAD_S, "S6NJ00999", "Candidate for Senator", 2024, { prior_fec_candidate_ids: ["S6NJ00289"] })]));
  // The feed lists the id for the son too.
  held(planDad([sonRow(), dadS], ["H2NJ08232", X]), new RegExp(`${X} also listed for Z001226`));
  // A second row carrying a bioguide claims one of the father's ids.
  held(planDad([sonRow(), { ...stub(DAD_S, "S6NJ00289", "Senator", 2024, { congress_gov: "Z009999" }), tier: "elected" }]));
  // No other row claims the father's ids: nothing to adopt after the release.
  held(planDad([sonRow()]), /releasable .*b001:H2NJ13075, but no other row claims the member's ids$/);
  // The rest holds: the father's stub carries a plum_id no line reviews.
  held(planDad([sonRow(), stub(DAD_S, "S6NJ00289", "Candidate for Senator", 2024, { plum_id: "usplum-z" })]),
    /releasable .*b001:H2NJ13075, but without it hold_not_stub: .*b002: carries a plum_id, not reviewed$/);
  // The id is retired on the son's row: no claim, so no cross claim at all — the father's stub is a plain adopt.
  const retired = planDad([sonRow({ merged_fec_candidate_ids: [X] }), dadS]);
  assert.equal(retired.cls, "adopt");
  assert.equal(retired.release, null);
});

// ---------------------------------------------------------------------------
// cc-415 F2 — a plum_id on the stub, and the reviewed list
// ---------------------------------------------------------------------------

function line(verdict: FormerReviewedLine["verdict"], bioguide: string, fec: string, plum: string): FormerReviewedLine {
  return { line: 7, verdict, bioguide, fec_candidate_id: fec, plum_id: plum, evidence_url: "https://example.org/x", reviewed_on: "2026-12-13", note: "test" };
}

test("F2: a plum_id stub — no line holds; same_person adopts; not_same holds; a line naming another FEC id or plum_id holds", () => {
  const paul = "00000000-0000-0000-0000-000000000006";
  const p = (reviewed: FormerReviewedLine[]): PlanEntry => {
    const set = formerMemberSet(listings, WITH_ROWS);
    return planFormerMembers(set, listings, ROWS, reviewed).find((e) => e.bioguide === "F000006")!;
  };
  assert.equal(p([]).reason, `${paul}: carries a plum_id, not reviewed`);
  const same = p([line("same_person", "F000006", "H0FL06006", "usplum-1")]);
  assert.equal(same.cls, "adopt");
  assert.equal(same.official_id, paul);
  assert.equal(same.expected_plum, "usplum-1", "the apply asserts the plum_id it was reviewed with");
  const notSame = p([line("not_same", "F000006", "H0FL06006", "usplum-1")]);
  assert.equal(notSame.cls, "hold_not_stub");
  assert.equal(notSame.reason, `${paul}: carries a plum_id, reviewed: another person`);
  assert.equal(p([line("hold", "F000006", "H0FL06006", "usplum-1")]).reason, `${paul}: carries a plum_id, reviewed: hold`);
  for (const other of [
    line("same_person", "F000006", "H0FL06999", "usplum-1"),
    line("same_person", "F000006", "H0FL06006", "usplum-2"),
    line("same_person", "F000001", "H0FL06006", "usplum-1"),
  ]) {
    const e = p([other]);
    assert.equal(e.cls, "hold_not_stub", `${other.bioguide} ${other.fec_candidate_id} ${other.plum_id}`);
    assert.equal(e.reason, `${paul}: carries a plum_id, not reviewed`);
  }
  // A same_person line passes only the plum_id test: the rest of the lone-stub test still holds
  // (a retired claim here); a role held alone is H4's role line (cc-426), below.
  const retired = planFormerMembers(formerMemberSet(listings, WITH_ROWS), listings,
    [...ROWS.filter((r) => r.id !== paul), stub(paul, "H0FL06006", "Candidate for Representative", 2024, { plum_id: "usplum-1", merged_fec_candidate_ids: ["H0XX00000"] })],
    [line("same_person", "F000006", "H0FL06006", "usplum-1")]).find((e) => e.bioguide === "F000006")!;
  assert.equal(retired.cls, "hold_not_stub");
  assert.equal(retired.reason, `${paul}: carries a retired claim`);
  // cc-415 held Long's shape on its role; cc-426 H4 adopts it with a role line.
  const longShape = planFormerMembers(formerMemberSet(listings, WITH_ROWS), listings,
    [...ROWS.filter((r) => r.id !== paul), stub(paul, "H0FL06006", "Candidate for Senator", 2024, { plum_id: "usplum-1" })],
    [line("same_person", "F000006", "H0FL06006", "usplum-1")]).find((e) => e.bioguide === "F000006")!;
  assert.equal(longShape.cls, "adopt");
  assert.deepEqual(longShape.role_fix, { from: "Candidate for Senator", to: "Candidate for Representative" });
});

test("F2: the list's parser — a good file, a malformed line, an unknown verdict, a header-only file", () => {
  const head = [`# format: ${FORMER_REVIEWED_FORMAT}`, "# a comment", FORMER_REVIEWED_COLUMNS.join("\t")];
  const good = [...head,
    ["same_person", "B001311", "H0NC09187", "usplum-f61b2cc594e321a31fa714f0403140952a38a817", "https://www.opensanctions.org/entities/usplum-f61b/", "2026-12-14", "Craig 2026-12-14"].join("\t"),
    "",
    ["not_same", "L000576", "H0MO07113", "usplum-5ac4", "", "2026-12-14", "another Billy Long"].join("\t"),
  ].join("\n") + "\n";
  const lines = parseFormerReviewedList(good);
  assert.deepEqual(lines.map((l) => [l.line, l.verdict, l.bioguide, l.fec_candidate_id]), [
    [4, "same_person", "B001311", "H0NC09187"],
    [6, "not_same", "L000576", "H0MO07113"],
  ]);
  assert.equal(reviewedVerdictFor(lines, "B001311", "H0NC09187", "usplum-f61b2cc594e321a31fa714f0403140952a38a817"), "same_person");
  assert.equal(reviewedVerdictFor(lines, "B001311", null, "usplum-f61b2cc594e321a31fa714f0403140952a38a817"), null);
  assert.deepEqual(parseFormerReviewedList(head.join("\n") + "\n"), [], "the list lands with its header and no line");
  const bad = (text: string, re: RegExp) => assert.throws(() => parseFormerReviewedList(text, "x.tsv"), (e: unknown) => e instanceof FormerReviewedListError && re.test(e.message));
  bad([...head, "same_person\tB001311\tH0NC09187\tusplum-1\thttps://x\t2026-12-14"].join("\n"), /x\.tsv line 4: 6 cells, not 7/);
  bad([...head, "maybe\tB001311\tH0NC09187\tusplum-1\thttps://x\t2026-12-14\tn"].join("\n"), /line 4: verdict 'maybe' is not same_person, not_same, hold/);
  bad([...head, "same_person\tB001311\tH0NC09187\tusplum-1\t\t2026-12-14\tn"].join("\n"), /a same_person line needs an evidence_url/);
  bad([...head, "hold\tB001311\tH0NC09187\tusplum-1\t\t2026-02-30\tn"].join("\n"), /reviewed_on '2026-02-30'/);
  bad([...head, "hold\tbishop\tH0NC09187\tusplum-1\t\t2026-12-14\tn"].join("\n"), /bioguide 'bishop'/);
  bad(["# format: former-members-reviewed/0", ...head.slice(1)].join("\n"), /line 1: the first line must be/);
  bad([...head, "hold\tB001311\tH0NC09187\tusplum-1\t\t2026-12-14\tn", "not_same\tB001311\tH0NC09187\tusplum-1\t\t2026-12-14\tn"].join("\n"), /line 5: .* named on line 4 already/);
});

test("F2: the committed list parses to Craig's eight same_person verdicts of 2026-12-15 (cc-428)", () => {
  const text = readFileSync(join(__dirname, FORMER_REVIEWED_FILE_NAME), "utf8");
  assert.deepEqual(
    parseFormerReviewedList(text).map((l) => [l.verdict, l.bioguide, l.fec_candidate_id, l.plum_id, l.reviewed_on]),
    [
      ["same_person", "B001311", "H0NC09187", "usplum-f61b2cc594e321a31fa714f0403140952a38a817", "2026-12-15"],
      ["same_person", "C001135", "H2OR05209", "Q115522128", "2026-12-15"],
      ["same_person", "H001080", "H8NM01331", "Q54860790", "2026-12-15"],
      ["same_person", "L000576", "H0MO07113", "usplum-5ac499b92644d5c7c7eceaaf6ad98abb6bd54fb4", "2026-12-15"],
      ["same_person", "L000594", "S0GA00526", "Q76570207", "2026-12-15"],
      ["same_person", "M001185", "H2NY22139", "Q2262244", "2026-12-15"],
      ["same_person", "M001221", "H2NY19127", "Q6758333", "2026-12-15"],
      ["same_person", "W000823", "H8FL06148", "Q55386653", "2026-12-15"],
    ],
  );
});

// ---------------------------------------------------------------------------
// cc-426 H4 — a stub held on its role alone: the role line
// ---------------------------------------------------------------------------

/** A former House member (MO-7), House only. */
function houseMember(bioguide: string, fec: string[]): FeedMember {
  return {
    bioguide, first: "Test", last: "House", full: `Test House ${bioguide}`, fec, lis: null,
    terms: [{ type: "rep", start: "2011-01-05", end: "2023-01-03", state: "MO", district: 7, party: "Republican" }],
  };
}

const LONG = "00000000-0000-0000-0000-00000000c001";
const LONG_PLUM = "usplum-5ac499b92644d5c7c7eceaaf6ad98abb6bd54fb4";

test("H4: CANDIDATE_ROLE_OF is ROLE_TO_OFFICE's; roleLineFor fits only a chamber's candidate role on the other chamber's id", () => {
  assert.equal(fecOfficePrefixFor(CANDIDATE_ROLE_OF.H), "H");
  assert.equal(fecOfficePrefixFor(CANDIDATE_ROLE_OF.S), "S");
  assert.deepEqual(roleLineFor("Candidate for Senator", "H0MO07113"), { from: "Candidate for Senator", to: "Candidate for Representative" });
  assert.deepEqual(roleLineFor("Candidate for Representative", "S4IA00103"), { from: "Candidate for Representative", to: "Candidate for Senator" });
  for (const [role, live] of [
    ["Candidate for Senator", "S2MO00726"], // agrees
    ["Candidate for President", "H0MO07113"], // maps to P
    ["Candidate for Senator", "P00012345"], // a P id
    ["Senator", "H0MO07113"], // a sitting role, not a candidate role
    ["State Senator", "H0MO07113"], // not in the map
    ["Candidate for Senator ", "H0MO07113"], // not the exact string
    [null, "H0MO07113"],
    ["Candidate for Senator", null],
  ] as Array<[string | null, string | null]>) {
    assert.equal(roleLineFor(role, live), null, `${role} on ${live}`);
  }
});

test("H4: Long's shape — with a same_person line, adopt with role_fix; with none, the earlier check wins", () => {
  const m = houseMember("Z000576", ["H0MO07113"]);
  const row = stub(LONG, "H0MO07113", "Candidate for Senator", 2022, { plum_id: LONG_PLUM });
  const reviewed = planOne(m, [row], [line("same_person", "Z000576", "H0MO07113", LONG_PLUM)]);
  assert.equal(reviewed.cls, "adopt");
  assert.deepEqual([reviewed.official_id, reviewed.expected_live, reviewed.expected_plum], [LONG, "H0MO07113", LONG_PLUM]);
  assert.deepEqual(reviewed.role_fix, { from: "Candidate for Senator", to: "Candidate for Representative" });
  assert.equal(reviewed.reason, `${LONG} holds H0MO07113; role line 'Candidate for Senator' → 'Candidate for Representative'`);
  const unreviewed = planOne(m, [row]);
  assert.equal(unreviewed.cls, "hold_not_stub");
  assert.equal(unreviewed.reason, `${LONG}: carries a plum_id, not reviewed`);
  assert.equal(unreviewed.role_fix, null);
  const notSame = planOne(m, [row], [line("not_same", "Z000576", "H0MO07113", LONG_PLUM)]);
  assert.deepEqual([notSame.cls, notSame.reason, notSame.role_fix], ["hold_not_stub", `${LONG}: carries a plum_id, reviewed: another person`, null]);
});

test("H4: a President role, a role the map lacks, a sitting role or a P id stays held on the role as today", () => {
  const roleHeld = (e: PlanEntry, role: string, live: string): void => {
    assert.equal(e.cls, "hold_not_stub", `${role} on ${live}`);
    assert.equal(e.reason, `${LONG}: role '${role}' may not hold its live id ${live}`);
    assert.equal(e.role_fix, null);
  };
  const m = houseMember("Z000577", ["H0MO07113", "P00012345"]);
  for (const role of ["Candidate for President", "State Senator", "Senator"]) {
    roleHeld(planOne(m, [stub(LONG, "H0MO07113", role, 2022)]), role, "H0MO07113");
  }
  roleHeld(planOne(m, [stub(LONG, "P00012345", "Candidate for Senator", 2022)]), "Candidate for Senator", "P00012345");
  roleHeld(planOne(m, [stub(LONG, "P00012345", "Candidate for Representative", 2022)]), "Candidate for Representative", "P00012345");
});

test("H4: a live id not listed is held on that; the last term in the other chamber than the live id is hold_office", () => {
  // The role disagrees too, but the listed-id check comes first.
  const notListed = planOne(houseMember("Z000578", ["H0MO07113"]), [stub(LONG, "H0MO07999", "Candidate for Senator", 2022, { prior_fec_candidate_ids: ["H0MO07113"] })]);
  assert.equal(notListed.cls, "hold_not_stub");
  assert.equal(notListed.reason, `${LONG}: live id H0MO07999 is not listed for Z000578`);
  assert.equal(notListed.role_fix, null);
  // A former senator (last term Senate) whose one stub is 'Candidate for Senator' on his listed House id: the role
  // line fits, the class is decided as if the role agreed, and the office test holds it.
  const office = planOne(member("Z000579", ["H2OK02083"]), [stub(LONG, "H2OK02083", "Candidate for Senator", 2022)]);
  assert.equal(office.cls, "hold_office");
  assert.match(office.reason, /holds H2OK02083 live; the last term is Senate$/);
  assert.equal(office.role_fix, null, "a hold carries no role line");
  // The other direction: 'Candidate for Representative' on the Senate id of a former senator adopts with a role line.
  const reverse = planOne(member("Z000580", ["S2OK00186"]), [stub(LONG, "S2OK00186", "Candidate for Representative", 2026)]);
  assert.equal(reverse.cls, "adopt");
  assert.deepEqual(reverse.role_fix, { from: "Candidate for Representative", to: "Candidate for Senator" });
});

test("H4: a row whose role agrees carries no role_fix; R2′'s last-chamber stub may carry one, its sibling never", () => {
  const agrees = planOne(houseMember("Z000581", ["H0MO07113"]), [stub(LONG, "H0MO07113", "Candidate for Representative", 2022)]);
  assert.deepEqual([agrees.cls, agrees.role_fix, agrees.reason], ["adopt", null, `${LONG} holds H0MO07113`]);
  const r2 = planOne(member("Z000582", ["H2OK02083", "S2OK00186"]), [
    stub(H, "H2OK02083", "Candidate for Senator", 2022), // a sibling with a disagreeing role: not tested, not written
    stub(S, "S2OK00186", "Candidate for Representative", 2026),
  ]);
  assert.equal(r2.cls, "adopt");
  assert.equal(r2.official_id, S);
  assert.deepEqual(r2.role_fix, { from: "Candidate for Representative", to: "Candidate for Senator" });
  assert.deepEqual(r2.siblings.map((s) => s.id), [H]);
  assert.match(r2.reason, /a002 holds S2OK00186 \(the last chamber's id\); role line 'Candidate for Representative' → 'Candidate for Senator'; not written: .*a001 H2OK02083$/);
  // FIX-1480's shape: the adopt after the release carries the role line through.
  const dad = planDad([sonRow(), stub(DAD_S, "S6NJ00289", "Candidate for Representative", 2024)]);
  assert.equal(dad.cls, "adopt_after_release");
  assert.deepEqual(dad.role_fix, { from: "Candidate for Representative", to: "Candidate for Senator" });
});

// ---------------------------------------------------------------------------
// cc-415 F3 — PLUM's facts, from the file's shape
// ---------------------------------------------------------------------------

test("F3: PLUM's facts — the person, each occupancy's title and agency, and an id the file does not hold", () => {
  const ftm = [
    { id: "usplum-p1", schema: "Person", properties: { name: ["JAMES BISHOP"], position: ["X, Y"] } },
    { id: "usplum-pos1", schema: "Position", properties: { name: ["UNITED STATES ATTORNEY, NORTH CAROLINA, MIDDLE DISTRICT, DEPARTMENT OF JUSTICE"] } },
    { id: "usplum-o1", schema: "Occupancy", properties: { holder: ["usplum-p1"], post: ["usplum-pos1"], status: ["current"], startDate: ["2026-06-04"] } },
    { id: "usplum-p2", schema: "Person", properties: { name: ["Nobody Occupied"], position: ["DEPUTY, OFFICE OF THINGS"] } },
  ].map((e) => JSON.stringify(e)).join("\n") + "\nnot json\n";
  const ds = parsePlumDataset(ftm, { version: "20261213001206-lbt", last_change: "2026-10-12T11:00:35" });
  assert.deepEqual(splitPositionAgency("SECRETARY OF THE DEPARTMENT OF HOMELAND SECURITY, DEPARTMENT OF HOMELAND SECURITY"),
    { title: "SECRETARY OF THE DEPARTMENT OF HOMELAND SECURITY", agency: "DEPARTMENT OF HOMELAND SECURITY" });
  assert.deepEqual(splitPositionAgency("NO AGENCY"), { title: "NO AGENCY", agency: null });
  const f = plumFactFor("usplum-p1", ds);
  assert.deepEqual(f, {
    plum_id: "usplum-p1", found: true, name: "JAMES BISHOP",
    positions: [{ title: "UNITED STATES ATTORNEY, NORTH CAROLINA, MIDDLE DISTRICT", agency: "DEPARTMENT OF JUSTICE", status: "current", start: "2026-06-04", end: null }],
  });
  assert.equal(renderPlumFact(f, ds), "usplum-p1: JAMES BISHOP — UNITED STATES ATTORNEY, NORTH CAROLINA, MIDDLE DISTRICT / DEPARTMENT OF JUSTICE (current, from 2026-06-04)");
  assert.equal(renderPlumFact(plumFactFor("usplum-p2", ds), ds), "usplum-p2: Nobody Occupied — DEPUTY / OFFICE OF THINGS", "no occupancy: the person's own position");
  assert.equal(renderPlumFact(plumFactFor("usplum-gone", ds), ds), "usplum-gone: not in the dataset (20261213001206-lbt)");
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

test("cc-482 D: a governor's row is no collision: neither resolver reads it", () => {
  const governor = { id: "g", full_name: "Mike Braun", first_name: null, last_name: "Braun", tier: "elected", is_active: true, bioguide: false, plum_id: false, source: "wikidata_governors" };
  assert.equal(nameCollisionClass({ full: "Mike Braun", first: "Mike", last: "Braun" }, null, buildNameIndex([governor])), "—");
});
