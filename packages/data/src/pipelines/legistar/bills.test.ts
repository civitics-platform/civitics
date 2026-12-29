/**
 * cc-518: the cities' bills, meetings and votes, the whole run over an
 * in-memory store and a planted feed: what it asks, what it writes, that a
 * second run writes nothing, where the cursor goes, and what ends a run. The
 * switch files and the prod key are in src/__tests__/federal-judges-switch.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { noDatabase } from "../../__tests__/lib/no-database";
import { zonedInstant } from "../../lib/zoned-instant";
import { STATES_BUDGET } from "./bill-states";
import { BUDGET, parseBillsArgs, runLegistarBillsPipeline, type BillsOptions, type CityBills } from "./bills";
import { LegistarClient } from "./client";
import { eventInstant, isTestMatter, legistarVoteValue } from "./mappers";
import { METRO_CLIENTS, type Metro } from "./metros";
import type { LegistarMatter } from "./types";

// refreshPrimarySourceDirect() opens its own connection, whatever client it is handed.
noDatabase();

type Row = Record<string, unknown>;
const NOW = new Date("2026-12-27T20:00:00.000Z"), CURSOR = "2026-12-20T21:00:00.000Z";
const [SEATTLE] = METRO_CLIENTS as unknown as [Metro];

// ── the store ───────────────────────────────────────────────────────────────

/** Tables as arrays, and the PostgREST calls the pass makes. A write that would break a unique key is refused, as Postgres would. */
function store(tables: Record<string, Row[]>, fail: (table: string, kind: string) => string | null = () => null) {
  const writes: Array<{ table: string; kind: string; n: number }> = [];
  const at = (r: Row, path: string): unknown => { const [c, k] = path.split("->>"); return k ? (r[c!] as Row | null)?.[k] === undefined ? null : String((r[c!] as Row)[k]) : r[c!]; };
  const from = (table: string) => {
    const rows = (tables[table] ??= []), tests: Array<(r: Row) => boolean> = [];
    let kind = "read", given: Row[] = [], keys: string[] | null = null, ignore = false;
    const run = () => {
      const message = fail(table, kind);
      if (message !== null) return { data: null, error: { message } };
      if (kind === "read" || kind === "update") {
        const hit = rows.filter((r) => tests.every((f) => f(r)));
        if (kind === "update") { writes.push({ table, kind, n: hit.length }); for (const r of hit) Object.assign(r, structuredClone(given[0])); }
        return { data: structuredClone(hit), error: null };
      }
      let n = 0;
      for (const v of given) {
        const had = rows.find((r) => (keys ?? ["id"]).every((k) => r[k] !== undefined && r[k] === v[k]));
        if (had && keys === null) return { data: null, error: { message: `duplicate key in ${table}` } };
        if (had && ignore) continue;
        if (had) Object.assign(had, structuredClone(v)); else rows.push(structuredClone(v));
        n++;
      }
      writes.push({ table, kind, n });
      return { data: null, error: null };
    };
    const where = (f: (r: Row) => boolean) => { tests.push(f); return q; };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q, order: () => q, limit: () => q,
      maybeSingle: () => { const r = run(); return Promise.resolve(r.error ? r : { data: r.data?.[0] ?? null, error: null }); },
      eq: (c: string, v: unknown) => where((r) => at(r, c) === v), in: (c: string, vs: unknown[]) => where((r) => vs.includes(r[c])), gt: (c: string, v: string) => where((r) => String(r[c]) > v),
      insert: (v: Row[]) => { kind = "insert"; given = v; return q; }, update: (v: Row) => { kind = "update"; given = [v]; return q; },
      upsert: (v: Row | Row[], o: { onConflict: string; ignoreDuplicates?: boolean }) => { kind = "upsert"; given = Array.isArray(v) ? v : [v]; keys = o.onConflict.split(","); ignore = o.ignoreDuplicates === true; return q; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { db: { from, rpc: async () => ({ data: 0, error: null }) }, tables, writes };
}
type Store = ReturnType<typeof store>;

const ref = (slug: string, type: string, key: number, entity_type: string, entity_id: string): Row => ({ source: `legistar:${slug}:${type}`, external_id: String(key), entity_type, entity_id });
/** Both cities' councils, three people of Seattle's feed (one a clerk, marked), the switch on, and a cursor each. */
const world = (over: Record<string, Row[]> = {}, fail?: Parameters<typeof store>[1]): Store => store({
  governing_bodies: [{ id: "b-seattle", jurisdiction_id: "seattle" }, { id: "b-austin", jurisdiction_id: "austin" }],
  officials: [{ id: "ann", metadata: {} }, { id: "bo", metadata: {} }, { id: "clerk", metadata: { council_member: false } }],
  external_source_refs: [ref("seattle", "body", 138, "governing_body", "b-seattle"), ref("austin", "body", 138, "governing_body", "b-austin"), ref("seattle", "person", 1, "official", "ann"), ref("seattle", "person", 2, "official", "bo"), ref("seattle", "person", 3, "official", "clerk")],
  pipeline_state: [{ key: "legistar_bills_apply", value: { enabled: true } }, ...["seattle", "austintexas"].map((c) => ({ key: `legistar_${c}_last_run`, value: { last_run: CURSOR } }))],
  proposals: [], bill_details: [], meetings: [], agenda_items: [], votes: [], ...structuredClone(over),
}, fail);
const cursor = (c: Store, client = "seattle"): unknown => (c.tables["pipeline_state"]!.find((r) => r["key"] === `legistar_${client}_last_run`)!["value"] as Row)["last_run"];

// ── the feed ────────────────────────────────────────────────────────────────

const matter = (id: number, file: string, over: Row = {}): Row => ({ MatterId: id, MatterFile: file, MatterName: file, MatterTitle: `An ordinance, ${id}`, MatterTypeName: "Ordinance (Ord)", MatterStatusName: "Passed", MatterBodyId: 138, MatterIntroDate: "2026-12-14T00:00:00", ...over });
const event = (id: number, day: string, over: Row = {}): Row => ({ EventId: id, EventBodyId: 138, EventBodyName: "City Council", EventDate: `${day}T00:00:00`, EventTime: "2:00 PM", EventAgendaStatusName: "Final", ...over });
const item = (id: number, seq: number | null, matterId: number | null, passed: 0 | 1 | null, over: Row = {}): Row => ({ EventItemId: id, EventItemAgendaSequence: seq, EventItemMatterId: matterId, EventItemPassedFlag: passed, EventItemRollCallFlag: 0, EventItemTitle: `Item ${id}`, ...over });
const vote = (id: number, person: number, word: string, on: number): Row => ({ VoteId: id, VotePersonId: person, VoteValueName: word, VoteEventItemId: on });

interface Feed { newest: string; matters: Row[]; events: Row[]; items: Record<number, Row[]>; votes: Record<number, Row[]> }
const SEATTLES: Feed = {
  newest: "2026-12-14", matters: [matter(10, "CB 10"), matter(11, "Res 11")],
  events: [event(101, "2026-12-21"), event(100, "2026-12-15"), event(102, "2027-01-05")],
  items: { 100: [item(1000, 1, null, null, { EventItemRollCallFlag: 1 }), item(1001, 2, 10, 1), item(1002, 3, 11, null)], 101: [item(1010, 1, 11, 0), item(1011, 1, null, null)], 102: [] },
  votes: { 1001: [vote(1, 1, "In Favor", 1001), vote(2, 2, "Opposed", 1001), vote(3, 3, "In Favor", 1001), vote(4, 99, "In Favor", 1001)], 1010: [vote(5, 1, "Absent", 1010), vote(6, 2, "Hummed", 1010)] },
};
const AUSTINS: Feed = { newest: "2026-12-11", matters: [matter(10, "26-10", { MatterTypeName: "Consent", MatterStatusName: "Agenda Ready" })], events: [event(100, "2026-12-10", { EventTime: "10:00 AM" })], items: { 100: [item(1001, 1, 10, null)] }, votes: {} };
const STOPPED: Feed = { newest: "2020-09-17", matters: [], events: [], items: {}, votes: {} };

/** `refuse`: whether to answer this address, this time, with a 403. */
function feeds(by: Record<string, Feed>, refuse: (path: string, nth: number) => boolean = () => false) {
  const asked: string[] = [], slept: number[] = [], times = new Map<string, number>();
  const fetch = async (url: string): Promise<Response> => {
    const u = new URL(url), [, , client, ...rest] = u.pathname.split("/"), path = rest.join("/"), feed = by[client!]!, key = `${client}/${path}`, nth = (times.get(key) ?? 0) + 1;
    times.set(key, nth);
    asked.push(key);
    if (refuse(key, nth)) return new Response("Access Denied", { status: 403 });
    const all = path === "Bodies" ? [{ BodyId: 138, BodyName: "City Council", BodyTypeName: "Primary Legislative Body", BodyActiveFlag: 1 }]
      : path === "Matters" ? (u.searchParams.get("$top") === "1" ? [matter(1, "x", { MatterIntroDate: `${feed.newest}T00:00:00` })] : feed.matters)
      : path === "Events" ? feed.events.filter((e) => String(e["EventDate"]).slice(0, 10) >= /datetime'(.*)'/.exec(u.searchParams.get("$filter")!)![1]!)
      : rest[0] === "Events" ? feed.items[Number(rest[1])]! : feed.votes[Number(rest[1])] ?? [];
    return new Response(JSON.stringify(all), { status: 200 });
  };
  return { asked, slept, outside: { fetch, sleep: async (ms: number) => { slept.push(ms); } } };
}

interface Log { metadata: { dry_run: boolean; failures: Array<{ city: string; why: string; feed: boolean }>; left_out: unknown[]; cities: Record<string, CityBills> }; inserted: number; updated: number; failed: number }
async function go(c: Store, f: ReturnType<typeof feeds>, opts: Partial<BillsOptions> = {}, now = NOW): Promise<Log> {
  const log: unknown[] = [];
  await runLegistarBillsPipeline(opts, c.db, {
    feed: (m, budget) => new LegistarClient(m.client, budget, f.outside), now: () => now,
    states: { read: () => assert.fail("the pass re-reads no state"), write: () => assert.fail("the pass re-reads no state") },
    startSync: async (p: string) => { log.push(p); return "log"; }, completeSync: async (_: string, r: unknown) => { log.push(r); }, failSync: async (_: string, why: string) => { log.push(why); },
  });
  assert.deepEqual([log.length, log[0]], [2, "legistar_bills"]);
  return log[1] as Log;
}
const three = (seattle = SEATTLES) => ({ seattle, sfgov: STOPPED, austintexas: AUSTINS });
const counts = (r: CityBills): unknown => Object.fromEntries(Object.entries(r.written).map(([k, w]) => [k, [w.made, w.changed, w.same]]));
/** Every table without the ids made at random. */
const plain = (c: Store): unknown => {
  const names = new Map<string, string>();
  for (const r of c.tables["external_source_refs"]!) names.set(r["entity_id"] as string, `${r["source"] as string} ${r["external_id"] as string}`);
  const text = JSON.stringify(c.tables, (k, v: unknown) => (k === "last_seen_at" || k === "updated_at" ? undefined : typeof v === "string" && names.has(v) ? names.get(v) : v));
  const out = JSON.parse(text) as Record<string, Row[]>;
  delete out["pipeline_state"];
  return Object.fromEntries(Object.entries(out).map(([t, rows]) => [t, rows.map((r) => JSON.stringify(r)).sort()]));
};

// ── what a run asks and writes ──────────────────────────────────────────────

test("a run brings in the bills, the meetings, their items and the votes; a second one writes nothing and moves the cursor alone", async () => {
  const c = world(), f = feeds(three()), { metadata, inserted, failed } = await go(c, f), run = metadata.cities["Seattle"]!;
  assert.deepEqual(counts(run), { bodies: [0, 0, 1], bills: [2, 0, 0], meetings: [3, 0, 0], items: [5, 0, 0], votes: [3, 0, 0] });
  assert.deepEqual([inserted, failed, metadata.failures], [13 + 3, 0, []]);
  assert.deepEqual(run.left_out, { no_row: 1, never_member: 1, no_bill: 0, words: { Hummed: 1 } }, "the clerk's, a stranger's and a word nobody knows");

  const bill = c.tables["proposals"]!.find((r) => (r["metadata"] as Row)["file_number"] === "CB 10")!;
  assert.deepEqual([bill["type"], bill["status"], bill["introduced_at"], bill["governing_body_id"], bill["jurisdiction_id"]], ["ordinance", "enacted", "2026-12-14", "b-seattle", "seattle"]);
  assert.deepEqual(c.tables["bill_details"]!.find((r) => r["proposal_id"] === bill["id"])!["bill_number"], "CB 10");
  assert.deepEqual(c.tables["meetings"]!.filter((m) => m["governing_body_id"] === "b-seattle").map((m) => [m["scheduled_at"], m["status"]]), [["2026-12-15T22:00:00.000Z", "completed"], ["2026-12-21T22:00:00.000Z", "completed"], ["2027-01-05T22:00:00.000Z", "scheduled"]]);
  assert.deepEqual(c.tables["agenda_items"]!.filter((i) => (i["metadata"] as Row)["legistar_client"] === "seattle").map((i) => [i["title"], i["item_type"], i["outcome"], i["sequence"]]), [
    ["Item 1000", "discussion", null, 1], ["Item 1001", "vote", "passed", 2], ["Item 1002", "discussion", null, 3], ["Item 1010", "vote", "failed", 1], ["Item 1011", "discussion", null, 2]], "the attendance call is no vote; a number given twice is moved on");
  const item1001 = c.tables["agenda_items"]!.find((i) => i["title"] === "Item 1001")!["id"];
  assert.deepEqual(c.tables["votes"]!.map((v) => [v["official_id"], v["vote"], v["voted_at"], v["roll_call_id"]]), [
    ["ann", "yes", "2026-12-15T00:00:00.000Z", "legistar-seattle-1001"], ["bo", "no", "2026-12-15T00:00:00.000Z", "legistar-seattle-1001"], ["ann", "not_voting", "2026-12-21T00:00:00.000Z", "legistar-seattle-1010"]]);
  assert.deepEqual([c.tables["votes"]![0]!["bill_proposal_id"], c.tables["votes"]![0]!["agenda_item_id"], c.tables["votes"]![0]!["chamber"]], [bill["id"], item1001, "council"]);

  assert.deepEqual(f.asked.filter((a) => a.startsWith("seattle") && a.endsWith("/Votes")), ["seattle/EventItems/1001/Votes", "seattle/EventItems/1010/Votes"], "votes are asked of the items marked passed or failed, and of no other");
  assert.ok(!f.asked.some((a) => a.startsWith("austintexas") && a.endsWith("/Votes")));
  assert.equal(cursor(c), NOW.toISOString());

  const before = plain(c), n = c.writes.length, later = new Date("2027-01-03T20:00:00.000Z"), again = await go(c, feeds(three()), {}, later);
  assert.deepEqual([again.inserted, again.updated, plain(c), c.writes.slice(n).map((w) => w.table)], [0, 0, before, ["pipeline_state", "pipeline_state"]]);
  assert.equal(cursor(c), later.toISOString());
});

test("dry, by the switch or by --dry-run, the same is asked and counted, no row is written and no cursor moves", async () => {
  const applied = await go(world(), feeds(three()));
  for (const [value, opts] of [[null, {}], [{ enabled: false }, {}], [{ enabled: true, by: "hand" }, {}], [{ enabled: true }, { dryRun: true }]] as const) {
    const c = world(), state = c.tables["pipeline_state"]!;
    if (value === null) state.shift(); else state[0]!["value"] = value;
    const before = structuredClone(c.tables), f = feeds(three()), log = await go(c, f, opts);
    assert.deepEqual([c.tables, c.writes, log.metadata.dry_run, log.inserted], [before, [], true, 0]);
    for (const city of ["Seattle", "Austin"]) assert.deepEqual([counts(log.metadata.cities[city]!), log.metadata.cities[city]!.left_out, log.metadata.cities[city]!.requests], [counts(applied.metadata.cities[city]!), applied.metadata.cities[city]!.left_out, applied.metadata.cities[city]!.requests]);
  }
});

test("what a clerk changes is written, and nothing else: a bill's own number for its temporary one, a vote corrected, a meeting held; another key in a row's metadata stays", async () => {
  const c = world();
  await go(c, feeds(three({ ...SEATTLES, matters: [matter(10, "TMP-10", { MatterStatusName: "Introduced" }), matter(11, "Res 11")] })));
  const bill = c.tables["proposals"]!.find((r) => (r["metadata"] as Row)["file_number"] === "TMP-10")!;
  (bill["metadata"] as Row)["kept"] = "ours";
  const n = c.writes.length;
  const { metadata } = await go(c, feeds(three({ ...SEATTLES, votes: { ...SEATTLES.votes, 1001: [vote(1, 1, "Opposed", 1001), vote(2, 2, "Opposed", 1001)] } })), {}, new Date("2027-01-06T20:00:00.000Z"));
  const run = metadata.cities["Seattle"]!;
  assert.deepEqual([counts(run), run.renumbered], [{ bodies: [0, 0, 1], bills: [0, 1, 1], meetings: [0, 1, 2], items: [0, 0, 5], votes: [0, 1, 2] }, 1]);
  assert.deepEqual([bill["status"], bill["short_title"], (bill["metadata"] as Row)["file_number"], (bill["metadata"] as Row)["kept"], c.tables["bill_details"]!.find((r) => r["proposal_id"] === bill["id"])!["bill_number"]], ["enacted", "CB 10", "CB 10", "ours", "CB 10"]);
  assert.deepEqual([c.tables["meetings"]!.find((m) => m["scheduled_at"] === "2027-01-05T22:00:00.000Z")!["status"], c.tables["votes"]!.map((v) => [v["official_id"], v["vote"]])], ["completed", [["ann", "no"], ["bo", "no"], ["ann", "not_voting"]]]);
  assert.deepEqual(c.writes.slice(n).map((w) => [w.table, w.n]), [["proposals", 1], ["bill_details", 1], ["meetings", 1], ["votes", 1], ["pipeline_state", 1], ["pipeline_state", 1]]);
});

test("a committee's vote is a recommendation: its meeting and items are kept, and its votes are not asked for", async () => {
  const c = world(), f = feeds(three({ ...SEATTLES, events: [event(100, "2026-12-15", { EventBodyId: 212 })] }));
  c.tables["external_source_refs"]!.push(ref("seattle", "body", 212, "governing_body", "b-committee"));
  c.tables["governing_bodies"]!.push({ id: "b-committee", jurisdiction_id: "seattle" });
  // The planted feed lists the council alone; the committee is one of ours already.
  const outside = { ...f.outside, fetch: async (url: string) => (/\/Bodies\?/.test(url) ? new Response(JSON.stringify([138, 212].map((BodyId) => ({ BodyId, BodyName: "b", BodyTypeName: "Committee", BodyActiveFlag: 1 })))) : f.outside.fetch(url)) };
  const { metadata } = await go(c, { ...f, outside }, { metro: "seattle" });
  assert.deepEqual([counts(metadata.cities["Seattle"]!), f.asked.filter((a) => a.endsWith("/Votes"))], [{ bodies: [0, 0, 2], bills: [2, 0, 0], meetings: [1, 0, 0], items: [3, 0, 0], votes: [0, 0, 0] }, []]);
  assert.deepEqual(c.tables["agenda_items"]!.map((i) => [i["item_type"], i["outcome"]]), [["discussion", null], ["vote", "passed"], ["discussion", null]]);
});

test("an item's bill that nobody touched since the cursor is found by its ref; two votes of one member on one item are one row", async () => {
  const c = world({ proposals: [{ id: "old", metadata: {} }], bill_details: [{ proposal_id: "old", bill_number: "CB 7" }] });
  c.tables["external_source_refs"]!.push(ref("seattle", "matter", 7, "proposal", "old"));
  await go(c, feeds(three({ ...SEATTLES, matters: [], events: [event(100, "2026-12-15")], items: { 100: [item(1, 1, 7, 1)] }, votes: { 1: [vote(1, 1, "In Favor", 1), vote(2, 1, "Opposed", 1)] } })), { metro: "seattle" });
  assert.deepEqual(c.tables["votes"]!.map((v) => [v["bill_proposal_id"], v["vote"]]), [["old", "no"]]);
});

test("a new matter that calls itself a test is not brought in, and its meeting's item names no bill; one that is here already is kept up as any other", async () => {
  const titles = ["Granicus test #3.", "Test Item.", "Test item number two.", "This is a test item test test", "This is also a test item Approve a resolution", "test file for am"];
  const real = ["Testing of fire hydrants", "Resolution on the Northwest testing and training proposal", "Test Items Company: authorize a contract", "A test item for the lab"];
  const as = (MatterTitle: string): LegistarMatter => ({ MatterTitle, MatterName: null, MatterFile: "15-2516" }) as LegistarMatter;
  assert.deepEqual([titles.map((t) => isTestMatter(as(t))), real.map((t) => isTestMatter(as(t)))], [titles.map(() => true), real.map(() => false)]);

  const c = world({ proposals: [{ id: "old", status: "introduced", metadata: {} }], bill_details: [{ proposal_id: "old", bill_number: "CB 7" }] });
  c.tables["external_source_refs"]!.push(ref("seattle", "matter", 7, "proposal", "old"));
  const matters = [matter(10, "CB 10"), matter(11, "Res 11", { MatterTitle: "Granicus test #3." }), matter(7, "CB 7", { MatterTitle: "Test item number two." })];
  const { metadata } = await go(c, feeds(three({ ...SEATTLES, matters, events: [event(100, "2026-12-15")] })), { metro: "seattle" }), run = metadata.cities["Seattle"]!;
  assert.deepEqual([run.tests, counts(run)], [1, { bodies: [0, 0, 1], bills: [1, 1, 0], meetings: [1, 0, 0], items: [3, 0, 0], votes: [2, 0, 0] }]);
  assert.deepEqual(c.tables["proposals"]!.map((p) => p["title"]), ["Test item number two.", "An ordinance, 10"]);
  assert.equal(c.tables["agenda_items"]!.find((i) => i["title"] === "Item 1002")!["proposal_id"], null);
});

test("a bill whose number another already has gets no bill_details, and its votes are left out and counted", async () => {
  const c = world(), f = three({ ...SEATTLES, matters: [matter(10, "CB 10"), matter(11, "CB 10")] });
  const { metadata } = await go(c, feeds(f), { metro: "seattle" });
  assert.deepEqual([c.tables["bill_details"]!.length, metadata.cities["Seattle"]!.left_out.no_bill, metadata.cities["Seattle"]!.written.votes.made, metadata.failures], [1, 1, 2, []]);
});

// ── what ends a run ─────────────────────────────────────────────────────────

test("the budget's stop is clean: the meeting it was at is not half written, the cursor is its day, and the next run ends where one without a bound would", async () => {
  const whole = world();
  await go(whole, feeds(three()), { metro: "seattle" });
  for (const requests of [1, 2, 3, 4, 5, 6, 7]) {
    const c = world(), before = structuredClone(c.tables), { metadata } = await go(c, feeds(three()), { metro: "seattle", requests }), run = metadata.cities["Seattle"]!;
    assert.deepEqual([run.stopped?.by, run.requests, metadata.failures], ["budget", requests, []], `${requests}`);
    // newest, bodies, matters, events, items 100, votes 1001, items 101, votes 1010, items 102
    assert.equal(cursor(c), requests < 6 ? CURSOR : "2026-12-21T00:00:00.000Z", `${requests}: never behind where it stood`);
    if (requests < 3) assert.deepEqual(c.tables, before);
    assert.equal(c.tables["agenda_items"]!.length, requests < 6 ? 0 : 3, `${requests}: the first meeting whole or not at all`);
    await go(c, feeds(three()), { metro: "seattle" });
    assert.deepEqual(plain(c), plain(whole), `${requests}`);
  }
});

test("the minutes end it too, and a bound met in the first request writes nothing", async () => {
  const c = world(), before = structuredClone(c.tables), { metadata } = await go(c, feeds(three()), { metro: "seattle", minutes: -1 });
  assert.deepEqual([metadata.cities, c.tables, metadata.failures[0]?.why], [{}, before, "the run's minutes are spent"]);
});

test("a city whose feed refuses is a failure of its own, and the next one is written; its cursor stays", async () => {
  const c = world(), f = feeds(three(), (key) => key.startsWith("seattle")), { metadata, failed, inserted } = await go(c, f);
  assert.deepEqual([failed, metadata.failures.map((x) => [x.city, x.feed]), Object.keys(metadata.cities), inserted], [1, [["Seattle", true]], ["Austin"], 3]);
  assert.deepEqual([cursor(c), cursor(c, "austintexas"), f.slept.filter((ms) => ms === 30_000).length], [CURSOR, NOW.toISOString(), 1]);
});

test("one meeting that does not answer is passed over and named; three refusals in a row end the city at that meeting's day", async () => {
  const c = world(), { metadata } = await go(c, feeds(three(), (key) => key === "seattle/Events/100/EventItems"), { metro: "seattle" }), run = metadata.cities["Seattle"]!;
  assert.deepEqual([run.unread, run.stopped, run.refusals, run.waited_s, c.tables["votes"]!.length, cursor(c), metadata.failures], [[100], null, 2, 30, 1, NOW.toISOString(), []]);
  await go(c, feeds(three()), { metro: "seattle" });
  assert.equal(c.tables["votes"]!.length, 3, "the overlap asks again");

  const d = world(), stopped = await go(d, feeds(three(), (key) => /seattle\/Events\/\d/.test(key)), { metro: "seattle" });
  assert.match(stopped.metadata.cities["Seattle"]!.stopped!.why, /^3 refusals in a row, the last: HTTP 403/);
  assert.deepEqual([stopped.metadata.cities["Seattle"]!.requests, cursor(d), stopped.failed], [7, "2026-12-21T00:00:00.000Z", 1]);
});

test("a row that is not written holds the cursor, and the next run writes it", async () => {
  let broken = true;
  const c = world({}, (table, kind) => (broken && table === "votes" && kind !== "read" ? "canceling statement due to statement timeout" : null)), { metadata, failed } = await go(c, feeds(three()), { metro: "seattle" });
  assert.deepEqual([failed, metadata.failures, cursor(c)], [1, [{ city: "Seattle", why: "3 rows were not written", feed: false }], CURSOR]);
  broken = false;
  await go(c, feeds(three()), { metro: "seattle" });
  assert.deepEqual([c.tables["votes"]!.length, cursor(c)], [3, NOW.toISOString()]);
});

test("a run that died between a bill's ref and its row is finished by the next, under the same id", async () => {
  let broken = true;
  const c = world({}, (table, kind) => (broken && table === "proposals" && kind === "insert" ? "connection terminated" : null));
  await go(c, feeds(three()), { metro: "seattle" });
  const id = c.tables["external_source_refs"]!.find((r) => r["source"] === "legistar:seattle:matter" && r["external_id"] === "10")!["entity_id"];
  broken = false;
  await go(c, feeds(three()), { metro: "seattle" });
  assert.deepEqual(c.tables["proposals"]!.map((p) => (p["metadata"] as Row)["file_number"]), ["CB 10", "Res 11"]);
  assert.equal(c.tables["proposals"]![0]!["id"], id);
});

test("a failed read of ours is a failure, never an empty answer that makes every bill again", async () => {
  for (const table of ["external_source_refs", "pipeline_state"]) {
    const c = world({}, (t, kind) => (t === table && kind === "read" ? "statement timeout" : null)), { metadata, inserted } = await go(c, feeds(three()), { metro: "seattle" });
    assert.deepEqual([inserted, metadata.dry_run], [0, table === "pipeline_state"]);
    assert.match(metadata.failures[0]!.why, /statement timeout/);
    assert.equal(c.tables["proposals"]!.length, 0);
  }
});

test("a feed that has stopped is left out after one request, by its newest bill and the councils' own 30 months", async () => {
  const f = feeds({ ...three(), sfgov: STOPPED }), { metadata } = await go(world(), f, { metro: "sfgov" });
  assert.deepEqual([f.asked, metadata.left_out, metadata.failures], [["sfgov/Matters"], [{ city: "San Francisco", newest_bill: "2020-09-17" }], []]);
  const edge = async (newest: string) => (await go(world(), feeds({ ...three(), seattle: { ...SEATTLES, newest } }), { metro: "seattle", dryRun: true })).metadata.left_out.length;
  assert.deepEqual([await edge("2024-06-27"), await edge("2024-06-26")], [0, 1]);
});

// ── the parts ───────────────────────────────────────────────────────────────

test("the client asks a page until one is short, and 150 ms apart", async () => {
  const slept: number[] = [], asked: string[] = [];
  const client = new LegistarClient("seattle", undefined, {
    fetch: async (url) => { asked.push(url); const skip = Number(new URL(url).searchParams.get("$skip")); return new Response(JSON.stringify(Array.from({ length: skip === 0 ? 1000 : 3 }, (_, i) => ({ MatterId: skip + i - (skip > 0 ? 1 : 0) })))); },
    sleep: async (ms) => { slept.push(ms); },
  });
  assert.equal((await client.fetchMatters("2026-12-06T21:00:00.000Z")).length, 1002, "a row that came twice is one");
  assert.deepEqual([asked.length, slept], [2, [150]]);
  assert.match(decodeURIComponent(asked[1]!.replace(/\+/g, " ")), /\$skip=1000&\$orderby=MatterId&\$filter=MatterLastModifiedUtc ge datetime'2026-12-06T21:00:00\.000Z'/);
});

test("a meeting's hour is the city's own, in summer and in winter, whatever zone the machine is in", () => {
  const at = (day: string, EventTime: string | null, zone: string) => eventInstant({ EventDate: `${day}T00:00:00`, EventTime }, zone);
  assert.equal(at("2026-06-26", "9:30 AM", SEATTLE.timeZone), "2026-06-26T16:30:00.000Z");
  assert.equal(at("2026-12-08", "2:00 PM", SEATTLE.timeZone), "2026-12-08T22:00:00.000Z");
  assert.deepEqual(["12:00 PM", "12:15 AM", null].map((t) => at("2026-12-10", t, "America/Chicago")), ["2026-12-10T18:00:00.000Z", "2026-12-10T06:15:00.000Z", "2026-12-10T06:00:00.000Z"]);
  assert.equal(zonedInstant("2026-03-08", 12, 0, "America/New_York"), "2026-03-08T16:00:00.000Z");
});

test("every word Seattle's clerk has for a vote cast is one of ours; a word that says nothing of a vote is none", () => {
  assert.deepEqual(["In Favor", "Opposed", "Abstain", "Absent", "Excused", "Disqualified", "Absent(NV)", "Late Arv(NV)", "Aye", "Nay", "Recused"].map(legistarVoteValue), ["yes", "no", "abstain", "not_voting", "not_voting", "not_voting", "not_voting", "not_voting", "yes", "no", "not_voting"]);
  assert.deepEqual(["Approved", "NonMember-NV", ""].map(legistarVoteValue), [null, null, null]);
});

test("the arguments: a mistyped flag, a city we do not read and a bound of nothing are refused", () => {
  assert.deepEqual(parseBillsArgs(["--allow-prod", "--", "--dry-run", "--metro", "seattle", "--max-minutes", "20"]), { dryRun: true, states: false, metro: "seattle", minutes: 20, requests: BUDGET.requests });
  assert.deepEqual(parseBillsArgs(["--states", "--metro", "sfgov"]), { dryRun: false, states: true, metro: "sfgov", ...STATES_BUDGET });
  for (const bad of [["--dryrun"], ["--metro", "nyc"], ["--metro"], ["--max-minutes", "0"], ["--max-requests", "x"], ["--force"], ["--state"]]) assert.ok("error" in parseBillsArgs(bad), bad.join(" "));
});
