/**
 * FIX-1574 (cc-508 Item 3) and cc-512 C and D: a row marked as nobody who sat on
 * a council is named nowhere.
 *
 * Three parts: the rule; every `officials` read of this app, found by reading
 * the source, so a read added next month fails until it is filtered or
 * explained; and the places that reached such a row, each asked for one through
 * its own handler. PostgREST is a stubbed fetch under the real client.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { COUNCIL_MEMBER_COLUMN, edgesOfShown, markedOfficialIds, shownOfficial, shownOfficials } from "./council-member";
import { resolveEntityLabels } from "./entity-labels";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";
process.env["SUPABASE_SECRET_KEY"] = "test-secret";

const ROOT = path.join(__dirname, "..", "..");

// ── The rule ────────────────────────────────────────────────────────────────

test("a marked row is not shown; any other is, and a missing one stays missing", () => {
  assert.equal(shownOfficial({ id: "a", council_member: "false" }), null);
  for (const council_member of [null, undefined, "true", ""]) {
    const row = { id: "a", council_member };
    assert.equal(shownOfficial(row), row);
  }
  assert.deepEqual([shownOfficial(null), shownOfficial(undefined)], [null, null]);
  assert.equal(COUNCIL_MEMBER_COLUMN, "council_member:metadata->>council_member");
});

test("the ids of a read's marked rows, and the edges that touch none of them", () => {
  const marked = markedOfficialIds([{ id: "a", council_member: "false" }, { id: "b", council_member: null }, { id: "c" }]);
  assert.deepEqual([...marked], ["a"]);
  const edges = [{ from_id: "x", to_id: "a" }, { from_id: "a", to_id: "y" }, { from_id: "x", to_id: "b" }];
  assert.deepEqual(edgesOfShown(edges, marked), [edges[2]]);
  assert.equal(edgesOfShown(edges, new Set()), edges);
});

// ── Every read ──────────────────────────────────────────────────────────────

/** Reads that neither filter nor ask for the mark: how many in the file, and why a marked row is not named by them. */
const EXPLAINED: Record<string, [reads: number, why: string]> = {
  "app/admin/grants/page.tsx": [1, "an administrator's page: who claimed which row"],
  "app/api/admin/grants/[id]/route.ts": [1, "an administrator's action on one claim"],
  "app/api/claude/status/_lib/sections.ts": [1, "counts members of Congress and prints no name"],
  "app/api/cron/notify-followers/route.ts": [1, "names whoever cast a new vote; a marked row has none"],
  "app/api/graph/connections/route.ts": [1, "asks only whether the id is an official's"],
  "app/api/graph/entities/route.ts": [1, "the state and the source ids of rows the search above has named"],
  "app/api/graph/group/route.ts": [4, "two lists of who serves; two of the 100 largest recipients, where the best placed marked row is 374th"],
  "app/api/graph/leadership-tenure/route.ts": [1, "who heads an agency; no marked row has an edge to one"],
  "app/api/graph/search/route.ts": [1, "the source ids of rows the search above has named"],
  "app/api/graph/treemap/route.ts": [1, "active rows only"],
  "app/api/initiatives/[id]/respond/route.ts": [1, "asks for a response window, which only an active row is given"],
  "app/api/initiatives/_lib/milestones.ts": [1, "active rows only"],
  "app/franklin/page.tsx": [1, "active rows only"],
  "app/page.tsx": [1, "active members of Congress only"],
  "src/lib/district-maps/map-officials.ts": [2, "active rows only"],
  "src/lib/district-maps/read-holders.ts": [1, "active rows only"],
  "src/lib/governor.ts": [1, "the governors' pass's active rows only"],
  "src/lib/official-state.ts": [1, "sitting members of Congress only"],
  "src/lib/officials-directory-read.ts": [1, "active rows, those who have left Congress or a state legislature, or the selected row, which is filtered by its caller"],
  "src/lib/record-ends.ts": [1, "rows of one body; a marked row sits on none"],
  "src/lib/serving-judges.ts": [1, "active judges' ids, and no name"],
  "src/lib/user-districts.ts": [1, "active rows only"],
};

type Read = { file: string; line: number; covered: boolean };

function readsOfOfficials(): Read[] {
  const files = ["app", "src"].flatMap((dir) =>
    (readdirSync(path.join(ROOT, dir), { recursive: true }) as string[]).map((f) => path.join(dir, f)))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
  return files.flatMap((f) => {
    const source = readFileSync(path.join(ROOT, f), "utf8").replace(/\r\n/g, "\n");
    return [...source.matchAll(/\.from\(\s*["'`]officials["'`]\s*\)/g)].map((m): Read => {
      const before = source.slice(Math.max(0, m.index - 220), m.index);
      const select = /^\s*\.select\(\s*(`[^`]*`|"[^"]*")/.exec(source.slice(m.index + m[0].length))?.[1] ?? "";
      return {
        file: f.split(path.sep).join("/"),
        line: source.slice(0, m.index).split("\n").length,
        covered: /shownOfficials(<\w+>)?\((MERGE_SHELL_FILTERS\.reduce\([\s\S]*)?[\s(]*\w+( as any\))?\s*$/.test(before) || select.includes("${COUNCIL_MEMBER_COLUMN}"),
      };
    });
  });
}

test("every read of `officials` leaves a marked row out, asks for the mark, or says here why it cannot name one", () => {
  const reads = readsOfOfficials();
  assert.ok(reads.length >= 45, `only ${reads.length} reads found`);
  const bare: Record<string, number> = {};
  for (const r of reads) if (!r.covered) bare[r.file] = (bare[r.file] ?? 0) + 1;
  assert.deepEqual(bare, Object.fromEntries(Object.entries(EXPLAINED).map(([file, [n]]) => [file, n])));
});

test("a read that asks for the mark goes on to use it", () => {
  for (const file of new Set(readsOfOfficials().map((r) => r.file))) {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    if (source.includes("${COUNCIL_MEMBER_COLUMN}")) assert.match(source, /shownOfficial\(|markedOfficialIds\(/, file);
  }
});

test("a donor's page leaves a marked recipient out of its two lists and leaves its totals alone", () => {
  const page = readFileSync(path.join(ROOT, "app/donors/[id]/page.tsx"), "utf8");
  assert.match(page, /for \(const id of markedOfficialIds\(data \?\? \[\]\)\) marked\.add\(id\);/);
  assert.match(page, /outboundTop\.filter\(\(r\) => !marked\.has\(r\.to_id\)\)\.map\(/);
  assert.match(page, /for \(const r of ieRows\) \{\s*if \(marked\.has\(r\.to_id\)\) continue;/);
  assert.match(page, /const uniqueRecipients = outbound\?\.distinct_recipients \?\? 0;/);
});

// ── The places, asked ───────────────────────────────────────────────────────

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MARKED = id(1), SHOWN = id(2), DONOR = id(3), SHOWN_TOO = id(4);
const officialRow = (over: Record<string, unknown>) => ({
  role_title: "Council Member", party: null, tier: "elected", is_active: false, source_ids: {}, metadata: {}, council_member: null,
  is_synthetic: false, jurisdictions: { name: "Seattle", type: "city", short_name: "SEA" }, governing_bodies: null, photo_url: null, term_start: null, ...over,
});
const edge = (n: number, to: string) => ({
  id: id(n), from_id: DONOR, from_type: "financial_entity", to_id: to, to_type: "official", connection_type: "donation",
  strength: 0.5, amount_cents: 500000, occurred_at: null, evidence_source: "financial_relationships", evidence_ids: [], metadata: {},
});
const TABLES: Record<string, Record<string, unknown>[]> = {
  officials: [
    officialRow({ id: MARKED, full_name: "Pat Clerk", metadata: { council_member: false }, council_member: "false" }),
    officialRow({ id: SHOWN, full_name: "Pat Member" }),
    officialRow({ id: SHOWN_TOO, full_name: "Pat Elder" }),
  ],
  financial_entities: [{ id: DONOR, display_name: "Harbor PAC", entity_type: "pac", recipient_count: 2, is_synthetic: false, metadata: {} }],
  entity_connections: [edge(11, MARKED), edge(12, SHOWN)],
  external_source_refs: [{ source: "legistar:seattle:person", external_id: "120", source_url: null, last_seen_at: "2026-12-27T00:00:00Z", metadata: { full_name: "Pat Clerk" } }],
  // A function's answer: without a flow the chord prints nobody.
  chord_industry_flows_for_official: [{ industry: "finance", display_label: "Finance", display_icon: "", total_cents: 90000000, donor_count: 1 }],
};

const realFetch = globalThis.fetch, realError = console.error, realWarn = console.warn;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; console.warn = realWarn; });

/** As much of PostgREST as decides whose name comes back: the ids, the name searched for, an edge's ends, and the filter under test. */
function stub(): URL[] {
  const reads: URL[] = [];
  console.error = () => {};
  console.warn = () => {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url), table = url.pathname.split("/").pop()!;
    reads.push(url);
    const is = (column: string, v: unknown): boolean => {
      const t = url.searchParams.get(column);
      if (!t || typeof v !== "string") return true;
      if (t.startsWith("eq.")) return v === t.slice(3);
      if (t.startsWith("in.(")) return t.slice(4, -1).split(",").includes(v);
      if (t.startsWith("ilike.")) return v.toLowerCase().includes(t.slice(6).replace(/%/g, "").toLowerCase());
      return true;
    };
    const either = url.searchParams.getAll("or").flatMap((o) => [...o.matchAll(/(?:from|to)_id\.eq\.([0-9a-f-]{36})/g)].map((m) => m[1]!));
    const rows = (TABLES[table] ?? []).filter((r) =>
      ["id", "full_name", "display_name", "from_id", "to_id"].every((c) => is(c, r[c]))
      && (either.length === 0 || either.includes(r["from_id"] as string) || either.includes(r["to_id"] as string))
      && !(url.searchParams.get("metadata") === 'not.cs.{"council_member":false}' && r["council_member"] === "false"));
    const json = { "content-type": "application/json", "content-range": `0-${rows.length}/${rows.length}` };
    if ((request.headers.get("accept") ?? "").includes("vnd.pgrst.object")) {
      return rows.length === 1 ? new Response(JSON.stringify(rows[0]), { headers: json })
        : new Response(JSON.stringify({ code: "PGRST116", message: "no rows" }), { status: 406, headers: json });
    }
    return new Response(JSON.stringify(rows), { headers: json });
  }) as typeof fetch;
  return reads;
}

test("the filter as it is sent; and a read of a table of labels takes it for an official alone", async () => {
  const reads = stub(), db = createClient("http://127.0.0.1:1", "test-key", { auth: { persistSession: false } });
  const { data } = await shownOfficials(db.from("officials").select("id, full_name").ilike("full_name", "%Pat%")).limit(20);
  assert.deepEqual((data ?? []).map((r) => r.full_name), ["Pat Member", "Pat Elder"]);
  assert.equal(reads[0]!.searchParams.get("metadata"), 'not.cs.{"council_member":false}');
  const labels = await resolveEntityLabels(db, [MARKED, SHOWN].map((entity_id) => ({ entity_type: "official", entity_id })).concat({ entity_type: "financial_entity", entity_id: DONOR }));
  assert.deepEqual([...labels.values()].map((l) => l.label).sort(), ["Harbor PAC", "Pat Member"]);
  assert.equal(reads.find((u) => u.pathname.endsWith("/financial_entities"))!.searchParams.has("metadata"), false);
});

type Handler = (request: never, context: never) => Promise<Response>;
const route = async (file: string): Promise<Handler> => (await import(`../../app/api/${file}/route`)).GET as Handler;
const ask = async (file: string, query: string, params: Record<string, string> = {}): Promise<{ status: number; body: string }> => {
  const { NextRequest } = await import("next/server");
  stub();
  const res = await (await route(file))(new NextRequest(`http://localhost/api/${file}?${query}`) as never, { params } as never);
  return { status: res.status, body: await res.text() };
};

test("a name typed: the graph's search box, the public search and the diagnostic find the member and not the clerk", async () => {
  for (const [file, query] of [["graph/search", "q=Pat"], ["graph/entities", "q=Pat"]] as const) {
    const { status, body } = await ask(file, query);
    assert.equal(status, 200, file);
    assert.ok(body.includes("Pat Member"), `${file}: ${body}`);
    assert.ok(!body.includes("Pat Clerk"), file);
  }
  assert.ok(!(await ask("graph/snapshot", "entity_name=Pat%20Clerk")).body.includes("\"name\":\"Pat Clerk\""));
  assert.match((await ask("graph/snapshot", "entity_name=Pat%20Member")).body, /Pat Member/);
});

test("an id asked for: a marked row answers as a missing one, a real member's by name", async () => {
  const byId: Array<[string, (v: string) => string]> = [
    ["search/entity", (v) => `type=official&id=${v}`],
    ["graph/sector-affinity", (v) => `entityId=${v}`],
    ["graph/small-dollar", (v) => `entityId=${v}`],
    ["graph/chord", (v) => `entityId=${v}`],
    ["graph/chord", (v) => `entityIds=${v},${SHOWN_TOO}`],
    ["graph/treemap-pac", (v) => `entityId=${v}`],
    ["graph/sunburst", (v) => `entityId=${v}`],
    ["graph/snapshot", (v) => `entity_id=${v}`],
    ["graph/matrix", (v) => `ids=${v},${SHOWN_TOO}`],
    ["graph/connections", (v) => `entityId=${v}`],
  ];
  const statuses: Record<string, [number, number]> = {};
  for (const [file, query] of byId) {
    const marked = await ask(file, query(MARKED)), shown = await ask(file, query(SHOWN)), missing = await ask(file, query(id(99)));
    assert.ok(shown.body.includes("Pat Member"), `${file}: ${shown.body.slice(0, 200)}`);
    assert.ok(!marked.body.includes("Pat Clerk"), `${file}: ${marked.body.slice(0, 200)}`);
    assert.equal(marked.status, missing.status, file);
    statuses[file] = [shown.status, marked.status];
  }
  assert.deepEqual([statuses["search/entity"], statuses["graph/sector-affinity"], statuses["graph/small-dollar"]], [[200, 404], [200, 404], [200, 404]]);
  const refs = await ask(`attribution/[type]/[id]`, "", { type: "official", id: MARKED });
  assert.deepEqual([refs.status, refs.body.includes("Pat Clerk")], [404, false]);
  assert.equal((await ask(`attribution/[type]/[id]`, "", { type: "official", id: SHOWN })).status, 200);
});

test("a donation followed: the donor's graph, its rings and the diagnostic draw the member and leave the clerk out, node and edge", async () => {
  for (const [file, query] of [["graph/connections", `entityId=${DONOR}`], ["graph/sunburst", `entityId=${DONOR}`], ["graph/snapshot", `entity_id=${DONOR}`]] as const) {
    const { status, body } = await ask(file, query);
    assert.equal(status, 200, file);
    assert.ok(body.includes("Pat Member"), `${file}: ${body.slice(0, 300)}`);
    assert.ok(!body.includes("Pat Clerk") && !body.includes(MARKED) && !body.includes("Unknown official"), `${file}: ${body.slice(0, 300)}`);
  }
});
