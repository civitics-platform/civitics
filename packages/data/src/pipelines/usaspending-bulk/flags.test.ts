/**
 * FIX-1274 / FIX-1291 — parseUsaSpendingFlags(): every dial, the defaults per
 * entry, and the two refusals that keep the clone-rehearsal levers off prod.
 *
 * Runs via:  tsx --test src/pipelines/usaspending-bulk/flags.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import * as path from "node:path";
import {
  parseUsaSpendingFlags,
  UsaSpendingFlagError,
  DEFAULT_BREATHER_S,
  DEFAULT_GATE_WAIT_S,
  MAX_WAIT_S,
} from "./flags";

test("defaults: both categories, gate 1800 s, breather 60 s, keep-archive ON standalone / OFF in CI", () => {
  const s = parseUsaSpendingFlags([], "standalone");
  assert.deepEqual(s, {
    category: "both", categories: ["contracts", "assistance"], force: false,
    maxParts: null, maxMinutes: null, gateWaitS: DEFAULT_GATE_WAIT_S, breatherS: DEFAULT_BREATHER_S,
    keepArchive: true, localArchive: null, workDir: null, requireFolds: false, fullFy: null, acceptGap: false,
    onlyStored: false, witness: 200, records: 1000, undo: true, shard: null, shardKeys: null, allowProd: false,
  });
  assert.equal(DEFAULT_GATE_WAIT_S, 1800);
  assert.equal(DEFAULT_BREATHER_S, 60);

  const ci = parseUsaSpendingFlags(["--allow-prod"], "ci");
  assert.equal(ci.keepArchive, false, "CI runners are ephemeral — nothing to keep");
  assert.deepEqual(ci.categories, ["contracts", "assistance"], "the CI path keeps both");
  assert.equal(ci.allowProd, true);
  assert.equal(ci.undo, false, "a runner's disk goes with it");
});

test("every dial, in both spellings", () => {
  const f = parseUsaSpendingFlags([
    "--category", "contracts", "--max-parts", "2", "--max-minutes=240",
    "--gate-wait-s", "120", "--breather-s=5", "--no-keep-archive", "--force",
  ], "standalone");
  assert.equal(f.category, "contracts");
  assert.deepEqual(f.categories, ["contracts"]);
  assert.equal(f.maxParts, 2);
  assert.equal(f.maxMinutes, 240);
  assert.equal(f.gateWaitS, 120);
  assert.equal(f.breatherS, 5);
  assert.equal(f.keepArchive, false);
  assert.equal(f.force, true);

  // The existing assistance script's spelling.
  assert.deepEqual(parseUsaSpendingFlags(["--category=assistance"], "standalone").categories, ["assistance"]);
  // pnpm's `--` separator is passed through and ignored.
  assert.equal(parseUsaSpendingFlags(["--allow-prod", "--", "--max-minutes", "320"], "ci").maxMinutes, 320);
  // --keep-archive turns it on in CI.
  assert.equal(parseUsaSpendingFlags(["--keep-archive"], "ci").keepArchive, true);
});

test("--gate-wait-s 0 is the gate OFF — local only, refused with --allow-prod", () => {
  assert.equal(parseUsaSpendingFlags(["--gate-wait-s", "0"], "standalone").gateWaitS, 0);
  assert.throws(
    () => parseUsaSpendingFlags(["--gate-wait-s", "0", "--allow-prod"], "standalone"),
    (e: unknown) => e instanceof UsaSpendingFlagError && /local-only/.test(e.message),
  );
  assert.throws(() => parseUsaSpendingFlags(["--allow-prod", "--gate-wait-s=0"], "ci"), UsaSpendingFlagError);
});

test("--local-archive is a dev lever — refused with --allow-prod, needs ONE category, contradicts --force", () => {
  const f = parseUsaSpendingFlags(["--category", "contracts", "--local-archive", "C:/tmp/rehearsal_20261010.zip"], "standalone");
  assert.equal(f.localArchive, "C:/tmp/rehearsal_20261010.zip");
  assert.throws(
    () => parseUsaSpendingFlags(["--category", "contracts", "--local-archive", "x.zip", "--allow-prod"], "standalone"),
    (e: unknown) => e instanceof UsaSpendingFlagError && /dev lever/.test(e.message),
  );
  assert.throws(() => parseUsaSpendingFlags(["--local-archive", "x.zip"], "standalone"), /one category/);
  assert.throws(
    () => parseUsaSpendingFlags(["--category", "contracts", "--local-archive", "x.zip", "--force"], "standalone"),
    /--force/,
  );
});

test("--fy names one Full and goes with neither --force nor --local-archive; --accept-gap is a plain switch", () => {
  const f = parseUsaSpendingFlags(["--category", "contracts", "--fy", "2025", "--allow-prod"], "standalone");
  assert.equal(f.fullFy, 2025);
  assert.equal(f.acceptGap, false);
  assert.equal(parseUsaSpendingFlags(["--accept-gap"], "ci").acceptGap, true);
  assert.throws(() => parseUsaSpendingFlags(["--fy", "2025", "--force"], "standalone"), /--fy names the one Full/);
  assert.throws(() => parseUsaSpendingFlags(["--category", "contracts", "--fy", "2025", "--local-archive", "x.zip"], "standalone"), /--fy names the one Full/);
  assert.throws(() => parseUsaSpendingFlags(["--fy", "2006"], "standalone"), UsaSpendingFlagError);
});

test("--only-stored is for prod too; --shard and --witness 0 are not", () => {
  const f = parseUsaSpendingFlags(["--category", "contracts", "--fy", "2025", "--only-stored", "--allow-prod"], "standalone");
  assert.deepEqual([f.fullFy, f.onlyStored], [2025, true]);
  assert.deepEqual(parseUsaSpendingFlags(["--shard", "7/16", "--shard-keys", "k.txt"], "standalone").shard, { index: 7, of: 16 });
  assert.equal(parseUsaSpendingFlags(["--witness=60"], "standalone").witness, 60);
  assert.throws(() => parseUsaSpendingFlags(["--shard", "7/16", "--allow-prod"], "standalone"), /rehearsal lever/);
  assert.throws(() => parseUsaSpendingFlags(["--witness", "0", "--allow-prod"], "ci"), /refused with --allow-prod/);
  assert.throws(() => parseUsaSpendingFlags(["--shard-keys", "k.txt"], "standalone"), /pass both/);
  for (const bad of ["16/16", "x", "1/0"]) assert.throws(() => parseUsaSpendingFlags(["--shard", bad], "standalone"), UsaSpendingFlagError, bad);
  assert.throws(() => parseUsaSpendingFlags(["--witness", "201"], "standalone"), UsaSpendingFlagError);
  assert.equal(parseUsaSpendingFlags(["--records", "0", "--allow-prod"], "standalone").records, 0, "off is a choice, on prod too");
  assert.throws(() => parseUsaSpendingFlags(["--records", "5001"], "standalone"), UsaSpendingFlagError);
  assert.equal(parseUsaSpendingFlags(["--no-undo"], "standalone").undo, false);
  assert.throws(() => parseUsaSpendingFlags(["--no-undo", "--allow-prod"], "standalone"), /no way back/);
});

test("FIX-1598 --work-dir is an absolute path, for both entries; --require-folds is for a sitting by hand, and not with a zip to fold", () => {
  const folds = path.resolve("folds");
  const f = parseUsaSpendingFlags(["--category", "contracts", "--force", "--work-dir", folds, "--require-folds", "--allow-prod"], "standalone");
  assert.deepEqual([f.workDir, f.requireFolds], [folds, true]);
  assert.equal(parseUsaSpendingFlags([`--work-dir=${folds}`, "--allow-prod"], "ci").workDir, folds);
  for (const bad of ["folds", "./folds", "../folds", ""]) {
    assert.throws(() => parseUsaSpendingFlags([`--work-dir=${bad}`], "standalone"), /expected an absolute path/, JSON.stringify(bad));
  }
  assert.throws(() => parseUsaSpendingFlags(["--work-dir"], "standalone"), /needs a value/);
  assert.throws(() => parseUsaSpendingFlags(["--require-folds"], "ci"), /a CI run folds as it goes/);
  assert.throws(
    () => parseUsaSpendingFlags(["--category", "contracts", "--require-folds", "--local-archive", "x.zip"], "standalone"),
    /--require-folds contradicts it/,
  );
});

test("bad values and unknown flags are errors, not silent defaults", () => {
  const bad: string[][] = [
    ["--category", "grants"],
    ["--max-parts", "0"],
    ["--max-parts", "1.5"],
    ["--max-parts"],
    ["--max-minutes", "-5"],
    ["--max-minutes", "abc"],
    ["--gate-wait-s", String(MAX_WAIT_S + 1)],   // a wait past the reaper's 60 min
    ["--breather-s", "-1"],
    ["--categroy", "contracts"],                 // the typo that would run BOTH on prod
    ["contracts"],
    ["--keep-archive", "--no-keep-archive"],
  ];
  for (const argv of bad) {
    assert.throws(() => parseUsaSpendingFlags(argv, "standalone"), UsaSpendingFlagError, argv.join(" "));
  }
  assert.ok(MAX_WAIT_S < 3600, "both waits stay under reap_stale_sync_log's 60-minute rule");
});
