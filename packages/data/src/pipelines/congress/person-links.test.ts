/**
 * FIX-1475 (cc-350 Item 3, L5–L7) — person-links.ts, the plan.
 *
 * Runs via:  tsx --test src/pipelines/congress/person-links.test.ts
 *
 * Pure, no database: K1 links a stub to the bioguide row by the feeds' ids and
 * never by a name; each hold class; a stub whose ids are listed for two
 * bioguides; a sibling already on another person; a listing with no bioguide
 * row; K2 by office and term start; a dissolve; idempotence (a second plan
 * after an apply writes nothing); order independence; the apply's guard and
 * the verify's four invariants.
 *
 * R2 (cc-361): a merge shell links by the retired id its member's row claims
 * (Collins, Schiff's two, the scalar marker, merged_into through a redirect);
 * every hold a shell can take, `hold_retired_unheld` among them; a row with a
 * live id and a retired one plans as before; a shell of a bioguide on no row
 * is `hold_no_primary`; existing people stand and a shell extends one; the
 * guard's re-read of a retired link.
 *
 * cc-377 (K3, D1–D9): the repo's reviewed list parses; a malformed line throws
 * with its line number; a campaign line links; a key on two rows holds; a
 * `fec:` id the feeds list for another bioguide holds; a `never` pair a key
 * would link holds; the president's seed row and stub become one person whose
 * page row is `primary_reviewed`, and K2's hold on that row goes; a `seed:`
 * primary carrying a bioguide holds; D7's earlier keys; the guard, the
 * primaries read and the invariants of a reviewed page row.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import {
  invariantFailures,
  isRetiredLink,
  linkClassCounts,
  linkGuardFailure,
  parseExecutive,
  parseReviewedList,
  planPersonLinks,
  primaryFailures,
  ReviewedListError,
  REVIEWED_FILE_NAME,
  type ExecutiveEntry,
  type ExistingLink,
  type ExistingPerson,
  type PersonRow,
  type PlanEntry,
  type ReviewedLine,
} from "./person-links";
import type { FeedMember } from "./former-members";

function member(bioguide: string, fec: string[], full = "Someone Else"): FeedMember {
  return {
    bioguide, first: full.split(" ")[0]!, last: full.split(" ").slice(-1)[0]!, full, fec, lis: null,
    terms: [{ type: "sen", start: "2019-01-03", end: "2025-01-03", state: "VT", district: null, party: "Independent" }],
  };
}

function row(id: string, tier: string, source_ids: Record<string, unknown>, extra: Partial<PersonRow> = {}): PersonRow {
  return { id, tier, role_title: tier === "candidate" ? "Candidate for Senator" : "Senator", full_name: "ZZ Name", term_start: null, source_ids, ...extra };
}

const NO_EXEC: ExecutiveEntry[] = [];

function plan(listings: FeedMember[], rows: PersonRow[], opts: { links?: ExistingLink[]; people?: ExistingPerson[]; executive?: ExecutiveEntry[] } = {}) {
  return planPersonLinks({
    feeds: [{ file: "legislators-current.json", listings }],
    executive: opts.executive ?? NO_EXEC,
    rows,
    links: opts.links ?? [],
    people: opts.people ?? [],
  });
}

const of = (entries: readonly PlanEntry[], cls: string) => entries.filter((e) => e.cls === cls);

test("K1: a candidate stub claiming a listed id links to the bioguide row; the primary has a link too", () => {
  const p = plan([member("S000033", ["H8VT01016", "S4VT00033"])], [
    row("a-primary", "elected", { congress_gov: "S000033", fec_candidate_id: "S4VT00033" }),
    row("b-stub", "candidate", { fec_candidate_id: "H8VT01016" }, { full_name: "Bernie S." }),
  ]);
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.evidence_kind, e.evidence_ref, e.primary_official_id, e.person_id]), [
    ["primary", "a-primary", "primary_bioguide", "S000033", "a-primary", null],
    ["link", "b-stub", "feed_fec_id", "legislators-current.json S000033 id.fec H8VT01016", "a-primary", null],
  ]);
  assert.equal(p.already_linked, 0);
});

test("never by a name: a same-named row with no listed claim is not a sibling; a differently named claimant is", () => {
  const p = plan([member("S000033", ["S4VT00033", "P60007168"], "Bernard Sanders")], [
    row("a-primary", "elected", { congress_gov: "S000033", fec_candidate_id: "S4VT00033" }, { full_name: "Bernard Sanders" }),
    row("b-namesake", "candidate", { fec_candidate_id: "P40019242" }, { full_name: "Bernard Sanders" }),
    row("c-other-name", "candidate", { fec_candidate_id: "P60007168" }, { full_name: "Q. Nobody" }),
  ]);
  assert.deepEqual(of(p.entries, "link").map((e) => e.official_id), ["c-other-name"]);
  assert.ok(!p.entries.some((e) => e.official_id === "b-namesake"), "the namesake's id is not in the feed: not in the plan at all");
});

test("hold_no_primary: no row carries the bioguide (two claimants listed, one counted), or two rows carry it", () => {
  const p = plan([member("M001190", ["H2OK02083", "S2OK00186"]), member("X000001", ["H0XX01001"]), member("Y000001", ["H0YY01001"])], [
    row("m1", "candidate", { fec_candidate_id: "H2OK02083" }),
    row("m2", "candidate", { fec_candidate_id: "S2OK00186" }),
    row("x1", "candidate", { fec_candidate_id: "H0XX01001" }),
    row("y1", "elected", { congress_gov: "Y000001" }),
    row("y2", "former", { congress_gov: "Y000001", fec_candidate_id: "H0YY01001" }),
  ]);
  assert.deepEqual(of(p.entries, "hold_no_primary").map((e) => [e.person_key, e.official_id, e.reason]), [
    ["M001190", "m1", "no row carries M001190"],
    ["M001190", "m2", "no row carries M001190"],
    ["Y000001", "y1", "Y000001 is on 2 rows"],
    ["Y000001", "y2", "Y000001 is on 2 rows"],
  ]);
  assert.equal(p.single_row, 1, "X000001's lone claimant is nobody to link");
  assert.equal(of(p.entries, "primary").length, 0);
});

test("hold_cross_bioguide: a sibling carrying another bioguide; a stub whose ids are listed for two bioguides", () => {
  const p = plan([member("A000001", ["H0AA01001", "S0AA00001"]), member("B000001", ["H0BB01001", "S0AA00001"])], [
    row("a", "elected", { congress_gov: "A000001", fec_candidate_id: "H0AA01001" }),
    row("b", "elected", { congress_gov: "B000001", fec_candidate_id: "H0BB01001" }),
    row("shared", "candidate", { fec_candidate_id: "S0AA00001" }),
    row("carrier", "former", { congress_gov: "C000001", prior_fec_candidate_ids: ["H0AA01001"] }),
  ]);
  const held = of(p.entries, "hold_cross_bioguide").map((e) => [e.person_key, e.official_id, e.reason]);
  assert.deepEqual(held, [
    ["A000001", "carrier", "carries bioguide C000001"],
    ["A000001", "shared", "S0AA00001 also listed for B000001"],
    ["B000001", "shared", "S0AA00001 also listed for A000001"],
  ]);
  assert.equal(of(p.entries, "link").length, 0);
  assert.equal(of(p.entries, "primary").length, 0, "no sibling links, so no person");
});

test("hold_unlisted_id, hold_not_candidate; a retired claim is no claim, so the row is read as a shell (cc-361)", () => {
  const p = plan([member("A000001", ["H0AA01001", "S0AA00001", "P0AA00001"])], [
    row("a", "elected", { congress_gov: "A000001", fec_candidate_id: "S0AA00001" }),
    row("u", "candidate", { fec_candidate_id: "H0AA01001", prior_fec_candidate_ids: ["H0ZZ09009"] }),
    row("t", "elected", { fec_candidate_id: "P0AA00001" }),
    // The merge tool's trio shape: a live key equal to its own retired id. No claim, one retired id.
    row("r", "candidate", { fec_candidate_id: "H0AA01001", merged_fec_candidate_ids: ["H0AA01001"] }),
  ]);
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.reason]), [
    ["hold_unlisted_id", "u", "H0ZZ09009 listed for no bioguide"],
    ["hold_not_candidate", "t", "tier elected"],
    ["hold_retired_unheld", "r", "H0AA01001 not claimed by the primary a"],
  ]);
});

test("hold_other_person: a sibling already linked to another person; one linked to this person is already_linked", () => {
  const people: ExistingPerson[] = [{ id: "p-other", primary_official_id: "z" }, { id: "p-mine", primary_official_id: "a" }];
  const links: ExistingLink[] = [
    { official_id: "z", person_id: "p-other", evidence_kind: "primary_bioguide" },
    { official_id: "s1", person_id: "p-other", evidence_kind: "reviewed" },
    { official_id: "a", person_id: "p-mine", evidence_kind: "primary_bioguide" },
    { official_id: "s2", person_id: "p-mine", evidence_kind: "feed_fec_id" },
  ];
  const p = plan([member("A000001", ["H0AA01001", "H0AA02002", "H0AA03003"])], [
    row("a", "elected", { congress_gov: "A000001" }),
    row("s1", "candidate", { fec_candidate_id: "H0AA01001" }),
    row("s2", "candidate", { fec_candidate_id: "H0AA02002" }),
    row("s3", "candidate", { fec_candidate_id: "H0AA03003" }),
  ], { people, links });
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.person_id, e.reason]), [
    ["link", "s3", "p-mine", "claims H0AA03003, listed for A000001 only"],
    ["hold_other_person", "s1", "p-mine", "linked to person p-other (primary z)"],
  ]);
  assert.equal(p.already_linked, 1, "s2");
  assert.equal(of(p.entries, "primary").length, 0, "the person and its primary link stand");
});

const EXEC = parseExecutive([
  { id: { fec: ["P80001571"] }, name: { last: "Trump" }, terms: [{ type: "prez", start: "2025-01-20", end: "2029-01-20" }] },
  { id: { bioguide: "V000137", fec: ["S2OH00436"] }, name: { last: "Vance" }, terms: [{ type: "viceprez", start: "2025-01-20", end: "2029-01-20" }] },
  { id: { bioguide: "P000587" }, terms: [{ type: "viceprez", start: "2017-01-20", end: "2021-01-20" }] },
  { id: { bioguide: "X000099" }, terms: [{ type: "rep", start: "2001-01-03", end: "2003-01-03" }] },
]);

test("parseExecutive keeps prez / viceprez terms and the bioguide when there is one", () => {
  assert.equal(EXEC.length, 3, "an entry with no executive term is dropped");
  assert.deepEqual(EXEC.map((e) => e.bioguide), [null, "V000137", "P000587"]);
});

test("K2: a seed row links by office and term start; a holder with no bioguide, a moved date, an unknown seed are held", () => {
  const rows = [
    row("v-senate", "former", { congress_gov: "V000137", fec_candidate_id: "S2OH00436" }),
    row("vp-seed", "elected", { official_seed_id: "vpotus_current" }, { term_start: "2025-01-20", role_title: "Vice President of the United States" }),
    row("potus-seed", "elected", { official_seed_id: "potus_current" }, { term_start: "2025-01-20" }),
    row("odd-seed", "elected", { official_seed_id: "secstate_current" }, { term_start: "2025-01-20" }),
  ];
  const p = plan([], rows, { executive: EXEC });
  assert.deepEqual(p.entries.map((e) => [e.person_key, e.cls, e.official_id, e.evidence_kind, e.evidence_ref || e.reason]), [
    ["V000137", "primary", "v-senate", "primary_bioguide", "V000137"],
    ["V000137", "link", "vp-seed", "executive_bioguide", "executive.json viceprez 2025-01-20 V000137"],
    ["potus_current", "hold_no_primary", "potus-seed", null, "executive.json gives no bioguide for the prez term starting 2025-01-20"],
    ["secstate_current", "hold_no_primary", "odd-seed", null, "seed id secstate_current names no office this build maps"],
  ]);
  const moved = plan([], [rows[0]!, { ...rows[1]!, term_start: "2029-01-20" }], { executive: EXEC });
  assert.deepEqual(moved.entries.map((e) => [e.cls, e.reason]), [["hold_no_primary", "executive.json has 0 viceprez terms starting 2029-01-20"]]);
});

test("K1 and K2 join one person: the senator row, its FEC stub and the vice-president seed", () => {
  const p = plan([member("V000137", ["S2OH00436", "P0OH00001"])], [
    row("v-senate", "former", { congress_gov: "V000137", fec_candidate_id: "S2OH00436" }),
    row("v-stub", "candidate", { fec_candidate_id: "P0OH00001" }),
    row("vp-seed", "elected", { official_seed_id: "vpotus_current" }, { term_start: "2025-01-20" }),
  ], { executive: EXEC });
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.evidence_kind]), [
    ["primary", "v-senate", "primary_bioguide"],
    ["link", "v-stub", "feed_fec_id"],
    ["link", "vp-seed", "executive_bioguide"],
  ]);
});

/** What an apply of `p` would leave: every primary and link written, every dissolve gone. */
function applied(p: ReturnType<typeof plan>, people: ExistingPerson[] = [], links: ExistingLink[] = []): { people: ExistingPerson[]; links: ExistingLink[] } {
  const ps = [...people];
  const ls = [...links];
  for (const e of p.entries.filter((x) => x.cls === "primary" && !x.person_id)) ps.push({ id: `person-${e.person_key}`, primary_official_id: e.official_id });
  const personOf = (e: PlanEntry) => e.person_id ?? ps.find((x) => x.primary_official_id === e.primary_official_id)!.id;
  for (const e of p.entries.filter((x) => x.cls === "primary" || x.cls === "link")) ls.push({ official_id: e.official_id, person_id: personOf(e), evidence_kind: e.evidence_kind! });
  const gone = new Set(p.entries.filter((x) => x.cls === "dissolve").map((x) => x.person_id));
  return { people: ps.filter((x) => !gone.has(x.id)), links: ls.filter((l) => !gone.has(l.person_id)) };
}

test("idempotence: a second plan after an apply writes nothing, and the holds stand", () => {
  const listings = [member("A000001", ["H0AA01001", "S0AA00001"]), member("M001190", ["H2OK02083", "S2OK00186"])];
  const rows = [
    row("a", "elected", { congress_gov: "A000001", fec_candidate_id: "S0AA00001" }),
    row("s1", "candidate", { fec_candidate_id: "H0AA01001" }),
    row("m1", "candidate", { fec_candidate_id: "H2OK02083" }),
    row("m2", "candidate", { fec_candidate_id: "S2OK00186" }),
    row("v-senate", "former", { congress_gov: "V000137" }),
    row("vp-seed", "elected", { official_seed_id: "vpotus_current" }, { term_start: "2025-01-20" }),
  ];
  const first = plan(listings, rows, { executive: EXEC });
  assert.deepEqual(linkClassCounts(first.entries).primary, 2);
  const state = applied(first);
  const second = plan(listings, rows, { executive: EXEC, ...state });
  assert.deepEqual(second.entries.filter((e) => ["primary", "link", "dissolve"].includes(e.cls)), []);
  assert.equal(second.already_linked, 2, "the two siblings");
  assert.deepEqual(of(second.entries, "hold_no_primary"), of(first.entries, "hold_no_primary"));
  assert.deepEqual(invariantFailures(state.people, state.links.map((l) => ({
    ...l, bioguide: rows.find((r) => r.id === l.official_id)!.source_ids!["congress_gov"] as string ?? null,
    primary_official_id: state.people.find((x) => x.id === l.person_id)!.primary_official_id,
  }))), []);
});

test("dissolve: an existing person under two links that gains none here", () => {
  const people: ExistingPerson[] = [{ id: "p1", primary_official_id: "a" }, { id: "p2", primary_official_id: "b" }];
  const links: ExistingLink[] = [
    { official_id: "a", person_id: "p1", evidence_kind: "primary_bioguide" },
    { official_id: "b", person_id: "p2", evidence_kind: "primary_bioguide" },
    { official_id: "b2", person_id: "p2", evidence_kind: "reviewed" },
  ];
  const p = plan([], [row("a", "elected", { congress_gov: "A000001" })], { people, links });
  assert.deepEqual(p.entries.map((e) => [e.cls, e.person_key, e.person_id, e.primary_official_id, e.reason]), [["dissolve", "A000001", "p1", "a", "1 link"]]);
  assert.deepEqual(applied(p, people, links).people.map((x) => x.id), ["p2"]);
});

test("the plan does not depend on the order rows were read in", () => {
  const listings = [member("A000001", ["H0AA01001", "S0AA00001", "P0AA00001"]), member("M001190", ["H2OK02083", "S2OK00186"])];
  const rows = [
    row("a", "elected", { congress_gov: "A000001", fec_candidate_id: "S0AA00001" }),
    row("s2", "candidate", { fec_candidate_id: "P0AA00001" }),
    row("s1", "candidate", { fec_candidate_id: "H0AA01001" }),
    row("m2", "candidate", { fec_candidate_id: "S2OK00186" }),
    row("m1", "candidate", { fec_candidate_id: "H2OK02083" }),
  ];
  assert.deepEqual(plan(listings, [...rows].reverse()).entries, plan(listings, rows).entries);
  assert.deepEqual(plan([...listings].reverse(), rows).entries, plan(listings, rows).entries);
});

test("linkGuardFailure re-reads what the manifest saw", () => {
  const k1 = { cls: "link", evidence_kind: "feed_fec_id", person_key: "A000001", claims: "H0AA01001", seed_id: "", term_start: "" };
  const stub = { id: "s", tier: "candidate", term_start: null, source_ids: { fec_candidate_id: "H0AA01001" } };
  assert.equal(linkGuardFailure(k1, stub), null);
  assert.equal(linkGuardFailure(k1, undefined), "row_gone");
  assert.equal(linkGuardFailure(k1, { ...stub, tier: "former" }), "tier_changed former");
  assert.equal(linkGuardFailure(k1, { ...stub, source_ids: { fec_candidate_id: "H0AA01001", congress_gov: "Z000001" } }), "carries bioguide Z000001");
  assert.equal(linkGuardFailure(k1, { ...stub, source_ids: { fec_candidate_id: "H0AA01001", prior_fec_candidate_ids: ["S0AA00001"] } }), "claims_moved H0AA01001,S0AA00001");
  const k2 = { cls: "link", evidence_kind: "executive_bioguide", person_key: "V000137", claims: "", seed_id: "vpotus_current", term_start: "2025-01-20" };
  const seed = { id: "vp", tier: "elected", term_start: "2025-01-20", source_ids: { official_seed_id: "vpotus_current" } };
  assert.equal(linkGuardFailure(k2, seed), null);
  assert.equal(linkGuardFailure(k2, { ...seed, term_start: "2029-01-20" }), "term_start_moved 2029-01-20");
  const pr = { cls: "primary", evidence_kind: "primary_bioguide", person_key: "V000137", claims: "", seed_id: "", term_start: "" };
  assert.equal(linkGuardFailure(pr, { id: "v", tier: "former", term_start: null, source_ids: { congress_gov: "V000137" } }), null);
  assert.equal(linkGuardFailure(pr, { id: "v", tier: "former", term_start: null, source_ids: {} }), "primary carries no bioguide, not V000137");
  assert.equal(linkGuardFailure({ ...k1, evidence_kind: "reviewed" }, stub), "row_key missing in the manifest", "a reviewed link re-reads its row key (cc-377 D8)");
  assert.match(linkGuardFailure({ ...k1, evidence_kind: "name" }, stub)!, /never written by the linker/);
});

// ---------------------------------------------------------------------------
// R2 (cc-361): the retired key. Rows shaped as prod holds them (cc-354 §2, §5).
// ---------------------------------------------------------------------------

/** A merge shell: a live candidate row whose own id the merge tool retired. */
function shell(id: string, retired: string[], extra: Record<string, unknown> = {}, tier = "candidate"): PersonRow {
  return row(id, tier, { merged_fec_candidate_ids: retired, ...extra });
}

test("R2: Collins' shell links to her row by the id her row claims; the evidence says retired", () => {
  const p = plan([member("C001035", ["S6ME00159"], "Susan M. Collins")], [
    row("3e559d5c", "elected", { congress_gov: "C001035", fec_candidate_id: "S6ME00159" }),
    shell("c6825cc2", ["S6ME00159"]),
  ]);
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.evidence_kind, e.evidence_ref, e.claims, e.retired, e.reason]), [
    ["primary", "3e559d5c", "primary_bioguide", "C001035", ["S6ME00159"], [], "a new person: the row carrying C001035"],
    ["link", "c6825cc2", "feed_fec_id", "legislators-current.json C001035 id.fec S6ME00159 retired", [], ["S6ME00159"],
      "retired S6ME00159, claimed by the primary 3e559d5c, listed for C001035 only"],
  ]);
  assert.equal(of(p.entries, "link").filter(isRetiredLink).length, 1);
  assert.equal(p.mixed_claims, 0);
});

test("R2: Schiff's two shells, one by his live id and one by a prior id, make a person of three", () => {
  const p = plan([member("S001150", ["H0CA27085", "S4CA00555"], "Adam B. Schiff")], [
    row("26876d52", "elected", { congress_gov: "S001150", fec_candidate_id: "S4CA00555", prior_fec_candidate_ids: ["H0CA27085"] }),
    shell("2c0f0bd2", ["S4CA00555"]),
    shell("41d2af4c", ["H0CA27085"]),
  ]);
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.evidence_ref]), [
    ["primary", "26876d52", "S001150"],
    ["link", "2c0f0bd2", "legislators-current.json S001150 id.fec S4CA00555 retired"],
    ["link", "41d2af4c", "legislators-current.json S001150 id.fec H0CA27085 retired"],
  ]);
});

test("R2: the legacy scalar marker links as the array does; merged_into on the primary passes, directly or through a redirect", () => {
  const listings = [member("W000437", ["H4MS01078", "S8MS00196"], "Roger F. Wicker")];
  const primary = row("93194659", "elected", { congress_gov: "W000437", fec_candidate_id: "S8MS00196", prior_fec_candidate_ids: ["H4MS01078"] });
  const array = plan(listings, [primary, shell("1bcab916", ["S8MS00196"], { merged_into: "93194659" })]);
  const scalar = plan(listings, [primary, row("1bcab916", "candidate", { merged_fec_candidate_id: "S8MS00196", merged_into: "93194659" })]);
  assert.deepEqual(scalar.entries, array.entries);
  assert.deepEqual(of(array.entries, "link").map((e) => [e.official_id, e.retired]), [["1bcab916", ["S8MS00196"]]]);
  // The shell's merged_into names a row a promotion deleted; official_redirects forwards it to the primary.
  const redirected = planPersonLinks({
    feeds: [{ file: "legislators-current.json", listings }], executive: NO_EXEC, links: [], people: [],
    rows: [primary, shell("1bcab916", ["S8MS00196"], { merged_into: "0ld-elected" })],
    redirects: [{ old_id: "0ld-elected", new_id: "93194659" }],
  });
  assert.deepEqual(of(redirected.entries, "link").map((e) => e.official_id), ["1bcab916"]);
});

test("hold_retired_unheld: a retired id the primary does not claim; a merged_into naming another row, or redirected elsewhere", () => {
  const listings = [member("A000001", ["H0AA01001", "S0AA00001"])];
  const primary = row("a", "elected", { congress_gov: "A000001", fec_candidate_id: "S0AA00001" });
  const p = planPersonLinks({
    feeds: [{ file: "legislators-current.json", listings }], executive: NO_EXEC, links: [], people: [],
    rows: [
      primary,
      shell("s1", ["H0AA01001"]),
      shell("s2", ["S0AA00001"], { merged_into: "zz-other" }),
      shell("s3", ["S0AA00001"], { merged_into: "old" }),
    ],
    redirects: [{ old_id: "old", new_id: "zz-else" }],
  });
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.reason]), [
    ["hold_retired_unheld", "s1", "H0AA01001 not claimed by the primary a"],
    ["hold_retired_unheld", "s2", "merged_into zz-other, not the primary a"],
    ["hold_retired_unheld", "s3", "merged_into old redirects to zz-else, not the primary a"],
  ]);
  assert.equal(of(p.entries, "primary").length, 0, "no sibling links, so no person");
});

test("R2 holds: a retired id listed for two bioguides, one listed for none, a non-candidate shell, a shell on another person", () => {
  const people: ExistingPerson[] = [{ id: "p-other", primary_official_id: "z" }];
  const links: ExistingLink[] = [
    { official_id: "z", person_id: "p-other", evidence_kind: "primary_bioguide" },
    { official_id: "s-other", person_id: "p-other", evidence_kind: "reviewed" },
  ];
  const p = plan([member("A000001", ["H0AA01001", "S0AA00001", "P0AA00001", "H0AA02002"]), member("B000001", ["S0AA00001"])], [
    row("a", "elected", { congress_gov: "A000001", fec_candidate_id: "S0AA00001", prior_fec_candidate_ids: ["H0AA01001", "P0AA00001", "H0AA02002"] }),
    row("b", "elected", { congress_gov: "B000001" }),
    shell("s-cross", ["S0AA00001"]),
    shell("s-unlisted", ["H0AA01001", "H0ZZ09009"]),
    shell("s-former", ["P0AA00001"], {}, "former"),
    shell("s-other", ["H0AA02002"]),
  ], { people, links });
  assert.deepEqual(p.entries.map((e) => [e.person_key, e.cls, e.official_id, e.reason]), [
    ["A000001", "hold_cross_bioguide", "s-cross", "S0AA00001 also listed for B000001"],
    ["A000001", "hold_unlisted_id", "s-unlisted", "H0ZZ09009 listed for no bioguide"],
    ["A000001", "hold_not_candidate", "s-former", "tier former"],
    ["A000001", "hold_other_person", "s-other", "linked to person p-other (primary z)"],
    // B's listing reaches A's own row by its live claim, as K1 always has.
    ["B000001", "hold_cross_bioguide", "a", "carries bioguide A000001"],
    ["B000001", "hold_cross_bioguide", "s-cross", "S0AA00001 also listed for A000001"],
  ]);
});

test("D2: a row with a live id and a retired one plans exactly as it does today (a shell can gain a new live id: persistNewFecIds guards only the retired one)", () => {
  const listings = [member("A000001", ["H0AA01001", "S0AA00001"])];
  const primary = row("a", "elected", { congress_gov: "A000001", fec_candidate_id: "S0AA00001" });
  const withRetired = plan(listings, [primary, row("m", "candidate", { fec_candidate_id: "H0AA01001", merged_fec_candidate_ids: ["S0AA00001"] })]);
  const without = plan(listings, [primary, row("m", "candidate", { fec_candidate_id: "H0AA01001" })]);
  assert.deepEqual(withRetired.entries.map((e) => ({ ...e, retired: [] })), without.entries);
  assert.deepEqual(of(withRetired.entries, "link").map((e) => [e.evidence_ref, e.claims, e.retired]), [
    ["legislators-current.json A000001 id.fec H0AA01001", ["H0AA01001"], ["S0AA00001"]],
  ]);
  assert.equal(of(withRetired.entries, "link").filter(isRetiredLink).length, 0, "linked by its claim, not its retired id");
  assert.equal(withRetired.mixed_claims, 1);
  // Its live id not listed: not reached, as today; the retired id is not read.
  const unlisted = plan(listings, [primary, row("m", "candidate", { fec_candidate_id: "H0ZZ09009", merged_fec_candidate_ids: ["S0AA00001"] })]);
  assert.deepEqual(unlisted.entries.map((e) => [e.cls, e.official_id]), []);
  assert.equal(unlisted.mixed_claims, 1);
});

test("D7: a shell whose retired id is listed for a bioguide on no row, or on two, is hold_no_primary", () => {
  const p = plan([member("M001190", ["H2OK02083", "S2OK00186"]), member("Y000001", ["H0YY01001"])], [
    row("m1", "candidate", { fec_candidate_id: "S2OK00186" }),
    shell("m-shell", ["H2OK02083"]),
    row("y1", "elected", { congress_gov: "Y000001" }),
    row("y2", "former", { congress_gov: "Y000001" }),
    shell("y-shell", ["H0YY01001"]),
  ]);
  assert.deepEqual(of(p.entries, "hold_no_primary").map((e) => [e.person_key, e.official_id, e.retired]), [
    ["M001190", "m-shell", ["H2OK02083"]],
    ["M001190", "m1", []],
    ["Y000001", "y-shell", ["H0YY01001"]],
    ["Y000001", "y1", []],
    ["Y000001", "y2", []],
  ]);
  assert.equal(plan([member("X000001", ["H0XX01001"])], [shell("x-shell", ["H0XX01001"])]).single_row, 1, "a lone shell is nobody to link");
});

test("D8: cc-354's people plan as already_linked with nothing new when no shell exists; a shell joining one extends it", () => {
  const listings = [member("W000805", ["S6VA00093", "P80003023"], "Mark R. Warner"), member("H001082", ["H8OK01157", "S6OK04247"], "Kevin Hern")];
  const people: ExistingPerson[] = [{ id: "p-warner", primary_official_id: "9539fa43" }, { id: "p-hern", primary_official_id: "hern" }];
  const links: ExistingLink[] = [
    { official_id: "9539fa43", person_id: "p-warner", evidence_kind: "primary_bioguide" },
    { official_id: "9616422c", person_id: "p-warner", evidence_kind: "feed_fec_id" },
    { official_id: "hern", person_id: "p-hern", evidence_kind: "primary_bioguide" },
    { official_id: "hern-s", person_id: "p-hern", evidence_kind: "feed_fec_id" },
  ];
  const rows = [
    row("9539fa43", "elected", { congress_gov: "W000805", fec_candidate_id: "S6VA00093" }),
    row("9616422c", "candidate", { fec_candidate_id: "P80003023" }),
    row("hern", "elected", { congress_gov: "H001082", fec_candidate_id: "H8OK01157" }),
    row("hern-s", "candidate", { fec_candidate_id: "S6OK04247" }),
  ];
  const still = plan(listings, rows, { people, links });
  assert.deepEqual(still.entries, []);
  assert.equal(still.already_linked, 2);
  const extended = plan(listings, [...rows, shell("hern-h", ["H8OK01157"])], { people, links });
  assert.deepEqual(extended.entries.map((e) => [e.cls, e.official_id, e.person_id, e.primary_official_id]), [["link", "hern-h", "p-hern", "hern"]]);
  assert.equal(extended.already_linked, 2);
});

test("linkGuardFailure on a retired link (D5): the same retired ids, no claim, and the primary still claims each", () => {
  const k1r = { cls: "link", evidence_kind: "feed_fec_id", person_key: "S001150", claims: "", retired: "H0CA27085", seed_id: "", term_start: "" };
  const sh = { id: "41d2af4c", tier: "candidate", term_start: null, source_ids: { merged_fec_candidate_ids: ["H0CA27085"] } };
  const primary = { id: "26876d52", tier: "elected", term_start: null, source_ids: { congress_gov: "S001150", fec_candidate_id: "S4CA00555", prior_fec_candidate_ids: ["H0CA27085"] } };
  assert.equal(linkGuardFailure(k1r, sh, primary), null);
  assert.equal(linkGuardFailure(k1r, { ...sh, source_ids: { merged_fec_candidate_id: "H0CA27085" } }, primary), null, "the scalar reads as the array");
  assert.equal(linkGuardFailure(k1r, { ...sh, source_ids: { merged_fec_candidate_ids: ["H0CA27085", "S4CA00555"] } }, primary), "retired_moved H0CA27085,S4CA00555");
  assert.equal(linkGuardFailure(k1r, { ...sh, source_ids: {} }, primary), "retired_moved (none)");
  assert.equal(linkGuardFailure(k1r, sh, { ...primary, source_ids: { congress_gov: "S001150", fec_candidate_id: "S4CA00555" } }), "primary_released H0CA27085");
  assert.equal(linkGuardFailure(k1r, sh, undefined), "primary_released H0CA27085");
  assert.equal(linkGuardFailure(k1r, { ...sh, source_ids: { fec_candidate_id: "H0ZZ09009", merged_fec_candidate_ids: ["H0CA27085"] } }, primary), "claims_moved H0ZZ09009");
  assert.equal(linkGuardFailure(k1r, { ...sh, tier: "elected" }, primary), "tier_changed elected");
  assert.equal(linkGuardFailure(k1r, { ...sh, source_ids: { congress_gov: "Z000001", merged_fec_candidate_ids: ["H0CA27085"] } }, primary), "carries bioguide Z000001");
  // A K1 link by claim ignores the retired column and the primary, as before.
  const k1 = { cls: "link", evidence_kind: "feed_fec_id", person_key: "A000001", claims: "H0AA01001", retired: "S0AA00001", seed_id: "", term_start: "" };
  assert.equal(linkGuardFailure(k1, { id: "m", tier: "candidate", term_start: null, source_ids: { fec_candidate_id: "H0AA01001" } }), null);
});

test("the four invariants: one bioguide a person; no second bioguide row; the primary among its links; two links or more", () => {
  const people: ExistingPerson[] = [{ id: "ok", primary_official_id: "a" }, { id: "bad", primary_official_id: "b" }, { id: "lone", primary_official_id: "c" }, { id: "empty", primary_official_id: "d" }];
  const L = (person_id: string, official_id: string, evidence_kind: string, bioguide: string | null) =>
    ({ person_id, official_id, evidence_kind, bioguide, primary_official_id: people.find((p) => p.id === person_id)!.primary_official_id });
  const fails = invariantFailures(people, [
    L("ok", "a", "primary_bioguide", "A000001"), L("ok", "a2", "feed_fec_id", null),
    L("bad", "b", "feed_fec_id", "B000001"), L("bad", "b2", "reviewed", "C000001"),
    L("lone", "c", "primary_bioguide", "D000001"),
  ]);
  assert.deepEqual(fails, [
    "person bad holds 2 bioguides (B000001, C000001)",
    "person bad: the reviewed link b2 carries bioguide C000001",
    "person bad: its primary is linked as feed_fec_id",
    "person empty: its primary d is not one of its links",
    "person empty has 0 links",
    "person lone has 1 link",
  ]);
});

// ---------------------------------------------------------------------------
// cc-377 K3: the reviewed list. Rows shaped as the clone holds them (read 4).
// ---------------------------------------------------------------------------

const LIST_HEAD = "# format: person-links-reviewed/1\nverdict\tprimary_key\trow_key\tevidence_url\treviewed_on\tnote\n";
const L = (...cells: string[]) => cells.join("\t");
const list = (...lines: string[]): ReviewedLine[] => parseReviewedList(LIST_HEAD + lines.join("\n") + "\n");
const SANDERS_ROW = row("83a86ecb", "elected", { congress_gov: "S000033", fec_candidate_id: "S4VT00033" }, { full_name: "Bernard Sanders" });
const SANDERS_P = row("c532798c", "candidate", { fec_candidate_id: "P60007168" }, { role_title: "Candidate for President", full_name: "Bernard Sanders", source: "fec_bulk_cn" });
const SANDERS_LINK = L("link", "bioguide:S000033", "fec:P60007168", "https://www.fec.gov/data/candidate/P60007168/", "2026-12-07", "Craig 2026-12-07");

function planWith(listings: FeedMember[], rows: PersonRow[], reviewed: ReviewedLine[], opts: { links?: ExistingLink[]; people?: ExistingPerson[]; executive?: ExecutiveEntry[] } = {}) {
  return planPersonLinks({ feeds: [{ file: "legislators-current.json", listings }], executive: opts.executive ?? NO_EXEC, rows, links: opts.links ?? [], people: opts.people ?? [], reviewed });
}

test("D1: the repo's list parses — 18 link, 11 never, 4 hold — and every link line carries an evidence URL", () => {
  const lines = parseReviewedList(fs.readFileSync(path.join(__dirname, REVIEWED_FILE_NAME), "utf8"));
  const by = (v: string) => lines.filter((l) => l.verdict === v);
  assert.deepEqual([by("link").length, by("never").length, by("hold").length], [18, 11, 4]);
  assert.ok(by("link").every((l) => /^https:\/\//.test(l.evidence_url)));
  assert.ok(lines.every((l) => l.reviewed_on === "2026-12-07" && l.note.startsWith("Craig 2026-12-07")));
  assert.deepEqual(by("link").filter((l) => l.primary.kind === "seed").map((l) => [l.primary.value, l.row.kind, l.row.value]), [["potus_current", "fec", "P80001571"]]);
});

test("D1: a malformed line throws naming its line, before anything is planned", () => {
  const bad: Array<[string, RegExp]> = [
    [L("link", "bioguide:S000033", "fec:P60007168", "https://x/", "2026-12-07"), /line 3: 5 cells, not 6/],
    [L("maybe", "bioguide:S000033", "fec:P60007168", "https://x/", "2026-12-07", "n"), /line 3: verdict 'maybe'/],
    [L("link", "name:Bernard Sanders", "fec:P60007168", "https://x/", "2026-12-07", "n"), /line 3: primary_key 'name:Bernard Sanders' is not kind:value/],
    [L("link", "fec:P60007168", "bioguide:S000033", "https://x/", "2026-12-07", "n"), /line 3: primary_key 'fec:P60007168' must be a bioguide: or seed: key/],
    [L("link", "bioguide:S000033", "fec:P6000716", "https://x/", "2026-12-07", "n"), /line 3: row_key 'fec:P6000716': 'P6000716' is not a fec value/],
    [L("link", "bioguide:S000033", "fec:P60007168", "", "2026-12-07", "n"), /line 3: a link line needs an evidence_url/],
    [L("link", "bioguide:S000033", "fec:P60007168", "https://x/", "2026-02-30", "n"), /line 3: reviewed_on '2026-02-30'/],
    [L("link", "bioguide:S000033", "fec:P60007168", "https://x/", "2026-12-07", ""), /line 3: the note is empty/],
    [SANDERS_LINK + "\n" + L("never", "bioguide:S000033", "fec:P60007168", "", "2026-12-07", "n"), /line 4: bioguide:S000033 and fec:P60007168 are named on line 3 already/],
    [SANDERS_LINK + "\n" + L("link", "bioguide:H001075", "fec:P60007168", "https://x/", "2026-12-07", "n"), /line 4: fec:P60007168 is linked on line 3 already/],
  ];
  for (const [line, re] of bad) {
    assert.throws(() => list(line), (e: unknown) => e instanceof ReviewedListError && re.test(e.message), line);
  }
  assert.throws(() => parseReviewedList("verdict\tprimary_key\n"), /line 1: the first line must be '# format: person-links-reviewed\/1'/);
});

test("K3: a campaign line links the stub to the member's row by its keys; the ref carries the date, the key and the URL", () => {
  const p = planWith([member("S000033", ["S4VT00033", "H8VT01016"], "Bernard Sanders")], [SANDERS_ROW, SANDERS_P], list(SANDERS_LINK));
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.evidence_kind, e.evidence_ref, e.row_key, e.source]), [
    ["primary", "83a86ecb", "primary_bioguide", "S000033", "", null],
    ["link", "c532798c", "reviewed", "reviewed 2026-12-07 fec:P60007168 https://www.fec.gov/data/candidate/P60007168/", "fec:P60007168", "fec_bulk_cn"],
  ]);
  assert.deepEqual(p.reviewed.map((o) => [o.line, o.outcome, o.official_ids]), [[3, "link", ["c532798c"]]]);
  // A tier test does not apply (D3): an executive row is `elected` and links.
  const exec = row("6a0fe551", "elected", { congress_nomination_id: "119-60-08" }, { role_title: "Inspector General, Department of Labor", source: "congress_nominations" });
  const q = planWith([], [row("ca86c96c", "former", { congress_gov: "D000632" }), exec], list(L("link", "bioguide:D000632", "nomination:119-60-08", "https://oig.dol.gov/x", "2026-12-07", "n")));
  assert.deepEqual(q.entries.map((e) => [e.cls, e.official_id, e.evidence_kind]), [["primary", "ca86c96c", "primary_bioguide"], ["link", "6a0fe551", "reviewed"]]);
});

test("K3 holds: a key on two rows, on no row, or on the primary itself; a row carrying a bioguide; a fec: id the feeds list for another bioguide", () => {
  const twin = row("c532798d", "candidate", { fec_candidate_id: "P60007168" });
  const two = planWith([], [SANDERS_ROW, SANDERS_P, twin], list(SANDERS_LINK));
  assert.deepEqual(two.entries.map((e) => [e.cls, e.official_id, e.reason]), [
    ["hold_reviewed_unresolved", "c532798c", "line 3: fec:P60007168 is on 2 rows"],
    ["hold_reviewed_unresolved", "c532798d", "line 3: fec:P60007168 is on 2 rows"],
  ]);
  const none = planWith([], [SANDERS_ROW], list(SANDERS_LINK));
  assert.deepEqual([none.entries, none.reviewed.map((o) => [o.outcome, o.reason])], [[], [["hold_reviewed_unresolved", "no row holds fec:P60007168"]]]);
  const noPrimary = planWith([], [SANDERS_P, { ...SANDERS_ROW, id: "dup" }, row("dup2", "former", { congress_gov: "S000033" })], list(SANDERS_LINK));
  assert.deepEqual(noPrimary.entries.map((e) => [e.cls, e.official_id, e.primary_official_id, e.reason]), [["hold_no_primary", "c532798c", null, "line 3: bioguide:S000033 is on 2 rows"]]);
  const self = planWith([], [SANDERS_ROW], list(L("link", "bioguide:S000033", "fec:S4VT00033", "https://x/", "2026-12-07", "n")));
  assert.deepEqual(self.entries.map((e) => [e.cls, e.reason]), [["hold_reviewed_unresolved", "line 3: fec:S4VT00033 resolves to the primary 83a86ecb itself"]]);
  const carrier = planWith([], [SANDERS_ROW, { ...SANDERS_P, source_ids: { fec_candidate_id: "P60007168", congress_gov: "Z000001" } }], list(SANDERS_LINK));
  assert.deepEqual(carrier.entries.map((e) => [e.cls, e.reason]), [["hold_cross_bioguide", "line 3: c532798c carries bioguide Z000001"]]);
  // FEC's P60007168 listed for another member: the line does not decide against the feed.
  const crossed = planWith([member("Z000001", ["P60007168"])], [SANDERS_ROW, SANDERS_P, row("z", "elected", { congress_gov: "Z000001" })], list(SANDERS_LINK));
  assert.deepEqual(crossed.entries.filter((e) => e.person_key === "S000033").map((e) => [e.cls, e.reason]), [["hold_cross_bioguide", "line 3: the feeds list P60007168 for Z000001"]]);
});

test("D5: never and hold lines plan nothing; a key that would link a pair a never line names is hold_reviewed_never", () => {
  // Smith's House stub is listed for S000522 in this fixture, so K1 would link it; the never line says another person.
  const smith = row("f4953d9b", "elected", { congress_gov: "S000522" });
  const stub = row("233a8076", "candidate", { fec_candidate_id: "H0CA25253" }, { full_name: "Christopher Smith" });
  const p = planWith([member("S000522", ["H0CA25253"], "Christopher H. Smith")], [smith, stub], list(
    L("never", "bioguide:S000522", "fec:H0CA25253", "", "2026-12-07", "Craig 2026-12-07; another person of the same name"),
    L("hold", "bioguide:S000522", "plum:usplum-2c72077b7660e5c162b0a6abc72cb445dbdb4330", "", "2026-12-07", "Craig 2026-12-07; unread"),
  ));
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.reason]), [
    ["hold_reviewed_never", "233a8076", `never: ${REVIEWED_FILE_NAME} line 3 names bioguide:S000522 and fec:H0CA25253 (Craig 2026-12-07; another person of the same name)`],
  ]);
  assert.deepEqual(p.reviewed.map((o) => [o.line, o.verdict, o.outcome, o.official_ids]), [[3, "never", "never", ["233a8076"]], [4, "hold", "hold", []]]);
  assert.equal(linkClassCounts(p.entries).primary, 0, "no person: nothing links");
});

const PRESIDENT_SEED = row("9c39e82d", "elected", { official_seed_id: "potus_current" }, { term_start: "2025-01-20", role_title: "President of the United States", full_name: "Donald J. Trump" });
const PRESIDENT_STUB = row("579fcb44", "candidate", { fec_candidate_id: "P80001571" }, { role_title: "Candidate for President", full_name: "Donald Trump", source: "fec_bulk_cn" });
const PRESIDENT_LINE = L("link", "seed:potus_current", "fec:P80001571", "https://unitedstates.github.io/congress-legislators/executive.json", "2026-12-07", "Craig 2026-12-07; X1a");

test("X1a: the president's seed row and his FEC stub become one person; the seed row is the page, linked primary_reviewed; K2's hold on it goes", () => {
  const before = planWith([], [PRESIDENT_SEED, PRESIDENT_STUB], [], { executive: EXEC });
  assert.deepEqual(before.entries.map((e) => [e.cls, e.official_id]), [["hold_no_primary", "9c39e82d"]], "K2 alone: no bioguide for the prez term");
  const p = planWith([], [PRESIDENT_SEED, PRESIDENT_STUB], list(PRESIDENT_LINE), { executive: EXEC });
  assert.deepEqual(p.entries.map((e) => [e.person_key, e.cls, e.official_id, e.evidence_kind, e.evidence_ref, e.row_key]), [
    ["seed:potus_current", "primary", "9c39e82d", "primary_reviewed", "reviewed 2026-12-07 seed:potus_current https://unitedstates.github.io/congress-legislators/executive.json", "seed:potus_current"],
    ["seed:potus_current", "link", "579fcb44", "reviewed", "reviewed 2026-12-07 fec:P80001571 https://unitedstates.github.io/congress-legislators/executive.json", "fec:P80001571"],
  ]);
  // The plan applied: the second plan writes nothing, and the invariants and the primaries read hold.
  const people: ExistingPerson[] = [{ id: "p-potus", primary_official_id: "9c39e82d" }];
  const links: ExistingLink[] = p.entries.map((e) => ({ official_id: e.official_id, person_id: "p-potus", evidence_kind: e.evidence_kind!, evidence_ref: e.evidence_ref }));
  const again = planWith([], [PRESIDENT_SEED, PRESIDENT_STUB], list(PRESIDENT_LINE), { executive: EXEC, people, links });
  assert.deepEqual([again.entries, again.already_linked, again.reviewed[0]!.outcome], [[], 1, "already_linked"]);
  assert.deepEqual(invariantFailures(people, links.map((l) => ({ ...l, bioguide: null, primary_official_id: "9c39e82d" }))), []);
  assert.deepEqual(primaryFailures(people, links, [PRESIDENT_SEED, PRESIDENT_STUB]), [], "read by its seed key, never refused for want of a bioguide");
  assert.deepEqual(primaryFailures(people, links, [{ ...PRESIDENT_SEED, source_ids: { official_seed_id: "potus_2029" } }]).map((f) => [f.key, f.reason]), [["seed:potus_current", "seed_moved potus_2029"]]);
});

test("D4: a seed: primary beside a row carrying a bioguide refuses — in the plan, the guard and the invariants", () => {
  const carrying = { ...PRESIDENT_SEED, source_ids: { official_seed_id: "potus_current", congress_gov: "T000999" } };
  const p = planWith([], [carrying, PRESIDENT_STUB], list(PRESIDENT_LINE), { executive: EXEC });
  assert.deepEqual(p.entries.filter((e) => e.person_key === "seed:potus_current").map((e) => [e.cls, e.official_id, e.reason]), [
    ["hold_no_primary", "579fcb44", "line 3: seed:potus_current's row 9c39e82d carries bioguide T000999: it cannot be a page row by review (D4)"],
  ]);
  // The vice president's seed row is K2's record of Vance's person: it cannot be a page row too.
  const vp = row("vp", "elected", { official_seed_id: "vpotus_current" }, { term_start: "2025-01-20" });
  const q = planWith([], [row("v-senate", "former", { congress_gov: "V000137" }), vp, PRESIDENT_STUB],
    list(L("link", "seed:vpotus_current", "fec:P80001571", "https://x/", "2026-12-07", "n")), { executive: EXEC });
  assert.deepEqual(q.entries.filter((e) => e.person_key === "seed:vpotus_current").map((e) => [e.cls, e.reason]), [["hold_other_person", "line 3: seed:vpotus_current's row vp is a record of the person of v-senate in this plan"]]);
  const pr = { cls: "primary", evidence_kind: "primary_reviewed", person_key: "seed:potus_current", claims: "", seed_id: "potus_current", term_start: "" };
  assert.equal(linkGuardFailure(pr, PRESIDENT_SEED), null);
  assert.equal(linkGuardFailure(pr, carrying), "primary carries bioguide T000999");
  assert.deepEqual(invariantFailures([{ id: "p", primary_official_id: "9c39e82d" }], [
    { person_id: "p", official_id: "9c39e82d", evidence_kind: "primary_reviewed", bioguide: "T000999", primary_official_id: "9c39e82d" },
    { person_id: "p", official_id: "579fcb44", evidence_kind: "reviewed", bioguide: null, primary_official_id: "9c39e82d" },
  ]), ["person p: its page row is linked primary_reviewed and it holds bioguide T000999"]);
});

test("D7: a line whose row a key links to the same person is already_linked; a row a key held stays held", () => {
  const listed = planWith([member("S000033", ["S4VT00033", "P60007168"], "Bernard Sanders")], [SANDERS_ROW, SANDERS_P], list(SANDERS_LINK));
  assert.deepEqual(listed.entries.map((e) => [e.cls, e.official_id, e.evidence_kind]), [["primary", "83a86ecb", "primary_bioguide"], ["link", "c532798c", "feed_fec_id"]]);
  assert.deepEqual([listed.already_linked, listed.reviewed[0]!.outcome], [1, "already_linked"]);
  const notCandidate = planWith([member("S000033", ["S4VT00033", "P60007168"])], [SANDERS_ROW, { ...SANDERS_P, tier: "former" }], list(SANDERS_LINK));
  assert.deepEqual(notCandidate.entries.map((e) => [e.cls, e.official_id]), [["hold_not_candidate", "c532798c"]]);
  assert.deepEqual(notCandidate.reviewed.map((o) => [o.outcome, o.reason]), [["earlier_key", "an earlier key holds c532798c (hold_not_candidate); it stays as that key left it"]]);
});

test("D8: a reviewed link's guard re-reads its row key; the apply's count of the rows holding it must be one", () => {
  const rv = { cls: "link", evidence_kind: "reviewed", person_key: "S000033", claims: "P60007168", seed_id: "", term_start: "", row_key: "fec:P60007168" };
  const live = { id: "c532798c", tier: "candidate", term_start: null, source_ids: { fec_candidate_id: "P60007168" } };
  assert.equal(linkGuardFailure(rv, live, undefined, 1), null);
  assert.equal(linkGuardFailure(rv, live, undefined, 2), "fec:P60007168 is on 2 rows");
  assert.equal(linkGuardFailure(rv, { ...live, source_ids: { merged_fec_candidate_ids: ["P60007168"] } }, undefined, 1), "key_moved fec:P60007168 is not on this row", "a retired id is no claim");
  assert.equal(linkGuardFailure(rv, { ...live, source_ids: { fec_candidate_id: "P60007168", congress_gov: "S000033" } }, undefined, 1), "carries bioguide S000033");
  // An executive row stays linkable whatever its tier.
  const nom = { ...rv, row_key: "nomination:119-60-08" };
  assert.equal(linkGuardFailure(nom, { id: "e", tier: "elected", term_start: null, source_ids: { congress_nomination_id: "119-60-08" } }, undefined, 1), null);
});

// ---------------------------------------------------------------------------
// cc-377 K4: the feeds' Wikidata id, a row's own source key only (D6, read 2).
// ---------------------------------------------------------------------------

function wdMember(bioguide: string, q: string, full = "Someone Else"): FeedMember {
  return { ...member(bioguide, [], full), wikidata: q };
}
const ZELDIN = row("447386f6", "former", { congress_gov: "Z000017" }, { full_name: "Lee M. Zeldin" });
const ZELDIN_WD = row("809a4f14", null as unknown as string, { wikidata_id: "Q16221257" }, { role_title: "Head of EPA", full_name: "Lee Zeldin", source: "wikidata_agency_leadership" });

test("K4: a wikidata_agency_leadership row whose own wikidata_id is the member's id.wikidata links, as feed_wikidata_id", () => {
  const p = plan([wdMember("Z000017", "Q16221257", "Lee M. Zeldin")], [ZELDIN, ZELDIN_WD]);
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.evidence_kind, e.evidence_ref, e.row_key, e.source]), [
    ["primary", "447386f6", "primary_bioguide", "Z000017", "", null],
    ["link", "809a4f14", "feed_wikidata_id", "legislators-current.json Z000017 id.wikidata Q16221257", "wikidata:Q16221257", "wikidata_agency_leadership"],
  ]);
  assert.deepEqual([p.wikidata_not_own, p.wikidata_no_primary], [[], 0]);
});

test("K4 refuses a Q that is not the row's own key: on an FEC stub, a plum_book row's plum_id (read 2), a congress row's plum_id — each named", () => {
  const rows = [
    row("r-member", "elected", { congress_gov: "R000595" }),
    row("stub", "candidate", { fec_candidate_id: "P60006723", plum_id: "Q324546" }, { source: "fec_bulk_cn" }),
    row("plum", "elected", { plum_id: "Q324546" }, { source: "plum_book" }),
    row("wd-on-congress", "elected", { wikidata_id: "Q324546" }, { source: "congress_nominations" }),
    row("wd-with-claim", null as unknown as string, { wikidata_id: "Q324546", fec_candidate_id: "P60006723" }, { source: "wikidata_agency_leadership" }),
  ];
  const p = plan([wdMember("R000595", "Q324546", "Marco Rubio")], rows);
  assert.deepEqual(p.entries, [], "nothing links, so no person");
  assert.deepEqual(p.wikidata_not_own.map((w) => [w.official_id, w.key, w.q, w.bioguides, w.reason]), [
    ["plum", "plum_id", "Q324546", ["R000595"], "a plum_id on a plum_book row: plum-book's Phase 3b re-keys any non-sitting row it matches by name, its own included, so this Q may be a name's (cc-377 read 2)"],
    ["stub", "plum_id", "Q324546", ["R000595"], "a plum_id on a fec_bulk_cn row: plum-book's Phase 3b wrote it by name"],
    ["wd-on-congress", "wikidata_id", "Q324546", ["R000595"], "a wikidata_id on a congress_nominations row, not wikidata_agency_leadership's"],
    ["wd-with-claim", "wikidata_id", "Q324546", ["R000595"], "claims FEC P60006723"],
  ]);
});

test("K4 holds: a Q listed for two bioguides; a never pair; a listing whose bioguide is on no row is counted, not listed", () => {
  const a = row("a", "elected", { congress_gov: "A000001" });
  const b = row("b", "elected", { congress_gov: "B000001" });
  const wd = row("wd", null as unknown as string, { wikidata_id: "Q1" }, { source: "wikidata_agency_leadership" });
  const p = plan([wdMember("A000001", "Q1"), wdMember("B000001", "Q1")], [a, b, wd]);
  assert.deepEqual(p.entries.map((e) => [e.person_key, e.cls, e.official_id, e.reason]), [
    ["A000001", "hold_cross_bioguide", "wd", "Q1 also listed for B000001"],
    ["B000001", "hold_cross_bioguide", "wd", "Q1 also listed for A000001"],
  ]);
  const never = planWith([wdMember("A000001", "Q1")], [a, wd], list(L("never", "bioguide:A000001", "wikidata:Q1", "", "2026-12-07", "another")));
  assert.deepEqual(never.entries.map((e) => [e.cls, e.official_id]), [["hold_reviewed_never", "wd"]]);
  const noRow = plan([wdMember("C001041", "Q6294", "Hillary Rodham Clinton")], [row("3ff70767", null as unknown as string, { wikidata_id: "Q6294" }, { source: "wikidata_agency_leadership" })]);
  assert.deepEqual([noRow.entries, noRow.wikidata_no_primary, noRow.wikidata_not_own], [[], 1, []]);
});

test("K4 and K3 on one person: Zeldin's two EPA rows join his row, each by its own key; a second plan writes nothing", () => {
  const plumRow = row("b46bbc92", "elected", { plum_id: "usplum-74e0f3b21aba4f7a338742b509f86f485919dd7a" }, { role_title: "ADMINISTRATOR", source: "plum_book" });
  const lines = list(L("link", "bioguide:Z000017", "plum:usplum-74e0f3b21aba4f7a338742b509f86f485919dd7a", "https://www.epa.gov/aboutepa/epa-administrator", "2026-12-07", "Craig 2026-12-07; EPA Administrator, the PLUM row"));
  const rows = [ZELDIN, ZELDIN_WD, plumRow];
  const p = planWith([wdMember("Z000017", "Q16221257")], rows, lines);
  assert.deepEqual(p.entries.map((e) => [e.cls, e.official_id, e.evidence_kind]), [
    ["primary", "447386f6", "primary_bioguide"],
    ["link", "809a4f14", "feed_wikidata_id"],
    ["link", "b46bbc92", "reviewed"],
  ]);
  const people: ExistingPerson[] = [{ id: "p-z", primary_official_id: "447386f6" }];
  const links: ExistingLink[] = p.entries.map((e) => ({ official_id: e.official_id, person_id: "p-z", evidence_kind: e.evidence_kind!, evidence_ref: e.evidence_ref }));
  const again = planWith([wdMember("Z000017", "Q16221257")], rows, lines, { people, links });
  assert.deepEqual([again.entries, again.already_linked], [[], 2]);
});

test("D8: a Wikidata link's guard — the same Q in the same key, the same source, no bioguide, no FEC claim", () => {
  const k4 = { cls: "link", evidence_kind: "feed_wikidata_id", person_key: "Z000017", claims: "", seed_id: "", term_start: "", row_key: "wikidata:Q16221257", source: "wikidata_agency_leadership" };
  const live = { id: "809a4f14", tier: null, term_start: null, source_ids: { wikidata_id: "Q16221257" }, source: "wikidata_agency_leadership" };
  assert.equal(linkGuardFailure(k4, live), null);
  assert.equal(linkGuardFailure(k4, { ...live, source_ids: { wikidata_id: "Q1" } }), "key_moved wikidata:Q16221257 is not on this row");
  assert.equal(linkGuardFailure(k4, { ...live, source: "plum_book" }), "source_moved plum_book");
  assert.equal(linkGuardFailure(k4, { ...live, source_ids: { wikidata_id: "Q16221257", fec_candidate_id: "H8NY01148" } }), "claims H8NY01148");
  assert.equal(linkGuardFailure(k4, { ...live, source_ids: { wikidata_id: "Q16221257", congress_gov: "Z000017" } }), "carries bioguide Z000017");
});
