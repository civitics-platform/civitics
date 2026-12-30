/**
 * FIX-1542 (cc-485) — a landing leaves one run a slice: the prune of
 * fec_emit_keys that follows it.
 *
 * Unit cases run on a fake client. The clone case (CIVITICS_CLONE_TESTS=1) runs
 * the real statements inside BEGIN … ROLLBACK, on slices of a year no landing
 * has, so what it reads is what it wrote.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { Client } from "pg";

import {
  createEmitSink,
  pruneAfterLanding,
  pruneOlderEmitRuns,
  stampEmitRunsComplete,
  PRUNE_MAX_OLDER_KEYS,
  type EmitSource,
} from "./emit-set";
import { cloneDsn } from "../../__tests__/lib/clone-db";

const LOCAL_DSN = cloneDsn();
const id = (n: number) => `00000000-0000-5000-8000-${String(n).padStart(12, "0")}`;
const slice = (runId: string, source: EmitSource = "fec_bulk_pac", cycleYear = 1902) => ({ runId, cycleYear, source });

/** Runs `fn` and returns what it logged, by level. */
async function logged(fn: () => Promise<void>): Promise<{ info: string[]; warn: string[] }> {
  const { info, warn } = console;
  const out = { info: [] as string[], warn: [] as string[] };
  console.info = (m: string) => void out.info.push(m);
  console.warn = (m: string) => void out.warn.push(m);
  try { await fn(); } finally { Object.assign(console, { info, warn }); }
  return out;
}

/** `n` older runs of `keys` keys each, as the ledger read answers them: pg gives a bigint as text. */
const runs = (n: number, keys: number) => Array.from({ length: n }, (_, i) => ({ run_id: id(i + 1), keys: String(keys) }));
const PAC = 130_000, INDIV = 1_400_000;

/** A client whose ledger read answers `older`; `failOn` makes a statement throw. */
function fake(older: Array<{ run_id: string; keys: string }>, failOn?: RegExp) {
  const sql: string[] = [], deleted: unknown[] = [];
  const client = {
    query: async (text: string, params: unknown[] = []) => {
      sql.push(text);
      if (failOn?.test(text)) throw new Error("canceling statement due to statement timeout");
      if (/^\s*DELETE/.test(text)) { deleted.push(params[0]); return { rows: [], rowCount: 7 }; }
      return { rows: /fec_emit_runs s/.test(text) ? older : [] };
    },
  };
  return { client: client as unknown as Client, sql, deleted };
}

// ── how many ─────────────────────────────────────────────────────────────────

test("no older run with keys: nothing deleted, nothing said", async () => {
  const f = fake([]);
  assert.deepEqual(await logged(() => pruneOlderEmitRuns(f.client, [slice(id(9))])), { info: [], warn: [] });
  assert.deepEqual(f.deleted, []);
});

test("under the limit they go, oldest first, one line each: three PAC runs, twenty of them, two individual runs", async () => {
  for (const older of [runs(1, PAC), runs(3, PAC), runs(20, PAC), runs(2, INDIV)]) {
    const f = fake(older);
    const out = await logged(() => pruneOlderEmitRuns(f.client, [slice(id(99))]));
    assert.deepEqual(f.deleted, older.map((r) => r.run_id));
    assert.equal(out.info.length, older.length);
    assert.match(out.info[0]!, /emit keys pruned — cycle 1902 fec_bulk_pac: 7 keys of run 0{8}-/);
    assert.deepEqual(out.warn, []);
  }
});

test("over it is a backlog, so nothing is deleted and one line has both counts; the next slice still gets its turn", async () => {
  // Three individual runs, and prod's own nine of 2026-12-27.
  for (const [older, says] of [
    [runs(3, INDIV), /cycle 1902 fec_bulk_indiv: 3 older runs still hold 4,200,000 keys, over 3,000,000; nothing deleted/],
    [runs(9, INDIV), /cycle 1902 fec_bulk_indiv: 9 older runs still hold 12,600,000 keys, over 3,000,000; nothing deleted/],
  ] as const) {
    const f = fake(older);
    const out = await logged(() => pruneOlderEmitRuns(f.client, [slice(id(99), "fec_bulk_indiv"), slice(id(99))]));
    assert.deepEqual(f.deleted, []);
    assert.deepEqual(out.info, []);
    assert.equal(out.warn.length, 2);
    assert.match(out.warn[0]!, says);
    assert.match(out.warn[1]!, /cycle 1902 fec_bulk_pac: /);
  }
});

test("the limit itself is allowed, one key more is not", async () => {
  assert.equal(PRUNE_MAX_OLDER_KEYS, 3_000_000);
  for (const [keys, gone] of [[1_500_000, 2], [1_500_001, 0]] as const) {
    const f = fake(runs(2, keys));
    await logged(() => pruneOlderEmitRuns(f.client, [slice(id(99))]));
    assert.equal(f.deleted.length, gone);
  }
});

test("its own statement timeout comes first, and the probe cannot become a scan or a join of the whole table", async () => {
  const f = fake(runs(1, PAC));
  await logged(() => pruneOlderEmitRuns(f.client, [slice(id(9))]));
  assert.equal(f.sql[0], "SET statement_timeout = '5min'");
  assert.deepEqual(f.sql.slice(1).map((s) => s.trim().split(/\s+/).slice(0, 2).join(" ")), ["SET enable_seqscan", "SELECT r.run_id::text", "RESET enable_seqscan", "DELETE FROM"]);
  assert.match(f.sql[2]!, /CROSS JOIN LATERAL \([\s\S]*LIMIT 1\)/);
});

// ── it cannot touch the landing ──────────────────────────────────────────────

test("a throw inside it, or a connection that never opens, is one warning and no rejection", async () => {
  const f = fake(runs(2, PAC), /^\s*DELETE/);
  for (const withClient of [
    (fn: (c: Client) => Promise<void>) => fn(f.client),
    async () => { throw new Error("connect ECONNREFUSED"); },
  ]) {
    const out = await logged(() => pruneAfterLanding([slice(id(9))], withClient));
    assert.equal(out.warn.length, 1);
    assert.match(out.warn[0]!, /emit keys not pruned: (canceling statement|connect ECONNREFUSED).*the landing is complete/);
  }
  assert.equal(f.sql.filter((s) => /^\s*DELETE/.test(s)).length, 1, "the first error ends it");
});

test("nothing stamped: no connection is opened", async () => {
  await pruneAfterLanding([], async () => assert.fail("opened"));
});

test("the loader calls it once, after the sync row, and only when the run state was cleared", () => {
  const idx = fs.readFileSync(path.join(__dirname, "index.ts"), "utf8").replace(/\r\n/g, "\n");
  assert.equal([...idx.matchAll(/pruneAfterLanding\(/g)].length, 1);
  assert.equal([...idx.matchAll(/pruneOlderEmitRuns/g)].length, 0, "only the call that cannot reject");
  assert.match(idx, /await completeSync\(logId, result\);\n(?:\s*\/\/[^\n]*\n|\n)*\s*if \(runStateCleared\) await pruneAfterLanding\(stampedSinks, withDirectClient\);\n\s*return result;/);
  assert.match(idx, /await clearRunState\(db\);\n\s*runStateCleared = true;/);
  assert.equal([...idx.matchAll(/runStateCleared = true/g)].length, 1, "a discarded state is not a landing");
  // A slice is pruned only when its own stamp wrote a row.
  assert.match(idx, /if \(pacStamped\.length > 0\) stampedSinks\.push\(pacSink\);/);
  assert.match(idx, /stampedSinks\.push\(\.\.\.cycleSinks\.filter\(\(sk\) => stamped\.some\(\(st\) => st\.source === sk\.source\)\)\);/);
});

// ── the real statements ──────────────────────────────────────────────────────

test("clone: older runs go; an unfinished one, a newer one, the stamped one and every ledger row stay; over the limit all are left alone, and a pruned run's count is not counted", { skip: process.env["CIVITICS_CLONE_TESTS"] !== "1" }, async () => {
  const db = new Client({ connectionString: LOCAL_DSN });
  await db.connect();
  const held = async (year: number) =>
    (await db.query("SELECT run_id::text AS r, count(*)::int AS n FROM public.fec_emit_keys WHERE cycle_year = $1 GROUP BY 1 ORDER BY 1", [year]))
      .rows.map((x) => [Number(String(x.r).slice(-12)), x.n]);
  /** Opens, fills and stamps a run through the loader's own functions; `day` is its started_at. */
  const run = async (n: number, year: number, day: number, stamp = true) => {
    const sink = createEmitSink(slice(id(n), "fec_bulk_pac", year));
    await db.query("UPDATE public.fec_emit_runs SET superseded_at = now() WHERE cycle_year = $1 AND complete_at IS NULL", [year]);
    await sink.begin(db);
    await sink.record(db, Array.from({ length: 10 + n }, (_, i) => ({ relationshipType: "donation", toType: "official", toId: id(i), fromId: id(1000 + i) })));
    if (stamp) assert.deepEqual(await stampEmitRunsComplete(db, [sink]), [{ source: "fec_bulk_pac", keys: 10 + n }]);
    await db.query("UPDATE public.fec_emit_runs SET started_at = '1902-01-01'::timestamptz + make_interval(days => $3) WHERE run_id = $1 AND cycle_year = $2", [id(n), year, day]);
  };
  try {
    await db.query("BEGIN");
    await run(1, 1902, 1);
    await run(2, 1902, 2);
    await run(3, 1902, 3, false);
    await run(4, 1902, 4);
    await run(5, 1902, 5);
    for (const n of [1, 2, 3, 4]) await run(n, 1904, n);
    const ledger = async () => (await db.query("SELECT count(*)::int AS n FROM public.fec_emit_runs WHERE cycle_year IN (1902, 1904)")).rows[0].n;
    assert.equal(await ledger(), 9);
    // 1904: the ledger says 1.4 million a run, so its three older runs are over.
    const says = (n: number, keys: number) => db.query("UPDATE public.fec_emit_runs SET keys = $2 WHERE run_id = $1 AND cycle_year = 1904", [id(n), keys]);
    for (const n of [1, 2, 3]) await says(n, INDIV);

    const out = await logged(() => pruneAfterLanding([slice(id(4)), slice(id(4), "fec_bulk_pac", 1904)], (fn) => fn(db)));
    assert.deepEqual(await held(1902), [[3, 13], [4, 14], [5, 15]]);
    assert.deepEqual(await held(1904), [[1, 11], [2, 12], [3, 13], [4, 14]]);
    assert.equal(await ledger(), 9);
    assert.deepEqual([out.info.length, out.warn.length], [2, 1]);
    assert.match(out.warn[0]!, /cycle 1904 fec_bulk_pac: 3 older runs still hold 4,200,000 keys, over 3,000,000/);

    // Again: nothing older holds a key, so nothing is said.
    assert.deepEqual(await logged(() => pruneAfterLanding([slice(id(4))], (fn) => fn(db))), { info: [], warn: [] });
    // Run 1's keys gone, its count still in the ledger: the other two are 2.8 million, and go.
    await db.query("DELETE FROM public.fec_emit_keys WHERE run_id = $1 AND cycle_year = 1904", [id(1)]);
    const next = await logged(() => pruneAfterLanding([slice(id(4), "fec_bulk_pac", 1904)], (fn) => fn(db)));
    assert.deepEqual([next.info.length, next.warn], [2, []]);
    assert.deepEqual(await held(1904), [[4, 14]]);
    assert.equal(await ledger(), 9);

    // A run whose own row is not complete prunes nothing.
    await run(6, 1904, 6, false);
    assert.deepEqual(await logged(() => pruneAfterLanding([slice(id(6), "fec_bulk_pac", 1904)], (fn) => fn(db))), { info: [], warn: [] });
    assert.deepEqual(await held(1904), [[4, 14], [6, 16]]);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
