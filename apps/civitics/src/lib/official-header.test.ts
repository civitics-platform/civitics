/**
 * cc-542 (FIX-1601): an official's description, structured data and share image
 * say of their office what the page's role line says of it.
 *
 * The page and the image themselves, compiled and drawn (render-tsx.ts): the
 * page from its stubbed loaders, the image from a stubbed API under the real
 * client. The rows are the clone's (2027-01-02), but for the linked people it has
 * no row of.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { noOfficeHeldNow, officialHeader, personOfPage, type HeaderRow } from "./official-header";
import { orderRecords, type Person, type PersonRecord } from "./person-records";
import { alone, loadTsx, settle } from "./render-tsx";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

const ID = "fb2e9895-29c7-44b5-b0d2-8455b52add3c", OTHER = "b9ad6389-68cf-45ec-bea9-e669c958d4a8";
const row = (over: Record<string, unknown>) => ({
  id: ID, full_name: "Linda McGrath", role_title: "State Representative", tier: "former", is_active: false, party: "republican", district_name: "Rockingham 40",
  jurisdictions: { name: "New Hampshire" }, governing_bodies: null, record_ends: null, ...over,
});
type Row = ReturnType<typeof row>;
const record = (over: Partial<PersonRecord>): PersonRecord => ({
  officialId: ID, roleTitle: "Senator", tier: "former", isActive: false, termStart: "2023-01-03", termEnd: null, cycle: null, bodyName: null, stateName: null, districtName: null,
  bodyId: null, bodyShortName: null, jurisdictionId: null, sourceKey: null, sourceUrl: null, stateOffice: false, evidenceKind: "primary_bioguide", evidenceRef: "V000137", linkedAt: null, ...over,
});
const person = (...records: PersonRecord[]): Person => ({ personId: "p", displayName: "J.D. Vance", pageOfficialId: ID, records: orderRecords(records) });

const SENATE = record({});
const VICE = record({ officialId: OTHER, roleTitle: "Vice President of the United States", tier: "elected", isActive: true, termStart: "2025-01-20" });
const RUN = record({ officialId: OTHER, roleTitle: "Candidate for Senator", tier: "candidate", isActive: true, cycle: "2028" });
const SENATOR = { role_title: "Senator", jurisdictions: { name: "Ohio" }, district_name: null };

type Case = { row: Row; person?: Person; role: string; affiliated: boolean; image: string };
const CASES: Record<string, Case> = {
  "a former legislator": { row: row({}), role: "Former State Representative", affiliated: false, image: "FORMER STATE REPRESENTATIVE" },
  "a former member of Congress": { row: row(SENATOR), role: "Former Senator", affiliated: false, image: "FORMER SENATOR" },
  "a serving one": { row: row({ is_active: true, tier: "elected" }), role: "State Representative", affiliated: true, image: "STATE REPRESENTATIVE" },
  "a candidate": { row: row({ role_title: "Candidate for Senator", tier: "candidate", is_active: true }), role: "Candidate for Senator", affiliated: true, image: "CANDIDATE FOR SENATOR" },
  "a candidate who lost": { row: row({ role_title: "Candidate for Senator", tier: "candidate" }), role: "Candidate for Senator", affiliated: true, image: "CANDIDATE FOR SENATOR" },
  "a title that says so already": { row: row({ role_title: "Former Delegate" }), role: "Former Delegate", affiliated: false, image: "FORMER DELEGATE" },
  "a former one who holds an office now": { row: row(SENATOR), person: person(SENATE, VICE), role: "Vice President of the United States", affiliated: true, image: "SENATOR" },
  "a former one who runs again": { row: row(SENATOR), person: person(SENATE, RUN), role: "Former Senator", affiliated: false, image: "FORMER SENATOR" },
  "a row whose city's record ends": {
    row: row({ role_title: "Supervisor", record_ends: "2018-11-16", jurisdictions: { name: "San Francisco" }, district_name: null }),
    role: "Supervisor when the city's record ends, November 2018", affiliated: true, image: "SUPERVISOR WHEN THE CITY'S RECORD ENDS, NOVEMBER 2018",
  },
};

// ── The page ────────────────────────────────────────────────────────────────

const nothing = () => null;
async function visit({ row: r, person: p }: Case) {
  console.error = nothing;
  globalThis.fetch = (async () => new Response("[]", { headers: { "content-type": "application/json" } })) as typeof fetch;
  const page = loadTsx("officials/[id]/page.tsx", alone({
    "../_lib/get-official": { getCachedOfficial: async () => ({ ...r, photo_url: null, attribution: null }) },
    "../_lib/get-official-content": { getOfficialContentBearing: async () => false },
    "../_lib/get-official-page": { classifyOfficialPage: () => "empty", getCachedOfficialPage: async () => ({ data: null }), pageIndexed: () => true },
    "../_lib/get-official-person": { getCachedOfficialPerson: async () => (p ? { status: "linked", person: p } : { status: "none" }), getCachedRecordFigures: async () => new Map() },
    "../../lib/engagement": { fetchEngagementRollup: async () => new Map(), engagedTier: nothing, communityTier: nothing, EMPTY_ENGAGEMENT: {} },
  }));
  const html = renderToStaticMarkup(createElement("div", null, await settle(await page["default"]({ params: { id: ID } }), true)));
  const head = await page["generateMetadata"]({ params: { id: ID } });
  const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1]!);
  return { role: /<p class="mt-0\.5 text-base text-ink-soft">(.*?)<\/p>/.exec(html)![1]!.replace(/&#x27;/g, "'"), head, ld };
}

test("the page: its description, its Open Graph text and its job title are its role line; nobody is affiliated with an office they have left", async () => {
  for (const [name, c] of Object.entries(CASES)) {
    const { role, head, ld } = await visit(c);
    assert.equal(role, c.role, name);
    assert.equal(head.description.split(" · ")[0], c.role, name);
    assert.equal(head.openGraph.description, head.description, name);
    assert.deepEqual([ld.jobTitle, "affiliation" in ld], [c.role, c.affiliated], name);
  }
  const { head } = await visit(CASES["a former legislator"]!);
  assert.equal(head.description, "Former State Representative · (Republican) · Rockingham 40");
});

test("one of a person's other records, and a person left with one, is called what its own row says", () => {
  const sits = { ...row(SENATOR), is_active: true, tier: "elected" } as HeaderRow;
  assert.equal(officialHeader({ ...sits, id: OTHER, role_title: "Vice President of the United States" }, person(SENATE, VICE)).roleLine, "Vice President of the United States");
  const single = person(SENATE);
  assert.equal(personOfPage(single, ID), null);
  assert.equal(officialHeader(row(SENATOR) as HeaderRow, single).roleLine, "Former Senator");
});

// ── The share image ─────────────────────────────────────────────────────────

const offices = (p: Person | undefined) => p && { people: { official_person_links: p.records.map((r) => ({ officials: { tier: r.tier, is_active: r.isActive } })) } };
async function image(r: Row, links: { status?: number; body: unknown }): Promise<{ says: string; reads: string[] }> {
  const reads: string[] = [];
  let drawn: ReactElement | null = null;
  console.error = nothing;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input)), table = url.pathname.split("/").pop()!;
    reads.push(table);
    const a = table === "officials" ? { body: r } : links;
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const mod = loadTsx("officials/[id]/opengraph-image.tsx", {
    "next/og": { ImageResponse: class { constructor(el: ReactElement) { drawn = el; } } },
    "../../_og/fonts": { loadOgFonts: async () => [] },
  });
  await mod["default"]({ params: { id: ID } });
  return { says: renderToStaticMarkup(drawn!).replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim(), reads };
}

test("the share image: the page's role line; one more read, by key, and only for a row that would say Former", async () => {
  for (const [name, c] of Object.entries(CASES)) {
    const { says, reads } = await image(c.row, { body: c.person ? [offices(c.person)] : [] });
    assert.ok(says.includes(` ${c.image} ·`) || says.startsWith(`${c.image} ·`), `${name}: ${says}`);
    assert.equal(/\bFORMER\b/.test(says), c.image.startsWith("FORMER"), name);
    const asks = c.image.startsWith("FORMER STATE") || c.row.role_title === "Senator";
    assert.deepEqual(reads, asks ? ["officials", "official_person_links"] : ["officials"], name);
  }
});

test("the share image: a second read that failed proves nothing, and the title stays as stored", async () => {
  const { says } = await image(row(SENATOR), { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } });
  assert.match(says, /SENATOR · REPUBLICAN · OHIO/);
  assert.doesNotMatch(says, /FORMER/);
});

test("none held now is proved by a whole answer alone", () => {
  const links = (...records: unknown[]) => ({ data: { people: { official_person_links: records.map((officials) => ({ officials })) } } });
  const left = { tier: "former", is_active: false }, runs = { tier: "candidate", is_active: true }, holds = { tier: "elected", is_active: true };
  assert.equal(noOfficeHeldNow({ data: null, error: null }), true, "a row of no person");
  assert.equal(noOfficeHeldNow(links(left, runs)), true);
  for (const answer of [links(left, holds), links(left, null), links(left, { tier: "former", is_active: null }), links(), { data: { people: null } }, { data: null, error: new Error("late") }]) {
    assert.equal(noOfficeHeldNow(answer), false, JSON.stringify(answer));
  }
});
