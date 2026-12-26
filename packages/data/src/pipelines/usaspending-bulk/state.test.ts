/**
 * FIX-739 / FIX-1298 — DB-backed state transitions for the USASpending bulk
 * pipeline.
 *
 * Pins the pure decision helpers in state.ts: fresh → a cursor in a reduced file
 * → archives done → the baseline, a resume, what discards a record (another list
 * of archives, or the old per-part kind), category isolation, and the one-time
 * legacy file→DB lift. No I/O against a DB.
 *
 * Runs via:  tsx --test src/pipelines/usaspending-bulk/state.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import {
  USASPENDING_STATE_VERSION,
  createEmptyState,
  parseState,
  getBaseline,
  startRun,
  cursorFor,
  setCursor,
  isArchiveDone,
  markArchiveDone,
  completeRun,
  describeState,
  readLegacyBaselines,
  type RunIdentity,
  type UsaSpendingBulkState,
} from "./state";

const NOW = "2026-12-26T12:00:00.000Z";
const FULL  = "FY2026_All_Contracts_Full_20261219.zip";
const DELTA = "FY(All)_All_Contracts_Delta_20261216.zip";
const both: RunIdentity = { runType: "full", archives: [FULL, DELTA] };

/** The row as pipeline_state stores it, read back by the next invocation. */
const reload = (s: UsaSpendingBulkState): UsaSpendingBulkState => {
  const r = parseState(JSON.parse(JSON.stringify(s)));
  assert.ok(r);
  return r;
};

test("FIX-739 parseState accepts v1, rejects garbage / missing / future version", () => {
  assert.ok(parseState(createEmptyState()));
  for (const bad of [null, "x", [], {}, { version: USASPENDING_STATE_VERSION + 1 }]) {
    assert.equal(parseState(bad), null, JSON.stringify(bad));
  }
});

test("a run: a cursor in the reduced file, the archives done one by one, then the baseline", () => {
  let s = createEmptyState();
  assert.equal(getBaseline(s, "contracts"), null, "fresh → run Full");
  assert.deepEqual(startRun(s, "contracts", both, NOW), { resumed: false, abandoned: null });

  setCursor(s, "contracts", { archive: FULL, stamp: "10:1", row: 41_000 }, NOW);
  s = reload(s);   // the kill
  assert.deepEqual(startRun(s, "contracts", both, NOW), { resumed: true, abandoned: null });
  assert.equal(cursorFor(s, "contracts", FULL, "10:1"), 41_000);
  assert.equal(cursorFor(s, "contracts", FULL, "10:2"), 0, "another code version's lines are not these lines");
  assert.equal(cursorFor(s, "contracts", FULL, "11:1"), 0, "nor another size's");
  assert.equal(cursorFor(s, "contracts", DELTA, "10:1"), 0);
  assert.equal(getBaseline(s, "contracts"), null, "an unfinished run is no baseline");

  markArchiveDone(s, "contracts", FULL, NOW);
  s = reload(s);
  assert.deepEqual([isArchiveDone(s, "contracts", FULL), isArchiveDone(s, "contracts", DELTA)], [true, false]);
  assert.equal(s.contracts?.runInProgress?.cursor, null);
  assert.equal(startRun(s, "contracts", both, NOW).resumed, true, "the Full is not read twice");

  markArchiveDone(s, "contracts", DELTA, NOW);
  completeRun(s, "contracts", "full", "20261216", NOW);
  assert.equal(s.contracts?.runInProgress, undefined);
  assert.deepEqual(getBaseline(s, "contracts"), { lastArchiveDate: "20261216", lastRunType: "full", lastRunAt: NOW });
});

test("--fy: a completed run with no baseline of its own leaves ours where it was", () => {
  const s = createEmptyState();
  completeRun(s, "contracts", "delta", "20260924", NOW);
  startRun(s, "contracts", { runType: "full", archives: ["FY2025_All_Contracts_Full_20261216.zip"] }, NOW);
  completeRun(s, "contracts", "full", null, NOW);
  assert.equal(getBaseline(s, "contracts")?.lastArchiveDate, "20260924");
  assert.equal(s.contracts?.runInProgress, undefined);
});

test("another list of archives discards the record and says which", () => {
  const s = createEmptyState();
  startRun(s, "contracts", both, NOW);
  markArchiveDone(s, "contracts", FULL, NOW);
  const next = startRun(s, "contracts", { runType: "delta", archives: [DELTA] }, NOW);
  assert.equal(next.resumed, false);
  assert.match(next.abandoned ?? "", /^a full run of FY2026_All_Contracts_Full_20261219\.zip \+ .*, 1 archive\(s\) done$/);
  assert.equal(isArchiveDone(s, "contracts", FULL), false);
});

test("C1 the old per-part record is discarded, and so is the older fullInProgress key", () => {
  const baseline = { lastArchiveDate: "20260924", lastRunType: "delta", lastRunAt: "t" };
  const perPart = {
    runType: "delta", archiveDate: "20261216", archiveName: DELTA, completedParts: [`${DELTA}::p1.csv`, `${DELTA}::p2.csv`],
    startedAt: "s", updatedAt: "u",
  };
  for (const key of ["runInProgress", "fullInProgress"]) {
    const s = parseState({ version: USASPENDING_STATE_VERSION, contracts: { baseline, [key]: perPart } });
    assert.ok(s);
    const r = startRun(s, "contracts", { runType: "delta", archives: [DELTA] }, NOW);
    assert.equal(r.resumed, false, "its parts hold payments, not totals: nothing of it is done");
    assert.match(r.abandoned ?? "", /per-part record of FY\(All\)_All_Contracts_Delta_20261216\.zip \(2 CSV part\(s\)\)/);
    assert.equal(JSON.stringify(s).includes("completedParts"), false);
    assert.equal(getBaseline(s, "contracts")?.lastArchiveDate, "20260924", "the baseline stays");
  }
});

test("FIX-739 categories are isolated within one state row", () => {
  const s = createEmptyState();
  completeRun(s, "contracts", "full", "20261216", NOW);
  assert.equal(getBaseline(s, "assistance"), null);
  startRun(s, "assistance", { runType: "delta", archives: ["a.zip"] }, NOW);
  assert.equal(getBaseline(s, "contracts")?.lastArchiveDate, "20261216");
  assert.equal(s.contracts?.runInProgress, undefined);
});

test("FIX-739 describeState: fresh, a run and its line, the baseline", () => {
  const s = createEmptyState();
  assert.equal(describeState(s, "contracts"), "contracts=fresh");
  startRun(s, "contracts", both, NOW);
  markArchiveDone(s, "contracts", FULL, NOW);
  setCursor(s, "contracts", { archive: DELTA, stamp: "1:1", row: 7 }, NOW);
  assert.match(describeState(s, "contracts"), /run-in-progress=full 1\/2 archive\(s\) done, line 7 of FY\(All\)/);
  completeRun(s, "contracts", "full", "20261216", NOW);
  assert.match(describeState(s, "contracts"), /baseline=20261216\(full\)/);
});

// ---------------------------------------------------------------------------
// Legacy file → DB lift
// ---------------------------------------------------------------------------

test("FIX-739 readLegacyBaselines lifts only the active env's slice", () => {
  const tmp  = fs.mkdtempSync(path.join(os.tmpdir(), "usasp-state-"));
  const file = path.join(tmp, "state.json");
  try {
    fs.writeFileSync(file, JSON.stringify({
      envs: {
        "db.prod.example:5432": {
          contracts:  { lastArchiveDate: "20260601", lastRunType: "full",  lastRunAt: "t1" },
          assistance: { lastArchiveDate: "20260602", lastRunType: "delta", lastRunAt: "t2" },
        },
        "127.0.0.1:54321": {
          contracts: { lastArchiveDate: "20250101", lastRunType: "full", lastRunAt: "old" },
        },
      },
    }));

    assert.deepEqual(readLegacyBaselines(file, "db.prod.example:5432"), {
      contracts:  { lastArchiveDate: "20260601", lastRunType: "full",  lastRunAt: "t1" },
      assistance: { lastArchiveDate: "20260602", lastRunType: "delta", lastRunAt: "t2" },
    });
    assert.equal(readLegacyBaselines(file, "no.such.host"), null, "unknown env → nothing to lift");
    assert.equal(readLegacyBaselines(path.join(tmp, "missing.json"), "any"), null, "absent file → null");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("FIX-739 readLegacyBaselines falls back to v1 root, then v0 contracts-only root", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usasp-state-"));
  try {
    const v1 = path.join(tmp, "v1.json");
    fs.writeFileSync(v1, JSON.stringify({
      contracts: { lastArchiveDate: "20260501", lastRunType: "full", lastRunAt: "t" },
    }));
    assert.deepEqual(readLegacyBaselines(v1, "whatever"), {
      contracts: { lastArchiveDate: "20260501", lastRunType: "full", lastRunAt: "t" },
    });

    const v0 = path.join(tmp, "v0.json");
    fs.writeFileSync(v0, JSON.stringify({ lastArchiveDate: "20260401", lastRunType: "full", lastRunAt: "t0" }));
    assert.deepEqual(readLegacyBaselines(v0, "whatever"), {
      contracts: { lastArchiveDate: "20260401", lastRunType: "full", lastRunAt: "t0" },
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
