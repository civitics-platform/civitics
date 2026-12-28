/**
 * FIX-1533 (cc-488 Item 2) — a landing that sends only what changed ends in the
 * table a whole one ends in, and any doubt about its base makes it whole.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/landing-mode.test.ts
 *
 * Everything but the ends is real: the stage, the keeper, the merge, the writers,
 * the checkpoints. Postgres is fake-pg.ts and R2 a directory.
 */

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";

import { installFakePg, type FakePg } from "../../__tests__/lib/fake-pg";
import type { FixtureRow } from "../../__tests__/lib/indiv-fixture";
import {
  BASE_DROP, NEXT_DROP, DROP_1, DROP_2, PROD_LIKE, bucketIn, landDrop, type LandingMaps, type LandingOptions,
} from "../../__tests__/lib/landing-fixture";
import { createEmitSink, emitRunId } from "./emit-set";
import { CHANGED_ONLY_SWITCH_KEY, PART_LANDED_KEY, notePartLanded, readLandingWhole, recordsOfDonors, switchRefusal } from "./landing-mode";
import { keepLanded, type LandedRecord } from "./landing-record";
import { FEC_CYCLE_WATERMARK_KEY, FEC_RUN_STATE_KEY, createRunState, markStageComplete, parseRunState } from "./run-state";

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [OFFICIAL, ENTITY, OTHER] = [id(1), id(2), id(3)];
const MAPS: LandingMaps = {
  candidates: new Map([["H6OH00001", OFFICIAL], ["S6OH00003", OFFICIAL]]), // one official, two FEC ids
  committees: new Map([["C00000002", ENTITY]]),
};
const STAGES = ["donor-entities", "indiv-to-candidate", "indiv-to-committee"] as const;
const PREFIX_1 = "fec/2026/aggregate/20261213T185443Z/", PREFIX_2 = "fec/2026/aggregate/20261220T191823Z/";
/** The INSERTs of the two fixture drops, as landDrop sent them at e930535d: with no base, and with one (RETURNING). */
const FIRST_AT_BASE_COMMIT  = "9431c63453247d26a1410b46ac5b9286f9b2b18689e003a90e80112be1cc3884";
const SECOND_AT_BASE_COMMIT = "be2f0883f6b90e5f95c50fe788fa5128c9e194169e14d0f94f4b1f8eb21cb929";

let pg: FakePg;
let dir: string;
let bucket: ReturnType<typeof bucketIn>;
let infos: string[], warnings: string[];
let runs = 0;
const real = { info: console.info, warn: console.warn, error: console.error, url: process.env["SUPABASE_DB_URL"] };

before(() => {
  process.env["SUPABASE_DB_URL"] = "postgresql://nobody@127.0.0.1:1/none";
  console.info = (...a: unknown[]) => { infos.push(a.map(String).join(" ")); };
  console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(" ")); };
  console.error = () => undefined;
});
/** An empty database, an empty bucket. */
function fresh(): void {
  pg?.restore();
  pg = installFakePg();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-mode-"));
  bucket = bucketIn(path.join(dir, "bucket"));
  infos = []; warnings = [];
}
beforeEach(fresh);
after(() => {
  pg.restore();
  Object.assign(console, { info: real.info, warn: real.warn, error: real.error });
  if (real.url === undefined) delete process.env["SUPABASE_DB_URL"]; else process.env["SUPABASE_DB_URL"] = real.url;
  fs.rmSync(dir, { recursive: true, force: true });
});

const on  = () => { pg.state.set(CHANGED_ONLY_SWITCH_KEY, { on: true }); };
const drop = (rows: FixtureRow[], o: Partial<LandingOptions>, r2: Pick<typeof bucket, "upload" | "download"> = bucket) =>
  landDrop(path.join(dir, `w${++runs}`), rows, r2, { lastModified: DROP_2, landed: DROP_1, maps: MAPS, db: pg.db, everyCheckpoint: true, ...o });
/** The base: a clean landing, its record kept and its state cleared, as the end of a run leaves them. */
async function landBase(rows: FixtureRow[] = BASE_DROP, maps = MAPS) {
  const landed = await drop(rows, { lastModified: DROP_1, landed: null, maps });
  markStageComplete(landed.state!, "independent-expenditures");
  assert.ok(await keepLanded(landed.state!, dir, { upload: bucket.upload, env: PROD_LIKE }));
  pg.state.delete(FEC_RUN_STATE_KEY);
  pg.inserts.length = 0; infos = []; warnings = [];
  return landed;
}
/** Every stored row, a donation's donor by fingerprint: our ids are random. */
function stored() {
  const donors = pg.rows("financial_entities");
  const name = new Map(donors.map((r) => [r["id"], r["donor_fingerprint"]]));
  const sorted = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
  return [sorted(donors.map((r) => ({ ...r, id: null }))),
    sorted(pg.rows("financial_relationships").map((r) => ({ ...r, id: null, from_id: name.get(r["from_id"]) })))];
}
const sent = (r: Awaited<ReturnType<typeof drop>>) => STAGES.map((s) => r.results[s]?.upserted);
/** The second drop landed whole over the same base: the table to end in. */
async function wholeTable(base: FixtureRow[], next: FixtureRow[], maps = MAPS, baseMaps = MAPS) {
  fresh();
  await landBase(base, baseMaps);
  const landing = await drop(next, { maps });
  assert.equal(landing.state!.landing_mode, "whole");
  return { table: stored(), sent: sent(landing) };
}

test("off: the statements, the counts and the rows are the base commit's", async () => {
  await drop(BASE_DROP, { lastModified: DROP_1, landed: null });
  assert.equal(pg.insertsDigest(), FIRST_AT_BASE_COMMIT);
  pg.inserts.length = 0; pg.state.clear();
  const { results, report, state } = await drop(NEXT_DROP, {});
  assert.equal(pg.insertsDigest(), SECOND_AT_BASE_COMMIT);
  assert.deepEqual(STAGES.map((s) => [results[s].upserted, results[s].failed, results[s].skipped]), [[9, 0, 0], [5, 0, 0], [5, 0, 0]]);
  assert.deepEqual([state!.landing_mode, state!.landing_mode_reason, state!.landing_base], ["whole", "the switch is off", null]);
  assert.deepEqual([report!.mode, report!.mode_reason, report!.sent], ["whole", "the switch is off", { "donor-entities": 9, "indiv-to-candidate": 5, "indiv-to-committee": 5 }]);
  assert.ok(!("set" in state!.stages["donor-entities"]!), "a whole landing's cursor is what it was");
});

test("on: only the changed donors go, and the table is the whole landing's", async () => {
  const whole = await wholeTable(BASE_DROP, NEXT_DROP);
  fresh();
  await landBase();
  const stamps = structuredClone(pg.state.get(FEC_CYCLE_WATERMARK_KEY));
  on();
  const landing = await drop(NEXT_DROP, {});
  assert.deepEqual(stored(), whole.table);
  // ADAMS did not change: one donor and one candidate record fewer. KING's two candidate records are one row.
  assert.deepEqual([whole.sent, sent(landing)], [[9, 5, 5], [8, 4, 5]]);
  assert.ok(!pg.inserts.some((sql) => sql.includes(" RETURNING ")), "nothing to miss, so nothing is asked back");

  const { report, state } = landing;
  assert.deepEqual([state!.landing_mode, state!.landing_base], ["changed-only", "20261213T185443Z"]);
  assert.deepEqual([report!.mode, report!.mode_reason, report!.version], ["changed-only", "measured from 20261213T185443Z", 3]);
  assert.deepEqual(report!.sent, { "donor-entities": 8, "indiv-to-candidate": 4, "indiv-to-committee": 5 });
  for (const s of STAGES) assert.equal(report!.stages[s]!.missed, "not measured", s);
  assert.deepEqual(report!.gone, { C: { absent: 2, under_floor: 0 }, M: { absent: 0, under_floor: 1 } }, "gone pairs are listed as ever");
  assert.ok(fs.existsSync(bucket.file(`${PREFIX_2}gone.tsv.gz`)));
  assert.ok(infos.some((l) => l.includes("[landing-shadow] indiv-to-candidate: sent 4, would send 5, written 4, missed not measured, failed 0")), infos.join("\n"));
  assert.deepEqual(pg.state.get(FEC_CYCLE_WATERMARK_KEY), stamps, "FIX-957's stamp says every row was written, so it stays");
  assert.deepEqual(warnings, []);

  markStageComplete(state!, "independent-expenditures");
  const record = await keepLanded(state!, dir, { upload: bucket.upload, env: PROD_LIKE });
  assert.deepEqual([record!.mode, record!.base, record!.rows["indiv-to-candidate"]], ["changed-only", "20261213T185443Z", { sent: 4, refused: 0 }]);
});

test("each thing that makes a landing whole: its reason, and every row sent", async () => {
  const { table, sent: all } = await wholeTable(BASE_DROP, NEXT_DROP);
  const json = <T>(file: string, change: (v: T) => void) => () => {
    const at = bucket.file(PREFIX_1 + file);
    const v = JSON.parse(fs.readFileSync(at, "utf8")) as T;
    change(v);
    fs.writeFileSync(at, JSON.stringify(v));
  };
  const recipients = (change: (v: Record<string, unknown>) => void) => () => {
    const at = bucket.file(`${PREFIX_1}recipients.json.gz`);
    const v = JSON.parse(zlib.gunzipSync(fs.readFileSync(at)).toString());
    change(v);
    fs.writeFileSync(at, zlib.gzipSync(JSON.stringify(v)));
  };
  const gone = (file: string) => () => fs.rmSync(bucket.file(PREFIX_1 + file));
  const manifest = (change: (v: Record<string, unknown>) => void) => json("manifest.json", change);
  const landed = (change: (v: LandedRecord) => void) => json("landed.json", change);
  const set = (value: unknown) => () => { pg.state.set(CHANGED_ONLY_SWITCH_KEY, value); };
  const never = (name: string): typeof bucket.download => (key, dest) => (key.endsWith(name) ? new Promise<boolean>(() => undefined) : bucket.download(key, dest));
  const broken = { from: (t: string) => (t === "pipeline_state" ? { ...(pg.db as { from(t: string): object }).from(t), select: () => { throw new Error("timeout"); } } : assert.fail()) };

  const cases: Array<[string, RegExp, () => void, Partial<LandingOptions>?, typeof bucket.download?]> = [
    ["switch absent",        /^the switch is off$/,                                  () => { pg.state.delete(CHANGED_ONLY_SWITCH_KEY); }],
    ["switch false",         /^the switch is off \(fec_landing_changed_only reads \{"on":false\}\)$/, set({ on: false })],
    ["switch malformed",     /^the switch is off \(.* reads "on"\)$/,                set("on")],
    ["switch a word",        /^the switch is off \(.* reads \{"on":"true"\}\)$/,     set({ on: "true" })],
    ["switch unreadable",    /^the switch is off \(.* cannot be read: timeout\)$/,   () => undefined, { db: broken }],
    ["FEC_LANDING_WHOLE",    /^FEC_LANDING_WHOLE is set$/,                           () => undefined, { landing: { forceWhole: true } }],
    ["by hand",              /^the run was started by hand$/,                        () => undefined, { landing: { nightly: false } }],
    ["older one in part",    /^an older drop landed in part before this one replaced it$/, () => undefined, { landing: { replacesPartLanded: true } }],
    ["one in part, noted",   /^an older drop landed in part, and nothing has finished since \(Thu, 17 Dec 2026 10:00:00 GMT\)$/, () => { pg.state.set(PART_LANDED_KEY, { "2026": "Thu, 17 Dec 2026 10:00:00 GMT" }); }],
    ["a note not a date",    /^an older drop landed in part, and nothing has finished since \(x\)$/, () => { pg.state.set(PART_LANDED_KEY, { "2026": "x" }); }],
    ["two cycles listed",    /^the run lists 2 cycles' individual files, and their donors share rows$/, () => undefined, { landing: { cyclesListed: 2 } }],
    ["scoped",               /^a scoped run$/,                                       () => undefined, { landing: { isScoped: true } }],
    ["local",                /^no base to compare with: the database is local/,      () => undefined, { deps: { env: { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" } as unknown as NodeJS.ProcessEnv } }],
    ["shadow off",           /^no base to compare with: FEC_LANDING_SHADOW=off$/,    () => undefined, { input: { enabled: false } }],
    ["shadow given up",      /^no base to compare with: after the merge: a bug$/,    () => undefined, { deps: { enter: (at) => { if (at === "after the merge") throw new Error("a bug"); } } }],
    ["no drop landed",       /^no base to compare with: no drop of cycle 2026 has landed yet$/, () => undefined, { landed: null }],
    ["nothing kept",         /^no base to compare with: no aggregate is kept at /,   gone("manifest.json")],
    ["key layout",           /^no base .*key layout 2; this run's is 1$/,            manifest((m) => { m["key_layout"] = { version: 2 }; })],
    ["record format",        /^no base .*record format 2; this run's is 1$/,         manifest((m) => { m["record_format"] = { version: 2 }; })],
    ["floor",                /^no base .*floor 10000; this run's is 20000$/,         manifest((m) => { m["floor_cents"] = 10_000; })],
    ["hash",                 /^no base .*agg\.sorted\.gz does not match/,            () => fs.appendFileSync(bucket.file(`${PREFIX_1}agg.sorted.gz`), "x")],
    ["merge out of time",    /^no base .*not done in 0\.3 s$/,                       () => undefined, { deps: { timeoutMs: 300 } }, never("agg.sorted.gz")],
    ["writer version",       /^the base's writer version is 2; this run's is 1$/,    manifest((m) => { m["writer_version"] = 2; })],
    ["writer version gone",  /^the base's writer version is not named/,              manifest((m) => { delete m["writer_version"]; })],
    ["no maps",              /^the base's recipient maps are missing/,               gone("recipients.json.gz")],
    ["maps of another kind", /^the base's recipient maps are missing or cannot be read$/, recipients((v) => { v["version"] = 9; })],
    ["no committee map",     /^the base kept no committee map$/,                     recipients((v) => { v["committees"] = null; })],
    ["another month",        /^the first drop of a month is whole \(this one 2027-01, the base 2026-12\)$/, () => undefined, { lastModified: "Sun, 03 Jan 2027 19:18:23 GMT" }],
    ["no landed.json",       /^the base has no landed\.json, or R2 cannot be read$/, gone("landed.json")],
    ["landed.json stalls",   /^no answer from R2 on the base's landed\.json in 0\.3 s$/, () => undefined, { deps: { smallTimeoutMs: 300 } }, never("landed.json")],
    ["landed.json broken",   /^it could not be decided: .*JSON/,                     () => fs.writeFileSync(bucket.file(`${PREFIX_1}landed.json`), "{")],
    ["another version",      /^the base's landed\.json is version 2; this run reads 1$/, landed((r) => { r.record_version = 2; })],
    ["another drop",         /^the base's landed\.json is drop X's$/,                landed((r) => { r.drop = "X"; })],
    ["uncounted night",      /^a night of the base's landing was not counted$/,      landed((r) => { r.counted_from_start = false; })],
    ["unfinished stage",     /^the base's landing did not finish indiv-to-committee$/, landed((r) => { r.finished["indiv-to-committee"] = false; })],
    ["refused batch",        /^the database refused 4000 row\(s\) of the base's indiv-to-candidate$/, landed((r) => { r.rows["indiv-to-candidate"] = { sent: 9_000, refused: 4_000 }; })],
    ["a writer that never ran", /^the database refused an unknown number of row\(s\) of the base's donor-entities$/, landed((r) => { r.rows["donor-entities"] = null; })],
    ["swallowed error",      /^the base's landing went on from an error in independent-expenditures$/, landed((r) => { r.stage_errors = [{ stage: "independent-expenditures", error: "x", at: "y" }]; })],
    ["moved between nights", /^the base's landing took more than one night, and its records or ids changed/, landed((r) => { r.inputs_moved = true; })],
  ];
  fresh();
  await landBase();
  const seed = bucket.file(PREFIX_1), pristine = path.join(dir, "pristine");
  fs.cpSync(seed, pristine, { recursive: true });
  for (const [name, reason, spoil, options = {}, download] of cases) {
    // The base's rows again, then the case.
    pg.restore(); pg = installFakePg();
    fs.rmSync(path.join(dir, "bucket"), { recursive: true });
    await drop(BASE_DROP, { lastModified: DROP_1, landed: null });
    pg.state.clear();
    fs.rmSync(seed, { recursive: true });
    fs.cpSync(pristine, seed, { recursive: true });
    on(); spoil();
    const landing = await drop(NEXT_DROP, options, { ...bucket, ...(download && { download }) });
    assert.equal(landing.state!.landing_mode, "whole", name);
    assert.match(landing.state!.landing_mode_reason!, reason, name);
    assert.deepEqual([sent(landing), stored()], [all, table], name);
  }

  // Another landing's state in the one slot: nothing to keep the mode in.
  pg.restore(); pg = installFakePg();
  on();
  const other = createRunState("2028", DROP_1, null, "text");
  pg.state.set(FEC_RUN_STATE_KEY, other);
  const beside = await drop(NEXT_DROP, { db: { from: (t: string) => {
    const real = (pg.db as { from(t: string): { select(): { eq(c: string, k: string): unknown } } }).from(t);
    return { ...real, select: () => ({ eq: (c: string, k: string) => (k === FEC_RUN_STATE_KEY ? { maybeSingle: async () => ({ data: null, error: null }) } : real.select().eq(c, k)) }) };
  } }, landing: { slotFree: false } });
  assert.match(beside.state!.landing_mode_reason!, /^its run state cannot be saved: another landing's is pending/);
  assert.deepEqual(pg.state.get(FEC_RUN_STATE_KEY), other);
});

test("a recipient whose id moved, is new or left brings its donors, whole, on its own route", async () => {
  // The same file twice: no donor changed. ADA gave to both candidates and the committee, BEA to one candidate, CAT to the committee, DOT to both committees.
  const rows: FixtureRow[] = [
    { cmte: "C00000001", name: "ADA, A", amt: 300, dt: "01052026" }, { cmte: "C00000003", name: "ADA, A", amt: 400, dt: "01062026" },
    { cmte: "C00000002", name: "ADA, A", amt: 500, dt: "01072026" }, { cmte: "C00000001", name: "BEA, B", amt: 600, dt: "01082026" },
    { cmte: "C00000002", name: "CAT, C", amt: 700, dt: "01092026" },
  ];
  const two: LandingMaps = { candidates: new Map([["H6OH00001", OFFICIAL], ["S6OH00003", OTHER]]), committees: new Map([["C00000002", ENTITY]]) };
  const without = (map: Map<string, string>, key: string) => new Map([...map].filter(([k]) => k !== key));
  const cases: Array<[string, LandingMaps, LandingMaps, Array<number | undefined>]> = [
    ["nothing moved",              two, two, [0, 0, 0]],
    ["a candidate moved",          two, { ...two, candidates: new Map([["H6OH00001", OFFICIAL], ["S6OH00003", id(9)]]) }, [0, 2, 0]],
    ["one merged into the other",  two, { ...two, candidates: new Map([["H6OH00001", OTHER], ["S6OH00003", OTHER]]) }, [0, 2, 0]],
    ["a candidate is new",         { ...two, candidates: without(two.candidates, "S6OH00003") }, two, [0, 2, 0]],
    ["a candidate left",           two, { ...two, candidates: without(two.candidates, "S6OH00003") }, [0, 1, 0]],
    ["the committee moved",        two, { ...two, committees: new Map([["C00000002", id(9)]]) }, [0, 0, 2]],
    ["the committee is new",       { ...two, committees: new Map() }, two, [0, 0, 2]],
    ["the committee left",         two, { ...two, committees: new Map() }, [0, 0, 0]],
    ["one nobody gave to moved",   { ...two, committees: new Map([...two.committees, ["C99999999", OTHER]]) }, two, [0, 0, 0]],
  ];
  for (const [name, was, now, expected] of cases) {
    const { table } = await wholeTable(rows, rows, now, was);
    fresh();
    await landBase(rows, was);
    on();
    const landing = await drop(rows, { maps: now });
    assert.equal(landing.state!.landing_mode, "changed-only", `${name}: ${landing.state!.landing_mode_reason}`);
    assert.deepEqual(stored(), table, name);
    // ADA's two candidate records under one official are one row; an id that left takes no row.
    assert.deepEqual(sent(landing), expected, name);
  }
  // A donor goes whole, the file's last one too: the record to the candidate that did not move is with the one that did.
  const records = [["A", "x"], ["A", "y"], ["B", "x"], ["C", "x"], ["C", "y"]].map(([donorFingerprint, to]) => ({ donorFingerprint: donorFingerprint!, to: to! }));
  const go = [];
  for await (const r of recordsOfDonors((async function* () { yield* records; })(), new Set(), (g) => g.to, new Set(["y"]))) go.push(`${r.donorFingerprint}${r.to}`);
  assert.deepEqual(go, ["Ax", "Ay", "Cx", "Cy"]);
});

test("an official with two FEC ids, one record changed: the stored sum has both", async () => {
  await landBase();
  on();
  const landing = await drop(NEXT_DROP, {});
  assert.equal(landing.state!.landing_mode, "changed-only");
  const king = pg.rows("financial_entities").find((r) => r["donor_fingerprint"] === "KING KAY|45402")!["id"];
  const row = pg.rows("financial_relationships").filter((r) => r["from_id"] === king && r["to_type"] === "official");
  assert.deepEqual(row.map((r) => r["amount_cents"]), [43_500], "21,000 unchanged and 22,500 changed");
});

/** 5,500 donors with a gift on each route. In the next drop the first 5,000 gave more: two of the writers' batches a stage. */
const many = (more: number): FixtureRow[] => Array.from({ length: 5_500 }, (_, i) => i).flatMap((i) => {
  const name = `DONOR${String(i).padStart(5, "0")}, DEE`, amt = i < 5_000 ? 250 + more : 250;
  return [{ cmte: "C00000001", name, amt, dt: "01052026" }, { cmte: "C00000002", name, amt, dt: "01052026" }];
});

test("killed in each stage and resumed, a changed-only landing ends in the whole one's table", async () => {
  const { table } = await wholeTable(many(0), many(1));
  for (const stage of STAGES) {
    fresh();
    await landBase(many(0));
    on();
    const first = await drop(many(1), { kill: { stage, item: 4_500 } });
    assert.equal(first.killed, true);
    const left = parseRunState(pg.state.get(FEC_RUN_STATE_KEY))!;
    assert.deepEqual([left.landing_mode, left.landing_base, left.stages[stage]!.cursor, left.stages[stage]!.total_rows], ["changed-only", "20261213T185443Z", 4_000, 5_000], stage);
    // The switch going off, and the base's record going away, are for the next landing: this one goes on as it began.
    pg.state.delete(CHANGED_ONLY_SWITCH_KEY);
    fs.rmSync(bucket.file(`${PREFIX_1}landed.json`));
    const second = await drop(many(1), {});
    assert.equal(second.state!.landing_mode, "changed-only", stage);
    assert.equal(second.results[stage].upserted, 1_000, `${stage}: from the cursor`);
    assert.deepEqual(stored(), table, stage);
    assert.deepEqual(second.state!.landing_tally!.rows, Object.fromEntries(STAGES.map((s) => [s, { sent: 5_000, refused: 0 }])), stage);
    assert.deepEqual(warnings.filter((w) => !w.includes("was not uploaded")), [], stage);
  }
});

test("resumed with its base gone, or FEC_LANDING_WHOLE set, a changed-only landing turns whole from row 0", async () => {
  const { table } = await wholeTable(many(0), many(1));
  for (const [what, spoil, options, why] of [
    ["base gone", () => fs.rmSync(bucket.file(PREFIX_1), { recursive: true }), {}, /and turned whole: no base to compare with: no aggregate is kept at /],
    ["forced", () => undefined, { landing: { forceWhole: true } }, /and turned whole: FEC_LANDING_WHOLE is set$/],
  ] as const) {
    fresh();
    await landBase(many(0));
    on();
    await drop(many(1), { kill: { stage: "indiv-to-committee", item: 4_500 } });
    spoil();
    const second = await drop(many(1), options);
    assert.equal(second.state!.landing_mode, "whole", what);
    assert.match(second.state!.landing_mode_reason!, /^begun changed-only from 20261213T185443Z, /, what);
    assert.match(second.state!.landing_mode_reason!, why, what);
    assert.equal(second.state!.landing_base, null, what);
    assert.deepEqual(sent(second), [5_500, 5_500, 5_500], `${what}: the stages that had finished too`);
    assert.deepEqual(stored(), table, what);
    assert.ok(warnings.some((w) => /every individual stage of cycle 2026 starts again at row 0/.test(w)), what);
  }
});

test("a drop that landed in part and was replaced: what it changed and the next one changed back is repaired, because that landing is whole", async () => {
  await landBase();
  const raised = BASE_DROP.map((r) => (r.name === "ADAMS, ANN" ? { ...r, amt: 999 } : r));
  await drop(raised, { kill: { stage: "indiv-to-committee", item: 0 } });
  pg.state.delete(FEC_RUN_STATE_KEY); // index.ts throws the stale state away
  on();
  const adams = () => {
    const donor = pg.rows("financial_entities").find((r) => r["donor_fingerprint"] === "ADAMS ANN|45402")!["id"];
    return pg.rows("financial_relationships").find((r) => r["from_id"] === donor)!["amount_cents"];
  };
  assert.equal(adams(), 99_900);
  await drop(NEXT_DROP, { lastModified: "Sun, 27 Dec 2026 19:10:20 GMT", landing: { replacesPartLanded: true } });
  assert.equal(adams(), 50_000);
});

test("the note of a part-landed drop outlives the run that threw its state away, and stops counting once a landing has finished", async () => {
  const raised = BASE_DROP.map((r) => (r.name === "ADAMS, ANN" ? { ...r, amt: 999 } : r));
  const adams = () => {
    const donor = pg.rows("financial_entities").find((r) => r["donor_fingerprint"] === "ADAMS ANN|45402")!["id"];
    return pg.rows("financial_relationships").find((r) => r["from_id"] === donor)!["amount_cents"];
  };
  await landBase();
  const between = "Thu, 17 Dec 2026 10:00:00 GMT";
  await drop(raised, { lastModified: between, kill: { stage: "indiv-to-committee", item: 0 } });
  // A newer drop: index.ts notes the state's own, throws the state away, and the runner dies before the new landing begins.
  await notePartLanded(pg.db, "2026", between);
  pg.state.delete(FEC_RUN_STATE_KEY);
  on();
  assert.equal(adams(), 99_900);
  const next = await drop(NEXT_DROP, {});
  assert.match(next.state!.landing_mode_reason!, /^an older drop landed in part, and nothing has finished since/);
  assert.equal(adams(), 50_000);

  // It finished, so it is the base, and the note is older than it.
  markStageComplete(next.state!, "independent-expenditures");
  await keepLanded(next.state!, dir, { upload: bucket.upload, env: PROD_LIKE });
  pg.state.delete(FEC_RUN_STATE_KEY);
  const after = await drop(NEXT_DROP, { lastModified: "Sun, 27 Dec 2026 19:10:20 GMT", landed: DROP_2 });
  assert.equal(after.state!.landing_mode, "changed-only", after.state!.landing_mode_reason);
});

test("a landing that may not save its state notes its drop as it begins; one that may does not", async () => {
  await drop(NEXT_DROP, {});
  assert.equal(pg.state.has(PART_LANDED_KEY), false);
  pg.state.clear();
  pg.state.set(PART_LANDED_KEY, { "2028": DROP_1 });
  await drop(NEXT_DROP, { landing: { slotFree: false } });
  assert.deepEqual(pg.state.get(PART_LANDED_KEY), { "2028": DROP_1, "2026": DROP_2 });

  warnings = [];
  await notePartLanded({ from: () => { throw new Error("timeout"); } }, "2026", DROP_2);
  assert.deepEqual(warnings.length, 1, "a failure is one warning, and no error");
});

test("a cursor whose count matches and whose set does not starts at row 0", async () => {
  await landBase(many(0));
  on();
  await drop(many(1), { kill: { stage: "indiv-to-candidate", item: 4_500 } });
  // As many donors changed, and not the same ones: the last 5,000 and not the first.
  const others = many(0).map((r, i) => (i >= 1_000 ? { ...r, amt: 251 } : r));
  const second = await drop(others, {});
  assert.equal(second.state!.landing_mode, "changed-only");
  assert.deepEqual([second.results["indiv-to-candidate"].upserted, second.results["indiv-to-committee"].upserted], [5_000, 5_000]);
  assert.ok(warnings.some((w) => /indiv-donation: the same 5,000 rows in number and not the same set — cursor reset to 0/.test(w)), warnings.join("\n"));
  assert.equal(second.state!.landing_tally!.inputs_moved, true, "and the next landing will be whole");
});

test("a changed-only landing opens no emit set for the two individual slices; a whole one does", async () => {
  const sinks = () => {
    const runId = emitRunId(2026, DROP_2);
    return { "indiv-to-candidate": createEmitSink({ runId, cycleYear: 2026, source: "fec_bulk_indiv" }), "indiv-to-committee": createEmitSink({ runId, cycleYear: 2026, source: "fec_bulk_indiv_to_committee" }) };
  };
  await landBase();
  await drop(NEXT_DROP, { sinks: sinks() });
  assert.deepEqual([...pg.emitted.values()], [5, 5]);
  fresh();
  await landBase();
  on();
  const landing = await drop(NEXT_DROP, { sinks: sinks() });
  assert.equal(landing.state!.landing_mode, "changed-only");
  assert.equal(pg.emitted.size, 0);
});

test("a changed-only landing beside a whole one's fault: a refused batch is in its record, and the next is whole", async () => {
  await landBase();
  on();
  let n = 0;
  pg.refuse = (sql) => sql.startsWith('INSERT INTO public."financial_relationships"') && ++n === 1;
  const second = await drop(NEXT_DROP, {});
  pg.refuse = null;
  markStageComplete(second.state!, "independent-expenditures");
  await keepLanded(second.state!, dir, { upload: bucket.upload, env: PROD_LIKE });
  pg.state.delete(FEC_RUN_STATE_KEY);
  const third = await drop(NEXT_DROP, { lastModified: "Sun, 27 Dec 2026 19:10:20 GMT", landed: DROP_2 });
  assert.deepEqual([third.state!.landing_mode, third.state!.landing_mode_reason], ["whole", "the database refused 4 row(s) of the base's indiv-to-candidate"]);
  assert.deepEqual(sent(third), [9, 5, 5]);
});

test("the switch reads exactly {\"on\": true}; FEC_LANDING_WHOLE: 1 is whole, unset and 0 are not, any other word is whole with a warning", async () => {
  for (const [value, off] of [[{ on: true }, null], [{ on: true, by: "x" }, null], [null, /reads null/], [true, /reads true/], [[true], /reads \[true\]/]] as const) {
    pg.state.set(CHANGED_ONLY_SWITCH_KEY, value);
    const why = await switchRefusal(pg.db);
    if (off === null) assert.equal(why, null); else assert.match(why!, off);
  }
  for (const [raw, forced, warned] of [["", false, 0], ["0", false, 0], ["1", true, 0], [" 1 ", true, 0], ["yes", true, 1]] as const) {
    warnings = [];
    assert.deepEqual([readLandingWhole(raw), warnings.length], [forced, warned], raw);
  }
});

