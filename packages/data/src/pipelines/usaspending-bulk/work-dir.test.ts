/**
 * FIX-1598 — the operator's work folder, the refusal before the claim, and the
 * record file that names its database.
 *
 * The wrong-but-green line (rule 105): a check that plans otherwise than the run.
 * "another list" below is that case: the state marks a file done, for a run this
 * one will discard, so the file needs its fold after all.
 *
 * No network and no database: USASpending's list is listing-stub.ts, the state row
 * is a fake client, and the case that runs the pipeline itself answers its HTTP
 * from a stub. Every folder is the test's own.
 *
 * Runs via:  tsx --test src/pipelines/usaspending-bulk/work-dir.test.ts
 */

import { afterEach, beforeEach, test } from "node:test";
import assert   from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import { noDatabase } from "../../__tests__/lib/no-database";
import { UsaSpendingFlagError } from "./flags";
import { runUsaSpendingBulkPipeline } from "./index";
import { LIST_URL } from "./listing";
import { apiListing } from "./listing-stub";
import { askRecords, readRecordFile, recordsPath, recordStamp, removeRecordFile, writeRecordFile, type RecordFile } from "./records";
import { findReduction, REDUCTION_VERSION } from "./reduce";
import { createEmptyState, envKey, loadState, markArchiveDone, startRun, type UsaSpendingBulkState } from "./state";
import { cleanTempDir, cleanWorkDir, openWorkDir, readFolds, refuseWithoutFolds, TEMP_WORK_DIR, type PlanFlags } from "./work-dir";

noDatabase();

const FULL  = "FY2026_All_Contracts_Full_20261219.zip";
const DELTA = "FY(All)_All_Contracts_Delta_20261216.zip";
const MB = 1024 * 1024;
const SIZES = { [FULL]: 1_300 * MB, [DELTA]: 1_135 * MB };
const FORCE: PlanFlags = { force: true, fullFy: null, acceptGap: false };
const LOCAL = "127.0.0.1:54321";
const PROD  = "ref.supabase.co";

let dir = "";
let said: string[] = [];
const real = { info: console.info, warn: console.warn, error: console.error, fetch: globalThis.fetch };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "usasp-work-"));
  said = [];
  const keep = (...a: unknown[]): void => { said.push(a.map(String).join(" ")); };
  Object.assign(console, { info: keep, warn: keep, error: keep });
});
afterEach(() => {
  Object.assign(console, { info: real.info, warn: real.warn, error: real.error });
  globalThis.fetch = real.fetch;
  noDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
});

const plant = (archive: string, size: number): void => {
  fs.writeFileSync(path.join(dir, `${archive}.reduced.gz`), "x");
  fs.writeFileSync(path.join(dir, `${archive}.reduced.json`), JSON.stringify({
    archive, size, version: REDUCTION_VERSION, category: "contracts", awards: 1, transactions: 1, zero: 0, negative: 0,
    codes_skipped: {}, deleted: { transactions: 0, unresolved: 0, awards_named: 0, gone: [] },
  }));
};
const touch = (...names: string[]): void => { for (const n of names) fs.writeFileSync(path.join(dir, n), n); };
const there = (): string[] => fs.readdirSync(dir).sort();

/** pipeline_state as one row; a write of any kind is kept. */
function fakeDb(value: UsaSpendingBulkState | null) {
  const reads: string[] = [], writes: unknown[] = [];
  const write = async (row: unknown) => { writes.push(row); return { error: null }; };
  return {
    reads, writes,
    from: (table: string) => ({
      select: () => ({ eq: (_c: string, key: string) => ({ maybeSingle: async () => {
        reads.push(`${table}.${key}`);
        return { data: value ? { value: JSON.parse(JSON.stringify(value)) } : null, error: null };
      } }) }),
      upsert: write, insert: write, update: write,
    }),
  };
}
const withBaseline = (): UsaSpendingBulkState => ({
  ...createEmptyState(), contracts: { baseline: { lastArchiveDate: "20260924", lastRunType: "delta", lastRunAt: "t" } },
});
const check = async (state: UsaSpendingBulkState | null, names = [FULL, DELTA], sizes: Record<string, number> = SIZES) => {
  const db = fakeDb(state);
  const code = await refuseWithoutFolds(() => readFolds(db, ["contracts"], FORCE, dir, 2027, apiListing(names, sizes)), dir);
  assert.deepEqual(db.reads, ["pipeline_state.usaspending_bulk_state"], "the state row was read");
  assert.deepEqual(db.writes, [], "and nothing was written");
  return code;
};

// ── B: before the claim ─────────────────────────────────────────────────────

test("B: every planned file has its fold, and the sitting goes on", async () => {
  plant(FULL, SIZES[FULL]!);
  plant(DELTA, SIZES[DELTA]!);
  assert.equal(await check(withBaseline()), null);
  assert.deepEqual(said, ["Folds: 2 of 2 planned files"]);
});

test("B: one fold missing is named with its size and the folder; exit 3; nothing written", async () => {
  plant(FULL, SIZES[FULL]!);
  assert.equal(await check(withBaseline()), 3);
  assert.deepEqual(said, [`No fold for ${DELTA} (1135 MB) in ${dir}`, "Refused before the claim: --require-folds"]);
});

test("B: a fold of another size is no fold, half a fold is none, and a size USASpending did not give matches none", async () => {
  plant(FULL, 1);
  plant(DELTA, SIZES[DELTA]!);
  fs.unlinkSync(path.join(dir, `${DELTA}.reduced.gz`));
  assert.equal(await check(withBaseline()), 3);
  assert.equal(said.filter((l) => l.startsWith("No fold for")).length, 2);
  plant(FULL, SIZES[FULL]!);
  plant(DELTA, SIZES[DELTA]!);
  said = [];
  assert.equal(await check(withBaseline(), [FULL, DELTA], { [FULL]: SIZES[FULL]! }), 3);
  assert.equal(said[0], `No fold for ${DELTA} (size unknown) in ${dir}`);
});

test("B: a file the state marks done needs none; under another list it does, as the run will start over", async () => {
  const state = withBaseline();
  startRun(state, "contracts", { runType: "full", archives: [FULL, DELTA] });
  markArchiveDone(state, "contracts", FULL);
  plant(DELTA, SIZES[DELTA]!);
  assert.equal(await check(state), null);
  assert.deepEqual(said, ["Folds: 1 of 2 planned files, 1 loaded already"]);

  said = [];
  const newer = "FY(All)_All_Contracts_Delta_20270116.zip";
  plant(newer, 5);
  assert.equal(await check(state, [FULL, newer], { ...SIZES, [newer]: 5 }), 3);
  assert.equal(said[0], `No fold for ${FULL} (1300 MB) in ${dir}`);
});

test("B: a list that is refused, or a plan that is, ends with 1 and not 3, before the claim", async () => {
  const db = fakeDb(withBaseline());
  const forbidden = { post: async () => ({ status: 403, body: "<html>" }) };
  assert.equal(await refuseWithoutFolds(() => readFolds(db, ["contracts"], FORCE, dir, 2027, forbidden), dir), 1);
  assert.match(said[0]!, /^The folds could not be checked: USASpending's file listing answered HTTP 403/);
  const gap = readFolds(db, ["contracts"], { ...FORCE, force: false }, dir, 2027, apiListing([FULL, DELTA]));
  await assert.rejects(gap, /^Error: Refused: 83 days lie between/);
  assert.deepEqual(db.writes, []);
});

test("B: the look at the state keeps the legacy lift in memory; the run writes it", async () => {
  const legacyFile = path.join(dir, "legacy.json");
  fs.writeFileSync(legacyFile, JSON.stringify({ contracts: { lastArchiveDate: "20260501", lastRunType: "full", lastRunAt: "t" } }));
  const look = fakeDb(null), run = fakeDb(null);
  const a = await loadState(look, { readOnly: true, legacyFile });
  const b = await loadState(run, { legacyFile });
  assert.equal(a.contracts?.baseline?.lastArchiveDate, "20260501");
  assert.deepEqual(a, b);
  assert.deepEqual([look.writes.length, run.writes.length], [0, 1]);
});

// ── A: the folder ───────────────────────────────────────────────────────────

test("A: the folder is made and printed; a path that cannot be a folder is a refused flag", () => {
  const made = path.join(dir, "a", "folds");
  openWorkDir(made);
  assert.ok(fs.statSync(made).isDirectory());
  assert.deepEqual(said, [`Work folder: ${made}`]);
  touch("file");
  assert.throws(() => openWorkDir(path.join(dir, "file")), UsaSpendingFlagError);
  openWorkDir(null);
  assert.equal(said.length, 1, "without the flag there is no line");
  assert.equal(TEMP_WORK_DIR, path.join(os.tmpdir(), "usaspending-bulk"));
});

const OURS = ["", ".part", ".reduced.gz", ".reduced.json", ".reducing.run-0", ".reducing.sorted"].map((s) => FULL + s);
const STRANGERS = ["notes.txt", "table.csv", `${FULL}.sha256`, DELTA, `${DELTA}.part`, `${DELTA}.reduced.gz`, "contracts.records.jsonl.aside-20270102T000000Z"];

test("A: in the operator's folder the cleanup takes the files of this run's archives, and never the folder", () => {
  const run = { files: [{ name: FULL }], category: "contracts" as const, database: PROD };
  touch(...OURS, ...STRANGERS);
  writeRecordFile(dir, recordStamp("x", PROD), { chosen: [], answers: new Map() });
  cleanWorkDir(dir, true, run);
  assert.deepEqual(there(), [...STRANGERS, FULL, `${FULL}.reduced.gz`, `${FULL}.reduced.json`, "contracts.records.jsonl"].sort(), "kept: what the next sitting reads");
  cleanWorkDir(dir, false, run);
  assert.deepEqual(there(), [...STRANGERS].sort());

  for (const n of STRANGERS) fs.unlinkSync(path.join(dir, n));
  touch(FULL);
  cleanWorkDir(dir, false, { ...run, files: [{ name: FULL, localPath: path.join(dir, FULL) }] });
  assert.deepEqual(there(), [FULL], "a --local-archive zip is not ours");
  cleanWorkDir(dir, false, run);
  assert.deepEqual(there(), []);
  assert.ok(fs.existsSync(dir), "empty, and still there");
});

test("A: the loader's own temp folder is cleared as before, but for a record file set aside", () => {
  touch(...OURS, "table.csv", "notes.txt");
  cleanTempDir(dir, true);
  assert.deepEqual(there(), [FULL, `${FULL}.reduced.gz`, `${FULL}.reduced.json`, "notes.txt"].sort());
  const aside = "contracts.records.jsonl.aside-20270102T000000Z";
  touch(aside);
  cleanTempDir(dir, false);
  assert.deepEqual(there(), [aside]);
  fs.unlinkSync(path.join(dir, aside));
  cleanTempDir(dir, false);
  assert.equal(fs.existsSync(dir), false, "an empty one goes");
});

/** Answers supabase-js and USASpending from memory. A write is kept by its table. */
function stubHttp(names: string[], sizes: Record<string, number>): Array<{ table: string; body: Record<string, unknown> }> {
  process.env["NEXT_PUBLIC_SUPABASE_URL"] = `http://${LOCAL}`;
  process.env["SUPABASE_SECRET_KEY"] = "stub";
  const listing = apiListing(names, sizes);
  const writes: Array<{ table: string; body: Record<string, unknown> }> = [];
  const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === LIST_URL) {
      const a = await listing.post!(url, JSON.parse(String(init.body)));
      return new Response(a.body, { status: a.status });
    }
    if (init.method === "HEAD") return new Response(null, { headers: { "content-length": String(await listing.size!(url)) } });
    const table = /\/rest\/v1\/(\w+)/.exec(url)?.[1];
    if (!table) throw new Error(`a request the test does not know: ${url}`);
    if ((init.method ?? "GET") === "GET") return json(table === "agencies" ? [{ id: "a", name: "Department of Defense", acronym: "DOD" }] : []);
    writes.push({ table, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return json({ id: "log-1" }, 201);
  }) as typeof fetch;
  return writes;
}

test("B: inside the run a file with no fold fails the category by name; the folder keeps the other fold", async () => {
  const writes = stubHttp([FULL, DELTA], SIZES);
  plant(FULL, SIZES[FULL]!);
  touch("notes.txt", `${FULL}.reducing.run-0`);
  const r = await runUsaSpendingBulkPipeline({ category: "contracts", force: true, workDir: dir, requireFolds: true, keepArchive: true, gateWaitS: 0 });
  assert.equal(r.status, "failed");
  const log = writes.filter((w) => w.table === "data_sync_log");
  assert.equal(log.length, 2, "the row, and its end");
  assert.equal(log[1]!.body["status"], "failed");
  assert.equal(log[1]!.body["error_message"], `No fold for ${DELTA} (1135 MB): --require-folds, so it was not downloaded`);
  assert.ok(said.some((l) => l.includes("Reusing its reduction")), "the Full's fold was read where the operator keeps it");
  assert.equal(said.some((l) => l.includes("Downloading")), false);
  assert.deepEqual(there(), [`${FULL}.reduced.gz`, `${FULL}.reduced.json`, "notes.txt"].sort());
});

// ── D: the record file ──────────────────────────────────────────────────────

test("D: another database's record file is set aside whole; the same database's is taken", async () => {
  const filed = (key: string): RecordFile => ({ chosen: [{ key, cents: 100, why: "largest" }], answers: new Map([[key, 5_000]]) });
  const clone = recordStamp("same folds", LOCAL), prod = recordStamp("same folds", PROD);
  assert.equal(writeRecordFile(dir, clone, filed("CLONE")), null, "nothing was there");
  const before = fs.readFileSync(recordsPath(dir), "utf8");

  assert.equal(readRecordFile(dir, prod), null, "a prod sitting does not take the clone's");
  const aside = writeRecordFile(dir, prod, filed("PROD"));
  assert.match(aside ?? "", /^contracts\.records\.jsonl\.aside-\d{8}T\d{6}Z$/);
  assert.equal(fs.readFileSync(path.join(dir, aside!), "utf8"), before);

  const next = readRecordFile(dir, prod);
  assert.deepEqual([...next!.answers], [["PROD", 5_000]], "the next sitting takes prod's own");
  assert.equal(writeRecordFile(dir, prod, next!), null, "and writes it again in place");
  await askRecords(dir, next!, { total: async () => assert.fail("asked twice"), sleep: async () => undefined, goOn: async () => true });

  // Half a file is kept too, and two set aside within one second keep two names.
  fs.writeFileSync(recordsPath(dir), "{half");
  const second = writeRecordFile(dir, prod, filed("PROD"));
  assert.ok(second && second !== aside);
  assert.equal(there().length, 3);
  assert.equal(fs.readFileSync(path.join(dir, second), "utf8"), "{half");
});

test("D: a finished run takes its own record file with it and leaves another database's", () => {
  writeRecordFile(dir, recordStamp("x", LOCAL), { chosen: [], answers: new Map() });
  removeRecordFile(dir, PROD);
  assert.deepEqual(there(), ["contracts.records.jsonl"]);
  removeRecordFile(dir, LOCAL);
  assert.deepEqual(there(), []);
});

test("D: the stamp's word is the database's host: no key, no whole URL", () => {
  process.env["NEXT_PUBLIC_SUPABASE_URL"] = `https://user:secret@${PROD}/rest/v1?apikey=secret`;
  assert.equal(envKey(), PROD);
  const src = fs.readFileSync(path.join(__dirname, "index.ts"), "utf8");
  assert.match(src, /const stamp = recordStamp\([^;]*?\benvKey\(\),\s*\);/, "readRecords stamps its file with it");
});

test("the fold these cases plant is a fold to the loader", () => {
  plant(FULL, 7);
  assert.ok(findReduction(dir, FULL, 7));
  assert.equal(findReduction(dir, FULL, 8), null);
});
