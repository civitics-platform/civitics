/**
 * cc-491 (FIX-1554) — where a governor shows: one reader (governor.ts), the
 * state's page and who takes office next, a user's representatives, the
 * directory and the sitemap.
 *
 * PostgREST is a stubbed fetch under the real client; the rows are the clone's
 * (2026-12-26). This runner does not render JSX, so the page's section is
 * compiled here and rendered with its card and heading stood in for, and the
 * two pages' wiring is read as source.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";
import { createClient } from "@supabase/supabase-js";
import ts from "typescript";
import { createDegradedSink } from "./degraded-render";
import * as governor from "./governor";
import { dayIn, governorOfPlace, GOVERNORS_SOURCE, joinIds, readGovernors, takesOfficeLine, type Governor } from "./governor";
import { readUserRepresentatives, type UserDistricts } from "./user-districts";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const APP = join(__dirname, "..", "..", "app");
const code = (rel: string) =>
  readFileSync(join(APP, rel), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

type Answer = { status?: number; body: unknown };
const TIMED_OUT: Answer = { status: 500, body: { message: "canceling statement due to statement timeout", code: "57014" } };

/** A client whose reads `answer` answers; the reads made, and the errors logged. */
function clone(answer: (url: URL) => Answer) {
  const reads: URL[] = [], logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    reads.push(url);
    const a = answer(url);
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { db: createClient("http://127.0.0.1:1", "test-key", { auth: { persistSession: false } }), reads, logged };
}
const asksGovernors = (url: URL) => url.searchParams.get("metadata->>source") === `eq.${GOVERNORS_SOURCE}`;

const IL = { id: "80a8184a-ddda-4cc7-9413-5d88c44ecf57", type: "state" };
const row = (over: Partial<Governor> = {}): Governor => ({
  id: "1a323473-e84a-426b-ae81-1601a85c0020", full_name: "JB Pritzker", role_title: "Governor", party: "democrat", photo_url: null, district_name: null,
  is_synthetic: false, term_start: "2019-01-14", jurisdiction_id: IL.id,
  office: { id: "189ee1a2-ea56-43b7-9f28-7a6d8c17c5fb", name: "Office of the Governor of Illinois", metadata: {} }, ...over,
});

// ── A: one reader ───────────────────────────────────────────────────────────

test("A: a place's governor is found by source, active and jurisdiction, and by no title or name; none stored is none", async () => {
  const c = clone(() => ({ body: [row()] }));
  assert.deepEqual(await readGovernors(c.db, { jurisdictionIds: [IL.id] }, { label: "t" }), { governors: [row()], error: null });
  const { select, ...filters } = Object.fromEntries(c.reads[0]!.searchParams);
  assert.deepEqual(filters, { "metadata->>source": "eq.wikidata_governors", is_active: "eq.true", jurisdiction_id: `in.(${IL.id})` });
  assert.match(select!, /office:governing_bodies!governing_body_id\(id,name,metadata\)/);
  assert.deepEqual(await readGovernors(clone(() => ({ body: [] })).db, "all", { label: "t" }), { governors: [], error: null });
});

test("A: the source is the one the pass writes", () => {
  const theirs = readFileSync(join(APP, "..", "..", "..", "packages", "data", "src", "lib", "governors-rows.ts"), "utf8");
  assert.ok(theirs.includes(`export const GOVERNORS_SOURCE = "${GOVERNORS_SOURCE}";`));
});

test("A: of two rows of one place the later start is the one, whatever the order read; another place's row stays", async () => {
  const later = row({ id: "b", term_start: "2027-01-11" }), noDay = row({ id: "c", term_start: null }), ohio = row({ id: "d", jurisdiction_id: "OH" });
  for (const rows of [[row(), later, noDay, ohio], [ohio, noDay, later, row()]]) {
    const { governors } = await readGovernors(clone(() => ({ body: rows })).db, "all", { label: "t" });
    assert.deepEqual(governors.map((g) => g.id).sort(), ["b", "d"]);
  }
});

test("C: a read that failed is no governor with an error, logged and recorded as degraded; a structural error is logged and not recorded", async () => {
  const sink = createDegradedSink(), c = clone(() => TIMED_OUT);
  const failed = await readGovernors(c.db, "all", { label: "jurisdiction:governor", sink });
  assert.deepEqual([failed.governors, failed.error], [[], "canceling statement due to statement timeout"]);
  assert.ok(sink.reads.length > 0 && sink.reads.every((r) => r.label === "jurisdiction:governor"));
  assert.ok(c.logged.some((l) => l.includes("[jurisdiction:governor] governors not read")));
  const broken = createDegradedSink();
  const wrong = await readGovernors(clone(() => ({ status: 400, body: { message: "column does not exist", code: "42703" } })).db, "all", { label: "t", sink: broken });
  assert.deepEqual([wrong.governors, wrong.error, broken.reads], [[], "column does not exist", []]);
});

// ── B, D: the state's page ──────────────────────────────────────────────────

test("B: a state, the District and a territory are asked for their governor; a county and a city pay no read", async () => {
  const c = clone(() => ({ body: [row()] }));
  for (const type of ["state", "federal_district", "unincorporated_territory"]) assert.equal((await governorOfPlace(c.db, { ...IL, type }, { label: "t" }))?.full_name, "JB Pritzker", type);
  assert.equal(c.reads.length, 3);
  for (const type of ["county", "city", "country", null]) assert.equal(await governorOfPlace(c.db, { ...IL, type }, { label: "t" }), null);
  assert.equal(c.reads.length, 3);
  assert.equal(await governorOfPlace(clone(() => ({ body: [] })).db, IL, { label: "t" }), null, "none stored: no section");
});

/** GovernorSection.tsx, compiled and rendered; the heading and the card stand in for the page's own. */
function section(g: Governor, timeZone: string | null): string {
  const source = readFileSync(join(APP, "jurisdictions/[id]/components/GovernorSection.tsx"), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const stand: Record<string, unknown> = {
    "react/jsx-runtime": jsxRuntime, "@/lib/governor": governor,
    "next/link": { __esModule: true, default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) },
    "./Sections": { Section: (p: { title: string; children: ReactNode }) => createElement("section", null, createElement("h2", null, p.title), p.children) },
    "../../../components/cards/OfficialRosterCard": { OfficialRosterCard: (p: { official: Governor }) => createElement("b", null, p.official.full_name) },
  };
  const exports: { GovernorSection?: (p: { governor: Governor; timeZone: string | null }) => ReactNode } = {};
  new Function("require", "exports", js)((name: string) => stand[name] ?? assert.fail(`imports ${name}`), exports);
  return renderToStaticMarkup(createElement(exports.GovernorSection as never, { governor: g, timeZone } as never)).replace(/ class="[^"]*"/g, "");
}

test("B and D: the section names the governor, since when, the office, and who is next only when the office's row says so", () => {
  const plain = `<section><h2>Governor</h2><div><b>JB Pritzker</b></div><p>Since January 14, 2019 · <a href="/institutions/189ee1a2-ea56-43b7-9f28-7a6d8c17c5fb">Office of the Governor of Illinois</a></p>`;
  assert.equal(section(row(), "America/Chicago"), `${plain}</section>`);
  const next = { ...row().office!, metadata: { next_holder: { name: "Next Governor", wikidata_id: "Q2", starts: "2999-01-04" } } };
  assert.equal(section(row({ office: next }), "America/Chicago"), `${plain}<p>Takes office January 4, 2999: Next Governor. Source: Wikidata.</p></section>`);
  const mayor = section(row({ role_title: "Mayor", full_name: "Muriel Bowser", term_start: null }), "America/New_York");
  assert.ok(mayor.startsWith("<section><h2>Mayor</h2>") && !mayor.includes("Since"), mayor);
  assert.ok(section(row({ office: null }), null).includes("<p>Since January 14, 2019</p>"));
});

const office = (next_holder: unknown): Governor["office"] => ({ id: "o", name: "Office of the Governor of California", metadata: { next_holder } });
const BECERRA = { name: "Xavier Becerra", wikidata_id: "Q1855840", starts: "2027-01-04" };

test("D: the line stands until the day comes in the place's own zone, and in UTC where the place has none", () => {
  const line = "Takes office January 4, 2027: Xavier Becerra. Source: Wikidata.";
  const at = (iso: string, zone: string | null) => takesOfficeLine(office(BECERRA), zone, new Date(iso));
  assert.equal(at("2026-12-28T02:00:00Z", "America/Los_Angeles"), line);
  // 23:59 on the 3rd in Los Angeles, then midnight.
  assert.deepEqual([at("2027-01-04T07:59:00Z", "America/Los_Angeles"), at("2027-01-04T08:00:00Z", "America/Los_Angeles")], [line, null]);
  // Guam is there ten hours before UTC.
  assert.deepEqual([at("2027-01-03T13:59:00Z", "Pacific/Guam"), at("2027-01-03T14:00:00Z", "Pacific/Guam")], [line, null]);
  for (const zone of [null, "", "Not/AZone"]) assert.deepEqual([at("2027-01-03T23:59:00Z", zone), at("2027-01-04T00:00:00Z", zone)], [line, null], String(zone));
  assert.equal(at("2027-02-01T00:00:00Z", "America/Los_Angeles"), null);
  assert.equal(dayIn("Pacific/Honolulu", new Date("2027-01-01T09:59:00Z")), "2026-12-31");
});

test("D: no key, a key with no name or no exact day, or no office is no line; a name that ends in a full stop gets no second", () => {
  const now = new Date("2026-12-28T02:00:00Z");
  for (const o of [null, { id: "o", name: "x", metadata: null }, { id: "o", name: "x", metadata: {} }, office(null), office("Xavier Becerra"),
    office({ ...BECERRA, name: " " }), office({ ...BECERRA, name: undefined }), office({ ...BECERRA, starts: "2027" }), office({ ...BECERRA, starts: null })]) {
    assert.equal(takesOfficeLine(o, null, now), null, JSON.stringify(o));
  }
  assert.equal(takesOfficeLine(office({ ...BECERRA, name: "Albert Bryan Jr." }), null, now), "Takes office January 4, 2027: Albert Bryan Jr. Source: Wikidata.");
});

test("B and C: the page reads the governor after the row, checks again for a failed read, draws the section between the map and Your status, and leaves the governor out of the roster", () => {
  const p = code("jurisdictions/[id]/page.tsx");
  assert.match(p, /const governor = await governorOfPlace\(anonClient\(\), jurisdiction, \{ label: "jurisdiction:governor" \}\);\s*assertRenderNotDegraded\(\);/);
  const places = ["<BoundarySvg data", "<GovernorSection governor={governor}", `<Section title="Your status">`, `<Section title="Officials">`].map((s) => p.indexOf(s));
  assert.ok(places.every((n, i) => n > 0 && (i === 0 || n > places[i - 1]!)), places.join());
  assert.ok(p.includes("officialsRows.filter((o) => o.id !== governor?.id).slice(0, OFFICIALS_LIMIT)"));
});

// ── E: a user's representatives ─────────────────────────────────────────────

const WA: UserDistricts = { source: "grants", state: "WA", congressional: 6, upperId: "sd26", lowerIds: ["hd26"], countyId: null, jurisdictions: [] };
const PAIR: UserDistricts = { ...WA, source: "preferences", upperId: null, lowerIds: [] };
const member = (full_name: string, role_title: string, district_name: string | null = null) => ({ id: full_name, full_name, role_title, party: null, photo_url: null, district_name, metadata: null, jurisdictions: null });
const seat = (full_name: string, district: string) => ({ id: full_name, full_name, role_title: "State Representative", party: null, photo_url: null, metadata: { district_jurisdiction_id: district } });
const FERGUSON = row({ id: "gov", full_name: "Bob Ferguson" });
const washington = (governors: Answer) => clone((url) => {
  const title = url.searchParams.get("role_title");
  if (title === "eq.Senator") return { body: [member("Maria Cantwell", "Senator"), member("Patty Murray", "Senator")] };
  if (title === "eq.Representative") return { body: [member("Emily Randall", "Representative", "District 6"), member("Adam Smith", "Representative", "District 9")] };
  if (asksGovernors(url)) return governors;
  assert.ok(url.searchParams.has("metadata->>district_jurisdiction_id"), String(url));
  return { body: [seat("Adison Richards", "hd26"), seat("Deborah Krishnadasan", "sd26")] };
});
const said = async (c: ReturnType<typeof clone>, d: UserDistricts) => {
  const { federal, state, error } = await readUserRepresentatives(c.db, d);
  return { federal: federal.map((r) => r.full_name), state: state.map((r) => r.full_name), error };
};
const FEDERAL = ["Maria Cantwell", "Patty Murray", "Emily Randall"];

test("E: a verified user gets the governor first in state, then the upper and lower districts; a saved pair gets the governor alone", async () => {
  const c = washington({ body: [FERGUSON] });
  assert.deepEqual(await said(c, WA), { federal: FEDERAL, state: ["Bob Ferguson", "Deborah Krishnadasan", "Adison Richards"], error: null });
  const asked = c.reads.find(asksGovernors)!.searchParams;
  assert.deepEqual([asked.get("jurisdictions.short_name"), asked.get("jurisdictions.type")], ["eq.WA", "in.(state,federal_district,unincorporated_territory)"]);
  assert.deepEqual(await said(washington({ body: [FERGUSON] }), PAIR), { federal: FEDERAL, state: ["Bob Ferguson"], error: null });
});

test("E: with no governor stored, and with the governor's read failing, the others still come; the failure is logged", async () => {
  const others = { federal: FEDERAL, state: ["Deborah Krishnadasan", "Adison Richards"], error: null };
  assert.deepEqual(await said(washington({ body: [] }), WA), others);
  const c = washington(TIMED_OUT);
  assert.deepEqual(await said(c, WA), others);
  assert.ok(c.logged.some((l) => l.includes("[user-representatives:governor] governors not read")));
});

test("E: no state asks for nobody; the route sends state officials the null alignment and calls the RPC for federal ones only", async () => {
  const c = washington({ body: [FERGUSON] });
  assert.deepEqual(await said(c, { ...PAIR, source: "none", state: null }), { federal: [], state: [], error: null });
  assert.equal(c.reads.length, 0);
  const route = code("api/graph/my-representatives/route.ts");
  assert.ok(route.includes(`state.map((official) => toRep(official, "state", NO_ALIGNMENT))`));
  assert.ok(route.indexOf("federal.map(async") < route.indexOf(`admin.rpc("compute_alignment_score"`));
  assert.equal(route.match(/compute_alignment_score/g)?.length, 1);
});

test("E: the picker's preview, which now has a governor in it, does not call them all federal", () => {
  const p = code("desk/components/DistrictPicker.tsx");
  assert.ok(!/federal representatives/i.test(p));
  assert.ok(p.includes(">Your representatives</p>") && p.includes("Your alignment with your members of Congress will appear"));
});

// ── F, G: the directory and the sitemap ─────────────────────────────────────

const FIFTY_SIX = Array.from({ length: 56 }, (_, i) => row({ id: `gov-${i}`, jurisdiction_id: `j-${i}` }));

test("F: the directory adds the governors its first 1,000 do not hold, each once, on the engaged officials' path", () => {
  const ids = joinIds(["engaged", "gov-3"], FIFTY_SIX.map((g) => g.id));
  assert.deepEqual([ids.length, new Set(ids).size], [57, 57]);
  const p = code("officials/page.tsx");
  assert.match(p, /joinIds\(engagementByOfficial\.keys\(\), governors\.map\(\(g\) => g\.id\)\)\.filter\(\(id\) => !present\.has\(id\)\)/);
  assert.match(p, /fetchChunkedByIds<unknown>\(\s*missingIds,/);
});

test("G: the sitemap lists the 56 once beside the stored set, one of them in both; when either read fails the other's are still listed", async () => {
  const { default: sitemap } = await import("../../app/sitemap");
  const officials = async (governors: Answer, stored: Answer) => {
    clone((url) => (asksGovernors(url) ? governors : url.pathname.endsWith("/rpc/get_sitemap_official_ids") ? stored : { body: [] }));
    return (await sitemap()).map((e) => e.url).filter((u) => /\/officials\/./.test(u)).map((u) => u.split("/").pop()!);
  };
  const both = await officials({ body: FIFTY_SIX }, { body: ["a", "gov-7", "b"] });
  assert.deepEqual([both.length, new Set(both).size, both.includes("a") && both.includes("b")], [58, 58, true]);
  assert.deepEqual(await officials(TIMED_OUT, { body: ["a", "b"] }), ["a", "b"]);
  assert.equal((await officials({ body: FIFTY_SIX }, TIMED_OUT)).length, 56);
});
