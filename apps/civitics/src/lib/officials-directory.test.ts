/**
 * cc-501 (FIX-1565) — the officials directory lists the people who hold office,
 * and a state brings its legislators.
 *
 * PostgREST is a stubbed fetch under the real client that answers the request
 * it is sent: `answers` below applies the filters, the order and the range of
 * the address to a table of the clone's shapes (2026-12-26), 1,000 rows at
 * most. So a filter that drops a kind of row drops it here too. This runner
 * does not render JSX, so the page's and the list's wiring is read as source.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { resolveBrowseParams } from "./browse/legacy";
import { createDegradedSink } from "./degraded-render";
import {
  chamberChoices, chamberTag, directoryCards, directoryHref, noVotesLine, NOT_LISTED_LINE, searchEveryoneHref,
} from "./officials-directory";
import { directoryAsk, readDirectory, readEngagedOutside, toOfficialRow, type DirectoryAsk } from "./officials-directory-read";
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
const SEATTLE = { name: "Seattle", type: "city", short_name: "SEA" };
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
  judge: row({ role_title: "Federal Judge", governing_bodies: { short_name: "CA9", type: "judicial" } }),
  council: row({ role_title: "Council Member", source_ids: { "legistar:seattle": "186" }, jurisdictions: SEATTLE, governing_bodies: { short_name: "City Council", type: "municipal_council" } }),
  formerLegislatorNowMember: row({ role_title: "Representative", source_ids: { congress_gov: "X000001", openstates_id: "ocd-person/9" }, jurisdictions: NH, governing_bodies: HOUSE }),
  legislator: row({ role_title: "Representative", last_name: null, source_ids: { openstates_id: "ocd-person/1" }, jurisdictions: NH, governing_bodies: { short_name: "NH House", type: "legislature_lower" } }),
  dcCouncil: row({ role_title: "State Senator", last_name: null, source_ids: { openstates_id: "ocd-person/2" }, jurisdictions: DC, governing_bodies: { short_name: "DC Senate", type: "legislature_upper" } }),
  candidate: row({ full_name: "Warren Weisman", role_title: "Candidate for President", tier: "candidate", metadata: { source: "fec_bulk_cn" }, governing_bodies: { short_name: "Presidency", type: "executive" } }),
  houseCandidate: row({ role_title: "Candidate for Representative", tier: "candidate", metadata: { source: "fec_bulk_cn" }, jurisdictions: NH, governing_bodies: HOUSE }),
  plum: row({ role_title: "Governor", last_name: null, metadata: { source: "plum_book" } }), // the Postal Service's board
  nominee: row({ last_name: null, metadata: { source: "congress_nominations" }, jurisdictions: IL }),
  formerMember: row({ role_title: "Senator", is_active: false, source_ids: { congress_gov: "M000303" }, jurisdictions: NH, governing_bodies: SENATE }),
  formerJudge: row({ role_title: "Federal Judge", is_active: false }),
} satisfies Record<string, Row>;
type Kind = keyof typeof KIND;

// ── PostgREST, as far as these reads go ─────────────────────────────────────

const valueAt = (r: Row, column: string): string | null => {
  const [path, key] = column.split("->>") as [string, string?];
  let v: unknown = r;
  for (const part of path.split(".")) v = (v as Record<string, unknown> | null)?.[part];
  if (key) v = (v as Record<string, unknown> | null)?.[key];
  return v == null ? null : String(v);
};
/** SQL's three values: null is neither true nor false, so `not` of it is null and the row is dropped. */
function holds(v: string | null, test: string): boolean | null {
  if (test.startsWith("not.")) { const h = holds(v, test.slice(4)); return h === null ? null : !h; }
  if (test === "is.null") return v === null;
  if (v === null) return null;
  const [op, ...rest] = test.split("."), arg = rest.join(".");
  if (op === "eq") return v === arg;
  if (op === "neq") return v !== arg;
  if (op === "in") return arg.slice(1, -1).split(",").includes(v);
  throw new Error(`not stubbed: ${test}`);
}
/** `metadata->>source.not.in.(a,b)` → the column, and the test on it. */
const TERM = /^(.+?)\.((?:not\.)?(?:eq|neq|in|is)\..+)$/;
function answers(table: readonly Row[], url: URL): Row[] {
  let rows = [...table];
  const p = url.searchParams;
  for (const [key, value] of p) {
    if (["select", "order", "offset", "limit"].includes(key)) continue;
    const tests = key === "or" ? value.slice(1, -1).split(/,(?![^(]*\))/).map((t) => TERM.exec(t)!.slice(1) as [string, string]) : [[key, value] as [string, string]];
    rows = rows.filter((r) => tests.some(([column, test]) => holds(valueAt(r, column), test) === true));
  }
  const keys = (p.get("order") ?? "").split(",").filter(Boolean).map((k) => k.replace(/\.asc$/, ""));
  rows.sort((a, b) => {
    for (const k of keys) {
      const x = valueAt(a, k), y = valueAt(b, k);
      if (x !== y) return x === null ? 1 : y === null ? -1 : x < y ? -1 : 1;
    }
    return 0;
  });
  const from = Number(p.get("offset") ?? 0);
  return rows.slice(from, from + Math.min(Number(p.get("limit") ?? 1000), 1000));
}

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
  assert.deepEqual(kinds(listed), ["agencyHead", "council", "formerLegislatorNowMember", "governor", "judge", "president", "senator"]);
  assert.deepEqual([former, selected], [[], null]);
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

test("C: a page that does not complete is a degraded read, and the rows before it are kept", async () => {
  const sink = createDegradedSink();
  const c = clone(many(1100, () => ({})), (url) => url.searchParams.get("offset") === "1000");
  const { listed } = await readDirectory(c.db, PLAIN, { sink });
  assert.equal(listed.length, 1000);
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

test("F: the count says officials, and the page says who they are", () => {
  assert.doesNotMatch(code("officials/components/OfficialsList.tsx"), /\bmembers\b/);
  assert.ok(code("officials/page.tsx").includes(
    `description="The people who hold office: Congress, the president, governors, judges and councils. Pick a state for its legislators."`));
});

// ── E, I: former members, and the selected one ──────────────────────────────

test("E: 'Include former' adds former members of Congress, a state's with a state picked, and no other former official", async () => {
  const read = async (state: string | null) => kinds((await readDirectory(clone(ONE_OF_EACH).db, { state, includeFormer: true, selected: null })).former);
  assert.deepEqual([await read(null), await read("NH"), await read("IL")], [["formerMember"], ["formerMember"], []]);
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
    formerJudge: [null, null, null, "Federal"],
    council: [null, null, "City Council", "Local"],
    legislator: ["NH House", "NH House", "NH House", "State"],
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

test("H: a governor's card says nothing of votes, a legislator's that they are not loaded, everyone else's what it did", () => {
  const line = (k: Kind) => noVotesLine(official(k));
  assert.equal(line("governor"), null);
  assert.equal(line("legislator"), "State votes aren't loaded yet.");
  for (const k of ["senator", "judge", "council", "president", "candidate", "formerLegislatorNowMember"] as const) {
    assert.equal(line(k), "Voting record loading — check back as we sync congressional data.", k);
  }
  assert.match(code("officials/components/OfficialCard.tsx"), /\{\(votes\.length > 0 \|\| noVotes\) && <div/);
});
