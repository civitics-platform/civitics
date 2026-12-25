/**
 * FIX-1533, the landing's shadow (cc-471 Item 3) — the writers' hook on the rows
 * a batch really wrote.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/writer-written.test.ts
 *
 * The three writers run whole over a fake `pg.Client` (fake-pg.ts). What a real
 * Postgres returns under the same statement is landing-shadow-e2e.test.ts's.
 */

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";

import { installFakePg, type FakePg } from "../../__tests__/lib/fake-pg";
import { streamFixture, type FixtureRow } from "../../__tests__/lib/indiv-fixture";
import { landFixture, type LandingMaps } from "../../__tests__/lib/landing-fixture";
import { MAX_MISS_SAMPLES, watchStage } from "./landing-shadow";
import type { CursoredStage } from "./run-state";
import type { WrittenRow } from "./writer";

const HOUSE = "C00000001", CMTE = "C00000002", SENATE = "C00000003";
const OFFICIAL = "00000000-0000-4000-8000-000000000001", ENTITY = "00000000-0000-4000-8000-000000000002";
const MAPS: LandingMaps = {
  candidates: new Map([["H6OH00001", OFFICIAL], ["S6OH00003", OFFICIAL]]), // one official, two FEC ids
  committees: new Map([[CMTE, ENTITY]]),
};
const ROWS: FixtureRow[] = [
  { cmte: HOUSE, name: "ADAMS, ANN", amt: 250,  dt: "01052026" },
  { cmte: CMTE,  name: "ADAMS, ANN", amt: 5000, dt: "03072026" },
  { cmte: CMTE,  name: "CHEN, CY",   amt: 300,  dt: "05092026" },
];
/**
 * The three INSERTs these ROWS sent at cae64f18, before the hook existed. A
 * change to what a writer stores moves it, and moves FEC_WRITER_VERSION with it.
 */
const STATEMENTS_BEFORE = "aa937a883433300629604b9d1ef058d8cf322fb6e2478c3f91d80e0364c151f2";

const STAGES: CursoredStage[] = ["donor-entities", "indiv-to-candidate", "indiv-to-committee"];
let pg: FakePg;
let dir: string;
let warnings: string[];
const real = { info: console.info, warn: console.warn, url: process.env["SUPABASE_DB_URL"] };

before(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-written-"));
  process.env["SUPABASE_DB_URL"] = "postgresql://nobody@127.0.0.1:1/none";
  console.info = () => undefined;
  console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(" ")); };
});
beforeEach(() => { pg?.restore(); pg = installFakePg(); warnings = []; });
after(() => {
  pg.restore();
  Object.assign(console, { info: real.info, warn: real.warn });
  if (real.url === undefined) delete process.env["SUPABASE_DB_URL"]; else process.env["SUPABASE_DB_URL"] = real.url;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Land `rows` with each stage's written rows collected, or thrown at. */
async function land(rows: FixtureRow[], onRows?: (stage: CursoredStage, rows: WrittenRow[]) => void) {
  const result = await streamFixture(dir, rows);
  const out = await landFixture(result, MAPS, (stage) => onRows && ((r) => onRows(stage, r)));
  await result.dispose();
  return out;
}

test("with no hook the statements are byte for byte what they were before it existed", async () => {
  await land(ROWS);
  assert.equal(pg.inserts.length, 3);
  assert.equal(pg.insertsDigest(), STATEMENTS_BEFORE);
});

test("with the hook each statement gains its arbiter columns at the tail and nothing else", async () => {
  await land(ROWS);
  const plain = [...pg.inserts];
  pg.restore();
  pg = installFakePg();
  await land(ROWS, () => undefined);
  assert.deepEqual(pg.inserts, [
    `${plain[0]} RETURNING "donor_fingerprint"`,
    `${plain[1]} RETURNING "from_id", "to_id"`,
    `${plain[2]} RETURNING "from_id", "to_id"`,
  ]);
});

test("a batch of changed and unchanged rows hands over only the written ones, named by donor", async () => {
  await land(ROWS);
  const seen: Array<[CursoredStage, WrittenRow[]]> = [];
  const again = await land([
    { ...ROWS[0]! },
    { ...ROWS[1]!, amt: 6000 },                                        // ADAMS → committee moved
    { ...ROWS[2]!, employer: "NEWCO" },                                // CHEN's own row moved
    { cmte: SENATE, name: "DIAZ, DEE", amt: 400, dt: "06012026" },     // a donor nobody had
  ], (stage, rows) => { if (rows.length > 0) seen.push([stage, rows]); });
  assert.deepEqual(seen, [
    ["donor-entities",     [{ donorFingerprint: "CHEN CY|45402", toId: null }, { donorFingerprint: "DIAZ DEE|45402", toId: null }]],
    ["indiv-to-candidate", [{ donorFingerprint: "DIAZ DEE|45402", toId: OFFICIAL }]],
    ["indiv-to-committee", [{ donorFingerprint: "ADAMS ANN|45402", toId: ENTITY }]],
  ]);
  for (const [stage, rows] of seen) assert.equal(rows.length, again[stage].changed, stage);
});

test("a hook that throws leaves the writer's result and rows as they were, with one warning a stage", async () => {
  const quiet = await land(ROWS);
  const rows = (table: string) => pg.rows(table).map((r) => ({ ...r, id: null, from_id: null }));
  const stored = [rows("financial_entities"), rows("financial_relationships")];
  pg.restore();
  pg = installFakePg();
  const loud = await land(ROWS, () => { throw new Error("a bug in the count"); });
  for (const stage of STAGES) assert.deepEqual(loud[stage], { ...quiet[stage], hookFailed: true }, stage);
  assert.deepEqual([rows("financial_entities"), rows("financial_relationships")], stored);
  assert.equal(warnings.length, 3);
  for (const w of warnings) assert.match(w, /counting the written rows failed: a bug in the count/);
});

test("a miss is a written row whose donor is not in the changed set, classed by its recipient", async () => {
  const watch = watchStage(new Set(["ADAMS ANN|45402"]), new Set([OFFICIAL]));
  watch.onWritten([
    { donorFingerprint: "ADAMS ANN|45402", toId: OFFICIAL },
    { donorFingerprint: "CHEN CY|45402",   toId: OFFICIAL },
    { donorFingerprint: "CHEN CY|45402",   toId: ENTITY },
    { donorFingerprint: "DIAZ DEE|45402",  toId: null },
  ]);
  const result = { upserted: 9, failed: 1, changed: 4, skipped: 0, hookFailed: false };
  assert.deepEqual(watch.counts(result, 1), {
    sent: 10, would_send: 1, written: 4, changed: 4, missed: { recipient_moved: 1, unexplained: 2 }, partial: false, failed: 1,
  });
  assert.deepEqual(watch.samples, [
    { donor: "CHEN CY|45402",  to_id: OFFICIAL, class: "recipient moved" },
    { donor: "CHEN CY|45402",  to_id: ENTITY,   class: "unexplained" },
    { donor: "DIAZ DEE|45402", to_id: null,     class: "unexplained" },
  ]);

  const many = watchStage(new Set(), new Set());
  many.onWritten(Array.from({ length: 300 }, (_, i) => ({ donorFingerprint: `D${i}`, toId: null })));
  assert.equal(many.samples.length, MAX_MISS_SAMPLES);
  assert.equal(many.counts({ ...result, hookFailed: true }, 0).missed.unexplained, 300);
  assert.equal(many.counts({ ...result, hookFailed: true }, 0).partial, true);
});
