/**
 * cc-486 — which candidate → member merges run unattended, which are held, and
 * what a line of promotions-reviewed.tsv does to each. Made members throughout;
 * no database and no network.
 *
 * Runs via:  tsx --test src/pipelines/congress/promotions-reviewed.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  planPromotions,
  PROMOTION_CAP,
  promotionsBlock,
  promotionsFailedBlock,
  PROMOTIONS_LISTED,
  runCandidateToElectedPromotion,
  selectPromotionPairs,
  type CandidateInput,
  type ElectedInput,
  type PromotionPlan,
} from "./promote-candidates";
import {
  loadPromotionsReviewed,
  parsePromotionsReviewed,
  PROMOTIONS_REVIEWED_COLUMNS,
  PROMOTIONS_REVIEWED_FORMAT,
} from "./promotions-reviewed";
import type { Listing } from "./legislator-ids";

// ── made members ────────────────────────────────────────────────────────────

const pad = (n: number, w: number) => String(n).padStart(w, "0");
const bio = (n: number) => `X${pad(n, 6)}`;
const fecId = (n: number) => `H6OH${pad(n, 5)}`;

/** Member n, as the night's Congress.gov insert left the row: no FEC id. */
function member(n: number, over: Partial<ElectedInput> = {}): ElectedInput {
  return {
    id: `m${pad(n, 3)}`, full_name: `Made Member${pad(n, 3)}`, role_title: "Representative",
    state_short: "OH", fec_candidate_id: null, bioguide: bio(n), ...over,
  };
}
/** The same person's candidate row, under the same name unless told otherwise. */
function stub(n: number, over: Partial<CandidateInput> = {}): CandidateInput {
  return {
    id: `c${pad(n, 3)}`, full_name: `Made Member${pad(n, 3)}`, role_title: "Candidate for Representative",
    state: "OH", fec_candidate_id: fecId(n), ...over,
  };
}
function listed(n: number, fec: string[] = [fecId(n)], over: Partial<Listing> = {}): Listing {
  return { bioguide: bio(n), name: `Made Member${pad(n, 3)}`, fec, currentType: "rep", state: "OH", district: 1, ...over };
}
const dataset = (...ls: Listing[]) => new Map(ls.map((l) => [l.bioguide, l]));

const HEAD = `# format: ${PROMOTIONS_REVIEWED_FORMAT}\n${PROMOTIONS_REVIEWED_COLUMNS.join("\t")}\n`;
const URL = "https://www.fec.gov/data/candidate/H6OH00001/";
const row = (verdict: string, n: number, fec = fecId(n), url = URL) => [verdict, bio(n), fec, url, "2027-01-06", "Craig 2027-01-06"].join("\t") + "\n";
const reviewed = (...lines: string[]) => parsePromotionsReviewed(HEAD + lines.join(""));

function plan(
  ns: number[],
  ls: Listing[] | "failed",
  lines: string[] = [],
  over: { elected?: ElectedInput[]; candidates?: CandidateInput[]; text?: string } = {},
): PromotionPlan {
  return planPromotions({
    electedRows: over.elected ?? ns.map((n) => member(n)),
    candidateRows: over.candidates ?? ns.map((n) => stub(n)),
    datasetKey: true,
    ...(ls === "failed" ? { listingError: "Failed to fetch: 503" } : { listing: dataset(...ls) }),
    reviewed: over.text === undefined ? reviewed(...lines) : parsePromotionsReviewed(over.text),
  });
}
const bios = (ps: Array<{ bioguide: string | null }>) => ps.map((p) => p.bioguide);

// ── M1: confirmed ───────────────────────────────────────────────────────────

test("M1: both keys agree → confirmed by the dataset, and it runs", () => {
  const p = plan([1], [listed(1)]);
  assert.deepEqual(bios(p.toPromote), [bio(1)]);
  assert.equal(p.toPromote[0]!.reason, "name_key");
  assert.equal(p.toPromote[0]!.confirmedBy, "dataset");
  assert.deepEqual(p.decision.held, []);
});

test("M1: the dataset key alone (FEC spells the name another way) → confirmed, and it runs", () => {
  const p = plan([1], [listed(1)], [], { candidates: [stub(1, { full_name: "M Member" })] });
  assert.deepEqual(bios(p.toPromote), [bio(1)]);
  assert.equal(p.toPromote[0]!.reason, "dataset_key");
  assert.equal(p.toPromote[0]!.confirmedBy, "dataset");
});

test("M1: every pair the dataset agreed with before cc-486 still runs — two rows on the current id, one of them the name's", () => {
  const twin = stub(1, { id: "c-twin", full_name: "Another Spelling" });
  const p = plan([1], [listed(1)], [], { candidates: [stub(1), twin] });
  assert.equal(p.selection.dataset_ambiguous, 1);
  assert.deepEqual(p.toPromote.map((x) => x.candidateId), ["c001"]);
});

// ── M2: held ────────────────────────────────────────────────────────────────

const HOLDS: Array<[string, Listing[], RegExp]> = [
  ["the dataset does not list the member", [], /does not list the member/],
  ["it lists the member with no FEC id", [listed(1, [])], /lists no FEC id/],
  ["it lists ids for the other office only", [listed(1, ["S6OH00001"])], /no id for this office \(S6OH00001\)/],
  ["it lists two ids and cannot say which is current", [listed(1, [fecId(1), "H4OH00009"], { district: 7 })], /does not say which id is current \(H4OH00009, H6OH00001\)/],
  ["its current id is another, held by no candidate row", [listed(1, ["H6OH00777"])], /current id is H6OH00777/],
];
for (const [label, ls, why] of HOLDS) {
  test(`M2: the name key alone, ${label} → held, and a confirmed pair beside it still runs`, () => {
    const p = plan([1, 2], [...ls, listed(2)]);
    assert.deepEqual(bios(p.toPromote), [bio(2)]);
    assert.deepEqual(bios(p.decision.held), [bio(1)]);
    assert.match(p.decision.held[0]!.why, why);
    assert.deepEqual(p.decision.refused, []);
  });
}

test("M2: the dataset could not be fetched → every name pair is held, none runs", () => {
  const p = plan([1, 2], "failed");
  assert.equal(p.listingUnavailable, true);
  assert.deepEqual(p.toPromote, []);
  assert.deepEqual(bios(p.decision.held), [bio(1), bio(2)]);
  assert.match(p.decision.held[0]!.why, /was not read/);
  // The pairs are found as before: it is the decision that holds them.
  assert.equal(selectPromotionPairs([member(1)], [stub(1)]).pairs.length, 1);
});

test("M3: a held pair runs the night the dataset lists its id, with nobody acting", () => {
  assert.deepEqual(bios(plan([1], []).decision.held), [bio(1)]);
  assert.deepEqual(bios(plan([1], [listed(1)]).toPromote), [bio(1)]);
});

test("M2: thirty confirmed and ten held → 25 run, 5 deferred, 10 held", () => {
  // The held ten come first by name, so any place they took would show.
  const held = Array.from({ length: 10 }, (_, i) => i + 1);
  const confirmed = Array.from({ length: 30 }, (_, i) => i + 11);
  const p = plan([...held, ...confirmed], confirmed.map((n) => listed(n)));
  assert.equal(PROMOTION_CAP, 25);
  assert.deepEqual(bios(p.toPromote), confirmed.slice(0, 25).map(bio));
  assert.deepEqual(bios(p.deferredPairs), confirmed.slice(25).map(bio));
  assert.equal(p.deferred, 5);
  assert.deepEqual(bios(p.decision.held), held.map(bio));
});

// ── M4: the reviewed file ───────────────────────────────────────────────────

test("M4: a held pair with a merge line runs, on the line's word; with a never line it is refused", () => {
  const yes = plan([1], [], [row("merge", 1)]);
  assert.deepEqual(bios(yes.toPromote), [bio(1)]);
  assert.equal(yes.toPromote[0]!.confirmedBy, "promotions-reviewed.tsv line 3");
  const no = plan([1], [], [row("never", 1)]);
  assert.deepEqual(no.toPromote, []);
  assert.deepEqual(no.decision.held, []);
  assert.match(no.decision.refused[0]!.why, /line 3: never/);
});

test("M4: a line decides only its own two keys — another FEC id, or another member, leaves the pair held", () => {
  for (const line of [row("merge", 1, fecId(9)), row("never", 1, fecId(9)), row("merge", 9, fecId(1)), row("never", 9, fecId(1))]) {
    const p = plan([1], [], [line]);
    assert.deepEqual([bios(p.toPromote), bios(p.decision.held), p.decision.refused], [[], [bio(1)], []], line);
  }
});

test("M4: a never line refuses a pair the dataset confirms, on either key", () => {
  const byName = plan([1], [listed(1)], [row("never", 1)]);
  const byId = plan([1], [listed(1)], [row("never", 1)], { candidates: [stub(1, { full_name: "M Member" })] });
  for (const p of [byName, byId]) {
    assert.deepEqual(p.toPromote, []);
    assert.deepEqual(bios(p.decision.refused), [bio(1)]);
  }
});

test("M4: a hold line decides nothing — the pair waits, and the dataset can still confirm it", () => {
  const waiting = plan([1], [], [row("hold", 1)]);
  assert.match(waiting.decision.held[0]!.why, /does not list the member; promotions-reviewed\.tsv line 3: hold/);
  assert.deepEqual(bios(plan([1], [listed(1)], [row("hold", 1)]).toPromote), [bio(1)]);
});

test("M4: a merge line takes a place under the cap like any other pair that runs", () => {
  const confirmed = Array.from({ length: 25 }, (_, i) => i + 2);
  const p = plan([1, ...confirmed], confirmed.map((n) => listed(n)), [row("merge", 1)]);
  assert.equal(p.toPromote.length, 25);
  assert.equal(p.toPromote[0]!.bioguide, bio(1));
  assert.deepEqual(bios(p.deferredPairs), [bio(26)]);
});

test("M4: a merge line cannot reach a bound row, an ambiguous name, or a pair neither key found", () => {
  const bound = plan([1], [], [row("merge", 1)], { elected: [member(1, { fec_candidate_id: "H2OH00001" })] });
  assert.equal(bound.selection.skippedBound, 1);
  const two = plan([1], [], [row("merge", 1)], { candidates: [stub(1), stub(1, { id: "c-other", fec_candidate_id: "H4OH00002" })] });
  const none = plan([1], [], [row("merge", 1)], { candidates: [stub(1, { full_name: "Somebody Else" })] });
  for (const p of [bound, two, none]) assert.deepEqual([p.toPromote, p.decision.held, p.decision.refused], [[], [], []]);
});

test("M4: a merge line for a candidate row the dataset gives to another member is refused; the confirmed one runs", () => {
  const elected = [member(1), member(2, { full_name: "Made Member001" })];
  const p = plan([], [listed(1)], [row("merge", 2, fecId(1))], { elected, candidates: [stub(1)] });
  assert.deepEqual(bios(p.toPromote), [bio(1)]);
  assert.match(p.decision.refused[0]!.why, /gives the candidate row to X000001/);
  // With a never line on the dataset's pair the two lines agree, and the merge line runs.
  const both = plan([], [listed(1)], [row("merge", 2, fecId(1)), row("never", 1)], { elected, candidates: [stub(1)] });
  assert.deepEqual(bios(both.toPromote), [bio(2)]);
});

test("M4: a malformed line holds every name-only pair, a merge line's included, and says so; the confirmed ones run", () => {
  const text = HEAD + row("merge", 1) + row("merge", 2).replace("2027-01-06", "2027-13-06") + row("never", 4);
  const p = plan([1, 2, 3, 4], [listed(3), listed(4)], [], { text });
  assert.deepEqual(p.reviewed.errors, ["promotions-reviewed.tsv line 4: reviewed_on '2027-13-06' is not a YYYY-MM-DD date"]);
  assert.deepEqual(bios(p.toPromote), [bio(3)]);
  assert.deepEqual(bios(p.decision.held), [bio(1), bio(2)]);
  assert.match(p.decision.held[0]!.why, /line 3 is not acted on while the file has a malformed line/);
  // Craig's no still counts: line 5 is well formed, whatever line 4 is.
  assert.deepEqual(bios(p.decision.refused), [bio(4)]);
});

test("M4: a never line whose two keys can be read still refuses, though the rest of the line is wrong", () => {
  const p = plan([1], [listed(1)], [], { text: HEAD + ["never", bio(1), fecId(1)].join("\t") });
  assert.equal(p.reviewed.errors.length, 1);
  assert.deepEqual(p.toPromote, []);
  assert.deepEqual(bios(p.decision.refused), [bio(1)]);
});

// ── what did not move ───────────────────────────────────────────────────────

test("today's conflicts are refused as before, each named with why, and no merge line settles one", () => {
  const cases: Array<[string, PromotionPlan, number]> = [
    ["the keys name different rows", plan([1], [listed(1, ["H6OH00777"])], [row("merge", 1)], { candidates: [stub(1), stub(7, { full_name: "M Member", fec_candidate_id: "H6OH00777" })] }), 1],
    ["the name's row is an earlier id", plan([1], [listed(1, [fecId(1), "H6OH01777"])], [row("merge", 1)]), 1],
    ["one row claimed for two members", plan([], [listed(1)], [row("merge", 2, fecId(1))], { elected: [member(1), member(2, { full_name: "M Member" })], candidates: [stub(1, { full_name: "M Member" })] }), 2],
  ];
  for (const [label, p, n] of cases) {
    assert.equal(p.selection.conflict, n, label);
    assert.deepEqual([p.toPromote, p.decision.held], [[], []], label);
    assert.equal(p.decision.refused.length, n, label);
    for (const r of p.decision.refused) assert.ok(r.why.length > 10, label);
  }
});

test("the dataset's candidate row runs for the other office → refused and named, as it was counted before", () => {
  const p = plan([1], [listed(1)], [], { candidates: [stub(1, { full_name: "M Member", role_title: "Candidate for Senator" })] });
  assert.equal(p.selection.family_mismatch, 1);
  assert.match(p.decision.refused[0]!.why, /Candidate for Senator/);
});

test("the run merges exactly the pairs the plan runs, never a held or a refused one", async () => {
  const p = plan([1, 2, 3], [listed(2), listed(3)], [row("never", 3)]);
  const asked: unknown[] = [];
  const r = await runCandidateToElectedPromotion({
    db: null as never,
    plan: p,
    promote: async (pairs) => { asked.push(...pairs); return pairs.map((x) => ({ ...x, result: { votes_moved: 0, total_fks_moved: 1 } })); },
  });
  assert.deepEqual(asked, [{ electedId: "m002", candidateId: "c002" }]);
  assert.deepEqual([r.promoted, r.failed], [1, 0]);
});

// ── M5: the sync row's block ────────────────────────────────────────────────

test("M5: the block names every pair once, in the list of what became of it, with both keys, both rows and why", async () => {
  const p = planPromotions({
    electedRows: [1, 2, 3, 4, 5].map((n) => member(n)), candidateRows: [1, 2, 3, 4, 5].map((n) => stub(n)),
    datasetKey: true, listing: dataset(listed(2), listed(4), listed(5)), reviewed: reviewed(row("never", 5), row("merge", 3)), cap: 2,
  });
  const r = await runCandidateToElectedPromotion({
    db: null as never, plan: p,
    promote: async (pairs) => pairs.map((x) => ({ ...x, ...(x.electedId === "m003" ? { error: "deadlock detected" } : { result: {} }) })),
  });
  const b = promotionsBlock(r);
  assert.deepEqual(b.counts, { merged: 1, held: 1, refused: 1, deferred: 1, failed: 1 });
  assert.deepEqual([b.mode, b.dataset, b.dataset_error, b.reviewed_errors, b.cap], ["ran", "read", null, [], 2]);
  assert.deepEqual(b.merged, [{
    name: "Made Member002", state: "OH", office: "representative", bioguide: bio(2), fec_candidate_id: fecId(2),
    elected_id: "m002", candidate_id: "c002", key: "name_key", reason: "confirmed by: dataset",
  }]);
  assert.deepEqual([b.held[0]!.bioguide, b.held[0]!.reason], [bio(1), "the dataset does not list the member"]);
  assert.deepEqual([b.failed[0]!.bioguide, b.failed[0]!.reason], [bio(3), "deadlock detected"]);
  assert.deepEqual([b.deferred[0]!.bioguide, b.deferred[0]!.reason], [bio(4), "over the cap of 2; confirmed by: dataset"]);
  assert.deepEqual([b.refused[0]!.bioguide, b.refused[0]!.reason], [bio(5), "promotions-reviewed.tsv line 3: never"]);
});

test("M5: a list is cut at 60 and its count is whole; an unread dataset and a malformed file are said", () => {
  const ns = Array.from({ length: 75 }, (_, i) => i + 1);
  const b = promotionsBlock({ plan: plan(ns, "failed", [], { text: HEAD + row("yes", 1) }), outcomes: [] });
  assert.equal(PROMOTIONS_LISTED, 60);
  assert.deepEqual([b.held.length, b.counts!.held, b.counts!.merged], [60, 75, 0]);
  assert.deepEqual([b.dataset, b.dataset_error], ["unavailable", "Failed to fetch: 503"]);
  assert.match(b.reviewed_errors[0]!, /line 3: verdict 'yes'/);
});

test("M5: a pair the writer never answered for is counted failed, not merged", () => {
  const b = promotionsBlock({ plan: plan([1], [listed(1)]), outcomes: [] });
  assert.deepEqual([b.counts!.merged, b.counts!.failed], [0, 1]);
});

test("M5: the officials step puts the block beside term_dates on its one sync row, and a step that threw leaves one too", () => {
  const src = fs.readFileSync(path.join(__dirname, "officials.ts"), "utf8");
  assert.match(src, /metadata: \{ \.\.\.termDatesMetadata\(termTally, departed\), promotions \},/);
  assert.match(src, /promotions = promotionsBlock\(await runCandidateToElectedPromotion\(/);
  assert.match(src, /promotions = promotionsFailedBlock\(msg\);/);
  const b = promotionsFailedBlock("connect ECONNREFUSED");
  assert.deepEqual([b.mode, b.error, b.counts], ["failed", "connect ECONNREFUSED", null]);
});

// ── the file ────────────────────────────────────────────────────────────────

test("the committed list parses: its header, no error, and every line's verdict known", () => {
  assert.deepEqual(loadPromotionsReviewed().errors, []);
});

test("a list that cannot be read is an error of the list, never an exception", () => {
  const r = loadPromotionsReviewed("no-such-folder/promotions-reviewed.tsv");
  assert.deepEqual(r.lines, []);
  assert.match(r.errors[0]!, /^promotions-reviewed\.tsv: .*ENOENT/);
});

test("every way a line can be malformed names the file and the line", () => {
  const bad = (text: string, why: RegExp) => assert.match(parsePromotionsReviewed(text).errors[0] ?? "(no error)", why);
  bad("", /line 1: the first line must be '# format: promotions-reviewed\/1'/);
  bad(`# format: promotions-reviewed/0\n${PROMOTIONS_REVIEWED_COLUMNS.join("\t")}\n`, /line 1: the first line must be/);
  bad(`# format: ${PROMOTIONS_REVIEWED_FORMAT}\n`, /line 2: no header line/);
  bad(`# format: ${PROMOTIONS_REVIEWED_FORMAT}\n${row("merge", 1)}`, /line 2: the header must be verdict, bioguide/);
  bad(HEAD + "merge X000001 H6OH00001", /line 3: 1 cells, not 6/);
  bad(HEAD + row("yes", 1), /verdict 'yes' is not merge, never, hold/);
  bad(HEAD + row("merge", 1).replace(bio(1), "X1"), /bioguide 'X1' is not a bioguide/);
  bad(HEAD + row("merge", 1, "P60000001"), /fec_candidate_id 'P60000001' is not a House or Senate FEC candidate id/);
  bad(HEAD + row("merge", 1, fecId(1), "two words"), /is not one token/);
  bad(HEAD + row("merge", 1, fecId(1), ""), /a merge line needs an evidence_url/);
  bad(HEAD + row("merge", 1).replace("2027-01-06\t", "2027-02-30\t"), /'2027-02-30' is not a YYYY-MM-DD date/);
  bad(HEAD + row("never", 1).replace("\tCraig 2027-01-06", "\t"), /the note is empty/);
  bad(HEAD + row("merge", 1) + row("never", 1), /line 4: X000001 H6OH00001 is named on line 3 already/);
  bad(HEAD + row("merge", 1) + row("merge", 2, fecId(1)), /line 4: H6OH00001 is on the merge line 3 already/);
  assert.deepEqual(parsePromotionsReviewed(HEAD + "# a comment\n\n" + row("never", 1, fecId(1), "")).errors, []);
  assert.deepEqual(parsePromotionsReviewed((HEAD + row("merge", 1)).replace(/\n/g, "\r\n")).errors, []);
});
