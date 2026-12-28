/**
 * FIX-1533 (cc-488 Item 1) — what a landing says it did: the sums the run state
 * carries over its nights, and `landed.json`.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/landing-record.test.ts
 *
 * The stage, the writers, the checkpoints and the record are the real ones;
 * Postgres is fake-pg.ts and R2 a directory.
 */

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";

import { installFakePg, type FakePg } from "../../__tests__/lib/fake-pg";
import type { FixtureRow } from "../../__tests__/lib/indiv-fixture";
import { BASE_DROP, DROP_1, PROD_LIKE, bucketIn, landDrop, type LandingMaps, type LandingOptions } from "../../__tests__/lib/landing-fixture";
import { keepLanded, landedRecord } from "./landing-record";
import {
  FEC_CYCLE_WATERMARK_KEY, FEC_RUN_STATE_KEY, TRACKED_STAGES, countNight, createRunState, landingModeOf, markStageComplete, parseRunState,
  type FecBulkRunState,
} from "./run-state";

const OFFICIAL = "00000000-0000-4000-8000-000000000001", ENTITY = "00000000-0000-4000-8000-000000000002";
const MAPS: LandingMaps = {
  candidates: new Map([["H6OH00001", OFFICIAL], ["S6OH00003", OFFICIAL]]),
  committees: new Map([["C00000002", ENTITY]]),
};
/** 5,000 donors, one candidate record each: a whole batch of the writers' 4,000 and part of another. */
const MANY: FixtureRow[] = Array.from({ length: 5_000 }, (_, i) => ({
  cmte: "C00000001", name: `DONOR${String(i).padStart(5, "0")}, DEE`, amt: 250, dt: "01052026",
}));
const KEY = "fec/2026/aggregate/20261213T185443Z/landed.json";

let pg: FakePg;
let dir: string;
let bucket: ReturnType<typeof bucketIn>;
let warnings: string[], infos: string[];
const real = { info: console.info, warn: console.warn, error: console.error, url: process.env["SUPABASE_DB_URL"] };

before(() => {
  process.env["SUPABASE_DB_URL"] = "postgresql://nobody@127.0.0.1:1/none";
  console.info = (...a: unknown[]) => { infos.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(" ")); };
  console.error = () => undefined; // the writer's own line for a refused batch
});
beforeEach(() => {
  pg?.restore();
  pg = installFakePg();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-landed-"));
  bucket = bucketIn(path.join(dir, "bucket"));
  warnings = []; infos = [];
});
after(() => {
  pg.restore();
  Object.assign(console, { info: real.info, warn: real.warn, error: real.error });
  if (real.url === undefined) delete process.env["SUPABASE_DB_URL"]; else process.env["SUPABASE_DB_URL"] = real.url;
  fs.rmSync(dir, { recursive: true, force: true });
});

let nights = 0;
const night = (rows: FixtureRow[], o: Partial<LandingOptions> = {}) =>
  landDrop(path.join(dir, `n${++nights}`), rows, bucket, { lastModified: DROP_1, landed: null, maps: MAPS, db: pg.db, everyCheckpoint: true, ...o });
const keep = (state: FecBulkRunState, deps: Parameters<typeof keepLanded>[2] = {}) => keepLanded(state, dir, { upload: bucket.upload, env: PROD_LIKE, ...deps });
const saved = () => parseRunState(pg.state.get(FEC_RUN_STATE_KEY))!;
const refuseDonationBatch = (nth: number) => {
  let n = 0;
  pg.refuse = (sql) => sql.startsWith('INSERT INTO public."financial_relationships"') && ++n === nth;
};

test("one night: every row counted, every stage finished, and the record lies beside the aggregate", async () => {
  const { state, results } = await night(BASE_DROP);
  markStageComplete(state!, "independent-expenditures");
  const record = await keep(state!);
  assert.deepEqual(JSON.parse(fs.readFileSync(bucket.file(KEY), "utf8")), JSON.parse(JSON.stringify(record)));
  assert.deepEqual([record!.drop, record!.mode, record!.base, record!.nights, record!.counted_from_start], ["20261213T185443Z", "whole", null, 1, true]);
  for (const [stage, r] of Object.entries(results)) {
    assert.deepEqual(record!.rows[stage as keyof typeof results], { sent: r.upserted, refused: 0 }, stage);
  }
  assert.ok(Object.values(record!.finished).every(Boolean));
  assert.deepEqual([record!.stage_errors, record!.inputs_moved], [[], false]);
  assert.deepEqual(warnings, []);
  assert.ok(infos.some((l) => /landed\.json kept — whole, 1 night\(s\), 0 row\(s\) refused, 0 stage error\(s\), every stage finished/.test(l)), infos.at(-1));
});

test("a landing killed part way: the second night's record sums both, with the first night's refused batch in it", async () => {
  refuseDonationBatch(1);
  const first = await night(MANY, { kill: { stage: "indiv-to-candidate", item: 4_500 } });
  assert.equal(first.killed, true);
  // What the dead process left: one batch past, and it was refused.
  assert.deepEqual(saved().stages["indiv-to-candidate"], { status: "in-progress", cursor: 4_000, total_rows: 5_000 });
  assert.deepEqual(saved().landing_tally!.rows, { "donor-entities": { sent: 5_000, refused: 0 }, "indiv-to-candidate": { sent: 4_000, refused: 4_000 } });

  pg.refuse = null;
  const second = await night(MANY);
  assert.equal(second.results["indiv-to-candidate"].upserted, 1_000, "the second night starts at the cursor");
  assert.equal(second.results["donor-entities"], undefined, "and does not send the donors again");
  const record = landedRecord(second.state!, {} as NodeJS.ProcessEnv, "2026-12-14T00:00:00.000Z");
  assert.equal(record.nights, 2);
  assert.deepEqual(record.rows, {
    "donor-entities": { sent: 5_000, refused: 0 },
    "indiv-to-candidate": { sent: 5_000, refused: 4_000 },
    "indiv-to-committee": { sent: 0, refused: 0 },
  });
  assert.deepEqual([record.counted_from_start, record.inputs_moved, record.stage_errors], [true, false, []]);
  assert.equal(record.finished["independent-expenditures"], false, "a stage that did not run is not finished");
});

test("a stage that throws is in the state the next night resumes, and in the record", async () => {
  pg.refuse = (sql) => sql.startsWith("SELECT id, donor_fingerprint");
  const first = await night(BASE_DROP, { mayFail: true });
  assert.equal(first.killed, false);
  assert.deepEqual(saved().landing_tally!.stage_errors.map((e) => [e.stage, e.error]), [["indiv-to-candidate", "fake-pg: refused"]]);
  pg.refuse = null;
  const record = landedRecord((await night(BASE_DROP)).state!, {} as NodeJS.ProcessEnv, "2026-12-14T00:00:00.000Z");
  assert.deepEqual([record.nights, record.stage_errors.length, record.finished["indiv-to-committee"]], [2, 1, true]);
});

test("a state from before cc-488 reads whole, and its record says the first night was not counted", async () => {
  const old = parseRunState(JSON.parse(JSON.stringify(createRunState("2026", DROP_1, null, "text", "2026-12-13T21:00:00.000Z"))))!;
  assert.deepEqual(["landing_mode" in old, "landing_base" in old, "landing_tally" in old], [false, false, false]);
  assert.equal(landingModeOf(old), "whole");
  markStageComplete(old, "donor-entities");
  pg.state.set(FEC_RUN_STATE_KEY, old);
  const { state, results } = await night(BASE_DROP);
  assert.equal(results["donor-entities"], undefined);
  const record = landedRecord(state!, {} as NodeJS.ProcessEnv, "2026-12-14T00:00:00.000Z");
  assert.deepEqual([record.mode, record.nights, record.counted_from_start, record.rows["donor-entities"]], ["whole", 2, false, null]);

  // One that names a mode and no base is whole too; the skip-indiv night counts itself.
  assert.equal(landingModeOf({ ...old, landing_mode: "changed-only" }), "whole");
  assert.equal(landingModeOf({ ...old, landing_mode: "changed-only", landing_base: "20261213T185443Z" }), "changed-only");
  const tally = countNight({ ...old, landing_tally: undefined });
  assert.deepEqual([tally.nights, tally.counted_from_start], [2, false]);
});

test("a second night whose ids or records moved says so; one whose did not does not", async () => {
  const twoNights = async (change: Partial<LandingOptions>, rows = MANY) => {
    pg.state.clear();
    await night(MANY, { kill: { stage: "indiv-to-candidate", item: 4_500 } });
    return (await night(rows, change)).state!.landing_tally!.inputs_moved;
  };
  assert.equal(await twoNights({}), false);
  assert.equal(await twoNights({ maps: { ...MAPS, candidates: new Map([["H6OH00001", ENTITY], ["S6OH00003", OFFICIAL]]) } }), true);
  assert.equal(await twoNights({}, [...MANY.slice(1), { ...MANY[0]!, amt: 251 }]), true);
  // A committee this drop does not name is no matter; the pac arm's own come and go with FEC_CYCLES.
  assert.equal(await twoNights({ maps: { ...MAPS, committees: new Map([...MAPS.committees, ["C99999999", OFFICIAL]]) } }), false);
});

test("a landing beside another's pending state saves nothing, and its record is whole all the same", async () => {
  const { state } = await night(BASE_DROP, { db: undefined });
  assert.equal(pg.state.size, 0);
  const record = landedRecord(state!, {} as NodeJS.ProcessEnv, "2026-12-14T00:00:00.000Z");
  assert.deepEqual([record.nights, record.rows["indiv-to-candidate"]!.refused, record.finished["indiv-to-committee"]], [1, 0, true]);
});

test("a record that is not kept is one warning, and never an error", async () => {
  const { state } = await night(BASE_DROP);
  for (const [deps, why] of [
    [{ upload: async () => false }, /landed\.json was not uploaded: no R2 credentials, or R2 refused it/],
    [{ upload: async () => { throw new Error("socket hang up"); } }, /landed\.json was not uploaded: socket hang up/],
    [{ upload: () => new Promise<boolean>(() => undefined), timeoutMs: 50 }, /no answer from R2 in 0\.05 s/],
  ] as const) {
    warnings = [];
    assert.equal(await keep(state!, deps), null);
    assert.equal(warnings.length, 1, warnings.join("\n"));
    assert.match(warnings[0]!, why);
  }
  warnings = [];
  assert.equal(await keepLanded(state!, path.join(dir, "no such dir"), { upload: bucket.upload, env: PROD_LIKE }), null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /landed\.json was not kept: ENOENT/);
});

test("no record for a local database or a drop with no name, and R2 is not asked", async () => {
  const { state } = await night(BASE_DROP);
  const never = async (): Promise<boolean> => assert.fail("R2 was asked");
  assert.equal(await keep(state!, { upload: never, env: { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" } as unknown as NodeJS.ProcessEnv }), null);
  assert.equal(await keep({ ...state!, fec_last_modified: "" }, { upload: never }), null);
  assert.deepEqual(warnings, []);
});

test("the durable stamps are the landing's, one a stage", async () => {
  await night(BASE_DROP);
  const stamps = pg.state.get(FEC_CYCLE_WATERMARK_KEY) as Record<string, Record<string, { fec_last_modified: string }>>;
  assert.deepEqual(Object.keys(stamps["2026"]!), TRACKED_STAGES.filter((s) => s !== "independent-expenditures"));
  assert.equal(stamps["2026"]!["indiv-to-candidate"]!.fec_last_modified, DROP_1);
});
