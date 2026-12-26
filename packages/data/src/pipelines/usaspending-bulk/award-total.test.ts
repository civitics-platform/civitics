/**
 * FIX-1298 — an award's row holds the award's total, not one payment of it.
 *
 * Pure cases, no database: the CSV scanner, the reduction over a real two-part
 * zip, the amount rule, what is written over what, a kill and a resume, and the
 * witness's verdict.
 *
 * The wrong-but-green line (rule 105): before FIX-1298 the loader dropped every
 * zero and negative transaction and kept the last positive one it read. On the
 * first case below that rule stores $30.00; the award's total is $50.00.
 *
 * Runs via:  tsx --test src/pipelines/usaspending-bulk/award-total.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { parse } from "csv-parse/sync";
import { awardTotal } from "./amount";
import { csvBatches, CsvColumnError } from "./csv";
import { loadPart, settledAtZero, type LoadDeps } from "./load";
import {
  awardOfDeleted, decodeAward, encodeAward, findReduction, isLater, mergeAwards, readReduction, reduceArchive,
  type AwardSum, type ReducedRow,
} from "./reduce";
import { chooseWitnesses, hashOf, readWitness, WitnessPicker } from "./witness";
import { decideAward, type ApplyResult, type AwardInput } from "./writer";

// ---------------------------------------------------------------------------
// A zip with stored CSV entries, written by hand
// ---------------------------------------------------------------------------

function zipOf(entries: Record<string, string>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const raw = Buffer.from(text, "utf8");
    const body = zlib.deflateRawSync(raw);
    const crc = zlib.crc32 ? zlib.crc32(raw) : 0;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc, 14); head.writeUInt32LE(body.length, 18); head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6); dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(crc, 16); dir.writeUInt32LE(body.length, 20); dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(name.length, 28); dir.writeUInt32LE(offset, 42);
    local.push(head, Buffer.from(name), body);
    central.push(dir, Buffer.from(name));
    offset += 30 + name.length + body.length;
  }
  const dirs = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8); end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(dirs.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dirs, end]);
}

const C_HEAD = [
  "correction_delete_ind", "contract_transaction_unique_key", "contract_award_unique_key", "award_id_piid",
  "modification_number", "transaction_number", "federal_action_obligation", "total_dollars_obligated", "action_date",
  "awarding_agency_name", "awarding_sub_agency_name", "recipient_name", "naics_code",
];
interface Tx { piid: string; mod: string; ob: string; run?: string; date: string; num?: string; ind?: string; who?: string }
const awardKey = (piid: string): string => `CONT_AWD_${piid}_9700_-NONE-_-NONE-`;
function contractsCsv(rows: Tx[]): string {
  const q = (s: string): string => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [C_HEAD.join(","), ...rows.map((t) => [
    t.ind ?? "", `9700_-NONE-_${t.piid}_${t.mod}_-NONE-_${t.num ?? "0"}`, t.ind === "D" ? "" : awardKey(t.piid), t.piid,
    t.mod, t.num ?? "0", t.ob, t.run ?? "", t.date, "Department of Defense", "", t.who ?? "Acme, \"Prime\" Inc", "336411",
  ].map(q).join(","))].join("\n") + "\n";
}

async function reduced(parts: Tx[][], bufferAwards?: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usasp-total-"));
  const archive = "FY2026_All_Contracts_Full_20261219.zip";
  const zipPath = path.join(dir, archive);
  fs.writeFileSync(zipPath, zipOf(Object.fromEntries(parts.map((p, i) => [`part_${i + 1}.csv`, contractsCsv(p)]))));
  const opts = { category: "contracts" as const, zipPath, archive, dir, bufferAwards };
  const r = await reduceArchive(opts);
  assert.ok(r);
  const rows: ReducedRow[] = [];
  for await (const x of readReduction(r)) rows.push(x);
  return { dir, zipPath, archive, opts, r, rows, of: (piid: string) => rows.find((x) => x.key === awardKey(piid))?.award };
}
const drop = (dir: string): void => fs.rmSync(dir, { recursive: true, force: true });

// ---------------------------------------------------------------------------
// The scanner
// ---------------------------------------------------------------------------

test("the scanner reads what csv-parse reads, wherever the chunks are cut", async () => {
  const text = 'a,b,c,d\n1,"x, y",  z ,"line\none"\n\n2,"say ""hi""",,é\r\n3,plain,"",last';
  const oracle = (parse(text, { columns: true, skip_empty_lines: true, relax_quotes: true, trim: true }) as Array<Record<string, string>>)
    .map((r) => [r["d"], r["b"], r["c"]]);
  assert.equal(oracle.length, 3);
  const bytes = Buffer.from(text, "utf8");
  for (const size of [1, 2, 3, 7, 64, bytes.length]) {
    const chunks: Buffer[] = [];
    for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size));
    const got: string[][] = [];
    for await (const rows of csvBatches((async function* () { yield* chunks; })(), ["d", "b", "c"])) got.push(...rows);
    assert.deepEqual(got, oracle, `chunks of ${size} bytes`);
  }
});

test("a column the header does not have is an error, unless it is optional", async () => {
  const input = () => (async function* () { yield Buffer.from("a,b\n1,2\n"); })();
  await assert.rejects(async () => { for await (const _ of csvBatches(input(), ["a", "zz"])) void _; }, (e: unknown) => e instanceof CsvColumnError && /no column zz/.test(e.message));
  const got: string[][] = [];
  for await (const rows of csvBatches(input(), ["a", "zz"], new Set(["zz"]))) got.push(...rows);
  assert.deepEqual(got, [["1", ""]]);
});

// ---------------------------------------------------------------------------
// The reduction and the amount
// ---------------------------------------------------------------------------

test("an award across two parts, its latest transaction negative: one line, the total to date", async () => {
  const x = await reduced([
    [{ piid: "A1", mod: "0", ob: "60.00", run: "60.00", date: "2025-10-02" }, { piid: "B1", mod: "0", ob: "5.00", run: "5.00", date: "2025-10-02" }],
    [{ piid: "A1", mod: "P00002", ob: "-40.00", run: "50.00", date: "2026-03-01" }, { piid: "A1", mod: "P00001", ob: "30.00", run: "90.00", date: "2026-01-01" }],
  ]);
  try {
    assert.equal(x.r.stamp.awards, 2);
    assert.deepEqual([x.r.stamp.transactions, x.r.stamp.negative], [4, 1]);
    const a = x.of("A1")!;
    assert.deepEqual([a.transactions, a.sumCents, a.actionDate, a.modification], [3, 5000, "2026-03-01", "P00002"]);
    assert.equal(a.recipient, 'Acme, "Prime" Inc');
    assert.deepEqual(awardTotal("contracts", a), { cents: 5000, basis: "running_total", checked: true });
  } finally { drop(x.dir); }
});

test("the same lines however small the buffer: the fold is associative and commutative", async () => {
  const txs: Tx[] = Array.from({ length: 60 }, (_, i) => ({
    piid: `K${i % 7}`, mod: i < 7 ? "0" : `P${String(i).padStart(5, "0")}`, ob: String((i % 5) - 2), run: String(i),
    date: `2026-0${1 + (i % 9)}-15`, num: String(i % 2),
  }));
  const one = await reduced([txs]);
  const many = await reduced([[...txs].reverse().slice(0, 31), [...txs].reverse().slice(31)], 2);
  try {
    assert.ok(many.r.stamp.awards === 7 && one.rows.length === 7);
    assert.deepEqual(many.rows.map((r) => [r.key, encodeAward(r.award)]), one.rows.map((r) => [r.key, encodeAward(r.award)]));
  } finally { drop(one.dir); drop(many.dir); }
});

test("latest is the generator's order: date, then modification, then transaction key", () => {
  const base: AwardSum = {
    transactions: 1, sumCents: 0, actionDate: "2026-01-01", modification: "P00002", transaction: "b", runningCents: 1,
    series: new Map([["0", true]]), agency: "", subAgency: "", recipient: "", code: "",
  };
  assert.ok(isLater({ ...base, actionDate: "2026-01-02", modification: "0" }, base));
  assert.ok(isLater({ ...base, modification: "P00003", transaction: "a" }, base));
  assert.ok(isLater({ ...base, transaction: "c" }, base));
  assert.deepEqual(decodeAward(encodeAward({ ...base, recipient: "a\tb\\", runningCents: null })), { ...base, recipient: "a\tb\\", runningCents: null });
  assert.deepEqual([...mergeAwards(base, { ...base, transaction: "c", series: new Map([["1", false]]) }).series], [["0", true], ["1", false]]);
});

test("a doubled running total: the sum with the whole history, the running total without it", async () => {
  const x = await reduced([[
    // The base is there: the history is whole, and the office reported double.
    { piid: "WHOLE", mod: "0", ob: "100.00", run: "100.00", date: "2025-10-02" },
    { piid: "WHOLE", mod: "P00001", ob: "50.00", run: "300.00", date: "2026-02-02" },
    // No modification 0: this file cannot say what came before.
    { piid: "PART", mod: "P00007", ob: "50.00", run: "300.00", date: "2026-02-02" },
    { piid: "PART", mod: "P00008", ob: "1.00", run: "300.00", date: "2026-02-03" },
    // Two transaction-number series, each with a running total of its own.
    { piid: "TWO", mod: "0", ob: "265.00", run: "265.00", date: "2026-04-09", num: "0" },
    { piid: "TWO", mod: "0", ob: "4496.00", run: "4496.00", date: "2026-04-09", num: "1" },
    { piid: "TWO", mod: "P00001", ob: "0.00", run: "265.00", date: "2026-05-22", num: "0" },
    // The second series began before this file.
    { piid: "HALF", mod: "0", ob: "10.00", run: "10.00", date: "2026-04-09", num: "1" },
    { piid: "HALF", mod: "P00009", ob: "1.00", run: "900.00", date: "2026-05-22", num: "0" },
    // Within 1 %: the running total stands.
    { piid: "NEAR", mod: "0", ob: "100.00", run: "100.00", date: "2025-10-02" },
    { piid: "NEAR", mod: "P00001", ob: "0.50", run: "101.00", date: "2026-02-02" },
    // A lone base whose running total says more: something is missing.
    { piid: "LONE", mod: "0", ob: "10.00", run: "90.00", date: "2026-02-02" },
  ]]);
  try {
    const total = (p: string) => awardTotal("contracts", x.of(p)!);
    assert.deepEqual(total("WHOLE"), { cents: 15000, basis: "sum", checked: true });
    assert.deepEqual(total("PART"), { cents: 30000, basis: "running_total", checked: false });
    assert.deepEqual(total("TWO"), { cents: 476100, basis: "sum", checked: true });
    assert.deepEqual(total("HALF"), { cents: 90000, basis: "running_total", checked: false });
    assert.deepEqual(total("NEAR"), { cents: 10100, basis: "running_total", checked: true });
    assert.deepEqual(total("LONE"), { cents: 9000, basis: "running_total", checked: false });
    // A grant takes the running total whatever its transactions add up to.
    assert.deepEqual(awardTotal("assistance", x.of("WHOLE")!), { cents: 30000, basis: "running_total", checked: true });
  } finally { drop(x.dir); }
});

test("D rows are left out; an award only they name is listed, one with a live row is not", async () => {
  const x = await reduced([[
    { piid: "LIVE", mod: "0", ob: "7.00", run: "7.00", date: "2026-01-01" },
    { piid: "LIVE", mod: "P00001", ob: "", date: "", ind: "D" },
    { piid: "GONE", mod: "0", ob: "", date: "", ind: "D" },
  ]]);
  try {
    assert.deepEqual(x.rows.map((r) => r.key), [awardKey("LIVE")]);
    assert.equal(x.of("LIVE")!.transactions, 1);
    assert.deepEqual(x.r.stamp.deleted, { transactions: 2, unresolved: 0, awards_named: 2, gone: [awardKey("GONE")] });
  } finally { drop(x.dir); }
  const dept = new Map([["7022", "070"]]);
  assert.equal(awardOfDeleted("contracts", "7523_-NONE-_75D30122D12929_P00001_-NONE-_-NONE-", dept), "CONT_IDV_75D30122D12929_7523");
  assert.equal(awardOfDeleted("contracts", "7504_4732_F48_0_D01_0", dept), "CONT_AWD_F48_7504_D01_4732");
  assert.equal(awardOfDeleted("assistance", "7022_4698DRARP00000001_01CPX_97.036_0042", dept), "ASST_NON_4698DRARP00000001_070");
  assert.equal(awardOfDeleted("assistance", "7022_-NONE-_URI9_97.036_0", dept), "ASST_AGG_URI9_070");
  assert.equal(awardOfDeleted("assistance", "9999_F_U_1_0", dept), null, "a sub-agency no live row names");
});

// ---------------------------------------------------------------------------
// What is written over what (B6, B7, B9)
// ---------------------------------------------------------------------------

test("an older file never overwrites a newer answer; a row without amount_basis always is", () => {
  const input = { amountCents: 100, amountBasis: "running_total" as const, checked: false, asOf: "2026-06-01" };
  assert.equal(decideAward({ basis: "running_total", asOf: "2026-07-01" }, input, false), "left_newer");
  assert.equal(decideAward({ basis: "running_total", asOf: "2026-06-01" }, input, false), "write");
  assert.equal(decideAward({ basis: "running_total", asOf: "2026-05-01" }, input, false), "write");
  assert.equal(decideAward({ basis: null, asOf: null }, input, false), "write", "a payment of 2027 is still one payment");
  assert.equal(decideAward({ basis: "sum", asOf: "2026-06-01" }, input, false), "left_sum", "same day, but no whole history");
  assert.equal(decideAward({ basis: "sum", asOf: "2026-06-01" }, { ...input, checked: true }, false), "write");
});

test("a total of zero or less: written over a stored row, never added; --only-stored adds nothing", () => {
  const zero = { amountCents: 0, amountBasis: "running_total" as const, checked: true, asOf: "2026-06-01" };
  assert.equal(decideAward({ basis: null, asOf: null }, zero, false), "write");
  assert.equal(decideAward(undefined, zero, false), "not_added");
  assert.equal(decideAward(undefined, { ...zero, amountCents: -5 }, false), "not_added");
  assert.equal(decideAward(undefined, { ...zero, amountCents: 5 }, false), "write");
  assert.equal(decideAward(undefined, { ...zero, amountCents: 5 }, true), "not_stored");
  assert.equal(decideAward({ basis: null, asOf: null }, zero, true), "write");
});

test("an award the Full put at zero is not added by the older delta read after it", async () => {
  // CONT_AWD_47QSCC26F7CE2 on the clone: $0 on 09-30 in the Full, $764.26 on 09-29 in the delta.
  const full = await reduced([[
    { piid: "ZERO", mod: "0", ob: "764.26", run: "764.26", date: "2026-09-29" },
    { piid: "ZERO", mod: "P00001", ob: "-764.26", run: "0.00", date: "2026-09-30" },
    { piid: "FINE", mod: "0", ob: "5.00", run: "5.00", date: "2026-09-30" },
  ]]);
  const delta = await reduced([[{ piid: "ZERO", mod: "0", ob: "764.26", run: "764.26", date: "2026-09-29" }]]);
  try {
    const zeroOn = await settledAtZero("contracts", [readReduction(full.r)]);
    assert.deepEqual([...zeroOn], [[awardKey("ZERO"), "2026-09-30"]]);
    let seen: AwardInput | undefined;
    const db = fakeDatabase();
    await loadPart(readReduction(delta.r), 0, { ...db.deps, zeroOn, apply: async (b) => { seen = b[0]; return db.deps.apply(b); } });
    assert.ok(seen);
    assert.equal(decideAward(undefined, seen, false), "not_added");
    assert.equal(decideAward(undefined, { ...seen, asOf: "2026-10-01" }, false), "write", "a later action revives it");
    assert.equal(decideAward({ basis: null, asOf: null }, seen, false), "write", "a stored payment is still replaced");
  } finally { drop(full.dir); drop(delta.dir); }
});

// ---------------------------------------------------------------------------
// A kill and a resume
// ---------------------------------------------------------------------------

function fakeDatabase() {
  const written: string[] = [];
  let cursor = 0;
  const deps: LoadDeps = {
    category: "contracts",
    agencyOf: () => "agency",
    apply: async (batch: AwardInput[]): Promise<ApplyResult> => {
      written.push(...batch.map((b) => b.usaspendingAwardId));
      return { sent: batch.length, added: batch.length, changed: batch.length, unchanged: 0, leftNewer: 0, leftSum: 0, leftRecord: 0, rightUnlabelled: 0, notAdded: 0, notStored: 0, failed: 0 };
    },
    gate: async () => null,
    beat: async () => undefined,
    saveCursor: async (row) => { cursor = row; },
    deadlineMs: null,
  };
  return { written, deps, cursor: () => cursor };
}

test("a killed load goes on from its saved line, on the reduction it kept, without the archive", async () => {
  const x = await reduced([Array.from({ length: 25 }, (_, i) => ({ piid: `R${String(i).padStart(2, "0")}`, mod: "0", ob: "1.00", run: "1.00", date: "2026-01-01" }))]);
  try {
    const db = fakeDatabase();
    const first = await loadPart(readReduction(x.r), 0, db.deps, 10);
    assert.deepEqual([first.cursor, first.ended, db.cursor()], [10, false, 10]);
    // The kill: the process is gone and so is the zip. The next one finds the reduction by its stamp.
    const size = fs.statSync(x.zipPath).size;
    fs.unlinkSync(x.zipPath);
    const kept = findReduction(x.dir, x.archive, size);
    assert.ok(kept, "the stamped reduction is reused");
    assert.equal(findReduction(x.dir, x.archive, size + 1), null, "another size is another archive");
    const second = await loadPart(readReduction(kept, db.cursor()), db.cursor(), db.deps);
    assert.deepEqual([second.cursor, second.ended], [25, true]);
    assert.deepEqual(db.written, x.rows.map((r) => r.key), "every award once, in order");
  } finally { drop(x.dir); }
});

test("a stop writes what was read first, so the saved line is exact", async () => {
  const award: AwardSum = {
    transactions: 1, sumCents: 100, actionDate: "2026-01-01", modification: "0", transaction: "t", runningCents: 100,
    series: new Map([["0", true]]), agency: "a", subAgency: "", recipient: "r", code: "",
  };
  async function* rows(): AsyncGenerator<ReducedRow> { for (let row = 1; row <= 100_500; row++) yield { row, key: `K${row}`, award }; }
  const db = fakeDatabase();
  const r = await loadPart(rows(), 0, { ...db.deps, wanted: (k) => Number(k.slice(1)) % 1000 === 7, gate: async () => ({ reason: "gate" }) });
  assert.deepEqual([r.stop?.reason, r.cursor, db.cursor(), db.written.length], ["gate", 100_000, 100_000, 100]);
  const late = fakeDatabase();
  const t = await loadPart(rows(), 0, { ...late.deps, deadlineMs: 5, nowMs: () => 6, wanted: () => false });
  assert.deepEqual([t.stop?.reason, t.cursor], ["max_minutes", 100_000]);
});

test("a stopped reduction leaves nothing behind", async () => {
  const x = await reduced([[{ piid: "A", mod: "0", ob: "1", run: "1", date: "2026-01-01" }], [{ piid: "B", mod: "0", ob: "1", run: "1", date: "2026-01-01" }]]);
  try {
    assert.equal(await reduceArchive({ ...x.opts, bufferAwards: 1, onPart: async (k) => k < 2 }), null);
    assert.equal(findReduction(x.dir, x.archive, fs.statSync(x.zipPath).size), null, "the earlier reduction is gone too: it was being replaced");
    assert.deepEqual(fs.readdirSync(x.dir), [x.archive]);
  } finally { drop(x.dir); }
});

// ---------------------------------------------------------------------------
// The witness
// ---------------------------------------------------------------------------

test("the witness: the largest and a draw, each asked once; over 5 % off fails the run", async () => {
  const picker = new WitnessPicker(4);
  for (let i = 0; i < 500; i++) picker.add(`K${i}`, i * 100);
  const keys = picker.keys();
  assert.ok(keys.includes("K499") && keys.includes("K484") && keys.length <= 32);
  const lowest = Array.from({ length: 500 }, (_, i) => `K${i}`).sort((a, b) => hashOf(a) - hashOf(b))[0]!;
  assert.ok(keys.includes(lowest));
  const chosen = chooseWitnesses(keys.map((key) => ({ key, cents: Number(key.slice(1)) * 100 })), 4);
  assert.deepEqual(chosen.slice(0, 2).map((c) => c.key), ["K499", "K498"]);
  assert.equal(new Set(chosen.map((c) => c.key)).size, 4);

  const slept: number[] = [];
  const stored = Array.from({ length: 20 }, (_, i) => ({ key: `A${i}`, cents: 10_000 }));
  const ask = (off: number, silent = 0) => readWitness(stored, {
    nowMs: () => 0, sleep: async (ms) => { slept.push(ms); },
    total: async (k) => (Number(k.slice(1)) < silent ? null : Number(k.slice(1)) >= 20 - off ? 20_000 : 10_000),
  });
  const fine = await ask(1);
  assert.deepEqual([fine.read, fine.equal, fine.off, fine.failed], [20, 19, 1, false], "1 of 20 is 5 %, not over it");
  assert.deepEqual(slept.slice(0, 2), [1000, 1000], "one request a second");
  const bad = await ask(2);
  assert.deepEqual([bad.off, bad.failed, bad.misses[0]], [2, true, { key: "A18", ours: 100, theirs: 200 }]);
  const quiet = await ask(0, 20);
  assert.deepEqual([quiet.read, quiet.unread, quiet.failed], [0, 20, false], "no answer is unread, not right");
});
