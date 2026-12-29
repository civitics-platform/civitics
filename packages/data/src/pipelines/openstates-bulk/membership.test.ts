/**
 * cc-520, decisions A to E: who has left their state's legislature, over an
 * in-memory store: what a run writes, what it leaves alone, that a second run
 * writes nothing, and what puts it back. The switch files and the prod key are
 * in src/__tests__/federal-judges-switch.test.ts; the writer's side of A is in
 * ../openstates/writer-metadata-merge.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noDatabase } from "../../__tests__/lib/no-database";
import { parseArgs, runStateLegislators, runStateLegislatorsPipeline, undoStateLegislators, type Ask, type PlanFile } from "./membership";
import { downloadFile, NotFoundError, parseStateList, type PersonRow } from "./state-list";

noDatabase();

type Row = Record<string, unknown>;
const DAY = "2026-12-29";

// ── the store ───────────────────────────────────────────────────────────────

/** Tables as arrays, and the PostgREST calls the pass makes. */
function store(tables: Record<string, Row[]>, fail: (table: string, kind: string) => string | null = () => null) {
  const writes: Array<{ table: string; values: Row }> = [];
  const at = (r: Row, path: string): unknown => { const [c, k] = path.split("->>") as [string, string?]; return k === undefined ? r[c] : (r[c] as Row)[k]; };
  const from = (table: string) => {
    const rows = (tables[table] ??= []), tests: Array<(r: Row) => boolean> = [];
    let kind = "read", values: Row = {};
    const run = () => {
      const message = fail(table, kind);
      if (message !== null) return { data: null, error: { message } };
      const hit = rows.filter((r) => tests.every((f) => f(r)));
      if (kind === "update") { writes.push({ table, values }); for (const r of hit) Object.assign(r, structuredClone(values)); }
      return { data: structuredClone(hit), error: null };
    };
    const where = (f: (r: Row) => boolean) => { tests.push(f); return q; };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q, order: () => q, limit: () => q,
      maybeSingle: () => { const r = run(); return Promise.resolve(r.error ? r : { data: r.data?.[0] ?? null, error: null }); },
      eq: (c: string, v: unknown) => where((r) => r[c] === v), in: (c: string, vs: unknown[]) => where((r) => vs.includes(r[c])), gt: (c: string, v: string) => where((r) => String(r[c]) > v),
      not: (c: string, _: "is", v: null) => where((r) => (at(r, c) ?? null) !== v),
      update: (v: Row) => { kind = "update"; values = v; return q; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { db: { from }, tables, writes };
}
type Store = ReturnType<typeof store>;

/** A legislator's row as the import leaves it. */
const row = (id: string, state: string, chamber: string, over: Row = {}): Row => ({
  id, full_name: `Name ${id}`, district_name: id.slice(-2), is_active: true, tier: "elected", term_end: null,
  source_ids: { openstates_id: `ocd-person/${id}` }, metadata: { state, org_classification: chamber, district_jurisdiction_id: `d-${id}` }, ...over,
});
const person = (id: string, chamber: string): PersonRow => ({ id: `ocd-person/${id}`, name: `Name ${id}`, current_party: "", current_district: "", current_chamber: chamber });
const ids = (prefix: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${prefix}${String(i + 1).padStart(2, "0")}`);

/** Alaska: 20 seats and 40, every one on the list. */
const SENATE = ids("s", 20), HOUSE = ids("h", 40);
const FULL = [...SENATE.map((i) => person(i, "upper")), ...HOUSE.map((i) => person(i, "lower"))];
const OURS = [...SENATE.map((i) => row(i, "AK", "upper")), ...HOUSE.map((i) => row(i, "AK", "lower"))];
const world = (extra: Row[] = [], fail?: Parameters<typeof store>[1]): Store => store({ officials: structuredClone([...OURS, ...extra]) }, fail);
const lists = (by: Record<string, PersonRow[]>): Ask => async (state) => { const l = by[state]; if (!l) throw new Error("download failed — HTTP 500"); return l; };
const go = (c: Store, by: Record<string, PersonRow[]> = { AK: FULL }, apply = true, day = DAY) => runStateLegislators(c.db, lists(by), { apply, day });
const read = (c: Store, id: string): Row => c.tables["officials"]!.find((r) => r["id"] === id)!;
const shows = (c: Store, id: string): unknown[] => [read(c, id)["is_active"], read(c, id)["tier"], (read(c, id)["metadata"] as Row)["left_list"]];
const SERVES = [true, "elected", undefined], LEFT = [false, "former", DAY];
const GONE = row("x01", "AK", "lower");

// ── A: the list decides ─────────────────────────────────────────────────────

test("A: a row its state's list does not name has left: not active, former, the day in left_list; its dates and its other keys stay, and nobody else's row moves", async () => {
  const c = world([GONE]), before = structuredClone(c.tables["officials"]!);
  const { plan, result } = await go(c);
  assert.deepEqual(read(c, "x01"), { ...GONE, is_active: false, tier: "former", metadata: { ...(GONE["metadata"] as Row), left_list: DAY } });
  assert.deepEqual(c.tables["officials"]!.filter((r) => r["id"] !== "x01"), before.filter((r) => r["id"] !== "x01"));
  assert.deepEqual(plan.rows, [{ id: "x01", state: "AK", chamber: "lower", name: "Name x01", district: "01", why: "left", before: { is_active: true, tier: "elected", left_list: null }, after: { is_active: false, tier: "former", left_list: DAY } }]);
  assert.deepEqual([result.updated, result.failed, result.metadata?.["by_chamber"]], [1, 0, { "AK lower": { left: 1, back: 0 } }]);
});

test("a second run plans nothing, and a run of a later day never moves left_list, whatever else has changed the row", async () => {
  const c = world([GONE]);
  await go(c);
  assert.deepEqual([(await go(c)).plan.rows, (await go(c, undefined, true, "2026-12-30")).plan.rows, c.writes.length], [[], [], 1]);
  Object.assign(read(c, "x01"), { is_active: true });
  assert.deepEqual((await go(c, undefined, true, "2027-01-15")).plan.rows.map((r) => r.after), [{ is_active: false }]);
  assert.deepEqual(shows(c, "x01"), LEFT);
});

test("A: a row back on the list serves and loses the key; its other keys stay", async () => {
  const c = world([GONE]);
  await go(c);
  const { plan } = await go(c, { AK: [...FULL, person("x01", "lower")] }, true, "2027-01-15");
  assert.deepEqual([plan.rows.map((r) => [r.id, r.why]), read(c, "x01")], [[["x01", "back"]], GONE]);
});

test("A and C: by the id alone: one who moved to the other chamber is on the list; one the source gave a new id is a row that left", async () => {
  const moved = row("m01", "AK", "lower"), c = world([moved, GONE]);
  const { plan } = await go(c, { AK: [...FULL, person("m01", "upper"), { ...person("new", "lower"), name: "Name x01" }] });
  assert.deepEqual([plan.rows.map((r) => r.id), shows(c, "m01")], [["x01"], SERVES]);
});

test("a state of one chamber is one chamber, under either word our two imports use for it", async () => {
  const seats = ids("n", 49), c = store({ officials: [...seats.map((i, n) => row(i, "NE", n % 2 ? "upper" : "legislature")), row("x02", "NE", "upper"), row("x03", "NE", "legislature")] });
  const { plan } = await go(c, { NE: seats.map((i) => person(i, "legislature")) });
  assert.deepEqual([plan.rows.map((r) => [r.id, r.chamber]), plan.chambers.map((x) => [x.chamber, x.seats, x.listed, x.serving, x.left])], [[["x02", "only"], ["x03", "only"]], [["only", 49, 49, 51, 2]]]);
});

// ── B: a short file decides nothing ─────────────────────────────────────────

test("B: a chamber whose list names fewer than nine tenths of its seats is left as it is and named, whoever left or came back; the state's other chamber is decided", async () => {
  const back = row("b01", "AK", "lower", { is_active: false, tier: "former", metadata: { state: "AK", org_classification: "lower", left_list: "2026-12-01" } });
  const c = world([GONE, row("x04", "AK", "upper"), back]), short = FULL.filter((p) => p.current_chamber === "upper" || Number(p.id.slice(-2)) <= 34);
  const { plan, result } = await go(c, { AK: [...short, person("b01", "lower")] });
  assert.deepEqual([plan.rows.map((r) => r.id), shows(c, "x01"), shows(c, "b01")], [["x04"], SERVES, [false, "former", "2026-12-01"]]);
  assert.deepEqual([plan.under_floor.map((x) => [x.state, x.chamber, x.listed]), result.metadata?.["under_floor"]], [[["AK", "lower", 35]], ["AK lower: 35 of 40"]]);
});

test("B: nine tenths exactly decides; one name printed twice is one", async () => {
  const at = (n: number) => FULL.filter((p) => p.current_chamber === "upper" || Number(p.id.slice(-2)) <= n);
  assert.equal((await go(world(), { AK: at(36) }, false)).plan.rows.length, 4);
  assert.deepEqual((await go(world(), { AK: [...at(35), person("h01", "lower")] }, false)).plan.rows, []);
});

test("B: a state whose file failed, or answered with nobody, is left as it is; the others go on", async () => {
  const c = world([GONE, row("x05", "WY", "lower"), row("x06", "VT", "upper")]);
  const { plan, result } = await go(c, { AK: FULL, VT: [] });
  assert.deepEqual([plan.rows.map((r) => r.id), plan.not_read, shows(c, "x05"), shows(c, "x06"), result.failed], [["x01"], [{ state: "WY", why: "download failed — HTTP 500" }], SERVES, SERVES, 0]);
  assert.deepEqual(plan.under_floor.map((x) => `${x.state} ${x.chamber}`), ["VT upper", "VT lower"]);
});

test("B: a file cut off before the length its answer states is no list; a whole one is, and a missing one says so", async (t) => {
  const server = createServer((req, res) => {
    if (req.url === "/gone") { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-length": "10" });
    if (req.url === "/whole") { res.end("0123456789"); return; }
    res.write("01234", () => res.destroy());
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const folder = mkdtempSync(join(tmpdir(), "lists-")), dest = join(folder, "ak.csv"), base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => { server.close(); rmSync(folder, { recursive: true }); });
  assert.deepEqual([await downloadFile(`${base}/whole`, dest), readFileSync(dest, "utf8")], [10, "0123456789"]);
  await assert.rejects(downloadFile(`${base}/cut`, dest));
  assert.equal(existsSync(dest), false, "and no half of it is kept");
  await assert.rejects(downloadFile(`${base}/gone`, dest), NotFoundError);
});

// ── D: only a legislator's row ──────────────────────────────────────────────

test("D: a row with no OpenStates id is never in a plan; one another pass decides is left whole and named; a federal nomination or a FEC id decides nothing", async () => {
  const other = (id: string, source_ids: Row) => row(id, "AK", "lower", { source_ids });
  const c = world([
    other("g01", { governors: "Q1" }), other("c01", { congress_gov: "A000001" }), other("f01", { fec_candidate_id: "H0AK00001" }),
    other("o01", { openstates_id: "ocd-person/o01", congress_gov: "A000002" }), other("o02", { openstates_id: "ocd-person/o02", "legistar:seattle": "9" }), other("o03", { openstates_id: "ocd-person/o03", fjc_nid: "7" }),
    other("n01", { openstates_id: "ocd-person/n01", congress_nomination_id: "119-1-00", fec_id: "H0AK00002" }),
  ]);
  const { plan, result } = await go(c);
  assert.deepEqual([plan.rows.map((r) => r.id), plan.other_office.map((o) => [o.id, o.keys]), c.writes.length], [["n01"], [["o01", ["congress_gov"]], ["o02", ["legistar:seattle"]], ["o03", ["fjc_nid"]]], 1]);
  assert.doesNotMatch(JSON.stringify([plan, result]), /g01|c01|f01/);
});

// ── E: the switch, the log, the way back ────────────────────────────────────

const outside = (log: unknown[], ask: Ask = lists({ AK: FULL })) => ({
  ask, startSync: async (p: string) => { log.push(p); return "log"; }, completeSync: async (_: string, r: unknown) => { log.push(r); }, failSync: async (_: string, why: string) => { log.push(why); },
});
const ON = { key: "state_legislators_apply", value: { enabled: true } };

test("E: with no switch row, a false one, one with another key or a failed read the run is dry and writes its log row alone; on, it writes, unless --dry-run", async () => {
  for (const [value, failure] of [[null, null], [{ enabled: false }, null], [{ enabled: true, by: "hand" }, null], [{ enabled: true }, "timeout"]] as const) {
    const c = world([GONE], (t) => (t === "pipeline_state" ? failure : null)), log: unknown[] = [];
    c.tables["pipeline_state"] = value === null ? [] : [{ key: ON.key, value }];
    await runStateLegislatorsPipeline({}, c.db, outside(log));
    const { metadata } = log[1] as { metadata: Row };
    assert.deepEqual([c.writes, log.length, log[0], metadata["dry_run"], metadata["left"]], [[], 2, "state_legislators", true, 1]);
  }
  for (const [dryRun, wrote] of [[false, 1], [true, 0]] as const) {
    const c = world([GONE]);
    c.tables["pipeline_state"] = [ON];
    await runStateLegislatorsPipeline({ dryRun }, c.db, outside([]));
    assert.equal(c.writes.length, wrote);
  }
});

test("E: in the nightly it decides on the lists the import read, and asks for none", async () => {
  const c = world([GONE, row("x05", "WY", "lower"), row("x06", "VT", "upper")]), log: unknown[] = [];
  c.tables["pipeline_state"] = [ON];
  const never: Ask = async () => { throw new Error("it asked"); };
  await runStateLegislatorsPipeline({ lists: new Map<string, { people: PersonRow[] } | { why: string }>([["AK", { people: FULL }], ["WY", { why: "download failed — HTTP 403" }]]) }, c.db, outside(log, never));
  assert.deepEqual((log[1] as { metadata: Row }).metadata["not_read"], [{ state: "VT", why: "the import did not ask for it" }, { state: "WY", why: "download failed — HTTP 403" }]);
  assert.deepEqual([shows(c, "x01")[0], shows(c, "x05")[0]], [false, true]);
});

test("a failed read of ours throws, is logged, and nothing is written; a failed write is counted", async () => {
  const c = world([GONE], (t, kind) => (t === "officials" && kind === "read" ? "statement timeout" : null)), log: unknown[] = [];
  await assert.rejects(runStateLegislatorsPipeline({}, c.db, outside(log)), /statement timeout/);
  assert.deepEqual([c.writes, log.length], [[], 2]);
  assert.deepEqual((({ updated, failed }) => [updated, failed])((await go(world([GONE], (_, kind) => (kind === "update" ? "lost" : null)))).result), [0, 1]);
});

test("--undo puts back every row that still reads what the run wrote, one that came back too; one written since is left and named; twice is once", async (t) => {
  const back = row("b01", "AK", "lower", { is_active: false, tier: "former", metadata: { state: "AK", org_classification: "lower", left_list: "2026-12-01" } });
  const c = world([GONE, row("x04", "AK", "upper"), back]), before = structuredClone(c.tables["officials"]!);
  const { plan } = await go(c, { AK: [...FULL, person("b01", "lower")] }), applied = structuredClone(c.tables["officials"]!);
  const folder = mkdtempSync(join(tmpdir(), "legislators-")), kept = join(folder, "plan.json");
  t.after(() => rmSync(folder, { recursive: true }));
  writeFileSync(kept, JSON.stringify(plan));
  assert.deepEqual((await runStateLegislatorsPipeline({ undo: kept, dryRun: true }, c.db, outside([]))).metadata, { dry_run: true, undo: true, to_put_back: 3, moved_since: [] });
  assert.deepEqual(c.tables["officials"], applied);
  await runStateLegislatorsPipeline({ undo: kept }, c.db, outside([]));
  assert.deepEqual(c.tables["officials"], before);
  assert.equal((await undoStateLegislators(c.db, plan, true)).updated, 0);

  await go(c, { AK: [...FULL, person("b01", "lower")] });
  assert.deepEqual(c.tables["officials"], applied, "applied again, it is what it was");
  (read(c, "x04")["metadata"] as Row)["left_list"] = "2027-01-20";
  assert.deepEqual((await undoStateLegislators(c.db, plan, true)).metadata, { dry_run: false, undo: true, to_put_back: 2, moved_since: ["x04"] });
  await assert.rejects(undoStateLegislators(c.db, { ...plan, dry_run: true } as PlanFile, true), /dry run's/);
});

test("the arguments: an unknown one, one with no value and --undo beside a plan are errors", () => {
  const none = { dryRun: false, planFile: undefined, feed: undefined, undo: undefined };
  assert.deepEqual(parseArgs(["--allow-prod", "--", "--dry-run", "--plan", "p.json", "--feed", "kept"]), { ...none, dryRun: true, planFile: "p.json", feed: "kept" });
  assert.deepEqual(parseArgs(["--undo", "p.json"]), { ...none, undo: "p.json" });
  for (const bad of [["--dryrun"], ["--plan"], ["--plan", "--dry-run"], ["--undo", "p", "--plan", "q"], ["--undo", "p", "--feed", "f"]]) assert.ok("error" in parseArgs(bad), bad.join(" "));
});

test("a file's rows are read by the columns the import uses", () => {
  assert.deepEqual(parseStateList("id,name,current_party,current_district,current_chamber\nocd-person/1,Ann Now,Democratic,3,lower\n\n"), [{ id: "ocd-person/1", name: "Ann Now", current_party: "Democratic", current_district: "3", current_chamber: "lower" }]);
});
