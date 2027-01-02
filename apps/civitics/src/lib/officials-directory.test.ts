/**
 * cc-501 (FIX-1565) — the officials directory lists the people who hold office,
 * and a state brings its legislators. cc-505 — not the ones whose source does
 * not record who still serves.
 *
 * PostgREST is a stubbed fetch under the real client that answers the request
 * it is sent from a table of the clone's shapes (2026-12-26): postgrest-stub.ts.
 * This runner does not render JSX, so the page's and the list's wiring is read
 * as source.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { resolveBrowseParams } from "./browse/legacy";
import { createDegradedSink } from "./degraded-render";
import {
  chamberChoices, chamberTag, directoryCards, directoryDescription, directoryHref, leftOutLine, noVotesLine, NOT_LISTED_LINE, searchEveryoneHref,
} from "./officials-directory";
import { directoryAsk, leftOutAs, readDirectory, readEngagedOutside, toOfficialRow, type DirectoryAsk } from "./officials-directory-read";
import { answers } from "./postgrest-stub";
import { US_PLACES } from "./us-places-list";

const APP = join(__dirname, "..", "..", "app");
const code = (rel: string) =>
  readFileSync(join(APP, rel), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// ── The table ───────────────────────────────────────────────────────────────

type Row = {
  id: string; full_name: string; last_name: string | null; role_title: string; tier: string; is_active: boolean;
  source_ids: Record<string, string>; metadata: Record<string, string>;
  jurisdictions: { name: string; type: string; short_name: string }; governing_bodies: { short_name: string | null; type: string } | null;
};
const US = { name: "United States", type: "country", short_name: "US" };
const NH = { name: "New Hampshire", type: "state", short_name: "NH" };
const IL = { name: "Illinois", type: "state", short_name: "IL" };
const DC = { name: "District of Columbia", type: "federal_district", short_name: "DC" };
const SEATTLE = { name: "Seattle", type: "city", short_name: "SEA" }, SF = { name: "San Francisco", type: "city", short_name: "SF" };
const HOUSE = { short_name: "House", type: "legislature_lower" }, SENATE = { short_name: "Senate", type: "legislature_upper" };

let made = 0;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (over: Partial<Row>): Row => ({
  id: uuid(++made), full_name: `Person ${made}`, last_name: `Person ${made}`, role_title: "Official", tier: "elected", is_active: true,
  source_ids: {}, metadata: {}, jurisdictions: US, governing_bodies: null, ...over,
});
const many = (n: number, over: (i: number) => Partial<Row>) => Array.from({ length: n }, (_, i) => row(over(i)));

const KIND = {
  senator: row({ full_name: "Elizabeth Warren", last_name: "Warren", role_title: "Senator", source_ids: { congress_gov: "W000817" }, jurisdictions: IL, governing_bodies: SENATE }),
  president: row({ role_title: "President of the United States", metadata: { source: "executive_seed" }, governing_bodies: { short_name: "Presidency", type: "executive" } }),
  agencyHead: row({ role_title: "Secretary of State", metadata: { source: "wikidata_agency_leadership" } }),
  governor: row({ full_name: "JB Pritzker", role_title: "Governor", metadata: { source: "wikidata_governors" }, jurisdictions: IL, governing_bodies: { short_name: null, type: "executive" } }),
  judge: row({ role_title: "Federal Judge", source_ids: { courtlistener_person_id: "1213" }, governing_bodies: { short_name: "CA9", type: "judicial" } }),
  judgeInTheList: row({ role_title: "Circuit Judge", source_ids: { courtlistener_person_id: "77", fjc_nid: "1391096" }, governing_bodies: { short_name: "CA9", type: "judicial" } }),
  council: row({ role_title: "Council Member", source_ids: { "legistar:seattle": "186" }, jurisdictions: SEATTLE, governing_bodies: { short_name: "City Council", type: "municipal_council" } }),
  formerLegislatorNowMember: row({ role_title: "Representative", source_ids: { congress_gov: "X000001", openstates_id: "ocd-person/9" }, jurisdictions: NH, governing_bodies: HOUSE }),
  supervisor: row({ full_name: "Aaron Peskin", last_name: "Peskin", role_title: "Council Member", source_ids: { "legistar:sfgov": "402", fec_id: "H0" }, jurisdictions: SF, governing_bodies: { short_name: "Board of Supervisors", type: "municipal_council" } }),
  legislator: row({ role_title: "Representative", last_name: null, source_ids: { openstates_id: "ocd-person/1" }, jurisdictions: NH, governing_bodies: { short_name: "NH House", type: "legislature_lower" } }),
  dcCouncil: row({ role_title: "State Senator", last_name: null, source_ids: { openstates_id: "ocd-person/2" }, jurisdictions: DC, governing_bodies: { short_name: "DC Senate", type: "legislature_upper" } }),
  candidate: row({ full_name: "Warren Weisman", role_title: "Candidate for President", tier: "candidate", metadata: { source: "fec_bulk_cn" }, governing_bodies: { short_name: "Presidency", type: "executive" } }),
  houseCandidate: row({ role_title: "Candidate for Representative", tier: "candidate", metadata: { source: "fec_bulk_cn" }, jurisdictions: NH, governing_bodies: HOUSE }),
  plum: row({ role_title: "Governor", last_name: null, metadata: { source: "plum_book" } }), // the Postal Service's board
  nominee: row({ last_name: null, metadata: { source: "congress_nominations" }, jurisdictions: IL }),
  formerMember: row({ role_title: "Senator", is_active: false, source_ids: { congress_gov: "M000303" }, jurisdictions: NH, governing_bodies: SENATE }),
  formerLegislator: row({ role_title: "State Representative", last_name: null, tier: "former", is_active: false, source_ids: { openstates_id: "ocd-person/3" }, jurisdictions: NH, governing_bodies: { short_name: "NH House", type: "legislature_lower" } }),
  formerJudge: row({ role_title: "Federal Judge", is_active: false, source_ids: { courtlistener_person_id: "9" } }),
} satisfies Record<string, Row>;
type Kind = keyof typeof KIND;

// ── The reads, answered ─────────────────────────────────────────────────────

const aliased = (r: Row) => ({ ...r, record_source: r.metadata["source"] ?? null });
const official = (kind: Kind) => toOfficialRow(aliased(KIND[kind]));

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

function clone(table: readonly Row[], fail?: (url: URL) => boolean) {
  const reads: URL[] = [], logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    reads.push(url);
    const [status, body] = fail?.(url)
      ? [500, { message: "canceling statement due to statement timeout", code: "57014" }]
      : [200, answers(table, url).map(aliased)];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { db: createClient("http://127.0.0.1:1", "test-key", { auth: { persistSession: false } }), reads, logged };
}

const PLAIN: DirectoryAsk = { state: null, includeFormer: false, selected: null };
const kindOf = new Map(Object.entries(KIND).map(([k, r]) => [r.id, k as Kind]));
const kinds = (rows: Array<{ id: string }>) => rows.map((r) => kindOf.get(r.id) ?? r.id).sort();
const ONE_OF_EACH = Object.values(KIND);

// ── A, C: who is listed ─────────────────────────────────────────────────────

test("A: the list is the people who hold office; a candidate, a state legislator and an appointee are not in it", async () => {
  const { listed, former, selected } = await readDirectory(clone(ONE_OF_EACH).db, PLAIN);
  assert.deepEqual(kinds(listed), ["agencyHead", "council", "formerLegislatorNowMember", "governor", "judgeInTheList", "president", "senator"]);
  assert.deepEqual([former, selected], [[], null]);
});

test("cc-505 A: a judge the Judicial Center's list has not confirmed and a San Francisco supervisor are not listed, by source and never by title", async () => {
  assert.deepEqual(
    [{ courtlistener_person_id: "1" }, { courtlistener_person_id: "1", plum_id: "p" }, { courtlistener_person_id: "1", fjc_nid: "2" }, { courtlistener_person_id: "1", fjc_nid: 2 }, { fjc_nid: "2" },
      { "legistar:sfgov": "1" }, { "legistar:sfgov": 1, fec_id: "H0" }, { "legistar:seattle": "1" }, { congress_gov: "W000817" }, {}, null].map(leftOutAs),
    ["judges", "judges", null, null, null, "supervisors", "supervisors", null, null, null, null]);
  const titled = row({ role_title: "Federal Judge" });
  const { listed } = await readDirectory(clone([titled]).db, PLAIN);
  assert.deepEqual(listed.map((r) => r.id), [titled.id]);
});

test("cc-505 A: a selected judge or supervisor still opens; one with an engagement signal does not come back into the list", async () => {
  for (const kind of ["judge", "supervisor"] as const) {
    const read = await readDirectory(clone(ONE_OF_EACH).db, { ...PLAIN, selected: KIND[kind].id });
    assert.equal(kinds(read.listed).includes(kind), false);
    const cards = directoryCards({ listed: read.listed, added: [], selected: read.selected, links: [] });
    assert.deepEqual([cards.selectedId, kinds(cards.cards).includes(kind)], [KIND[kind].id, true], kind);
  }
  const ids = [KIND.judge.id, KIND.supervisor.id, KIND.judgeInTheList.id, KIND.candidate.id];
  assert.deepEqual(kinds(await readEngagedOutside(clone(ONE_OF_EACH).db, ids, PLAIN)), ["candidate", "judgeInTheList"]);
});

test("cc-505 B: the page says whom this view leaves out, and only them", async () => {
  const said = async (table: readonly Row[], state: string | null = null) => {
    const { leftOut, judgesListed } = await readDirectory(clone(table).db, { ...PLAIN, state });
    return leftOutLine(leftOut, judgesListed);
  };
  const both = [KIND.senator, KIND.judge, KIND.supervisor], rule = "left out until our record of who serves is right.";
  assert.equal(await said(both), `Federal judges and San Francisco's supervisors are ${rule}`);
  assert.equal(await said([KIND.supervisor, KIND.judgeInTheList]), `San Francisco's supervisors are ${rule}`);
  assert.equal(await said([...both, KIND.judgeInTheList]), `Some federal judges and San Francisco's supervisors are ${rule}`);
  assert.equal(await said([KIND.senator, KIND.judgeInTheList, KIND.formerJudge]), null);
  assert.equal(await said(both, "IL"), null, "the judges sit on the country and the supervisors on a city");
  assert.equal(await said([...both, row({ source_ids: { courtlistener_person_id: "5" }, jurisdictions: IL })], "IL"), `Federal judges are ${rule}`);
  assert.match(code("officials/page.tsx"), /leftOut=\{leftOutLine\(leftOut, judgesListed\)\}/);
  assert.match(code("officials/components/OfficialsList.tsx"), /\{NOT_LISTED_LINE\}\{leftOut && ` \$\{leftOut\}`\}\{" "\}/);
});

test("A, C: past 1,000 rows every one of the 537 members is in the list, and no row twice", async () => {
  const members = many(537, (i) => ({ last_name: `Z${String(i).padStart(3, "0")}`, role_title: i < 100 ? "Senator" : "Representative", source_ids: { congress_gov: `Z${i}` }, jurisdictions: NH }));
  const table = [...many(1200, () => ({ last_name: "Aaron", tier: "candidate", metadata: { source: "fec_bulk_cn" } })), ...many(600, () => ({ last_name: "Baker", role_title: "Federal Judge" })), ...members];
  const c = clone(table);
  const { listed } = await readDirectory(c.db, PLAIN);
  assert.equal(listed.filter((r) => r.level === "Federal" && r.state_name === "New Hampshire").length, 537);
  assert.deepEqual([listed.length, new Set(listed.map((r) => r.id)).size], [1137, 1137]);
  assert.deepEqual(c.reads.map((u) => [u.searchParams.get("offset"), u.searchParams.get("limit"), u.searchParams.get("order")]),
    [["0", "1000", "last_name.asc,id.asc"], ["1000", "1000", "last_name.asc,id.asc"]]);
});

test("C: a page that does not complete loses the list: the rows before it are not the whole of it (FIX-1570)", async () => {
  const sink = createDegradedSink();
  const c = clone(many(1100, () => ({})), (url) => url.searchParams.get("offset") === "1000");
  const { listed, lost } = await readDirectory(c.db, PLAIN, { sink });
  assert.deepEqual([listed.length, lost.map((r) => [r.label, r.late])], [0, [["officials:directory", true]]]);
  assert.ok(sink.reads.length > 0 && sink.reads.every((r) => r.label === "officials:directory"));
  assert.ok(c.logged.some((l) => l.includes("[officials:directory] officials not read")));
});

// ── B: a state ──────────────────────────────────────────────────────────────

test("B: a state brings its legislators beside its own rows of the list, and nobody else's", async () => {
  const table = [...ONE_OF_EACH, ...many(1250, () => ({ last_name: null, source_ids: { openstates_id: "x" }, jurisdictions: NH, governing_bodies: { short_name: "NH House", type: "legislature_lower" } }))];
  const nh = await readDirectory(clone(table).db, { ...PLAIN, state: "NH" });
  assert.equal(nh.listed.length, 1252);
  assert.deepEqual(kinds(nh.listed).filter((k) => k in KIND), ["formerLegislatorNowMember", "legislator"]);
  const il = await readDirectory(clone(table).db, { ...PLAIN, state: "IL" });
  assert.deepEqual(kinds(il.listed), ["governor", "senator"], "not the nominee who sits on the state");
  assert.deepEqual(kinds((await readDirectory(clone(table).db, { ...PLAIN, state: "DC" })).listed), ["dcCouncil"]);
});

test("B: a state is one of the 56 places; an unknown one, a list or nothing is the whole list", () => {
  assert.equal(US_PLACES.length, 56);
  for (const [code_] of US_PLACES) assert.equal(directoryAsk({ state: code_ }).state, code_);
  assert.equal(directoryAsk({ state: "nh" }).state, "NH");
  for (const state of ["ZZ", "FR", "New Hampshire", "", "NH,IL", ["NH", "IL"], undefined]) assert.deepEqual(directoryAsk({ state }), PLAIN, String(state));
});

test("B: the state control pushes the address; no link names a state, and the control lists every place", () => {
  const list = code("officials/components/OfficialsList.tsx");
  assert.match(list, /router\.push\(directoryHref\(\{ state: code, former: includeFormer \}\), \{ scroll: false \}\)/);
  assert.match(list, /places\.map\(\(\[code, name\]\) => \(\s*<option key=\{code\} value=\{code\}>\{name\}<\/option>/);
  assert.deepEqual([...list.matchAll(/href=\{(directoryHref\([^\n]*\))\}\n/g)].map((m) => m[1]), ["directoryHref({ state })", "directoryHref({ state, former: true })"]);
  assert.match(code("officials/page.tsx"), /places=\{US_PLACES\}/);
  assert.deepEqual(
    [directoryHref({}), directoryHref({ state: null, former: true }), directoryHref({ state: "NH" }), directoryHref({ state: "NH", former: true })],
    ["/officials", "/officials?status=all", "/officials?state=NH", "/officials?state=NH&status=all"]);
});

// ── D: who is not listed, and where they are ────────────────────────────────

test("D: the line says who is not here, and the search it links to carries the name whole", () => {
  assert.equal(NOT_LISTED_LINE, "Candidates and agency appointees aren't listed here.");
  assert.equal(searchEveryoneHref("  "), "/search?scope=officials");
  for (const name of ["warren", `O'Neil, "Tip" & Sons`, "José Velásquez #2", "100% +1"]) {
    const url = new URL(searchEveryoneHref(` ${name} `), "http://x");
    assert.deepEqual([...url.searchParams], [["scope", "officials"], ["q", name]]);
    const { state } = resolveBrowseParams(url.searchParams);
    assert.deepEqual([state.scope, state.q], ["officials", name], "as /search reads it");
  }
  const list = code("officials/components/OfficialsList.tsx");
  assert.equal(list.match(/<Link href=\{searchEveryoneHref\(typedName\)\} prefetch=\{false\}/g)?.length, 2);
  assert.match(list, /No one here matches “\{typedName\}”\./);
  assert.match(list, /Search everyone for “\{typedName\}”/);
});

test("F: the count says officials, and the page says who they are; judges are named when the list holds one", async () => {
  assert.doesNotMatch(code("officials/components/OfficialsList.tsx"), /\bmembers\b/);
  const says = async (...table: Row[]) => directoryDescription((await readDirectory(clone(table).db, PLAIN)).judgesListed);
  assert.equal(await says(KIND.senator, KIND.judge), "The people who hold office: Congress, the president, governors and councils. Pick a state for its legislators.");
  assert.equal(await says(KIND.senator, KIND.judgeInTheList), "The people who hold office: Congress, the president, governors, judges and councils. Pick a state for its legislators.");
  assert.match(code("officials/page.tsx"), /description=\{directoryDescription\(judgesListed\)\}/);
});

// ── E, I: former members, and the selected one ──────────────────────────────

test("E: 'Include former' adds former members of Congress; a state's, and its former legislators, with a state picked; and no other former official", async () => {
  const read = async (state: string | null) => kinds((await readDirectory(clone(ONE_OF_EACH).db, { state, includeFormer: true, selected: null })).former);
  assert.deepEqual([await read(null), await read("NH"), await read("IL")], [["formerMember"], ["formerLegislator", "formerMember"], []]);
  // What is not asked for is not read, and the list beside them is the same list.
  for (const state of [null, "NH"]) {
    const plain = await readDirectory(clone(ONE_OF_EACH).db, { ...PLAIN, state }), with_ = await readDirectory(clone(ONE_OF_EACH).db, { ...PLAIN, state, includeFormer: true });
    assert.deepEqual([plain.former, kinds(with_.listed)], [[], kinds(plain.listed)], String(state));
  }
  assert.equal(directoryAsk({ status: "all" }).includeFormer, true);
  assert.equal(directoryAsk({ status: "former" }).includeFormer, false);
});

test("I: a selected row is read whatever it is and whatever the state; an id that is not one asks for nothing", async () => {
  for (const kind of ["candidate", "plum", "legislator", "formerJudge"] as const) {
    const { selected } = await readDirectory(clone(ONE_OF_EACH).db, { ...directoryAsk({ selected: KIND[kind].id.toUpperCase() }), state: "IL" });
    assert.equal(selected?.id, KIND[kind].id, kind);
  }
  const c = clone(ONE_OF_EACH);
  assert.equal((await readDirectory(c.db, directoryAsk({ selected: "x' or 1=1" }))).selected, null);
  assert.equal(c.reads.length, 1);
});

test("I: the selected candidate joins the list and opens; one already in it is not there twice; an id with no row opens nothing", () => {
  const listed = [official("senator"), official("judge")], candidate = official("candidate");
  const added = directoryCards({ listed, added: [], selected: candidate, links: [] });
  assert.deepEqual([kinds(added.cards), added.selectedId], [["candidate", "judge", "senator"], KIND.candidate.id]);
  const held = directoryCards({ listed, added: [], selected: listed[0]!, links: null });
  assert.deepEqual([held.cards.length, held.selectedId], [2, KIND.senator.id]);
  assert.equal(directoryCards({ listed, added: [], selected: null, links: [] }).selectedId, null);
});

test("E, I: a person is one card, for the office held now; their other record opens it", () => {
  const link = (officialId: string, personId: string, pageOfficialId: string) => ({ officialId, personId, pageOfficialId });
  // Vance: the vice president's row and the Senate seat he left, which is his page.
  const links = [link("vp", "vance", "was-senator"), link("was-senator", "vance", "was-senator"), link("warren", "w", "warren"), link("warren-2012", "w", "warren")];
  const listed = [{ id: "vp" }, { id: "warren" }];
  const former = directoryCards({ listed, added: [{ id: "was-senator" }, { id: "retired" }], selected: null, links });
  assert.deepEqual(former.cards, [
    { id: "vp", person_page_id: "was-senator", more_records: 1 }, { id: "warren", person_page_id: "warren", more_records: 1 }, { id: "retired" },
  ]);
  const opens = (id: string) => directoryCards({ listed, added: [], selected: { id }, links });
  assert.deepEqual([opens("was-senator").selectedId, opens("warren-2012").selectedId], ["vp", "warren"]);
  assert.equal(opens("warren-2012").cards.length, 2);
  // Two former records of one person who holds no office now: the page's own.
  const two = directoryCards({ listed: [], added: [{ id: "warren-2012" }, { id: "warren" }], selected: { id: "warren-2012" }, links });
  assert.deepEqual([two.cards.map((c) => c.id), two.selectedId], [["warren"], "warren"]);
});

test("the engaged officials outside the list are still added: active ones, a picked state's only, former ones beside the former members", async () => {
  const ids = [KIND.candidate.id, KIND.houseCandidate.id, KIND.formerMember.id];
  const read = async (ask: Partial<DirectoryAsk>) => kinds(await readEngagedOutside(clone(ONE_OF_EACH).db, ids, { ...PLAIN, ...ask }));
  assert.deepEqual(await read({}), ["candidate", "houseCandidate"]);
  assert.deepEqual(await read({ state: "NH" }), ["houseCandidate"]);
  assert.deepEqual(await read({ includeFormer: true }), ["candidate", "formerMember", "houseCandidate"]);
  const none = clone(ONE_OF_EACH);
  assert.deepEqual([await readEngagedOutside(none.db, [], PLAIN), none.reads.length], [[], 0]);
});

// ── G, H: what a row says ───────────────────────────────────────────────────

const shown = (kind: Kind) => {
  const r = official(kind);
  return [chamberTag(r.chamber), r.chamber, r.chamber ?? r.body, r.level];
};

test("G: the tag, the filter, the card's body and its level, for each kind", () => {
  assert.deepEqual(Object.fromEntries((Object.keys(KIND) as Kind[]).map((k) => [k, shown(k)])), {
    senator: ["SEN", "Senate", "Senate", "Federal"],
    formerMember: ["SEN", "Senate", "Senate", "Federal"],
    formerLegislatorNowMember: ["REP", "House", "House", "Federal"],
    president: [null, null, "Presidency", "Federal"],
    agencyHead: [null, null, null, "Federal"],
    governor: [null, null, null, "State"],
    judge: [null, null, "CA9", "Federal"],
    judgeInTheList: [null, null, "CA9", "Federal"],
    supervisor: [null, null, "Board of Supervisors", "Local"],
    formerJudge: [null, null, null, "Federal"],
    council: [null, null, "City Council", "Local"],
    legislator: ["NH House", "NH House", "NH House", "State"],
    formerLegislator: ["NH House", "NH House", "NH House", "State"],
    dcCouncil: ["DC Council", "DC Council", "DC Council", "District"],
    candidate: [null, null, null, null],
    houseCandidate: [null, null, null, null],
    plum: [null, null, null, "Federal"],
    nominee: [null, null, null, "State"],
  });
});

test("G: the filter's choices are the two chambers of Congress, then the state chambers in the list", () => {
  const rows = (...ks: Kind[]) => ks.map((k) => official(k));
  assert.deepEqual(chamberChoices(rows("judge", "council", "governor", "candidate")), ["Senate", "House"]);
  const nhSenate = { chamber: "NH Senate" };
  assert.deepEqual(chamberChoices([nhSenate, ...rows("legislator", "legislator", "senator")]), ["Senate", "House", "NH House", "NH Senate"]);
});

test("H, cc-505 G: a member with no vote stored has none on record yet, a legislator's are not loaded, and nobody else's card speaks of votes", () => {
  const line = (k: Kind) => noVotesLine(official(k));
  const said = Object.fromEntries((Object.keys(KIND) as Kind[]).map((k) => [k, line(k)]).filter(([, l]) => l !== null));
  const none = "No votes on record yet.", state = "State votes aren't loaded yet.";
  assert.deepEqual(said, { senator: none, formerLegislatorNowMember: none, formerMember: none, legislator: state, dcCouncil: state, formerLegislator: state });
  assert.match(code("officials/components/OfficialCard.tsx"), /\{votesRead && \(votes\.length > 0 \|\| noVotes\) && <div/);
});

test("cc-505 F: the home page's link to the directory carries no count", () => {
  assert.match(code("components/home/OfficialsLedger.tsx"), /href="\/officials"[^>]*>\s*All officials →\s*<\/a>/);
  assert.match(code("page.tsx"), /<OfficialsLedger officials=\{featuredOfficials\} \/>/);
});
