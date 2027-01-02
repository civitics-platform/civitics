/**
 * The home page, compiled and rendered (render-tsx.ts) over a stubbed API under the
 * real clients. The edge holds it for everyone, so it is read as nobody: the API
 * here answers as the database's policies do, and a creator's cookie is in the
 * request (FIX-1583). A strip that was not read is left out, and one that was read
 * and found none says so (FIX-1584).
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsx, settle } from "./render-tsx";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

type Answer = { status?: number; body: unknown };
/** Postgres cancels it, as the anon role's 3 s limit does. */
const LATE: Answer = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } };
const NONE: Answer = { body: [] };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const thread = (n: number, entity_type = "proposal") => ({ comment_id: uuid(n), entity_type, entity_id: uuid(n), excerpt: `Thread ${n}`, kind: "comment", has_answer: false, reply_count: 0, rater_count: 2, last_activity_at: "2026-01-05T00:00:00Z", author_is_synthetic: false });
const card = (citations: number) => ({ citations: Array.from({ length: citations }, (_, i) => ({ id: uuid(500 + i) })) });
const caseFile = (n: number, over = {}) => ({ id: uuid(n), title: `Case ${n}`, question: null, status: "open", is_synthetic: false, evidence_cards: [card(2), card(1)], ...over });

/** Which read an address is, by the label the page gives it. */
function labelOf(url: URL): string {
  const table = url.pathname.split("/").pop()!, p = url.searchParams;
  if (table === "proposals") return p.has("status") ? "home:open-proposals" : p.get("select") === "id,title" ? "home:labels:proposals" : "home:proposals-fallback";
  if (table === "agencies" && p.has("id")) return "home:labels:agencies";
  return { homepage_stats_mv: "home:hero-stats", agencies: "home:agencies", officials: "home:officials", ai_summary_cache: "home:proposal-summaries",
    entity_tags: "home:proposal-tags", homepage_agency_counts_mv: "home:agency-counts", get_proposal_counts_by_agency: "home:agency-counts-rpc",
    official_homepage_stats_mv: "home:official-stats", commons_active_threads: "home:commons", investigations: "investigations:home" }[table] ?? assert.fail(`not stubbed: ${url}`);
}

const LOADED: Record<string, Answer> = {
  "home:hero-stats": { body: { officials_count: 9, active_proposals_count: 8, donor_records_count: 7, spending_records_count: 6 } },
  "home:open-proposals": { body: [{ id: uuid(1), title: "The open rule", type: "regulation", status: "open_comment", summary_plain: null, summary_model: null, introduced_at: null, metadata: { comment_period_end: "2099-01-05T00:00:00Z", agency_id: "EPA" } }] },
  "home:proposals-fallback": { body: [{ id: uuid(2), title: "The latest bill", type: "bill", status: "introduced", summary_plain: null, summary_model: null, introduced_at: null, metadata: {} }] },
  "home:agencies": { body: [{ id: uuid(3), name: "Weather Office", short_name: null, acronym: null, agency_type: "federal", website_url: null, description: null, metadata: {} }] },
  "home:officials": { body: [{ id: uuid(4), full_name: "Person 4", role_title: "Senator", party: null, photo_url: null, district_name: null, source_ids: { congress_gov: "X" }, jurisdictions: { name: "Wyoming" }, governing_bodies: { short_name: "Senate" } }] },
  "home:proposal-summaries": { body: [] }, "home:proposal-tags": { body: [] },
  "home:agency-counts": { body: [{ agency_id: "Weather Office", total: 41, open: 5 }] }, "home:agency-counts-rpc": { body: [{ agency_id: "Weather Office", total: 40, open: 4 }] },
  "home:official-stats": { body: [{ official_id: uuid(4), vote_count: 1234, donor_count: 5, total_donations_cents: 100 }] },
  "home:commons": { body: [thread(1), thread(2), thread(3, "agency")] },
  "home:labels:proposals": { body: [{ id: uuid(1), title: "The Clean Water Bill" }, { id: uuid(2), title: "The Roads Bill" }] },
  "home:labels:agencies": { body: [{ id: uuid(3), name: "Weather Office" }] },
  "investigations:home": { body: [caseFile(1), caseFile(2, { evidence_cards: [] })] },
};

const nothing = () => null;
/** The cookie of somebody signed in, as @supabase/ssr stores it. */
const session = { access_token: "the-creators-token", refresh_token: "r", token_type: "bearer", expires_in: 3600, expires_at: 4102444800, user: { id: uuid(80) } };
const COOKIE = { name: "sb-127-auth-token", value: `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}` };
const STAND: Record<string, unknown> = {
  "next/navigation": { redirect: () => assert.fail("redirected") },
  "next/link": { __esModule: true, default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) },
  "next/headers": { cookies: () => ({ getAll: () => [COOKIE] }) },
  "./components/GlobalSearch": { GlobalSearch: nothing },
  "./components/PageViewTracker": { PageViewTracker: nothing },
  "../integrity/Synthetic": { SyntheticMark: nothing },
};

type Ask = { label: string; as: string | null };
async function visit(over: Record<string, Answer | ((ask: Ask) => Answer)> = {}): Promise<{ says: string; asked: Ask[] }> {
  const asked: Ask[] = [];
  console.error = nothing;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const ask = { label: labelOf(new URL(String(input instanceof Request ? input.url : input))), as: new Headers(init?.headers).get("authorization") };
    asked.push(ask);
    const given = over[ask.label] ?? LOADED[ask.label]!;
    const a = typeof given === "function" ? given(ask) : given;
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const Page = loadTsx("page.tsx", STAND)["default"] as (p: unknown) => Promise<ReactNode>;
  const html = renderToStaticMarkup(createElement("div", null, await settle(await Page({ searchParams: {} }), true)));
  return { says: html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " "), asked };
}

// ── Read as nobody (FIX-1583) ───────────────────────────────────────────────

test("somebody signed in is read the page everyone is: no read carries who they are", async () => {
  const { asked } = await visit();
  assert.ok(asked.length >= 10, `${asked.length} reads`);
  assert.deepEqual(asked.filter((a) => a.as !== "Bearer test-key"), []);
});

test("a creator's own archived case file is not among the four, though the policy would show it to them", async () => {
  const archived = caseFile(9, { title: "Archived, and its creator's alone", status: "archived" });
  const { says } = await visit({ "investigations:home": ({ as }) => ({ body: as === "Bearer test-key" ? [caseFile(1)] : [archived, caseFile(1)] }) });
  assert.match(says, /Case 1/);
  assert.doesNotMatch(says, /Archived/);
});

test("a case file's evidence and citations come with it", async () => {
  assert.match((await visit()).says, /Case 1 2 evidence cards · 3 citations .*Case 2 0 evidence cards · 0 citations/);
});

test("a held page rendered per request says itself that its reads are not kept: no cookies() call does", () => {
  for (const page of ["page.tsx", "agencies/page.tsx", "agencies/[slug]/page.tsx", "commons/page.tsx", "dashboard/page.tsx"]) {
    const { dynamic, fetchCache } = loadTsx(page, new Proxy({}, { has: (_, name) => name !== "react/jsx-runtime", get: () => ({}) }));
    assert.deepEqual([dynamic, fetchCache], ["force-dynamic", "force-no-store"], page);
  }
});

// ── A strip that was not read (FIX-1584) ────────────────────────────────────

/** Each strip: its heading, what it is made of, what it says when it was read and found none. */
const STRIPS: [heading: string, reads: string[], found: string, none: string][] = [
  ["Open comment windows", ["home:open-proposals"], "home:open-proposals", "No open comment windows right now"],
  ["The ledger", ["home:officials", "home:official-stats"], "home:officials", "No officials on the record yet"],
  ["Cited case files", ["investigations:home"], "investigations:home", "No case files on the record yet"],
  ["Where the record is debated", ["home:commons", "home:labels:proposals", "home:labels:agencies"], "home:commons", "The Commons is just getting started"],
  ["The executive record", ["home:agencies"], "home:agencies", "No agencies on the record yet"],
];
const NONES = /No (open comment|officials|case files|agencies)|just getting started|unavailable/;

test("every strip read: each is there, with no word of none", async () => {
  const { says } = await visit();
  for (const [heading] of STRIPS) assert.ok(says.includes(heading), heading);
  assert.doesNotMatch(says, NONES);
  assert.match(says, /The open rule.*Person 4 .*1,234.*Case 1 .*Thread 1 .*Weather Office 41 rules 5 open/);
});

test("a strip whose read timed out is left out, and the others stand", async () => {
  for (const [heading, reads] of STRIPS) {
    for (const label of reads) {
      const { says } = await visit({ [label]: LATE });
      assert.ok(!says.includes(heading), `${label}: ${heading}`);
      assert.doesNotMatch(says, NONES, label);
      for (const [other] of STRIPS) if (other !== heading) assert.ok(says.includes(other), `${label} took ${other} with it`);
    }
  }
});

test("a strip that was read and found none says so", async () => {
  for (const [heading, , found, none] of STRIPS) {
    const over = found === "home:open-proposals" ? { [found]: NONE, "home:proposals-fallback": NONE } : { [found]: NONE };
    const { says } = await visit(over);
    assert.ok(says.includes(heading) && says.includes(none), `${found}: ${says}`);
  }
});

test("no open window: the latest bills stand in, and are not asked for when the windows were not read", async () => {
  assert.match((await visit({ "home:open-proposals": NONE })).says, /The latest bill/);
  assert.match((await visit({ "home:open-proposals": NONE, "home:proposals-fallback": LATE })).says, /No open comment windows right now/);
  assert.ok(!(await visit({ "home:open-proposals": LATE })).asked.some((a) => a.label === "home:proposals-fallback"));
});

test("an agency's counts by neither read: its card without them, and never 0 open", async () => {
  assert.match((await visit({ "home:agency-counts": LATE })).says, /Weather Office 40 rules 4 open/, "the RPC, when the view was not read");
  const { says } = await visit({ "home:agency-counts": LATE, "home:agency-counts-rpc": LATE });
  assert.match(says, /WEATH Weather Office/);
  assert.doesNotMatch(says, /\d rules|\d open/);
});

test("nothing read at all: the page, its hero with dashes, and none of the strips", async () => {
  const { says } = await visit(Object.fromEntries(Object.keys(LOADED).map((l) => [l, LATE])));
  assert.match(says, /OFFICIALS —.*Follow the money/);
  for (const [heading] of STRIPS) assert.ok(!says.includes(heading), heading);
  assert.doesNotMatch(says, NONES);
});
