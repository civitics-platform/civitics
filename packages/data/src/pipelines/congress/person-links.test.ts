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
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  invariantFailures,
  isRetiredLink,
  linkClassCounts,
  linkGuardFailure,
  parseExecutive,
  planPersonLinks,
  type ExecutiveEntry,
  type ExistingLink,
  type ExistingPerson,
  type PersonRow,
  type PlanEntry,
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
  assert.match(linkGuardFailure({ ...k1, evidence_kind: "reviewed" }, stub)!, /never written by the linker/);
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
