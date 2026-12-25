/**
 * scripts/fec-aggregate-diff.mjs over two aggregates the indiv stage built
 * itself, from two small files that differ in known rows (cc-462, FIX-1533).
 *
 * Runs via:  tsx --test src/pipelines/fec-bulk/aggregate-diff.test.ts
 *
 * The script is run as a person runs it, so its arguments, its exit code and
 * its reading of the kept format are all covered.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";

import { repoRoot } from "../../lib/repo-root";
import { streamFixture, type FixtureRow } from "../../__tests__/lib/indiv-fixture";
import { keepAggregate } from "./keep-aggregate";
import type { LatestDateRule } from "./util";

const SCRIPT = path.join(repoRoot("aggregate-diff.test"), "scripts", "fec-aggregate-diff.mjs");
const CAND = "C00000001"; // → candidate H6OH00001, route C
const CMTE = "C00000002"; // → itself, route M

const OLDER: FixtureRow[] = [
  { cmte: CAND, name: "ADAMS, ANN",  amt: 500, dt: "01052026" },
  { cmte: CAND, name: "BAKER, BOB",  amt: 300, dt: "01062026" },
  { cmte: CAND, name: "CHEN, CY",    amt: 50,  dt: "01072026" },
  { cmte: CMTE, name: "DIAZ, DEE",   amt: 900, dt: "01082026" },
  { cmte: CMTE, name: "EVANS, EVE",  amt: 20,  dt: "01092026" },
  { cmte: CAND, name: "FOX, FAY",    amt: 400, dt: "01102026" },
  { cmte: CMTE, name: "GRAY, GUS",   amt: 700, dt: "01112026" },
];

const NEWER: FixtureRow[] = [
  // A first row nobody had: every ordinal below it moves by one.
  { cmte: CMTE, name: "ZHOU, ZOE",   amt: 1000, dt: "02012026" },               // new pair, new donor, at floor
  { cmte: CAND, name: "ADAMS, ANN",  amt: 500, dt: "01052026" },                // unchanged
  { cmte: CAND, name: "BAKER, BOB",  amt: 300, dt: "01062026" },
  { cmte: CAND, name: "BAKER, BOB",  amt: 100, dt: "02022026" },                // cents + count + date
  { cmte: CAND, name: "CHEN, CY",    amt: 50,  dt: "01072026" },
  { cmte: CAND, name: "CHEN, CY",    amt: 200, dt: "01012026" },                // cents + count, over the floor now
  { cmte: CMTE, name: "DIAZ, DEE",   amt: 900, dt: "01082026", employer: "NEWCO" }, // the donor's employer alone
  { cmte: CMTE, name: "EVANS, EVE",  amt: 20,  dt: "01192026" },                // date alone, under the floor
  // FOX is gone, pair and donor.
  { cmte: CMTE, name: "GRAY, GUS",   amt: 700, dt: "01112026" },
  { cmte: CAND, name: "GRAY, GUS",   amt: 10,  dt: "02032026" },                // new pair under the floor, known donor
];

const HEAD = (lastModified: string) => ({ lastModified, etag: null, contentLength: 1 });

/** Stream `rows` and keep the aggregate into `dest`, as a drop night would into R2. */
async function keepInto(
  dest: string, work: string, rows: FixtureRow[], lastModified: string, rule?: LatestDateRule, bound?: string,
): Promise<void> {
  fs.mkdirSync(dest, { recursive: true });
  const result = await streamFixture(work, rows, undefined, rule, bound);
  const { info } = console;
  console.info = () => undefined;
  try {
    const keeping = keepAggregate(result, { cycle: "2026", fecHead: HEAD(lastModified), isScoped: false }, {
      env: {} as NodeJS.ProcessEnv,
      upload: async (key, src) => { fs.copyFileSync(src, path.join(dest, path.basename(key))); return true; },
    });
    await keeping.dispose();
    assert.equal((await keeping.kept!).ok, true);
  } finally { console.info = info; }
}

function run(...args: string[]) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

interface Row { file: string; route: string | null; class: string; moved: string | null; records: number; at_floor: number }

test("two kept aggregates: every known difference is counted once, by route, field and floor", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-agg-diff-"));
  try {
    const older = path.join(dir, "older"), newer = path.join(dir, "newer");
    await keepInto(older, path.join(dir, "w1"), OLDER, "Sun, 13 Dec 2026 18:54:43 GMT");
    await keepInto(newer, path.join(dir, "w2"), NEWER, "Sun, 20 Dec 2026 19:18:23 GMT");

    const r = run(older, newer, "--json");
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout) as { rows: Row[]; newer: { last_modified: string } };
    assert.equal(out.newer.last_modified, "Sun, 20 Dec 2026 19:18:23 GMT");

    const at = (file: string, route: string | null) =>
      Object.fromEntries(
        out.rows
          .filter((x) => x.file === file && x.route === route)
          .map((x) => [x.moved === null ? x.class : `moved: ${x.moved}`, [x.records, x.at_floor]]),
      );
    assert.deepEqual(at("agg", "C"), {
      new: [1, 0],                          // GRAY's $10
      gone: [1, 1],                         // FOX
      changed: [2, 2],                      // BAKER, and CHEN from $50 to $250
      unchanged: [1, 1],                    // ADAMS
      "moved: cents + count + date": [1, 1],
      "moved: cents + count": [1, 1],
    });
    assert.deepEqual(at("agg", "M"), {
      new: [1, 1],                          // ZHOU
      gone: [0, 0],
      changed: [1, 0],                      // EVANS's date, $20
      unchanged: [2, 2],                    // DIAZ, GRAY
      "moved: date": [1, 0],
    });
    assert.deepEqual(at("meta", null), {
      new: [1, 1],                          // ZHOU
      gone: [1, 1],                         // FOX
      changed: [1, 1],                      // DIAZ's employer
      "ordinal only": [5, 4],               // ADAMS, BAKER, CHEN, GRAY; EVANS under the floor
      unchanged: [0, 0],
      "moved: employer": [1, 1],
    });

    // The other way round, new and gone trade places and nothing else moves.
    const back = JSON.parse(run(newer, older, "--json").stdout) as { rows: Row[] };
    const pick = (rows: Row[], file: string, route: string | null, cls: string) =>
      rows.find((x) => x.file === file && x.route === route && x.class === cls && x.moved === null)!.records;
    assert.equal(pick(back.rows, "agg", "C", "gone"), pick(out.rows, "agg", "C", "new"));
    assert.equal(pick(back.rows, "agg", "M", "gone"), pick(out.rows, "agg", "M", "new"));
    assert.equal(pick(back.rows, "agg", "C", "changed"), pick(out.rows, "agg", "C", "changed"));

    // One aggregate against itself: all unchanged.
    const same = JSON.parse(run(newer, newer, "--json").stdout) as { rows: Row[] };
    assert.deepEqual([...new Set(same.rows.filter((x) => x.records > 0).map((x) => x.class))], ["unchanged"]);

    const table = run(older, newer);
    assert.equal(table.status, 0);
    assert.match(table.stdout, /agg C\s+changed\s+2\s+2/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("FIX-1535 the first line names both rules, and two rules over one drop differ by the date alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-agg-diff-"));
  try {
    const rows: FixtureRow[] = [
      { cmte: CAND, name: "DUAL, DEE", amt: 200, dt: "12152025" },
      { cmte: CAND, name: "DUAL, DEE", amt: 200, dt: "06012026" },
      { cmte: CMTE, name: "SOLO, SAM", amt: 300, dt: "04012026" },
    ];
    const text = path.join(dir, "text"), date = path.join(dir, "date");
    await keepInto(text, path.join(dir, "w1"), rows, "Sun, 20 Dec 2026 19:18:23 GMT", "text");
    await keepInto(date, path.join(dir, "w2"), rows, "Sun, 20 Dec 2026 19:18:23 GMT", "date");

    assert.equal(run(text, date).stdout.split("\n")[0], "latest-date rule: older text, newer date (no bound)");
    const out = JSON.parse(run(text, date, "--json").stdout) as { rows: Row[]; latest_date_rule: unknown; latest_date_bound: unknown };
    assert.deepEqual(out.latest_date_rule, { older: "text", newer: "date" });
    assert.deepEqual(out.latest_date_bound, { older: null, newer: null });
    assert.deepEqual(
      out.rows.filter((r) => r.records > 0).map((r) => [r.file, r.route, r.class, r.moved, r.records, r.at_floor]),
      [["agg", "C", "changed", null, 1, 1], ["agg", "C", "changed", "date", 1, 1],
       ["agg", "M", "unchanged", null, 1, 1], ["meta", null, "unchanged", null, 2, 2]],
    );

    // A manifest kept before the field existed was made by the text rule.
    const file = path.join(text, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    delete manifest.latest_date_rule;
    fs.writeFileSync(file, JSON.stringify(manifest));
    assert.equal(run(text, date).stdout.split("\n")[0], "latest-date rule: older text, newer date (no bound)");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("FIX-1535 the first line names the bound, and only the pair dated after it differs from no bound", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-agg-diff-"));
  try {
    const rows: FixtureRow[] = [
      { cmte: CAND, name: "DUAL, DEE", amt: 200, dt: "12152025" },
      { cmte: CAND, name: "DUAL, DEE", amt: 200, dt: "06012026" },
      { cmte: CAND, name: "LATE, LOU", amt: 200, dt: "08072025" },
      { cmte: CAND, name: "LATE, LOU", amt: 200, dt: "01013312" },
    ];
    const open = path.join(dir, "open"), bounded = path.join(dir, "bounded");
    await keepInto(open,    path.join(dir, "w1"), rows, "Sun, 20 Dec 2026 19:18:23 GMT", "date");
    await keepInto(bounded, path.join(dir, "w2"), rows, "Sun, 20 Dec 2026 19:18:23 GMT", "date", "2026-12-20");

    assert.equal(run(open, bounded).stdout.split("\n")[0], "latest-date rule: older date (no bound), newer date (none after 2026-12-20)");
    const out = JSON.parse(run(open, bounded, "--json").stdout) as { rows: Row[]; latest_date_bound: unknown };
    assert.deepEqual(out.latest_date_bound, { older: null, newer: "2026-12-20" });
    assert.deepEqual(
      out.rows.filter((r) => r.records > 0).map((r) => [r.file, r.route, r.class, r.moved, r.records, r.at_floor]),
      [["agg", "C", "changed", null, 1, 1], ["agg", "C", "unchanged", null, 1, 1],
       ["agg", "C", "changed", "date", 1, 1], ["meta", null, "unchanged", null, 2, 2]],
    );
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("nothing kept yet: a missing or an empty dir prints no rows and exits 0", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-agg-diff-"));
  try {
    const kept = path.join(dir, "kept"), empty = path.join(dir, "empty");
    fs.mkdirSync(empty);
    await keepInto(kept, path.join(dir, "w"), OLDER, "Sun, 13 Dec 2026 18:54:43 GMT");
    for (const older of [empty, path.join(dir, "absent")]) {
      const j = run(older, kept, "--json");
      assert.equal(j.status, 0, j.stderr);
      assert.deepEqual(JSON.parse(j.stdout).rows, []);
      const t = run(older, kept);
      assert.equal(t.status, 0);
      assert.match(t.stdout, /nothing to compare/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a manifest kept before version 2, with no writer_version, is read the same", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-agg-diff-"));
  try {
    const older = path.join(dir, "older"), newer = path.join(dir, "newer");
    await keepInto(older, path.join(dir, "w1"), OLDER, "Sun, 13 Dec 2026 18:54:43 GMT");
    await keepInto(newer, path.join(dir, "w2"), NEWER, "Sun, 20 Dec 2026 19:18:23 GMT");
    const both = run(older, newer, "--json");
    const file = path.join(older, "manifest.json");
    const { writer_version, ...v1 } = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual([v1.manifest_version, writer_version], [2, 1]);
    fs.writeFileSync(file, JSON.stringify({ ...v1, manifest_version: 1 }));
    assert.deepEqual(run(older, newer, "--json"), both);
    assert.equal(both.status, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a format the script does not know is refused, not misread", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "civitics-agg-diff-"));
  try {
    const kept = path.join(dir, "kept");
    await keepInto(kept, path.join(dir, "w"), OLDER, "Sun, 13 Dec 2026 18:54:43 GMT");
    const file = path.join(kept, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    manifest.record_format.version = 2;
    fs.writeFileSync(file, JSON.stringify(manifest));
    const r = run(kept, kept, "--json");
    assert.equal(r.status, 1);
    assert.match(r.stderr, /record format 2/);
    assert.equal(run(kept).status, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
