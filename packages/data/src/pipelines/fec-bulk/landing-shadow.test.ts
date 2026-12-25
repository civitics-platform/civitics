/**
 * FIX-1533, the landing's shadow (cc-471 Item 4) — two landings of two known
 * drops, the second with the first's kept files as its base.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/landing-shadow.test.ts
 *
 * The stage, the keeper, the shadow and the three writers are the real ones; R2
 * is a directory and Postgres is fake-pg.ts. landing-shadow-e2e.test.ts lands
 * the same two drops on the clone.
 */

import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";

import { installFakePg, type FakePg } from "../../__tests__/lib/fake-pg";
import {
  BASE_DROP, NEXT_DROP, DROP_1, DROP_2, bucketIn, landDrop, type LandingMaps, type LandingOptions,
} from "../../__tests__/lib/landing-fixture";
import { landingShadowMetadata, type ShadowReport, type ShadowSite } from "./landing-shadow";
import { readLandingShadow } from "./util";

const OFFICIAL = "00000000-0000-4000-8000-000000000001", ENTITY = "00000000-0000-4000-8000-000000000002";
const OTHER = "00000000-0000-4000-8000-000000000003", THIRD = "00000000-0000-4000-8000-000000000004";
const MAPS: LandingMaps = {
  candidates: new Map([["H6OH00001", OFFICIAL], ["S6OH00003", OFFICIAL]]), // one official, two FEC ids
  committees: new Map([["C00000002", ENTITY]]),
};
const PREFIX_1 = "fec/2026/aggregate/20261213T185443Z/", PREFIX_2 = "fec/2026/aggregate/20261220T191823Z/";
const STAGES = ["donor-entities", "indiv-to-candidate", "indiv-to-committee"] as const;

let pg: FakePg;
let dir: string;
let bucket: ReturnType<typeof bucketIn>;
let infos: string[], warnings: string[], printed: string[]; // printed: both, in order
const real = { info: console.info, warn: console.warn, url: process.env["SUPABASE_DB_URL"] };

before(() => {
  process.env["SUPABASE_DB_URL"] = "postgresql://nobody@127.0.0.1:1/none";
  console.info = (...a: unknown[]) => { infos.push(a.map(String).join(" ")); printed.push(infos.at(-1)!); };
  console.warn = (...a: unknown[]) => { warnings.push(a.map(String).join(" ")); printed.push(warnings.at(-1)!); };
});
beforeEach(() => {
  pg?.restore();
  pg = installFakePg();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-shadow-"));
  bucket = bucketIn(path.join(dir, "bucket"));
  infos = []; warnings = []; printed = [];
});
after(() => {
  pg.restore();
  Object.assign(console, { info: real.info, warn: real.warn });
  if (real.url === undefined) delete process.env["SUPABASE_DB_URL"]; else process.env["SUPABASE_DB_URL"] = real.url;
  fs.rmSync(dir, { recursive: true, force: true });
});

const first = () => landDrop(path.join(dir, "w1"), BASE_DROP, bucket, { lastModified: DROP_1, landed: null, maps: MAPS });
const second = (o: Partial<LandingOptions> = {}, r2: Pick<typeof bucket, "upload" | "download"> = bucket) =>
  landDrop(path.join(dir, "w2"), NEXT_DROP, r2, { lastModified: DROP_2, landed: DROP_1, maps: MAPS, ...o });
const shadowLines = () => infos.filter((l) => l.includes("[landing-shadow]")).map((l) => l.trim());
const returning = () => pg.inserts.filter((s) => s.includes(" RETURNING ")).length;
const missed = (r: ShadowReport) => STAGES.map((s) => r.stages[s]!.missed);
const NONE = { recipient_moved: 0, unexplained: 0 };

test("end to end: the second drop over the first misses nothing, and written is the server's own count", async () => {
  await first();
  pg.inserts.length = 0;
  const { results, report } = await second();
  assert.ok(report);
  assert.equal(report.base, "20261213T185443Z");
  assert.equal(report.base_ok, true);
  assert.equal(report.reason, null);
  assert.deepEqual(missed(report), [NONE, NONE, NONE]);
  for (const s of STAGES) {
    assert.equal(report.stages[s]!.written, results[s].changed, s);
    assert.equal(report.stages[s]!.changed, results[s].changed, s);
    assert.ok(results[s].changed > 0 && results[s].changed < results[s].upserted, `${s} wrote some and not all`);
  }
  // Nine donors at the floor, all changed but ADAMS. KING's two candidate records
  // are one row: a would-send counts records, a sent counts rows.
  assert.deepEqual(STAGES.map((s) => [report.stages[s]!.sent, report.stages[s]!.would_send]), [[9, 8], [5, 5], [5, 5]]);
  assert.equal(returning(), 3);
  assert.deepEqual(warnings, []);

  assert.deepEqual(report.recipients, { candidates: { moved: 0, new: 0, left: 0 }, committees: { moved: 0, new: 0, left: 0 } });
  assert.deepEqual(report.writer_version, { base: 1, now: 1 });
  assert.deepEqual(report.latest_date, { base: { rule: "text", bound: null }, now: { rule: "text", bound: null } });
  assert.equal(report.changed_donors, 10);

  // What it keeps under the new drop's prefix.
  const kept = JSON.parse(fs.readFileSync(bucket.file(`${PREFIX_2}shadow.json`), "utf8"));
  assert.deepEqual(kept, {
    cycle: "2026", drop: "20261220T191823Z", ...JSON.parse(JSON.stringify(report)),
    samples: { "donor-entities": [], "indiv-to-candidate": [], "indiv-to-committee": [] },
  });
  const gone = zlib.gunzipSync(fs.readFileSync(bucket.file(`${PREFIX_2}gone.tsv.gz`))).toString("utf8").trimEnd().split("\n");
  assert.equal(gone.length, 3);
  assert.equal(gone[0], "FOX FAY|45402\tC\tH6OH00001\t40000\t1\t01102026\tabsent");
  assert.ok(fs.existsSync(bucket.file(`${PREFIX_2}recipients.json.gz`)));

  // One line a fact, each with its tag.
  const lines = shadowLines();
  for (const want of [
    /base: none — no drop of cycle 2026 has landed yet/, /base: 20261213T185443Z — download .*s, check .*s, merge .*s/,
    /changed donors: 10 \(3 with a new record, 3 a gone one, 4 a changed one, 1 a changed name, place or job\)/,
    /would send: 8 donor, 5 candidate and 5 committee rows/, /gone pairs: candidate 2 absent, 0 under the floor; committee 0 absent, 1 under the floor/,
    /candidate ids: 0 moved, 0 new, 0 left/, /committee ids: 0 moved/, /donor-entities: sent 9, would send 8, written \d, missed 0/,
    /kept shadow\.json and gone\.tsv\.gz at fec\/2026\/aggregate\/20261220T191823Z\//,
  ]) assert.ok(lines.some((l) => want.test(l)), `${want}\n${lines.join("\n")}`);
});

test("no base: today's statements, one line, and the maps and the report are still kept", async () => {
  const { report } = await first();
  assert.equal(report!.base, "none");
  assert.equal(report!.base_ok, false);
  assert.deepEqual(report!.stages, { "donor-entities": null, "indiv-to-candidate": null, "indiv-to-committee": null });
  assert.equal(returning(), 0);
  assert.deepEqual(fs.readdirSync(bucket.file(PREFIX_1)).sort(), ["agg.sorted.gz", "manifest.json", "meta.sorted.gz", "recipients.json.gz", "shadow.json"]);

  // A drop has landed and nothing was kept for it: this Sunday's case.
  fs.rmSync(bucket.file(PREFIX_1), { recursive: true });
  const next = await second();
  assert.equal(next.report!.base, "none");
  assert.match(next.report!.reason!, /no aggregate is kept at fec\/2026\/aggregate\/20261213T185443Z\//);
  assert.equal(returning(), 0);
  assert.deepEqual(warnings, []);
});

test("a base that is wrong, stalled or broken is given up with one warning, and the landing is the same", async () => {
  await first();
  const stored = () => pg.rows("financial_relationships").map((r) => [r["amount_cents"], r["occurred_at"], r["to_id"]]);
  const seed = bucket.file(PREFIX_1);
  const pristine = path.join(dir, "pristine");
  fs.cpSync(seed, pristine, { recursive: true });
  const rewrite = (change: (m: Record<string, unknown>) => void) => {
    const m = JSON.parse(fs.readFileSync(path.join(seed, "manifest.json"), "utf8"));
    change(m);
    fs.writeFileSync(path.join(seed, "manifest.json"), JSON.stringify(m));
  };
  const never: typeof bucket.download = (key, dest) =>
    key.endsWith("agg.sorted.gz") ? new Promise<boolean>(() => undefined) : bucket.download(key, dest);
  const cases: Array<[string, RegExp, () => void, typeof bucket.download?, number?]> = [
    ["wrong hash",    /agg\.sorted\.gz does not match the manifest's sha256/, () => fs.appendFileSync(path.join(seed, "agg.sorted.gz"), "x")],
    ["wrong format",  /record format 2; this run's is 1/, () => rewrite((m) => { m["record_format"] = { version: 2 }; })],
    ["wrong floor",   /floor 10000/,                      () => rewrite((m) => { m["floor_cents"] = 10_000; })],
    ["not json",      /JSON/,                             () => fs.writeFileSync(path.join(seed, "manifest.json"), "{")],
    ["half there",    /meta\.sorted\.gz was not downloaded/, () => fs.rmSync(path.join(seed, "meta.sorted.gz"))],
    ["stalled",       /not done in 0\.3 s/,               () => undefined, never, 300],
    ["throws",        /socket hang up/,                   () => undefined, async () => { throw new Error("socket hang up"); }],
  ];
  const plain: unknown[] = [];
  for (const [name, reason, spoil, download, timeoutMs] of [["off", /off/, () => undefined] as (typeof cases)[number], ...cases]) {
    pg.restore(); pg = installFakePg();
    fs.rmSync(seed, { recursive: true });
    fs.cpSync(pristine, seed, { recursive: true });
    spoil();
    warnings = [];
    const { results, report } = await second({ input: { enabled: name !== "off" }, deps: { timeoutMs } }, { ...bucket, ...(download && { download }) });
    if (name === "off") { plain.push(results, stored()); assert.deepEqual(warnings, []); continue; }
    assert.deepEqual([results, stored()], plain, name);
    assert.equal(returning(), 0, name);
    assert.deepEqual([report!.base, report!.base_ok], ["20261213T185443Z", false], name);
    assert.match(report!.reason!, reason, name);
    assert.equal(warnings.length, 1, `${name}: ${warnings.join("\n")}`);
    assert.match(warnings[0]!, /\[landing-shadow\] given up for this landing/, name);
  }
});

/** Every stored row, a donation's donor by fingerprint: our ids are random. */
function stored() {
  const donors = pg.rows("financial_entities");
  const name = new Map(donors.map((r) => [r["id"], r["donor_fingerprint"]]));
  return [donors.map((r) => ({ ...r, id: null })),
    pg.rows("financial_relationships").map((r) => ({ ...r, id: null, from_id: name.get(r["from_id"]) }))];
}

/** The statements that still ask for the written rows, by where the shadow was given up. */
const FAULTS: Array<[ShadowSite, number]> = [
  ["start", 0], ["after the merge", 0],
  ["watch donor-entities", 0], ["stageDone donor-entities", 1],
  ["watch indiv-to-candidate", 1], ["stageDone indiv-to-candidate", 2],
  ["committees", 2],
  ["watch indiv-to-committee", 2], ["stageDone indiv-to-committee", 3],
  ["finish", 3],
];

test("a fault at any site is one warning that names it, and the landing is the one with the shadow off", async () => {
  /** The first drop, then the second with a fault at `site`; no site is the shadow off. */
  const landing = async (site?: ShadowSite) => {
    pg.restore(); pg = installFakePg();
    fs.rmSync(path.join(dir, "bucket"), { recursive: true, force: true });
    await first();
    pg.inserts.length = 0; infos = []; warnings = []; printed = [];
    const entered: ShadowSite[] = [];
    const enter = (at: ShadowSite): void => { entered.push(at); if (at === site) throw new Error("a bug in the shadow"); };
    const { results, report } = await second({ input: { enabled: site !== undefined }, deps: { enter } });
    return { landed: [results, stored()], report: report!, entered };
  };

  const off = await landing();
  assert.deepEqual(warnings, []);
  // Every site there is, in the order a landing meets them.
  assert.deepEqual(off.entered, FAULTS.map(([site]) => site));

  for (const [site, asking] of FAULTS) {
    const { landed, report, entered } = await landing(site);
    assert.deepEqual(landed, off.landed, site);
    assert.equal(returning(), asking, site);
    assert.deepEqual(warnings, [
      `    ! [landing-shadow] given up for this landing, which goes on as before: ${site}: a bug in the shadow (FIX-1533)`,
    ], site);
    assert.deepEqual([report.base_ok, report.reason], [false, `${site}: a bug in the shadow`], site);
    assert.equal(report.base, site === "start" ? "none" : "20261213T185443Z", site);
    // Given up for the night: no site after it, no line after it, nothing kept.
    assert.equal(entered.at(-1), site);
    assert.deepEqual(printed.slice(printed.indexOf(warnings[0]!) + 1).filter((l) => l.includes("[landing-shadow]")), [], site);
    assert.equal(fs.existsSync(bucket.file(`${PREFIX_2}shadow.json`)), false, site);
    // What it had counted by then is still in the report.
    const counted = STAGES.filter((s) => report.stages[s] !== null);
    assert.deepEqual(counted, STAGES.filter((s) => {
      const done = FAULTS.findIndex(([f]) => f === `stageDone ${s}`);
      return done < FAULTS.findIndex(([f]) => f === site);
    }), site);
  }
});

test("rows the database refuses are counted as failed, and are no miss", async () => {
  await first();
  let donations = 0;
  pg.refuse = (sql) => sql.startsWith('INSERT INTO public."financial_relationships"') && ++donations === 1;
  const { error } = console;
  console.error = () => undefined; // the writer's own line for the batch
  const { results, report } = await second().finally(() => { console.error = error; });
  assert.deepEqual(STAGES.map((s) => report!.stages[s]!.failed), [0, 5, 0]);
  assert.deepEqual(STAGES.map((s) => results[s].failed), [0, 5, 0]);
  const c = report!.stages["indiv-to-candidate"]!;
  assert.deepEqual([c.sent, c.written, c.missed], [5, 0, NONE]);
  assert.deepEqual([report!.version, report!.base_ok, report!.stage_error], [2, true, null]);
  assert.ok(shadowLines().includes("[landing-shadow] indiv-to-candidate: sent 5, would send 5, written 0, missed 0 (0 recipient moved, 0 unexplained), failed 5"), shadowLines().join("\n"));
  assert.ok(shadowLines().some((l) => /^\[landing-shadow\] donor-entities: .*, failed 0$/.test(l)));
});

test("a stage that throws is in the report, which is kept, with a base, with none, and after the shadow was given up", async () => {
  /** The second drop, its third writer losing the database at its first read; the first two landed. */
  const failing = async (o: Partial<LandingOptions> = {}, base = true) => {
    pg.restore(); pg = installFakePg();
    fs.rmSync(path.join(dir, "bucket"), { recursive: true, force: true });
    await first();
    if (!base) fs.rmSync(bucket.file(PREFIX_1), { recursive: true });
    let reads = 0;
    pg.refuse = (sql) => sql.startsWith("SELECT id, donor_fingerprint") && ++reads === 2;
    infos = []; warnings = []; printed = [];
    const { results, report } = await second({ mayFail: true, ...o });
    return { landed: [results, stored()], report: report! };
  };
  const throwAt = (site: ShadowSite) => ({ deps: { enter: (at: ShadowSite) => { if (at === site) throw new Error("a bug in the shadow"); } } });
  const ran = (r: ShadowReport) => STAGES.map((s) => r.stages[s] !== null);

  const off = await failing({ input: { enabled: false } });
  assert.deepEqual(Object.keys(off.landed[0]!), ["donor-entities", "indiv-to-candidate"]);
  assert.equal(off.report.stage_error, "fake-pg: refused");

  const whole = await failing();
  assert.deepEqual(whole.landed, off.landed);
  assert.deepEqual([whole.report.base_ok, whole.report.reason, whole.report.stage_error], [true, null, "fake-pg: refused"]);
  assert.deepEqual(ran(whole.report), [true, true, false]);
  assert.deepEqual(warnings, []);
  assert.equal(JSON.parse(fs.readFileSync(bucket.file(`${PREFIX_2}shadow.json`), "utf8")).stage_error, "fake-pg: refused");

  const none = await failing({}, false);
  assert.deepEqual([none.report.base, none.report.stage_error], ["none", "fake-pg: refused"]);

  const givenUp = await failing(throwAt("committees"));
  assert.deepEqual(givenUp.landed, off.landed);
  assert.deepEqual([givenUp.report.reason, givenUp.report.stage_error], ["committees: a bug in the shadow", "fake-pg: refused"]);
  assert.equal(warnings.length, 1);

  // A fault in the method itself: the landing is the same, one warning, no line after it.
  const own = await failing(throwAt("stageFailed"));
  assert.deepEqual(own.landed, off.landed);
  assert.deepEqual([own.report.base_ok, own.report.reason], [false, "stageFailed: a bug in the shadow"]);
  assert.deepEqual(warnings, ["    ! [landing-shadow] given up for this landing, which goes on as before: stageFailed: a bug in the shadow (FIX-1533)"]);
  assert.equal(printed.filter((l) => l.includes("[landing-shadow]")).at(-1), warnings[0]);
});

test("a report that cannot be written is one warning, and finish still gives it", async () => {
  await first();
  const w2 = path.join(dir, "w2");
  const enter = (at: ShadowSite): void => {
    if (at !== "finish") return;
    const gone = (fs.readdirSync(w2, { recursive: true }) as string[]).find((f) => f.endsWith("gone.tsv.gz"))!;
    fs.mkdirSync(path.join(w2, path.dirname(gone), "shadow.json")); // where the file would go
  };
  const { report } = await second({ deps: { enter } });
  assert.deepEqual([report!.base_ok, report!.reason], [true, null], "what it counted stands");
  assert.deepEqual(missed(report!), [NONE, NONE, NONE]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /shadow\.json was not kept: EISDIR/);
});

test("switched off, scoped or on a local database there is no base, and R2 is not asked", async () => {
  await first();
  let asked = 0;
  const r2 = { ...bucket, download: async () => { asked++; return false; } };
  const off = await second({ input: { enabled: false } }, r2);
  assert.deepEqual([off.report!.base, off.report!.reason], ["none", "FEC_LANDING_SHADOW=off"]);
  assert.equal(fs.existsSync(bucket.file(`${PREFIX_2}shadow.json`)), false);
  assert.equal(fs.existsSync(bucket.file(`${PREFIX_2}recipients.json.gz`)), true, "the next landing still wants the maps");

  const local = await second({ deps: { env: { NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" } as unknown as NodeJS.ProcessEnv } }, r2);
  assert.match(local.report!.reason!, /the database is local/);
  assert.equal((await second({ input: { isScoped: true } }, r2)).report, null);
  assert.equal(asked, 0);
  assert.equal(returning(), 0);
  assert.deepEqual(landingShadowMetadata({}), {});
  assert.deepEqual(landingShadowMetadata({ "2026": off.report! }), { landing_shadow: { cycles: { "2026": off.report } } });
});

test("a recipient whose id moved: the unchanged donors' rows are misses, classed as such", async () => {
  await first();
  const { report } = await second({ maps: { ...MAPS, committees: new Map([["C00000002", OTHER]]) } });
  assert.deepEqual((report!.recipients as { committees: unknown }).committees, { moved: 1, new: 0, left: 0 });
  // Every committee row is written again under the other id, and every committee
  // donor of this drop changed, so a changed-only landing would have sent them too.
  assert.deepEqual(missed(report!), [NONE, NONE, NONE]);

  // The same drop once more, under a third id: no donor changed, and every row moves.
  const again = await landDrop(path.join(dir, "w3"), NEXT_DROP, bucket, {
    lastModified: DROP_2, landed: DROP_2, maps: { ...MAPS, committees: new Map([["C00000002", THIRD]]) },
  });
  assert.equal(again.report!.changed_donors, 0);
  assert.deepEqual(missed(again.report!), [NONE, NONE, { recipient_moved: 5, unexplained: 0 }]);
});

test("a base with no maps reads not computable, and its misses are unexplained", async () => {
  await first();
  fs.rmSync(bucket.file(`${PREFIX_1}recipients.json.gz`));
  // ADAMS did not change, and someone else changed ADAMS's stored row.
  const adams = pg.rows("financial_entities").find((r) => r["donor_fingerprint"] === "ADAMS ANN|45402")!;
  pg.rows("financial_relationships").find((r) => r["from_id"] === adams["id"])!["amount_cents"] = 1;
  const { report } = await second();
  assert.equal(report!.recipients, "not computable");
  assert.deepEqual(missed(report!), [NONE, { recipient_moved: 0, unexplained: 1 }, NONE]);
  const kept = JSON.parse(fs.readFileSync(bucket.file(`${PREFIX_2}shadow.json`), "utf8"));
  assert.deepEqual(kept.samples["indiv-to-candidate"], [{ donor: "ADAMS ANN|45402", to_id: OFFICIAL, class: "unexplained" }]);
  assert.equal("samples" in report!, false, "the sync row carries the counts alone");
});

test("a resumed night says so, and a report R2 refuses is a warning each", async () => {
  await first();
  const { report } = await second({ input: { resumed: true } }, {
    ...bucket, upload: async (key, src, type) => !/shadow|gone/.test(key) && bucket.upload(key, src, type),
  });
  assert.equal(report!.resumed, true);
  assert.ok(shadowLines().some((l) => /resumed: an earlier night landed part of this drop/.test(l)));
  assert.deepEqual(missed(report!), [NONE, NONE, NONE]);
  assert.equal(warnings.length, 2);
  for (const w of warnings) assert.match(w, /(shadow\.json|gone\.tsv\.gz) was not uploaded/);
});

test("FEC_LANDING_SHADOW: off is off, unset and on are on, any other word is on with a warning", () => {
  for (const [raw, on, warned] of [[undefined, true, 0], ["", true, 0], ["on", true, 0], [" OFF ", false, 0], ["false", true, 1]] as const) {
    warnings = [];
    // An explicit undefined would read the environment, which this test does not set.
    assert.equal(readLandingShadow(raw), on, String(raw));
    assert.equal(warnings.length, warned, String(raw));
  }
});
