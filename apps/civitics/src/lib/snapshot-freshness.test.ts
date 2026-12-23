// FIX-1094 regression test — the dashboard's snapshot-age cue.
//
// Both directions are exercised for every state: the cue must stay silent while
// the snapshot is fresh (a cue that fires on healthy data is noise nobody reads)
// and must fire with honest copy once it is not.
//
// FIX-1411 (cc-381) split the thresholds by table when the status half went
// hourly: status_snapshot reads 150 min / 4 h, platform_usage_snapshot keeps
// 75 min / 2 h. Each pair is pinned at its boundaries, and each importer is
// pinned to the pair for the table it reads.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifySnapshotAge,
  formatAge,
  STATUS_SNAPSHOT_AGING_MS,
  STATUS_SNAPSHOT_STALE_MS,
  USAGE_SNAPSHOT_AGING_MS,
  USAGE_SNAPSHOT_STALE_MS,
} from "./snapshot-freshness";

const NOW = Date.UTC(2026, 7, 22, 12, 0, 0);
const MIN = 60_000;
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

describe("the two pairs (FIX-1411)", () => {
  it("status: 150 min aging, 4 h stale — two and three missed hourly ticks", () => {
    assert.equal(STATUS_SNAPSHOT_AGING_MS, 150 * MIN);
    assert.equal(STATUS_SNAPSHOT_STALE_MS, 240 * MIN);
  });

  it("usage: unchanged at 75 min aging, 2 h stale — its cadence did not move", () => {
    assert.equal(USAGE_SNAPSHOT_AGING_MS, 75 * MIN);
    assert.equal(USAGE_SNAPSHOT_STALE_MS, 120 * MIN);
  });

  // FIX-1127 re-tuned both constants together (4 h/45 min → 2 h/75 min) when the
  // tick moved to a Vercel cron at */30. They are only meaningful as a pair: an
  // amber point at or above the stale point would make the amber state
  // unreachable and silently delete the cue.
  it("keeps each amber point strictly below its stale point", () => {
    assert.ok(STATUS_SNAPSHOT_AGING_MS < STATUS_SNAPSHOT_STALE_MS);
    assert.ok(USAGE_SNAPSHOT_AGING_MS < USAGE_SNAPSHOT_STALE_MS);
  });
});

describe("classifySnapshotAge — status", () => {
  it("a 149-minute-old row is fresh and silent — one late hourly tick renders clean", () => {
    for (const ageMs of [0, 61 * MIN, 149 * MIN, STATUS_SNAPSHOT_AGING_MS - 1]) {
      const r = classifySnapshotAge(at(ageMs), NOW, "status");
      assert.equal(r.level, "fresh", `age ${ageMs}`);
      assert.equal(r.label, null, `age ${ageMs}`);
    }
  });

  it("goes amber at 150 min (151 min is aging) and stays amber up to 4 h", () => {
    for (const ageMs of [STATUS_SNAPSHOT_AGING_MS, 151 * MIN, 239 * MIN, STATUS_SNAPSHOT_STALE_MS - 1]) {
      const r = classifySnapshotAge(at(ageMs), NOW, "status");
      assert.equal(r.level, "aging", `age ${ageMs}`);
      assert.match(r.label ?? "", /^snapshot .+ old$/);
    }
  });

  it("goes red at 4 h (241 min is stale) with copy naming the hourly refresh", () => {
    assert.equal(classifySnapshotAge(at(STATUS_SNAPSHOT_STALE_MS), NOW, "status").level, "stale");
    const r = classifySnapshotAge(at(241 * MIN), NOW, "status");
    assert.equal(r.level, "stale");
    assert.equal(r.label, "snapshot 4h 1m old — the hourly refresh has not landed");
  });
});

describe("classifySnapshotAge — usage", () => {
  it("74 min is fresh, 76 min is aging, 121 min is stale", () => {
    assert.equal(classifySnapshotAge(at(74 * MIN), NOW, "usage").level, "fresh");
    assert.equal(classifySnapshotAge(at(USAGE_SNAPSHOT_AGING_MS - 1), NOW, "usage").level, "fresh");
    assert.equal(classifySnapshotAge(at(USAGE_SNAPSHOT_AGING_MS), NOW, "usage").level, "aging");
    assert.equal(classifySnapshotAge(at(76 * MIN), NOW, "usage").level, "aging");
    assert.equal(classifySnapshotAge(at(USAGE_SNAPSHOT_STALE_MS - 1), NOW, "usage").level, "aging");
    const r = classifySnapshotAge(at(121 * MIN), NOW, "usage");
    assert.equal(r.level, "stale");
    assert.equal(r.label, "snapshot 2h 1m old — the 30-min refresh has not landed");
  });
});

describe("classifySnapshotAge — either kind", () => {
  // The failure mode to avoid is a broken timestamp reading as a healthy one.
  it("treats a missing or unparseable timestamp as stale, never fresh", () => {
    for (const kind of ["status", "usage"] as const) {
      for (const bad of [null, undefined, "", "not-a-date"]) {
        const r = classifySnapshotAge(bad, NOW, kind);
        assert.equal(r.level, "stale", `${kind} ${String(bad)}`);
        assert.equal(r.label, "snapshot age unknown");
      }
    }
  });

  // Clock skew between the snapshot writer and the reader is real; a negative
  // age must not render as "-3m old".
  it("clamps a future timestamp to age zero rather than going negative", () => {
    for (const kind of ["status", "usage"] as const) {
      const r = classifySnapshotAge(new Date(NOW + 5 * MIN).toISOString(), NOW, kind);
      assert.equal(r.level, "fresh");
      assert.equal(r.ageMs, 0);
    }
  });
});

// Each reader on the pair for the table it reads. Anchored on code with the
// comments stripped, so prose cannot satisfy or trip a pin.
describe("every importer reads its own table's pair (FIX-1411)", () => {
  const APP = join(__dirname, "..", "..");
  const code = (rel: string): string => {
    const p = join(APP, rel);
    assert.ok(existsSync(p), `${rel} exists`);
    return readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  };

  for (const rel of ["app/api/claude/status/core/route.ts", "app/api/claude/status/quality/route.ts"]) {
    it(`${rel} reads status_snapshot on the status pair`, () => {
      const c = code(rel);
      assert.match(c, /readStatusSnapshot\(db\)/);
      assert.match(c, /< STATUS_SNAPSHOT_STALE_MS;/);
      assert.doesNotMatch(c, /USAGE_SNAPSHOT_/);
    });
  }

  it("app/api/platform/usage/route.ts reads platform_usage_snapshot on the usage pair", () => {
    const c = code("app/api/platform/usage/route.ts");
    assert.match(c, /\.from\("platform_usage_snapshot"\)/);
    assert.match(c, /< USAGE_SNAPSHOT_STALE_MS;/);
    assert.doesNotMatch(c, /STATUS_SNAPSHOT_/);
  });

  it("the dashboard's age cue classifies the status payload as status", () => {
    const c = code("app/dashboard/DashboardClient.tsx");
    assert.match(c, /classifySnapshotAge\(\s*data\.status\.meta\.fetched_at \?\? data\.status\.meta\.timestamp,\s*Date\.now\(\),\s*"status",\s*\)/);
    assert.equal((c.match(/classifySnapshotAge\(/g) ?? []).length, 1, "one cue, on the status snapshot");
  });

  it("no reader is left on the retired shared name", () => {
    for (const rel of [
      "app/api/claude/status/core/route.ts",
      "app/api/claude/status/quality/route.ts",
      "app/api/claude/status/_lib/status-snapshot.ts",
      "app/api/platform/usage/route.ts",
      "app/dashboard/DashboardClient.tsx",
      "app/dashboard/page.tsx",
    ]) {
      assert.doesNotMatch(code(rel), /(?<![A-Z_])SNAPSHOT_(STALE|AGING)_MS/, rel);
    }
  });
});

describe("formatAge", () => {
  it("formats minutes, hours and days coarsely", () => {
    assert.equal(formatAge(0), "0m");
    assert.equal(formatAge(45 * MIN), "45m");
    assert.equal(formatAge(60 * MIN), "1h");
    assert.equal(formatAge(72 * MIN), "1h 12m");
    assert.equal(formatAge(26 * 60 * MIN), "1d 2h");
    assert.equal(formatAge(48 * 60 * MIN), "2d");
  });
});
