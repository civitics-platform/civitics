// FIX-1475 (cc-370) — the person page's pure rules, pinned on the clone's own
// shapes: Hageman (a Representative with two candidacies), Vance (a former
// Senator whose second record is the Vice President's seed row), and the
// stored evidence_ref of each kind person-links.ts writes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  alsoLine,
  directoryPersonCards,
  groupPersonRows,
  holdsNothing,
  isTransientReadError,
  linkReason,
  linkReasonParts,
  orderRecords,
  personFromRow,
  personHeader,
  headerRecord,
  headerRoleLine,
  recordAnchor,
  recordName,
  recordStatus,
  redirectPairs,
  skipsPersonRedirect,
  sumAcrossRecords,
  type PersonRecord,
} from "./person-records";

const HAG = "ee4b5b14-6d76-4ec4-998b-a66a0a4e9ffe";
const HAG_SEN = "0e5c0b25-7ee7-4763-bb99-337fee90c680";
const HAG_HOUSE = "f4c02c90-c5de-47ef-9da0-a45cfd3beefd";
const VANCE = "2721374b-cafa-4fe0-b340-fafbc1aeefe4";
const VANCE_VP = "b9ad6389-68cf-45ec-bea9-e669c958d4a8";

function rec(over: Partial<PersonRecord> & { officialId: string }): PersonRecord {
  return {
    roleTitle: "Representative",
    tier: "elected",
    isActive: true,
    termStart: null,
    termEnd: null,
    cycle: null,
    bodyName: null,
    stateName: null,
    districtName: null,
    bodyId: null,
    bodyShortName: null,
    jurisdictionId: null,
    sourceKey: null,
    sourceUrl: null,
    stateOffice: false,
    evidenceKind: "feed_fec_id",
    evidenceRef: "x",
    linkedAt: null,
    ...over,
  };
}

const hageman = [
  rec({ officialId: HAG_HOUSE, roleTitle: "Candidate for Representative", tier: "candidate", cycle: "2024" }),
  rec({ officialId: HAG, roleTitle: "Representative", termStart: "2023-01-03", termEnd: "2027-01-03", evidenceKind: "primary_bioguide", evidenceRef: "H001096" }),
  rec({ officialId: HAG_SEN, roleTitle: "Candidate for Senator", tier: "candidate", cycle: "2026" }),
];
const vance = [
  rec({ officialId: VANCE, roleTitle: "Senator", tier: "former", isActive: false, termStart: "2023-01-03", termEnd: "2025-01-09" }),
  rec({ officialId: VANCE_VP, roleTitle: "Vice President of the United States", tier: "elected", isActive: true, termStart: "2025-01-20", termEnd: "2029-01-20" }),
];

// ─── G3 ─────────────────────────────────────────────────────────────────────

test("G3: a record's status — held now, ended, candidacy", () => {
  assert.equal(recordStatus({ tier: "elected", isActive: true }), "held");
  assert.equal(recordStatus({ tier: "former", isActive: false }), "ended");
  assert.equal(recordStatus({ tier: "elected", isActive: null }), "ended", "unknown is not held now");
  assert.equal(recordStatus({ tier: "candidate", isActive: true }), "candidacy", "an active candidacy is still a candidacy");
});

test("G3: held now first, then ended, then candidacies newest cycle first (Hageman)", () => {
  assert.deepEqual(orderRecords(hageman).map((r) => r.officialId), [HAG, HAG_SEN, HAG_HOUSE]);
});

test("G3: an office held now outranks the ended one (Vance: the vice presidency first)", () => {
  assert.deepEqual(orderRecords(vance).map((r) => r.officialId), [VANCE_VP, VANCE]);
});

test("G3: inside a group, newest term_start first; a missing date last; ties to the id", () => {
  const a = rec({ officialId: "a", termStart: "2019-01-03" });
  const b = rec({ officialId: "b", termStart: "2023-01-03" });
  const c = rec({ officialId: "c", termStart: null });
  const d = rec({ officialId: "d", termStart: "2023-01-03" });
  assert.deepEqual(orderRecords([c, a, d, b]).map((r) => r.officialId), ["b", "d", "a", "c"]);
  const x = rec({ officialId: "x", tier: "candidate", cycle: null });
  const y = rec({ officialId: "y", tier: "candidate", cycle: "2022" });
  assert.deepEqual(orderRecords([x, y]).map((r) => r.officialId), ["y", "x"]);
});

test("recordName names the cycle on a candidacy; recordAnchor is the lowercase id", () => {
  assert.equal(recordName(hageman[2]!), "Candidate for Senator, 2026");
  assert.equal(recordName(hageman[1]!), "Representative");
  assert.equal(recordAnchor(HAG_SEN.toUpperCase()), `record-${HAG_SEN}`);
});

// ─── G5 ─────────────────────────────────────────────────────────────────────

test("G5: primary_bioguide names the bioguide", () => {
  assert.match(linkReason("primary_bioguide", "H001096"), /bioguide ID H001096 in the congress-legislators data/);
});

test("G5: feed_fec_id names the file, the FEC id and the bioguide", () => {
  assert.equal(
    linkReason("feed_fec_id", "legislators-current.json H001096 id.fec S6WY00209"),
    "Linked because the congress-legislators file legislators-current.json lists FEC ID S6WY00209 for bioguide H001096.",
  );
});

test("G5: a retired feed_fec_id ref (the prod merge shells) says the filings moved — the id is NOT the last token", () => {
  const s = linkReason("feed_fec_id", "legislators-current.json H001096 id.fec H2WY00166 retired");
  assert.match(s, /lists FEC ID H2WY00166 for bioguide H001096\./);
  assert.match(s, /merged into the member's record/);
  assert.doesNotMatch(s, /FEC ID retired/);
});

test("G5: several FEC ids, comma-joined as the linker writes them", () => {
  assert.match(linkReason("feed_fec_id", "legislators-historical.json X000001 id.fec H0AA00001,S2AA00002"), /FEC IDs H0AA00001, S2AA00002 for bioguide X000001/);
});

test("G5: executive_bioguide names the office and the term start", () => {
  assert.equal(
    linkReason("executive_bioguide", "executive.json viceprez 2025-01-20 V000137"),
    "Linked because the congress-legislators file executive.json names bioguide V000137 as the vice president whose term began 2025-01-20.",
  );
  assert.match(linkReason("executive_bioguide", "executive.json prez 2025-01-20 X"), /as the president whose/);
});

test("G5 (cc-377 D11): a reviewed link says by review on its date and by which key, with its evidence as an outbound link", () => {
  const r = linkReasonParts("reviewed", "reviewed 2026-12-07 fec:P60007168 https://www.fec.gov/data/candidate/P60007168/");
  assert.deepEqual(r, {
    text: "Linked by review on 2026-12-07, by this record's FEC ID P60007168.",
    evidence: { href: "https://www.fec.gov/data/candidate/P60007168/", label: "fec.gov" },
  });
  assert.equal(linkReason("reviewed", "reviewed 2026-12-07 nomination:119-60-08 https://oig.dol.gov/public/Press%20Releases/OIG-Press-Release-010626.htm"),
    "Linked by review on 2026-12-07, by this record's Senate nomination 119-60-08. Evidence: https://oig.dol.gov/public/Press%20Releases/OIG-Press-Release-010626.htm");
  assert.match(linkReasonParts("reviewed", "reviewed 2026-12-07 plum:usplum-74e0 https://www.epa.gov/x").text, /by this record's Plum Book ID usplum-74e0\./);
});

test("G5 (cc-377 D11): an evidence that is not http or https prints as text, never as a link", () => {
  for (const url of ["javascript:alert(1)", "ftp://example.org/x", "docs/people.json", "data:text/html,x"]) {
    assert.deepEqual(linkReasonParts("reviewed", `reviewed 2026-12-07 fec:P60007168 ${url}`).evidence, { href: null, label: url }, url);
  }
});

test("G5 (cc-377 D11): feed_wikidata_id names the file, the bioguide and the Wikidata id", () => {
  assert.equal(
    linkReason("feed_wikidata_id", "legislators-current.json Z000017 id.wikidata Q16221257"),
    "Linked because the congress-legislators file legislators-current.json gives bioguide Z000017 the Wikidata ID Q16221257, the ID this record was created under.",
  );
  assert.equal(linkReason("feed_wikidata_id", "legislators-current.json Z000017 id.wikidata 16221257"), "Linked by feed_wikidata_id: legislators-current.json Z000017 id.wikidata 16221257");
});

test("G5 (cc-377 D11): primary_reviewed reads as the page's own record, as primary_bioguide does", () => {
  const r = linkReasonParts("primary_reviewed", "reviewed 2026-12-07 seed:potus_current https://unitedstates.github.io/congress-legislators/executive.json");
  assert.equal(r.text, "This record is this person's page by review on 2026-12-07: none of their records carries a bioguide ID. Every other record here is linked to it.");
  assert.deepEqual(r.evidence, { href: "https://unitedstates.github.io/congress-legislators/executive.json", label: "unitedstates.github.io" });
});

test("G5: an unknown kind and an unparseable ref print as stored", () => {
  assert.equal(linkReason("reviewed", "docs/people.json line 12"), "Linked by reviewed: docs/people.json line 12");
  assert.equal(linkReason("reviewed", "reviewed 2026-13-07 fec:P60007168 https://x/"), "Linked by reviewed: reviewed 2026-13-07 fec:P60007168 https://x/");
  assert.equal(linkReason("reviewed", "reviewed 2026-12-07 name:Trump https://x/"), "Linked by reviewed: reviewed 2026-12-07 name:Trump https://x/");
  assert.equal(linkReason("primary_reviewed", "reviewed 2026-12-07 seed:potus_current"), "Linked by primary_reviewed: reviewed 2026-12-07 seed:potus_current");
  assert.equal(linkReason("some_new_kind", "x"), "Linked by some_new_kind: x");
  assert.equal(linkReason("feed_fec_id", "something else"), "Linked by feed_fec_id: something else");
  assert.equal(linkReason("executive_bioguide", "executive.json chief 2025-01-20 V000137"), "Linked by executive_bioguide: executive.json chief 2025-01-20 V000137");
  assert.equal(linkReason("primary_bioguide", "H001096 extra"), "Linked by primary_bioguide: H001096 extra");
});

// ─── G4 ─────────────────────────────────────────────────────────────────────

test("G4: the sum line is drawn at two or more rows with money, never at one", () => {
  const rep = { votes: 1647, donorRecords: 3401, donationCents: 495_526_700 };
  const sen = { votes: 0, donorRecords: 337, donationCents: 83_772_600 };
  const house = { votes: 0, donorRecords: 178, donationCents: 57_084_300 };
  const empty = { votes: 0, donorRecords: 0, donationCents: 0 };
  assert.deepEqual(sumAcrossRecords([rep, sen, house]), { records: 3, cents: 636_383_600, donorRecords: 3916 });
  assert.deepEqual(sumAcrossRecords([rep, sen, empty]), { records: 2, cents: 579_299_300, donorRecords: 3738 });
  assert.equal(sumAcrossRecords([rep, empty]), null);
  assert.equal(sumAcrossRecords([rep]), null);
  assert.equal(sumAcrossRecords([]), null);
});

test("G4: a record whose figures were not read is not summed, and is not 'nothing'", () => {
  const unread = { votes: null, donorRecords: null, donationCents: null };
  assert.equal(sumAcrossRecords([{ votes: 0, donorRecords: 1, donationCents: 100 }, unread]), null);
  assert.equal(holdsNothing(unread), false);
  assert.equal(holdsNothing({ votes: 0, donorRecords: 0, donationCents: 0 }), true);
  assert.equal(holdsNothing({ votes: 0, donorRecords: 0, donationCents: 5 }), false);
});

// ─── G8 ─────────────────────────────────────────────────────────────────────

test("G8: Vance's header reads the vice presidency, with no Former badge", () => {
  const h = personHeader(orderRecords(vance), { roleTitle: "Senator", isActive: false });
  assert.deepEqual(h, { roleTitle: "Vice President of the United States", former: false, active: true });
});

test("G8: Hageman's header reads Representative", () => {
  const h = personHeader(orderRecords(hageman), { roleTitle: "Representative", isActive: true });
  assert.deepEqual(h, { roleTitle: "Representative", former: false, active: true });
});

test("FIX-1487 T8: Vance's header lines are the Vice President's record, not the page's Senator row", () => {
  const vp = { ...vance[1]!, bodyId: "gb-pres", bodyName: "Office of the President of the United States", bodyShortName: "Presidency", jurisdictionId: "j-us", stateName: "United States" };
  const sen = { ...vance[0]!, bodyId: "gb-sen", bodyName: "United States Senate", bodyShortName: "Senate", jurisdictionId: "j-oh", stateName: "Ohio" };
  const h = headerRecord(orderRecords([sen, vp]))!;
  assert.equal(h.officialId, VANCE_VP);
  assert.deepEqual([h.bodyName, h.bodyShortName, h.stateName, h.districtName, h.termStart, h.termEnd], [
    "Office of the President of the United States", "Presidency", "United States", null, "2025-01-20", "2029-01-20",
  ]);
  assert.equal(h.roleTitle, personHeader(orderRecords([sen, vp]), { roleTitle: "Senator", isActive: false }).roleTitle);
});

test("FIX-1487 T8: Hageman's header record is the page's own row; no records, no header record", () => {
  assert.equal(headerRecord(orderRecords(hageman))!.officialId, HAG);
  assert.equal(headerRecord([]), null);
});

test("G8: no record held now and an inactive row → Former; candidacies are not offices held", () => {
  const recs = orderRecords([
    rec({ officialId: "s", roleTitle: "Senator", tier: "former", isActive: false, termStart: "2019-01-03" }),
    rec({ officialId: "c", roleTitle: "Candidate for Senator", tier: "candidate", isActive: true, cycle: "2026" }),
  ]);
  assert.deepEqual(personHeader(recs, { roleTitle: "Senator", isActive: false }), { roleTitle: "Senator", former: true, active: false });
});

// ─── cc-472 A: the role line ────────────────────────────────────────────────

/** An unlinked row's header, as the page builds it. */
const unlinked = (roleTitle: string, isActive: boolean) => ({ roleTitle, former: isActive === false, active: isActive === true });

test("cc-472 A: an inactive row's role line says Former; an active row's is the bare title", () => {
  assert.equal(headerRoleLine(unlinked("Secretary of Homeland Security", false), false), "Former Secretary of Homeland Security");
  assert.equal(headerRoleLine(unlinked("Secretary of Homeland Security", true), false), "Secretary of Homeland Security");
});

test("cc-472 A: a candidacy keeps its title, active or not", () => {
  assert.equal(headerRoleLine(unlinked("Candidate for Representative", true), true), "Candidate for Representative");
  assert.equal(headerRoleLine(unlinked("Candidate for Representative", false), true), "Candidate for Representative");
});

test("cc-472 A: a title that already begins Former is not doubled", () => {
  assert.equal(headerRoleLine(unlinked("Former Delegate", false), false), "Former Delegate");
  assert.equal(headerRoleLine(unlinked("FORMER DELEGATE", false), false), "FORMER DELEGATE");
  assert.equal(headerRoleLine(unlinked("Formerly Delegated Officer", false), false), "Former Formerly Delegated Officer", "the word, not its letters");
});

test("cc-472 A: a linked person whose first record is held now reads the bare title (Vance)", () => {
  const h = personHeader(orderRecords(vance), { roleTitle: "Senator", isActive: false });
  assert.equal(headerRoleLine(h, false), "Vice President of the United States");
});

test("cc-472 A: a linked person with no office held now reads Former before the role the header names", () => {
  const recs = orderRecords([
    rec({ officialId: "s", roleTitle: "Senator", tier: "former", isActive: false, termStart: "2019-01-03" }),
    rec({ officialId: "c", roleTitle: "Candidate for Senator", tier: "candidate", isActive: true, cycle: "2026" }),
  ]);
  const first = headerRecord(recs)!;
  assert.equal(headerRoleLine(personHeader(recs, { roleTitle: "Senator", isActive: false }), recordStatus(first) === "candidacy"), "Former Senator");
});

test("cc-472 A/B: the page draws the two lines from the header's record, and the JSON-LD and the OG image keep the stored title", () => {
  const read = (rel: string) => readFileSync(join(__dirname, "..", "..", "app", "officials", "[id]", rel), "utf8").replace(/\r\n/g, "\n");
  const page = read("page.tsx");
  assert.match(page, /const headerIsCandidacy = hRec \? recordStatus\(hRec\) === "candidacy" : isCandidate;/);
  // cc-512: a row whose city's record ends has its own words; every other row, these.
  assert.match(page, /const roleLine = recordEnds \? [^:]+ : headerRoleLine\(header, headerIsCandidacy\);/);
  assert.match(page, /const termText = headerTermLine\(headerLines\.term, headerIsCandidacy, now\);/);
  assert.match(page, /<p className="mt-0\.5 text-base text-ink-soft">\{roleLine\}<\/p>/);
  assert.match(page, /jobTitle: header\.roleTitle,/);
  assert.equal((page.match(/\broleLine\b/g) ?? []).length, 2, "built once, drawn once: the metadata does not use it");
  assert.doesNotMatch(read("opengraph-image.tsx"), /headerRoleLine/);
});

// ─── G1 ─────────────────────────────────────────────────────────────────────

const link = (id: string, kind: string, ref: string, o: Record<string, unknown> = {}) => ({
  evidence_kind: kind,
  evidence_ref: ref,
  linked_at: "2026-12-02T05:24:36.167725+00:00",
  officials: { id, role_title: "Representative", tier: "elected", is_active: true, term_start: null, term_end: null, district_name: null, primary_source: null, primary_source_url: null, cycle: null, jurisdictions: { name: "Wyoming" }, governing_bodies: { name: "United States House of Representatives", short_name: "House" }, ...o },
});

test("G1: the read's answer (quoted shape, Hageman) → a Person in G3 order", () => {
  const row = {
    person_id: "055f1a26-7e64-4e5c-a152-f365232ca923",
    people: {
      id: "055f1a26-7e64-4e5c-a152-f365232ca923",
      display_name: "Harriet M. Hageman",
      primary_official_id: HAG,
      official_person_links: [
        link(HAG, "primary_bioguide", "H001096", { term_start: "2023-01-03", term_end: "2027-01-03", primary_source: "congress_gov", primary_source_url: "https://www.congress.gov/member/H001096" }),
        link(HAG_SEN, "feed_fec_id", "legislators-current.json H001096 id.fec S6WY00209", { role_title: "Candidate for Senator", tier: "candidate", cycle: "2026", governing_bodies: { name: "United States Senate", short_name: "Senate" }, primary_source: "fec" }),
        link(HAG_HOUSE, "feed_fec_id", "legislators-current.json H001096 id.fec H2WY00166", { role_title: "Candidate for Representative", tier: "candidate", cycle: "2024" }),
      ],
    },
  };
  const p = personFromRow(row)!;
  assert.equal(p.displayName, "Harriet M. Hageman");
  assert.equal(p.pageOfficialId, HAG);
  assert.deepEqual(p.records.map((r) => r.officialId), [HAG, HAG_SEN, HAG_HOUSE]);
  const sen = p.records[1]!;
  assert.equal(sen.bodyName, "United States Senate");
  assert.equal(sen.stateName, "Wyoming");
  assert.equal(sen.cycle, "2026");
  assert.equal(sen.sourceKey, "fec");
  assert.equal(p.records[0]!.sourceUrl, "https://www.congress.gov/member/H001096");
  // FIX-1487 (T8): the ids the header links need, when the read embeds them.
  assert.deepEqual([sen.bodyId, sen.bodyShortName, sen.jurisdictionId], [null, "Senate", null]);
  const withIds = personFromRow({ ...row, people: { ...row.people, official_person_links: [link(HAG, "primary_bioguide", "H001096", {
    jurisdictions: { id: "j-wy", name: "Wyoming" }, governing_bodies: { id: "gb-house", name: "United States House of Representatives", short_name: "House" },
  })] } })!;
  assert.deepEqual([withIds.records[0]!.bodyId, withIds.records[0]!.bodyShortName, withIds.records[0]!.jurisdictionId], ["gb-house", "House", "j-wy"]);
});

test("G1: no link, or a malformed answer, is no person", () => {
  assert.equal(personFromRow(null), null);
  assert.equal(personFromRow({ person_id: "p", people: null }), null);
  assert.equal(personFromRow({ person_id: "p", people: { id: "p", primary_official_id: null, official_person_links: [] } }), null);
  // The page's own row is not among the person's records → no section, not a guess.
  assert.equal(
    personFromRow({ person_id: "p", people: { id: "p", primary_official_id: HAG, official_person_links: [link(HAG_SEN, "feed_fec_id", "r")] } }),
    null,
  );
});

test("G1: a link whose officials row did not embed is dropped, not invented", () => {
  const p = personFromRow({
    person_id: "p",
    people: { id: "p", display_name: "X", primary_official_id: HAG, official_person_links: [link(HAG, "primary_bioguide", "H001096"), { evidence_kind: "feed_fec_id", evidence_ref: "r", officials: null }] },
  })!;
  assert.deepEqual(p.records.map((r) => r.officialId), [HAG]);
});

test("G1: a timeout, a cancel or a network failure is transient; a schema/embed error is not", () => {
  assert.equal(isTransientReadError(null), false);
  assert.equal(isTransientReadError(new Error("Supabase query timed out after 3000ms")), true);
  assert.equal(isTransientReadError({ code: "57014", message: "canceling statement" }), true);
  assert.equal(isTransientReadError({ code: "PGRST003" }), true);
  assert.equal(isTransientReadError({ code: "" , message: "TypeError: fetch failed" }), true);
  assert.equal(isTransientReadError({ code: "PGRST200", message: "Could not find a relationship" }), false);
  assert.equal(isTransientReadError({ code: "PGRST201", message: "more than one relationship" }), false);
  assert.equal(isTransientReadError({ code: "PGRST116" }), false);
  assert.equal(isTransientReadError({ code: "42P01" }), false);
  assert.equal(isTransientReadError({ code: "42703" }), false);
});

// ─── G6 ─────────────────────────────────────────────────────────────────────

const pr = (from: unknown, to: unknown) => ({ official_id: from, people: { primary_official_id: to } });

test("G6: the list's rows → (other record → person's page), self rows dropped, keys lowercased", () => {
  const m = redirectPairs([pr(HAG_SEN, HAG), pr(HAG_HOUSE.toUpperCase(), HAG), pr(HAG, HAG), pr(VANCE_VP, VANCE)]);
  assert.deepEqual([...m.entries()].sort(), [
    [HAG_HOUSE, HAG],
    [HAG_SEN, HAG],
    [VANCE_VP, VANCE],
  ].sort());
  assert.equal(m.has(HAG), false, "the person's page row is never in the list");
});

test("G6: a malformed row is dropped", () => {
  const m = redirectPairs([null, 7, {}, { official_id: HAG_SEN }, { official_id: HAG_SEN, people: null }, pr(HAG_SEN, 5), pr(VANCE_VP, VANCE)]);
  assert.deepEqual([...m.entries()], [[VANCE_VP, VANCE]]);
});

test("G6: a person whose page row is someone else's record is dropped (no redirect chains)", () => {
  // Person A's page row VANCE is linked to person B (page HAG) as one of B's records.
  const m = redirectPairs([pr(VANCE, HAG), pr(VANCE_VP, VANCE), pr(HAG_SEN, HAG)]);
  assert.equal(m.get(VANCE_VP), undefined, "A's record would 307 to a page that itself 307s");
  assert.equal(m.get(VANCE), HAG);
  assert.equal(m.get(HAG_SEN), HAG);
});

test("G6: ?record=1 skips the redirect; any other value does not", () => {
  assert.equal(skipsPersonRedirect(new URLSearchParams("record=1")), true);
  assert.equal(skipsPersonRedirect(new URLSearchParams("record=0")), false);
  assert.equal(skipsPersonRedirect(new URLSearchParams("")), false);
  assert.equal(skipsPersonRedirect(new URLSearchParams("utm_source=x&record=1")), true);
});

// ─── FIX-1488 (cc-393): the readers ─────────────────────────────────────────

test("R3(a) alsoLine: nothing prints nothing; one; two; three and five show two then +N more", () => {
  assert.equal(alsoLine(undefined), null);
  assert.equal(alsoLine(null), null);
  assert.equal(alsoLine([]), null);
  assert.equal(alsoLine(["", "  "]), null, "blank names are not records");
  assert.equal(alsoLine(["Senator"]), "also: Senator");
  assert.equal(alsoLine(["Representative", "Candidate for Senator, 2024"]), "also: Representative · Candidate for Senator, 2024");
  assert.equal(alsoLine(["A", "B", "C"]), "also: A · B +1 more");
  assert.equal(alsoLine(["A", "B", "C", "D", "E"]), "also: A · B +3 more");
});

// Persons for D5: P (page P0, records P0 P1 P2), Q (page Q0 not in the list, records Q1 Q2), S (page S0 alone).
const dl = (officialId: string, personId: string, pageOfficialId: string) => ({ officialId, personId, pageOfficialId });
const LINKS = [
  dl("P0", "p", "P0"), dl("P1", "p", "P0"), dl("P2", "p", "P0"),
  dl("Q0", "q", "Q0"), dl("Q1", "q", "Q0"), dl("Q2", "q", "Q0"),
  dl("S0", "s", "S0"),
];

test("R5: the page row in the list — the person's other records leave, the page row carries +N", () => {
  const cards = directoryPersonCards(["P1", "U1", "P0", "P2"], LINKS);
  assert.deepEqual(cards, [
    { id: "U1", personPageId: null, moreRecords: 0 },
    { id: "P0", personPageId: "P0", moreRecords: 2 },
  ]);
});

test("R5: only another record in the list — it stays and opens the person's page", () => {
  assert.deepEqual(directoryPersonCards(["U1", "Q2"], LINKS), [
    { id: "U1", personPageId: null, moreRecords: 0 },
    { id: "Q2", personPageId: "Q0", moreRecords: 2 },
  ]);
});

test("R5: two other records and no page row — the first in the list's order stays, the second leaves", () => {
  assert.deepEqual(directoryPersonCards(["Q2", "U1", "Q1"], LINKS), [
    { id: "Q2", personPageId: "Q0", moreRecords: 2 },
    { id: "U1", personPageId: null, moreRecords: 0 },
  ]);
});

test("R5: an unlinked row is untouched, and the list's order is kept", () => {
  const ids = ["U3", "U1", "U2"];
  assert.deepEqual(directoryPersonCards(ids, LINKS).map((c) => c.id), ids);
  assert.ok(directoryPersonCards(ids, LINKS).every((c) => c.personPageId === null && c.moreRecords === 0));
  assert.deepEqual(directoryPersonCards(ids, []).map((c) => c.id), ids, "no links read: the list as it was");
});

test("R5: the page row past the cap — exactly one of the person's records keeps a card", () => {
  // The first 1,000 hold Q1 and Q2; Q0 sorts past them. Never zero cards for Q.
  const cards = directoryPersonCards(["Q1", "Q2"], LINKS);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0], { id: "Q1", personPageId: "Q0", moreRecords: 2 });
});

test("R5: N = 0 — a person of one record keeps its card with no +N", () => {
  assert.deepEqual(directoryPersonCards(["S0"], LINKS), [{ id: "S0", personPageId: "S0", moreRecords: 0 }]);
});

test("R5: every person with a record in the list keeps exactly one card", () => {
  const ids = ["Q2", "P1", "U1", "S0", "P0", "Q1", "P2"];
  const cards = directoryPersonCards(ids, LINKS);
  const perPerson = new Map<string, number>();
  for (const c of cards) if (c.personPageId) perPerson.set(c.personPageId, (perPerson.get(c.personPageId) ?? 0) + 1);
  assert.deepEqual([...perPerson.entries()].sort(), [["P0", 1], ["Q0", 1], ["S0", 1]]);
  assert.deepEqual(cards.map((c) => c.id), ["Q2", "U1", "S0", "P0"]);
});

test("R6(a): a person's two records apart in the ranking end together, in G3's order, at the best-ranked one's place", () => {
  type Row = { id: string; person: string | null };
  const recs = new Map(hageman.map((r) => [r.officialId, r]));
  // Ranked: the Senate candidacy first, an unlinked row, then the House seat (held now).
  const ranked: Row[] = [
    { id: HAG_SEN, person: "hag" },
    { id: "U1", person: null },
    { id: HAG, person: "hag" },
    { id: "U2", person: null },
  ];
  const out = groupPersonRows(ranked, (r) => (r.person ? { personId: r.person, record: recs.get(r.id)! } : null));
  assert.deepEqual(out.map((r) => r.id), [HAG, HAG_SEN, "U1", "U2"]);
});

test("R6(a): an unlinked row keeps its place; no row is added or dropped", () => {
  type Row = { id: string; person: string | null };
  const recs = new Map([...hageman, ...vance].map((r) => [r.officialId, r]));
  const ranked: Row[] = [
    { id: "U1", person: null },
    { id: VANCE, person: "vance" },
    { id: "U2", person: null },
    { id: HAG_HOUSE, person: "hag" },
    { id: VANCE_VP, person: "vance" },
    { id: HAG, person: "hag" },
    { id: "U3", person: null },
  ];
  const out = groupPersonRows(ranked, (r) => (r.person ? { personId: r.person, record: recs.get(r.id)! } : null));
  assert.deepEqual(out.map((r) => r.id), ["U1", VANCE_VP, VANCE, "U2", HAG, HAG_HOUSE, "U3"]);
  assert.equal(out.length, ranked.length);
});
