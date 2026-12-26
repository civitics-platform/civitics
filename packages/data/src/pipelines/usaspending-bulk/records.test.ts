/**
 * cc-499 — before the first load of award totals on prod: a one-payment award
 * that is right already is left alone, and the largest contracts no file can
 * check take USASpending's own total.
 *
 * Pure cases, no database and no network. What applyAwards does with a stored
 * row is in award-total.clone.test.ts.
 *
 * Runs via:  tsx --test src/pipelines/usaspending-bulk/records.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import { awardTotal, onlyBase } from "./amount";
import { classifyAssistanceCode } from "./codes";
import { closingPass } from "./index";
import { loadPart, type LoadDeps } from "./load";
import {
  askRecords, chooseRecords, describeRecords, figuresOf, readRecordFile, readUnchecked, recordsPath,
  REFUSALS_IN_A_ROW, writeRecordFile, type RecordFile, type StoredBasis,
} from "./records";
import { encodeAward, type AwardSum, type ReducedRow, type Reduction } from "./reduce";
import { decideAward, type AwardInput } from "./writer";
import * as zlib from "node:zlib";

const award = (over: Partial<AwardSum> = {}): AwardSum => ({
  transactions: 1, sumCents: 10_000, actionDate: "2026-03-01", modification: "0", transaction: "t", runningCents: 10_000,
  series: new Map([["0", true]]), agency: "Department of Defense", subAgency: "", recipient: "Acme Inc", code: "336411", ...over,
});
/** A late modification alone: nothing in the file says what came before. */
const late = (dollars: number, over: Partial<AwardSum> = {}): AwardSum =>
  award({ sumCents: 100, runningCents: dollars * 100, modification: "P00009", series: new Map([["0", false]]), ...over });
const file = (rows: Record<string, AwardSum>) => async function* (): AsyncGenerator<ReducedRow> {
  let row = 0;
  for (const [key, a] of Object.entries(rows)) yield { row: ++row, key, award: a };
};
const all = { known: new Set<string>(), agencyOf: () => "agency" };
const tmp = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "usasp-records-"));

// ── A: one payment ──────────────────────────────────────────────────────────

test("A1: only a lone base transaction that prints its own amount as the total is one payment", () => {
  assert.equal(onlyBase(award()), true);
  assert.equal(onlyBase(award({ transactions: 2 })), false, "two payments are labelled, right or not");
  assert.equal(onlyBase(award({ series: new Map([["0", false]]) })), false, "a modification alone");
  assert.equal(onlyBase(award({ runningCents: 90_000 })), false, "the office says there is more");
  assert.equal(onlyBase(award({ runningCents: null })), false);
  // The rule the amount uses is the same one.
  assert.deepEqual(awardTotal("contracts", award()), { cents: 10_000, basis: "running_total", checked: true });
});

test("B4: F008 and F009 are known, and not grants", () => {
  for (const code of ["F008", "F009"]) assert.equal(classifyAssistanceCode(code), "not a grant");
  assert.equal(classifyAssistanceCode("F011"), "unknown", "the next new code is still named");
});

// ── B1: which awards ────────────────────────────────────────────────────────

test("B1: unchecked is what no line of the newest day checks", async () => {
  const whole = award({ transactions: 3, sumCents: 50_000, runningCents: 50_000 });
  const full = file({ ONLY_FULL: late(900), WHOLE: whole, OLDER: late(700), FIXED: late(800, { actionDate: "2026-02-01" }), ZERO: late(0), NOBODY: late(600, { recipient: "" }) });
  const delta = file({
    WHOLE: late(500),                                       // the Full holds its history, the same day
    OLDER: late(750, { actionDate: "2026-04-01" }),         // a later figure
    FIXED: award({ transactions: 2, actionDate: "2026-04-01" }), // the later file checks it
    ONLY_DELTA: late(300),
  });
  const { unchecked } = await readUnchecked([full, delta], all);
  assert.deepEqual([...unchecked].sort(), [
    ["OLDER", { cents: 75_000, asOf: "2026-04-01" }], ["ONLY_DELTA", { cents: 30_000, asOf: "2026-03-01" }], ["ONLY_FULL", { cents: 90_000, asOf: "2026-03-01" }],
  ]);
  const ours = await readUnchecked([full], { ...all, agencyOf: (a) => (a.runningCents === 90_000 ? undefined : "x"), wanted: (k) => k !== "OLDER" });
  assert.deepEqual([...ours.unchecked.keys()], ["FIXED"], "not an agency of ours, not in the shard");
});

test("B1: the largest first, and no request for an award the run would leave", async () => {
  const found = await readUnchecked([file({ A: late(100), B: late(400), C: late(300), D: late(200), E: late(500) })], all);
  const keys = async (limit: number, stored: StoredBasis, onlyStored = false) =>
    (await chooseRecords(found, { limit, onlyStored, stored: async () => stored })).map((c) => c.key);
  assert.deepEqual(await keys(3, new Map()), ["E", "B", "C"]);
  assert.deepEqual(await keys(3, new Map([["B", { basis: "sum", asOf: "2026-03-01" }], ["E", { basis: "running_total", asOf: "2026-05-01" }]])), ["C", "D", "A"]);
  assert.deepEqual(await keys(3, new Map([["A", { basis: null, asOf: null }]]), true), ["A"], "--only-stored: what we hold");
  assert.deepEqual(await keys(0, new Map()), []);
});

test("B2: a stored record a later file names comes first, beside the number; one an older file names is not asked for", async () => {
  const rows = file({ A: late(100), R1: late(50), R2: award({ transactions: 2 }), R3: late(70, { actionDate: "2025-01-01" }), LOST: late(60) });
  const found = await readUnchecked([rows], { ...all, known: new Set(["R1", "R2", "R3", "GONE"]) });
  assert.deepEqual([...found.named.keys()].sort(), ["R1", "R2", "R3"]);
  const record = { basis: "award_record", asOf: "2026-01-01" };
  const chosen = await chooseRecords(found, {
    limit: 1, onlyStored: false, stored: async () => new Map([["R1", record], ["R2", record], ["R3", record], ["LOST", record]]),
  });
  assert.deepEqual(chosen, [
    { key: "LOST", cents: null }, // not on the kept list, and found all the same
    { key: "R1", cents: null }, { key: "R2", cents: null }, { key: "A", cents: 10_000 },
  ]);
});

// ── B2: what is written over a stored record ────────────────────────────────

test("B2: a file's figure never replaces a stored record; a new reading does, an older file does not", () => {
  const stored = { basis: "award_record", asOf: "2026-03-01" };
  const input = { amountCents: 5, amountBasis: "running_total" as const, checked: true, asOf: "2026-04-01" };
  assert.equal(decideAward(stored, input, false), "left_record", "even a checked one");
  assert.equal(decideAward(stored, { ...input, amountBasis: "sum" }, false), "left_record");
  assert.equal(decideAward(stored, { ...input, amountBasis: "award_record" }, false), "write");
  assert.equal(decideAward(stored, { ...input, asOf: "2025-04-01" }, false), "left_newer");
});

// ── B3: asked once, kept, and refused ───────────────────────────────────────

test("B3: the answers are kept as they come; a resumed run asks for the rest only", async () => {
  const dir = tmp();
  try {
    const chosen = ["A", "B", "C", "D"].map((key, i) => ({ key, cents: (i + 1) * 10_000 }));
    const asked: string[] = [], slept: number[] = [];
    const deps = {
      nowMs: () => 0, sleep: async (ms: number) => { slept.push(ms); }, goOn: async () => true,
      total: async (key: string) => { asked.push(key); return key === "B" ? null : 5_000; },
    };
    const first: RecordFile = { chosen, answers: new Map() };
    writeRecordFile(dir, "stamp", first);
    // Killed at the third request: two answers are on disk, and half a line.
    await assert.rejects(askRecords(dir, first, { ...deps, total: async (k) => { if (k === "C") throw new Error("killed"); return deps.total(k); } }));
    fs.appendFileSync(recordsPath(dir), '["C",12');
    assert.equal(readRecordFile(dir, "another run"), null);
    const again = readRecordFile(dir, "stamp")!;
    assert.deepEqual([...again.answers], [["A", 5_000], ["B", null]]);
    writeRecordFile(dir, "stamp", again);
    assert.deepEqual(await askRecords(dir, again, deps), { stopped: null });
    assert.deepEqual(asked, ["A", "B", "C", "D"], "nobody twice, the one with no answer included");
    assert.deepEqual([...new Set(slept)], [1000], "one request a second");
    assert.deepEqual([...figuresOf(readRecordFile(dir, "stamp")!)], [["A", 5_000], ["C", 5_000], ["D", 5_000]]);
    const r = describeRecords(again);
    assert.deepEqual([r.first_time, r.answered, r.not_answered, r.not_asked, r.file_dollars, r.record_dollars, r.off_5_pct], [4, 3, 1, 0, 800, 150, 3]);
    assert.deepEqual(r.largest_differences[0], { key: "D", file: 400, record: 50 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("B3: twenty refusals in a row and it stops asking; a deadline stops it with what it has", async () => {
  const dir = tmp();
  try {
    const chosen = Array.from({ length: 200 }, (_, i) => ({ key: `K${i}`, cents: 100 }));
    let n = 0;
    const run = async (total: (i: number) => number | null, goOn: () => boolean = () => true) => {
      const f: RecordFile = { chosen, answers: new Map() };
      n = 0;
      const { stopped } = await askRecords(dir, f, { nowMs: () => 0, sleep: async () => undefined, goOn: async () => goOn(), total: async () => total(n++) });
      return [stopped, f.answers.size, describeRecords(f).not_asked];
    };
    assert.deepEqual(await run((i) => (i < 5 ? 1 : null)), ["refused", 5 + REFUSALS_IN_A_ROW, 175]);
    assert.deepEqual(await run((i) => (i % 20 === 19 ? 1 : null)), [null, 200, 0], "nineteen in a row is not a refusal");
    let checks = 0;
    assert.deepEqual(await run(() => 1, () => ++checks < 3), ["deadline", 120, 80]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── The load and the witness ────────────────────────────────────────────────

test("the load takes the figure, on every line of the award; without one the running total stands, unchecked", async () => {
  const seen: AwardInput[] = [];
  const deps: LoadDeps = {
    category: "contracts", agencyOf: () => "agency", gate: async () => null, beat: async () => undefined, saveCursor: async () => undefined, deadlineMs: null,
    records: new Map([["ASKED", 1_800_000]]),
    apply: async (b) => {
      seen.push(...b);
      return { sent: 0, added: 0, changed: 0, unchanged: 0, leftNewer: 0, leftSum: 0, leftRecord: 1, rightUnlabelled: 1, notAdded: 0, notStored: 0, failed: 0 };
    },
  };
  const { counts } = await loadPart(file({ ASKED: late(37_000), SILENT: late(500), BASE: award() })(), 0, deps);
  assert.deepEqual(seen.map((s) => [s.usaspendingAwardId, s.amountCents, s.amountBasis, s.checked, s.onlyBase, s.asOf]), [
    ["ASKED", 1_800_000, "award_record", true, false, "2026-03-01"],
    ["SILENT", 50_000, "running_total", false, false, "2026-03-01"],
    ["BASE", 10_000, "running_total", true, true, "2026-03-01"],
  ]);
  assert.deepEqual([counts.record_taken, counts.unchecked, counts.left_record, counts.right_unlabelled], [1, 1, 1, 1]);
});

test("the witness never draws an award that took its figure from the record", async () => {
  const dir = tmp();
  try {
    const p = path.join(dir, "x.gz");
    fs.writeFileSync(p, zlib.gzipSync(["ASKED", "SILENT"].map((k) => `${k}\t${encodeAward(late(500))}\n`).join("")));
    const r = { path: p, stamp: { deleted: { gone: [] } } } as unknown as Reduction;
    const cfg = { category: "contracts", syncLogName: "usaspending_bulk", relationshipType: "contract" } as const;
    assert.deepEqual((await closingPass(cfg, [r], 10, new Map([["ASKED", 1]]))).candidates, ["SILENT"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
