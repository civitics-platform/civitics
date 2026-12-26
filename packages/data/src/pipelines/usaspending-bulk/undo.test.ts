/**
 * cc-499 C — the undo file, without a database: what is on the disk before the
 * statement goes, a kill at every point of a write, a resume, and a full disk.
 * Putting rows back is in undo.clone.test.ts.
 *
 * Runs via:  tsx --test src/pipelines/usaspending-bulk/undo.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { pathToFileURL } from "node:url";
import type { Client } from "pg";
import { batchEnds, UNDO_DIR, UndoFile, UndoFileError, undoPath, type UndoEntry, type UndoHead } from "./undo";
import { applyAwards, FR_COLUMNS, type AwardInput } from "./writer";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lib = (): Promise<any> => import(pathToFileURL(path.join(__dirname, "../../../../../scripts/lib/usaspending-undo.mjs")).href);

const HEAD: UndoHead = { host: "127.0.0.1:54321", category: "contracts", run: "2026-12-29T23:15:00.000Z", archives: ["a.zip"], columns: FR_COLUMNS };
const entry = (k: string): UndoEntry => ({ k, was: FR_COLUMNS.map(() => "1"), now: FR_COLUMNS.map(() => "2") });
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "usasp-undo-"));
const lines = (file: string): Array<Record<string, unknown>> =>
  zlib.gunzipSync(fs.readFileSync(file)).toString("utf8").trimEnd().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);

test("the file is outside the temp folder, one a run, and is one gzip file", () => {
  assert.ok(!UNDO_DIR.startsWith(os.tmpdir()) && UNDO_DIR.startsWith(os.homedir()));
  const dir = tmp();
  try {
    const u = new UndoFile(dir, HEAD);
    assert.equal(path.basename(u.path), "127.0.0.1_54321.contracts.20261229T231500Z.undo.gz");
    assert.notEqual(undoPath(dir, HEAD), undoPath(dir, { ...HEAD, run: "2026-12-30T23:15:00.000Z" }));
    u.append([entry("A"), { k: "NEW", now: FR_COLUMNS.map(() => "2") }]);
    u.append([]);
    assert.deepEqual([u.kept, u.added], [1, 1]);
    assert.deepEqual(lines(u.path).map((l) => l["k"] ?? "head"), ["head", "A", "NEW"], "readable before it is closed");
    assert.equal(batchEnds(`${u.path}.idx`).at(-1), fs.statSync(u.path).size);
    u.close();
    // The resumed run appends: a second head, and the first batch untouched.
    const again = new UndoFile(dir, HEAD);
    again.append([entry("B")]);
    again.close();
    assert.deepEqual(lines(again.path).map((l) => l["k"] ?? "head"), ["head", "A", "NEW", "head", "B"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a kill inside a write: the half batch is cut off, for the undo and for the resume", async () => {
  const { openUndo } = await lib();
  const dir = tmp();
  try {
    const u = new UndoFile(dir, HEAD);
    u.append([entry("A")]);
    u.close();
    const whole = fs.statSync(u.path).size;
    // Half a member and half a line of the index: neither batch's statement was sent.
    fs.appendFileSync(u.path, zlib.gzipSync(`${JSON.stringify(entry("HALF"))}\n`).subarray(0, 30));
    fs.appendFileSync(`${u.path}.idx`, "12");
    const o = openUndo(u.path);
    assert.deepEqual([o.batches, o.batch(1)[0].k], [2, "A"]);
    o.close();
    const again = new UndoFile(dir, HEAD);
    again.append([entry("B")]);
    again.close();
    assert.deepEqual(lines(u.path).map((l) => l["k"] ?? "head"), ["head", "A", "head", "B"]);
    assert.equal(batchEnds(`${u.path}.idx`)[1], whole);

    fs.rmSync(`${u.path}.idx`);
    assert.throws(() => new UndoFile(dir, HEAD), (e: unknown) => e instanceof UndoFileError && /no \.idx beside it/.test(e.message));
    assert.throws(() => openUndo(u.path), /must both be there/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a disk with no room: the run does not start, and a batch whose file fails is never sent", async () => {
  const dir = tmp();
  try {
    assert.throws(() => new UndoFile(dir, HEAD, () => 1024 ** 3), (e: unknown) => e instanceof UndoFileError && /1\.0 GB free/.test(e.message));
    assert.deepEqual(fs.readdirSync(dir), [], "nothing is left behind");

    const sent: string[] = [];
    const client = { query: async (sql: string) => {
      sent.push(/^\s*(\w+)/.exec(sql)![1]!);
      return sql.includes("external_source_refs") ? { rows: [{ external_id: "ACME", entity_id: "00000000-0000-4000-8000-000000000001" }] } : { rows: [], rowCount: 1 };
    } } as unknown as Client;
    const award: AwardInput = {
      agencyId: "00000000-0000-4000-8000-000000000002", recipientName: "Acme", relationshipType: "contract", amountCents: 100, amountBasis: "sum",
      checked: true, asOf: "2026-01-01", usaspendingAwardId: "CONT_AWD_X", naicsCode: null, cfdaNumber: null,
    };
    const full = { append: () => { throw new UndoFileError("ENOSPC"); } };
    await assert.rejects(applyAwards(client, [award], { onlyStored: false, undo: full }), /ENOSPC/);
    assert.deepEqual(sent, ["SELECT", "SELECT"], "read, and nothing sent");
    const kept: UndoEntry[] = [];
    await applyAwards(client, [award], { onlyStored: false, undo: { append: (e) => { assert.equal(sent.includes("INSERT"), false, "the file first"); kept.push(...e); } } });
    assert.equal(sent.at(-1), "INSERT");
    assert.deepEqual([kept.length, kept[0]!.k, kept[0]!.was, kept[0]!.now[5]], [1, "CONT_AWD_X", undefined, "100"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("files of two databases or two categories are not taken back together", async () => {
  const { openAll } = await lib();
  const dir = tmp();
  try {
    const make = (over: Partial<UndoHead>) => { const u = new UndoFile(dir, { ...HEAD, ...over }); u.close(); return u.path; };
    const a = make({}), later = make({ run: "2026-12-30T00:00:00.000Z" });
    const opened = openAll([a, later]);
    assert.deepEqual(opened.map((o: { file: string }) => o.file), [later, a], "the newest run first");
    for (const o of opened) o.close();
    assert.throws(() => openAll([a, make({ host: "xsazcoxinpgttgquwvuf.supabase.co" })]), /more than one host/);
    assert.throws(() => openAll([a, make({ category: "assistance" })]), /more than one category/);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
});
