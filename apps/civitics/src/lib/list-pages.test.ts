/**
 * FIX-1570 (cc-509), FIX-1575 (cc-513): a list page whose own list did not load
 * answers 500, and a read that is not the list is left out, never printed as zero
 * or as none. The page does not wait for such a read, but for the few whose
 * height on the page nobody knows before they are read.
 *
 * The seven pages themselves, compiled and rendered (render-tsx.ts) over a
 * stubbed fetch under the real client. That the throw is a 500, when the first
 * byte leaves, and what the edge is told, is `next start`'s to show: the runs'
 * reports have it.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assertListLoaded, createDegradedSink, ownList, recordDegradedRead } from "./degraded-render";
import { isListNotLoaded, LIST_NOT_LOADED } from "./list-not-loaded";
import { loadTsx, settle } from "./render-tsx";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const realFetch = globalThis.fetch, realError = console.error, realWarn = console.warn;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; console.warn = realWarn; });

// ── The API ─────────────────────────────────────────────────────────────────

type Answer = { status?: number; body: unknown; count?: number | null };
/** Postgres cancels it, as the anon role's 3 s limit does. */
const LATE: Answer = { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } };
const NONE: Answer = { body: [], count: 0 };
/** Not answered until the page has been sent, and then too late. */
const HELD: Answer = { ...LATE };

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const proposal = (n: number, over = {}) => ({
  id: uuid(n), title: `Proposal ${n}`, type: "bill", status: "introduced", summary_plain: null, summary_model: null,
  introduced_at: "2026-01-05", metadata: {}, is_synthetic: false, ...over,
});
const official = (n: number, over = {}) => ({
  id: uuid(n), full_name: `Person ${n}`, role_title: "Senator", party: "democrat", photo_url: null, district_name: null, term_start: null, term_end: null,
  is_active: true, tier: "elected", source_ids: { congress_gov: `X${n}` }, record_source: null, is_synthetic: false,
  jurisdictions: { name: "Wyoming", type: "state" }, governing_bodies: { short_name: "Senate", type: "legislature_upper" }, ...over,
});
const place = (n: number) => ({ id: uuid(n), name: `Place ${n}`, short_name: null, type: "state", population: 10, is_synthetic: false, parent: { name: "Freedonia" } });
const agency = (n: number, over = {}) => ({ id: uuid(n), name: `Agency ${n}`, short_name: null, acronym: `A${n}`, agency_type: "federal", website_url: null, description: null, is_synthetic: false, featured: null, ...over });
const thread = (n: number, entity_type: string) => ({ comment_id: uuid(n), entity_type, entity_id: uuid(n), excerpt: `Thread ${n}`, kind: "comment", has_answer: false, reply_count: 0, rater_count: 2, last_activity_at: "2026-01-05T00:00:00Z", author_is_synthetic: false });
const caseFile = (n: number, authors: number[]) => ({ id: uuid(n), title: `Case ${n}`, question: null, scope_note: null, status: "open", created_by: uuid(80), is_seeded: false, is_featured: false, evidence_cards: authors.map((a) => ({ author_id: uuid(a) })) });
const body = (n: number) => ({ id: uuid(n), name: `Body ${n}`, short_name: null, type: "executive", acronym: null, source_table: "agencies", is_active: true, is_synthetic: false });

/** Which read an address is, by the label its page gives it. */
function labelOf(url: URL): string {
  const table = url.pathname.split("/").pop()!, p = url.searchParams, has = (k: string) => p.has(k);
  if (table === "officials") {
    if (p.get("id")?.startsWith("eq.")) return "officials:directory-selected";
    if (p.get("id")?.startsWith("in.")) return "officials:directory-extra";
    return p.get("is_active") === "eq.false" ? "officials:directory-former" : "officials:directory";
  }
  if (table === "official_person_links") return "officials:directory-links";
  if (table === "entity_engagement_rollup_mv") return "engagement:all-rollup";
  if (table === "entity_tags") return p.get("entity_type") === "eq.official" ? "officials:directory-tags" : "proposals:tags";
  if (table === "institutions") return "institutions:list";
  if (table === "jurisdictions") return has("id") ? "institutions:jurisdiction-name" : has("offset") ? "jurisdictions:list" : "jurisdictions:featured";
  if (table === "agencies") return has("id") ? "commons:labels:agencies" : "agencies:list";
  if (table === "get_topic_proposal_page") return "proposals:list-topics-rpc";
  if (table === "proposals" && p.get("select") === "id,title") return "commons:labels:proposals";
  if (table === "proposals") {
    if (has("offset")) return "proposals:list";
    if (has("id")) return "proposals:featured-by-id";
    if (has("status")) return "proposals:featured-open";
    return p.get("type") === "eq.bill" ? "proposals:featured-bills" : "proposals:featured-newest";
  }
  return { proposal_popularity_24h: "proposals:top-viewed-ids", proposal_trending_24h: "proposals:trending-ids",
    proposal_comment_stats: "proposals:most-commented-ids", ai_summary_cache: "proposals:summaries",
    homepage_agency_counts_mv: "agencies:counts", get_proposal_counts_by_agency: "agencies:counts-rpc",
    commons_active_threads: "commons:index", investigations: "investigations:list" }[table] ?? assert.fail(`not stubbed: ${url}`);
}

const LOADED: Record<string, Answer> = {
  "officials:directory": { body: [official(1), official(2)] },
  "officials:directory-former": { body: [official(3, { is_active: false })] },
  "officials:directory-selected": { body: [official(1)] },
  "officials:directory-extra": NONE,
  "officials:directory-links": { body: [] },
  "engagement:all-rollup": { body: [{ entity_id: uuid(1), answers_count: 1 }] },
  "officials:directory-tags": { body: [] },
  "institutions:list": { body: [body(1)], count: 1 },
  "jurisdictions:featured": { body: [place(5)] },
  "institutions:jurisdiction-name": { body: { name: "Freedonia" } },
  "jurisdictions:list": { body: [place(1), place(2)], count: 1234 },
  "proposals:list": { body: [proposal(1), proposal(2)], count: 5678 },
  "proposals:list-topics-rpc": { body: [proposal(1, { total_count: "338" })] },
  "proposals:featured-open": NONE,
  "proposals:featured-bills": { body: [proposal(11)] },
  "proposals:featured-newest": { body: [proposal(12)] },
  "proposals:featured-by-id": { body: [proposal(13)] },
  "proposals:top-viewed-ids": { body: [{ proposal_id: uuid(13) }] },
  "proposals:trending-ids": { body: [{ proposal_id: uuid(13) }] },
  "proposals:most-commented-ids": { body: [] },
  "proposals:tags": { body: [{ entity_id: uuid(2), tag: "climate" }, { entity_id: uuid(12), tag: "energy" }] },
  "proposals:summaries": { body: [{ entity_id: uuid(1), summary_text: "In short." }] },
  "agencies:list": { body: [agency(1), agency(2, { featured: "true" }), agency(3)], count: 1300 },
  "agencies:counts": { body: [{ agency_id: "A1", total: "41", open: 0 }, { agency_id: "A2", total: 77, open: 6 }] },
  "agencies:counts-rpc": { body: [{ agency_id: "A1", total: 40, open: 0 }] },
  "commons:index": { body: [thread(1, "proposal"), thread(2, "agency")] },
  "commons:labels:proposals": { body: [{ id: uuid(1), title: "The Clean Water Bill" }] },
  "commons:labels:agencies": { body: [{ id: uuid(2), name: "Weather Office" }] },
  "investigations:list": { body: [caseFile(1, [80, 81, 82, 82]), caseFile(2, [])] },
};

const nothing = () => null;
/** What the page's late boundaries handed to its client component, which the browser does in an effect. */
let handed: Record<string, unknown> = {};
const HAND_OVER = {
  HandOver: ({ name, value }: { name: string; value: unknown }) => { handed[name] = value; return null; },
  HandedOver: (p: { children?: ReactNode }) => p.children,
  useHandedOver: () => [{ ...handed }, nothing],
};
const shown = (p: { children?: ReactNode }) => createElement("div", null, p.children);
const STAND: Record<string, unknown> = {
  "next/navigation": { useRouter: () => ({ push() {}, refresh() {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() },
  "next/link": { __esModule: true, default: (p: { href: string; children: ReactNode }) => createElement("a", { href: p.href }, p.children) },
  "next/headers": { cookies: () => ({ getAll: () => [] }) },
  "@civitics/graph": { Icon: nothing, HierarchyGraph: nothing },
  "@civitics/ui": { PageHeader: (p: { title: string; badge?: string }) => createElement("h1", null, p.title, " ", p.badge) },
  "./OfficialGraph": { OfficialGraph: nothing },
  "../components/PageViewTracker": { PageViewTracker: nothing },
  "../components/HandOver": HAND_OVER,
  "../../components/HandOver": HAND_OVER,
  "../components/tags/EntityTags": { EntityTags: (p: { tags?: { tag: string }[] }) => p.tags?.map((t) => createElement("i", { key: t.tag }, `#${t.tag}`)) ?? null },
  "../../components/tags/EntityTags": { EntityTags: (p: { tags?: { tag: string }[] }) => p.tags?.map((t) => createElement("i", { key: t.tag }, `#${t.tag}`)) ?? null },
  "../../components/integrity/Synthetic": { SyntheticMark: nothing },
  "../integrity/Synthetic": { SyntheticMark: nothing, SyntheticBadge: shown },
};

type Drawn = { says: string; html: string };
/** Twice, as the browser does: what the boundaries hand over is there the second time. */
function draw(page: ReactNode): Drawn {
  handed = {};
  renderToStaticMarkup(createElement("div", null, page));
  const html = renderToStaticMarkup(createElement("div", null, page));
  // What is only there to keep a place is not on the page.
  const seen = html.replace(/<(label|div)[^>]*class="[^"]*\binvisible\b[^"]*"[^>]*>[\s\S]*?<\/\1>/g, "");
  return { html: seen, says: seen.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ") };
}

/** The page for an address, with some of its reads answered otherwise: finished, and as it was first sent; and what it logged. */
async function visit(address: string, over: Record<string, Answer> = {}): Promise<Drawn & { first: Drawn; logged: string[] }> {
  const logged: string[] = [];
  let sent = () => {};
  const afterwards = new Promise<void>((resolve) => { sent = resolve; });
  console.error = console.warn = (...a: unknown[]) => { logged.push(a.join(" ")); };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const label = labelOf(new URL(String(input instanceof Request ? input.url : input)));
    const a = over[label] ?? LOADED[label] ?? assert.fail(`no answer for ${label}`);
    if (a === HELD) await afterwards;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (typeof a.count === "number") headers["content-range"] = `0-1/${a.count}`;
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers });
  }) as typeof fetch;
  const url = new URL(address, "http://x");
  const Page = loadTsx(`${url.pathname.slice(1)}/page.tsx`, STAND)["default"] as (p: unknown) => Promise<ReactNode>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("the page waited")), 400); });
  try {
    const page = await Promise.race([Page({ searchParams: Object.fromEntries(url.searchParams) }), waited]);
    const first = draw(await settle(page, false));
    sent();
    return { ...draw(await settle(page, true)), first, logged };
  } catch (e) {
    throw Object.assign(e as Error, { logged });
  } finally {
    clearTimeout(timer);
    sent();
  }
}

const refuses = (address: string, over: Record<string, Answer>, label: string) =>
  assert.rejects(visit(address, over), (e: Error & { digest?: string; logged?: string[] }) => {
    assert.equal(e.digest, LIST_NOT_LOADED, String(e.stack));
    assert.ok(e.logged!.some((l) => l.startsWith("[degraded-render]") && l.includes(label) && l.includes("answering 500")), e.logged!.join("\n"));
    return true;
  });

// ── The list, and its count ─────────────────────────────────────────────────

const LISTS: [address: string, label: string][] = [
  ["/officials", "officials:directory"], ["/officials?state=WY", "officials:directory"], ["/officials?status=all", "officials:directory-former"],
  ["/proposals", "proposals:list"], ["/proposals?topics=climate", "proposals:list-topics-rpc"],
  ["/institutions", "institutions:list"], ["/jurisdictions", "jurisdictions:list"],
  ["/agencies", "agencies:list"], ["/investigations", "investigations:list"],
  ["/commons", "commons:index"], ["/commons", "commons:labels:proposals"], ["/commons", "commons:labels:agencies"],
];

test("the list timed out: every one of the seven pages throws the error that is a 500", async () => {
  for (const [address, label] of LISTS) await refuses(address, { [label]: LATE }, label);
});

test("the list timed out while an extra is still being read: the same, and the extra is not waited for", async () => {
  for (const [address, label] of LISTS) {
    const extras = EXTRAS.filter(([of]) => of.split("?")[0] === address.split("?")[0]).map(([, extra]) => [extra, HELD]);
    await refuses(address, { ...Object.fromEntries(extras), [label]: LATE }, label);
  }
});

test("the count did not come with the list: the same", async () => {
  for (const [address, label] of LISTS.filter(([, l]) => ["proposals:list", "institutions:list", "jurisdictions:list", "agencies:list"].includes(l))) {
    await refuses(address, { [label]: { body: LOADED[label]!.body, count: null } }, `${label} count`);
  }
});

test("a list that failed for another reason throws too, as another kind of error", async () => {
  const gone: Answer = { status: 400, body: { code: "42703", message: "column does not exist" } };
  for (const [address, label] of LISTS) {
    await assert.rejects(visit(address, { [label]: gone }), (e: Error & { digest?: string }) => !isListNotLoaded(e) && /could not be read/.test(e.message));
  }
});

test("a list that loaded: its count, and no word of none", async () => {
  for (const [address, count] of [["/officials", "2 officials"], ["/proposals", "5,678 total proposals"], ["/proposals?topics=climate", "338 total"],
    ["/institutions", "1 result"], ["/jurisdictions", "1,234 results"], ["/agencies", "1,300 total"], ["/commons", "Thread 2"], ["/investigations", "Case 2"]] as const) {
    const { says, first, logged } = await visit(address);
    for (const page of [says, first.says]) {
      assert.ok(page.includes(count), `${address}: ${page}`);
      assert.doesNotMatch(page, /No \w+ (match|found|yet)|No threads/, address);
    }
    assert.deepEqual(logged, [], address);
  }
});

test("a list that loaded and is empty says that none match", async () => {
  for (const [address, label, sentence] of [
    ["/officials?state=GU", "officials:directory", "No officials match your filters."],
    ["/proposals?q=zz", "proposals:list", "No proposals match your filters."],
    ["/proposals?topics=climate", "proposals:list-topics-rpc", "No proposals match your filters."],
    ["/institutions?q=zz", "institutions:list", "No institutions match this filter."],
    ["/jurisdictions?q=zz", "jurisdictions:list", "No jurisdictions match this filter."],
    ["/agencies", "agencies:list", "No agencies found."],
    ["/commons", "commons:index", "No threads on the record yet."],
    ["/investigations", "investigations:list", "No investigations yet."],
  ] as const) {
    const { says } = await visit(address, { [label]: NONE, "engagement:all-rollup": NONE });
    assert.ok(says.includes(sentence), `${address}: ${says}`);
  }
});

test("a type that does not exist matches nothing, which is no failure", async () => {
  const unknown: Answer = { status: 400, body: { code: "22P02", message: "invalid input value for enum" } };
  assert.match((await visit("/jurisdictions?type=foo", { "jurisdictions:list": unknown })).says, /0 results .*No jurisdictions match/);
  assert.match((await visit("/proposals?type=foo", { "proposals:list": unknown })).says, /No proposals found .*No proposals match/);
});

test("a page past the last one says so, with the list's own count and never 0", async () => {
  const past: Answer = { status: 416, body: { code: "PGRST103", message: "Requested range not satisfiable", details: "An offset of 19950 was requested, but there are only 808 rows." } };
  for (const [address, label, count] of [["/institutions?page=400&q=a", "institutions:list", "808 results"], ["/jurisdictions?page=400&q=a", "jurisdictions:list", "808 results"],
    ["/proposals?page=400&q=a", "proposals:list", "808 proposals matching"], ["/proposals?page=400&topics=climate", "proposals:list-topics-rpc", null]] as const) {
    const { says, html } = await visit(address, { [label]: label.endsWith("rpc") ? NONE : past });
    assert.ok(says.includes("This list has no page 400."), `${address}: ${says}`);
    if (count) assert.ok(says.includes(count), says);
    assert.doesNotMatch(says, /\b0 (results|total)|No \w+ (match|found)|Page 400 of/, address);
    assert.match(html, /<a [^>]*href="\/\w+\?(q=a|topics=climate)"[^>]*>Go to the first page/, address);
  }
});

// ── What is not the list ────────────────────────────────────────────────────

/** Each read the page does not wait for, and what only it brings. */
const EXTRAS: [address: string, label: string, brings: RegExp][] = [
  ["/proposals", "proposals:trending-ids", /Trending/], ["/proposals", "proposals:most-commented-ids", /Most Commented/],
  ["/proposals", "proposals:top-viewed-ids", /Most Viewed/], ["/proposals", "proposals:featured-by-id", /Most Viewed/],
  ["/proposals", "proposals:featured-newest", / New /], ["/proposals", "proposals:featured-bills", /Congressional Bills/],
  ["/proposals", "proposals:tags", /#climate/],
  ["/officials", "officials:directory-tags", /Grassroots/], ["/officials", "engagement:all-rollup", /Most engaged/],
  [`/institutions?jurisdiction=${uuid(90)}`, "institutions:jurisdiction-name", /Freedonia/],
  ["/agencies", "agencies:counts", /Agency Activity/],
];

test("an extra that is still being read does not keep the page: it is absent, with no zero and no none, and the list is there", async () => {
  for (const [address, label, brings] of EXTRAS) {
    const whole = await visit(address);
    assert.match(whole.says, brings, `${label}, read`);
    const over = label === "agencies:counts" ? { [label]: HELD, "agencies:counts-rpc": LATE } : { [label]: HELD };
    const { first, says } = await visit(address, over);
    for (const [when, page] of [["first", first.says], ["finished", says]] as const) {
      assert.doesNotMatch(page, brings, `${label}, ${when}: ${page}`);
      assert.doesNotMatch(page, /No \w+ (match|found|yet)|(?<![\d,])0 (results?|total|officials|rules|open)\b/, `${label}, ${when}`);
    }
    assert.match(first.says, /5,678 total|2 officials|1 result|1,300 total/, label);
  }
});

test("the page waits for four reads beside its list, whose height or rows nobody knows before", async () => {
  for (const [address, label] of [["/proposals", "proposals:featured-open"], ["/proposals", "proposals:summaries"],
    ["/jurisdictions", "jurisdictions:featured"], ["/officials", "officials:directory-links"]] as const) {
    await assert.rejects(visit(address, { [label]: HELD }), /the page waited/, label);
    const { says } = await visit(address, { [label]: LATE });
    assert.match(says, /5,678 total|1,234 results|2 officials/, `${label}: not read, and the page is there without it`);
  }
});

test("/proposals: a filtered list asks for no strip, and a card says its summary and its tags", async () => {
  const strip = Object.fromEntries(["featured-open", "featured-bills", "featured-newest", "featured-by-id", "trending-ids", "top-viewed-ids", "most-commented-ids"].map((l) => [`proposals:${l}`, HELD]));
  const { says } = await visit("/proposals?type=bill", strip);
  assert.match(says, /In short\..*#climate/);
  assert.doesNotMatch(says, /Trending|Closing Soon/);
});

test("/agencies: the counts are the cards' and the chart's when they come, by either read; without them no filter, no bar and no dash", async () => {
  const { first, says } = await visit("/agencies");
  assert.match(says, /Agency Activity .*A2 77 A1 41 A3 0 .*77 total rules 6 open now .*41 Total rules — Open now/);
  assert.match(says, /Open comment periods only/);
  assert.doesNotMatch(first.says, /Agency Activity|Open comment periods only|— (total rules|open now)/i);
  assert.match((await visit("/agencies", { "agencies:counts": NONE })).says, /A1 40/, "the RPC, when the view is empty");
  const lost = await visit("/agencies", { "agencies:counts": LATE, "agencies:counts-rpc": LATE });
  assert.doesNotMatch(lost.says, /Agency Activity|Open comment periods only|— (total rules|open now)/i);
  assert.match(lost.says, /1,300 total/);
});

test("/commons: a thread stands under its record's name; /investigations: a case file's evidence and crew come with it", async () => {
  assert.match((await visit("/commons")).says, /The Clean Water Bill .*Thread 1 .*Weather Office .*Thread 2/);
  assert.match((await visit("/investigations")).says, /Start an investigation .*Case 1 4 evidence cards 3 contributors .*Case 2 0 evidence cards 1 contributor/);
});

test("/proposals: a featured tab whose read timed out is left out, and one that found none says so", async () => {
  const tabs = (html: string) => [...html.matchAll(/role="tab"[^>]*>([^<]+)/g)].map((m) => m[1]!.trim());
  const all = await visit("/proposals");
  assert.deepEqual(tabs(all.html), ["Closing Soon", "Trending", "Most Commented", "New", "Congressional Bills", "Most Viewed"]);
  assert.match(all.says, /No open comment periods right now\./);
  for (const [label, tab] of [["proposals:featured-open", "Closing Soon"], ["proposals:trending-ids", "Trending"], ["proposals:most-commented-ids", "Most Commented"],
    ["proposals:featured-newest", "New"], ["proposals:featured-bills", "Congressional Bills"], ["proposals:top-viewed-ids", "Most Viewed"]] as const) {
    const { html, says } = await visit("/proposals", { [label]: LATE });
    assert.deepEqual(tabs(html), tabs(all.html).filter((t) => t !== tab), label);
    assert.ok(says.includes("5,678 total proposals"));
    if (tab === "Closing Soon") assert.doesNotMatch(says, /No open comment periods/);
  }
  const { html } = await visit("/proposals", { "proposals:featured-by-id": LATE });
  assert.deepEqual(tabs(html), ["Closing Soon", "Most Commented", "New", "Congressional Bills"], "the cards' read lost, though their ids were read");
});

test("/officials: tags not read, no filter by them; engagement not read, no sort by it", async () => {
  const has = (html: string) => [html.includes("Filter by donor pattern"), html.includes("Most engaged")];
  assert.deepEqual(has((await visit("/officials")).html), [true, true]);
  assert.deepEqual(has((await visit("/officials", { "officials:directory-tags": LATE })).html), [false, true]);
  const lost = await visit("/officials", { "engagement:all-rollup": LATE });
  assert.deepEqual(has(lost.html), [true, false]);
  assert.ok(lost.says.includes("2 officials"));
});

test("/jurisdictions: the featured places are absent when they were not read; a place comes with its parent's name", async () => {
  assert.match((await visit("/jurisdictions")).says, /Featured .*Freedonia/);
  const { says } = await visit("/jurisdictions", { "jurisdictions:featured": LATE });
  assert.doesNotMatch(says, /Featured/);
  assert.match(says, /1,234 results .*Place 1 Freedonia/);
});

test("/officials: someone with a signal whom the list does not hold joins it under \"Most engaged\" alone", async () => {
  const over = { "engagement:all-rollup": { body: [{ entity_id: uuid(1), answers_count: 1 }, { entity_id: uuid(7), answers_count: 9 }] }, "officials:directory-extra": { body: [official(7)] } };
  const { says } = await visit("/officials", over);
  assert.ok(says.includes("2 officials") && !says.includes("Person 7"), says);
  const { more, rollups } = handed["engagement"] as { more: { id: string }[]; rollups: Record<string, { answersCount: number }> };
  assert.deepEqual([more.map((o) => o.id), rollups[uuid(7)]!.answersCount], [[uuid(7)], 9]);
});

// ── The helper ──────────────────────────────────────────────────────────────

test("assertListLoaded names every read that did not complete, and throws only for the page's own", () => {
  const logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.join(" ")); };
  const sink = createDegradedSink();
  assertListLoaded([], { sink });
  assert.deepEqual(logged, []);
  recordDegradedRead("p:extra", "timed out after 3000ms", sink);
  assertListLoaded([], { sink });
  assert.match(logged[0]!, /1 read\(s\).*p:extra.*served without them/);
  recordDegradedRead("p:list", "57014", sink);
  assert.throws(() => assertListLoaded(ownList("p:list", { data: null, error: { code: "57014", message: "canceled" } }).lost, { sink }), isListNotLoaded);
  assert.match(logged[1]!, /2 read\(s\).*p:list.*p:extra.*answering 500/);
});
