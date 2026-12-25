/**
 * FIX-1533, the landing's shadow (cc-471 Item 1) — the merge of two kept
 * aggregates, over files the indiv stage built from two small fixtures that
 * differ in known rows.
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/landing-merge.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";

import { repoRoot } from "../../lib/repo-root";
import { streamFixture, type FixtureRow } from "../../__tests__/lib/indiv-fixture";
import { INDIV_KEY_LAYOUT, INDIV_RECORD_FORMAT, MIN_AGGREGATE_CENTS } from "./indiv";
import { keepAggregate } from "./keep-aggregate";
import { baseRefusal, hashRefusal, mergeAggregates, type AggregateFiles, type LandingDiff, type MergeOptions } from "./landing-merge";

const SCRIPT = path.join(repoRoot("landing-merge.test"), "scripts", "fec-aggregate-diff.mjs");
const HOUSE = "C00000001";  // → candidate H6OH00001, route C
const SENATE = "C00000003"; // → candidate S6OH00003, route C
const CMTE = "C00000002";   // → itself, route M

const BASE: FixtureRow[] = [
  { cmte: HOUSE,  name: "ADAMS, ANN",   amt: 500, dt: "01052026" },
  { cmte: HOUSE,  name: "BAKER, BOB",   amt: 300, dt: "01062026" },
  { cmte: HOUSE,  name: "CHEN, CY",     amt: 50,  dt: "01072026" },
  { cmte: CMTE,   name: "DIAZ, DEE",    amt: 900, dt: "01082026" },
  { cmte: CMTE,   name: "EVANS, EVE",   amt: 20,  dt: "01092026" },
  { cmte: HOUSE,  name: "FOX, FAY",     amt: 400, dt: "01102026" },
  { cmte: CMTE,   name: "GRAY, GUS",    amt: 700, dt: "01112026" },
  { cmte: HOUSE,  name: "HILL, HAL",    amt: 100, dt: "01122026" },
  { cmte: HOUSE,  name: "HILL, HAL",    amt: 100, dt: "01122026" },
  { cmte: CMTE,   name: "IVES, IVY",    amt: 250, dt: "01132026" },
  { cmte: HOUSE,  name: "JONES, JO",    amt: 600, dt: "01142026" },
  { cmte: HOUSE,  name: "KING, KAY",    amt: 210, dt: "01152026" },
  { cmte: SENATE, name: "KING, KAY",    amt: 220, dt: "01152026" },
  { cmte: CMTE,   name: "KING, KAY",    amt: 230, dt: "01152026" },
];

const NEXT: FixtureRow[] = [
  { cmte: CMTE,   name: "ZHOU, ZOE",    amt: 1000, dt: "02012026" },                // a new pair; every line below moves by one
  { cmte: HOUSE,  name: "ADAMS, ANN",   amt: 500, dt: "01052026" },                 // its line number alone moved
  { cmte: HOUSE,  name: "BAKER, BOB",   amt: 301, dt: "01062026" },                 // cents
  { cmte: HOUSE,  name: "CHEN, CY",     amt: 250, dt: "01072026" },                 // over the floor now
  { cmte: CMTE,   name: "DIAZ, DEE",    amt: 900, dt: "01082026", employer: "NEWCO" }, // a donor field
  { cmte: CMTE,   name: "EVANS, EVE",   amt: 20,  dt: "01092026", employer: "NEWCO" }, // a donor field, nothing at the floor
  // FOX is gone.
  { cmte: CMTE,   name: "GRAY, GUS",    amt: 150, dt: "01112026" },                 // under the floor now
  { cmte: HOUSE,  name: "HILL, HAL",    amt: 200, dt: "01122026" },                 // count, the cents the same
  { cmte: CMTE,   name: "IVES, IVY",    amt: 250, dt: "01142026" },                 // date
  { cmte: CMTE,   name: "JONES, JO",    amt: 600, dt: "01142026" },                 // a route changed: gone on C, new on M
  { cmte: HOUSE,  name: "KING, KAY",    amt: 210, dt: "01152026" },
  { cmte: SENATE, name: "KING, KAY",    amt: 225, dt: "01152026" },                 // one of the donor's three pairs
  { cmte: CMTE,   name: "KING, KAY",    amt: 230, dt: "01152026" },
];

const fp = (...names: string[]): string[] => names.map((n) => `${n}|45402`);

async function withTmp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-merge-"));
  try { return await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Stream `rows` and keep the three files under `dir/name`, as R2 would hold them. */
async function kept(dir: string, name: string, rows: FixtureRow[]): Promise<AggregateFiles & { dir: string }> {
  const dest = path.join(dir, name);
  fs.mkdirSync(dest);
  const result = await streamFixture(path.join(dir, `${name}-work`), rows);
  const info = console.info;
  console.info = () => undefined;
  try {
    const keeping = keepAggregate(
      result,
      { cycle: "2026", fecHead: { lastModified: "Sun, 20 Dec 2026 19:18:23 GMT", etag: null, contentLength: 1 }, isScoped: false },
      { env: {} as NodeJS.ProcessEnv, upload: async (key, src) => { fs.copyFileSync(src, path.join(dest, path.basename(key))); return true; } },
    );
    await keeping.dispose();
  } finally { console.info = info; }
  return { dir: dest, agg: path.join(dest, "agg.sorted.gz"), meta: path.join(dest, "meta.sorted.gz") };
}

async function merged(dir: string, base: AggregateFiles, next: AggregateFiles, opts: Partial<MergeOptions> = {}) {
  const gonePath = path.join(dir, "gone.tsv.gz");
  const diff = await mergeAggregates(base, next, { gonePath, ...opts });
  const gone = zlib.gunzipSync(fs.readFileSync(gonePath)).toString("utf8").split("\n").filter(Boolean).map((l) => l.split("\t"));
  return { diff, gone };
}

/** The records the merge flags, and the sizer's `at_floor` count of the same. */
const flagged = (d: LandingDiff): number =>
  (["C", "M"] as const).reduce((n, r) => n + d.records[r].new + d.records[r].gone + d.records[r].changed, 0);
function sizerFlags(base: string, next: string): number {
  const r = spawnSync(process.execPath, [SCRIPT, base, next, "--json"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const { rows } = JSON.parse(r.stdout) as { rows: Array<{ file: string; class: string; moved: string | null; at_floor: number }> };
  return rows
    .filter((x) => x.file === "agg" && x.moved === null && x.class !== "unchanged")
    .reduce((n, x) => n + x.at_floor, 0);
}

test("every known difference lands on its donor, once, by reason and route", () => withTmp(async (dir) => {
  const base = await kept(dir, "base", BASE), next = await kept(dir, "next", NEXT);
  const { diff, gone } = await merged(dir, base, next);

  // ADAMS's line number alone moved; EVANS's employer did, with nothing at the floor.
  assert.deepEqual([...diff.changedDonors], fp(
    "BAKER BOB", "CHEN CY", "DIAZ DEE", "FOX FAY", "GRAY GUS", "HILL HAL", "IVES IVY", "JONES JO", "KING KAY", "ZHOU ZOE",
  ));
  assert.deepEqual(diff.records, {
    C: { new: 1, gone: 2, changed: 3, unchanged: 2 },  // CHEN · FOX, JONES · BAKER, HILL, KING's Senate pair · ADAMS, KING's House pair
    M: { new: 2, gone: 1, changed: 1, unchanged: 2 },  // JONES, ZHOU · GRAY · IVES · DIAZ, KING's committee
  });
  assert.deepEqual(diff.donorsByReason, {
    new_record: 3, gone_record: 3, changed_record: 4, donor_field: 1,  // JONES under both of the first two
  });
  // KING is sent whole: three records for one that moved. FOX and GRAY send nothing.
  assert.deepEqual(diff.wouldSend, { donors: 8, C: 5, M: 5 });

  assert.deepEqual(diff.gone, { C: { absent: 2, under_floor: 0 }, M: { absent: 0, under_floor: 1 } });
  assert.deepEqual(gone, [
    ["FOX FAY|45402",  "C", "H6OH00001", "40000", "1", "01102026", "absent"],
    ["GRAY GUS|45402", "M", "C00000002", "70000", "1", "01112026", "under floor"],
    ["JONES JO|45402", "C", "H6OH00001", "60000", "1", "01142026", "absent"],
  ]);
}));

test("M4: the records flagged are the sizer's, new, gone and changed at the floor on either side", () => withTmp(async (dir) => {
  const base = await kept(dir, "base", BASE), next = await kept(dir, "next", NEXT);
  const forward = (await merged(dir, base, next)).diff, back = (await merged(dir, next, base)).diff;
  assert.equal(flagged(forward), 10);
  assert.equal(flagged(forward), sizerFlags(base.dir, next.dir));
  assert.equal(flagged(back), sizerFlags(next.dir, base.dir));
  assert.equal(back.records.C.new, forward.records.C.gone);
}));

test("an aggregate against itself changes nothing, and against an empty one everything is new", () => withTmp(async (dir) => {
  const base = await kept(dir, "base", BASE), empty = await kept(dir, "empty", []);
  const same = await merged(dir, base, base);
  assert.equal(same.diff.changedDonors.size, 0);
  assert.deepEqual(same.diff.wouldSend, { donors: 0, C: 0, M: 0 });
  assert.deepEqual(same.gone, []);

  const first = await merged(dir, empty, base);
  assert.deepEqual([first.diff.records.C.new, first.diff.records.M.new], [7, 4]);
  assert.deepEqual(first.diff.wouldSend, { donors: 9, C: 7, M: 4 });
}));

test("over the limit the merge gives up, and it stops when it is told to", () => withTmp(async (dir) => {
  const base = await kept(dir, "base", BASE), next = await kept(dir, "next", NEXT);
  await assert.rejects(merged(dir, base, next, { maxChangedDonors: 9 }), /too large: over 9 changed donors/);
  assert.equal((await merged(dir, base, next, { maxChangedDonors: 10 })).diff.changedDonors.size, 10);
  await assert.rejects(merged(dir, base, next, { signal: AbortSignal.abort(new Error("out of time")) }), /out of time/);
}));

test("a file cut short, or not there, rejects and does not take the process down", () => withTmp(async (dir) => {
  const base = await kept(dir, "base", BASE), next = await kept(dir, "next", NEXT);
  const cut = path.join(dir, "cut.gz");
  fs.writeFileSync(cut, fs.readFileSync(base.agg).subarray(0, 60));
  await assert.rejects(merged(dir, { ...base, agg: cut }, next), /unexpected end of file/);
  await assert.rejects(merged(dir, { ...base, meta: path.join(dir, "absent.gz") }, next), /ENOENT/);
}));

test("B2: a base is accepted only in this run's format, at either manifest version", () => {
  const manifest = {
    manifest_version: 1, floor_cents: MIN_AGGREGATE_CENTS,
    key_layout: { version: INDIV_KEY_LAYOUT.version }, record_format: { version: INDIV_RECORD_FORMAT.version },
    files: { agg: { sha256: "a" }, meta: { sha256: "b" } },
  };
  assert.equal(baseRefusal(manifest), null);
  // Version 2, and a date rule that is not this run's: the date is in the record.
  assert.equal(baseRefusal({ ...manifest, manifest_version: 2, writer_version: 1, latest_date_rule: "date", latest_date_bound: "2026-12-20" }), null);
  for (const [broken, reason] of [
    [{ manifest_version: 3 },              /manifest version 3/],
    [{ floor_cents: 10_000 },              /floor 10000; this run's is 20000/],
    [{ key_layout: { version: 2 } },       /key layout 2/],
    [{ record_format: { version: 2 } },    /record format 2/],
    [{ record_format: undefined },         /record format undefined/],
    [{ files: { agg: { sha256: "a" } } },  /no file hashes/],
  ] as const) assert.match(baseRefusal({ ...manifest, ...broken })!, reason);
  for (const junk of [null, "x", []]) assert.match(baseRefusal(junk)!, /manifest version undefined/);

  assert.equal(hashRefusal(manifest, { agg: "a", meta: "b" }), null);
  assert.match(hashRefusal(manifest, { agg: "a", meta: "z" })!, /meta\.sorted\.gz does not match/);
});
