/**
 * FIX-1292 R7 — the platform-snapshot route's two halves on separate crons,
 * anchored by source.
 *
 * cc-203 found the half-hour swap-in burst follows the route's FIRING but no
 * Postgres statement in it. R7 asked which half carries it, so for 24 h the
 * usage half (vendor APIs + the alert passes) fired at 7,37 and the status
 * half (writeStatusSnapshot alone) at 22,52, 15 minutes apart. cc-216 read the
 * verdict (B, the status half) and put the single parent entry back. FIX-1411
 * (cc-381) then made the status half hourly. What this pins:
 *
 *   - vercel.json carries the parent hourly at :00 (both halves, in the
 *     pre-split order) and the usage half alone at :30, so the usage write and
 *     the alert passes keep their 30 minutes and the status write runs once an
 *     hour. No entry fires the status half on its own. The 10-minute
 *     gha-dispatch entry for platform-snapshot.yml is a different workflow and
 *     is left alone.
 *   - each half route stays thin: dynamic, maxDuration, and a GET that hands the
 *     request to the shared runner with its half.
 *   - the parent route runs both halves, so the revert is the parent back to
 *     every 30 minutes and the usage entry removed (with the status freshness
 *     pair, snapshot-freshness.ts), and a plain hit behaves as before the split.
 *   - the runner gates each write on the half, and the alert passes read the
 *     usage outcome only (D2).
 *   - FIX-1518 (cc-424): on "both" and "status" the runner waits for second 2
 *     of a minute after the usage write and before the status write; "usage"
 *     never waits. The wait's arithmetic is ./status-start-second.test.ts; the
 *     vercel.json line it leaves alone is the first test here.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(__dirname, "..", "..");
const DIR = join(APP, "app", "api", "cron", "platform-snapshot");
const VERCEL = JSON.parse(readFileSync(join(APP, "vercel.json"), "utf8")) as {
  crons: Array<{ path: string; schedule: string }>;
};

/** A file's code with comments stripped, so prose cannot satisfy or trip an anchor. */
function code(path: string): string {
  assert.ok(existsSync(path), `${path} exists`);
  return readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

test("FIX-1411: vercel.json fires the parent at :00 and the usage half alone at :30; nothing fires the status half alone", () => {
  const at = (p: string) => VERCEL.crons.filter((c) => c.path === p).map((c) => c.schedule);
  assert.deepEqual(at("/api/cron/platform-snapshot"), ["0 * * * *"], "the parent runs both halves, hourly at :00");
  assert.deepEqual(at("/api/cron/platform-snapshot/usage"), ["30 * * * *"], "the usage half alone at :30");
  assert.deepEqual(at("/api/cron/platform-snapshot/status"), [], "the status half has no cron of its own");
  assert.deepEqual(at("/api/cron/gha-dispatch/platform-snapshot"), ["*/10 * * * *"], "the dispatcher is untouched");
});

for (const half of ["usage", "status"] as const) {
  test(`FIX-1292 R7: the ${half} route is thin — dynamic, bounded, and the shared runner with half "${half}"`, () => {
    const c = code(join(DIR, half, "route.ts"));
    assert.match(c, /export const dynamic = "force-dynamic";/);
    assert.match(c, /export const maxDuration = 300;/);
    assert.match(c, /export async function GET\(request: NextRequest\)/);
    assert.match(c, new RegExp(`return runPlatformSnapshot\\(request, \\{ half: "${half}" \\}\\);`));
    assert.doesNotMatch(c, /createAdminClient\(|writePlatformUsageSnapshot|writeStatusSnapshot/, "no work of its own");
  });
}

test("FIX-1292 R7: the parent route still runs both halves", () => {
  const c = code(join(DIR, "route.ts"));
  assert.match(c, /export const dynamic = "force-dynamic";/);
  assert.match(c, /return runPlatformSnapshot\(request, \{ half: "both" \}\);/);
});

test("FIX-1292 R7: the runner gates each write on its half; the alert passes read the usage outcome only", () => {
  const c = code(join(DIR, "_lib", "run-platform-snapshot.ts"));
  assert.match(c, /export type SnapshotHalf = "usage" \| "status" \| "both";/);
  assert.match(c, /export async function runPlatformSnapshot\(\s*request: NextRequest,\s*\{ half \}: \{ half: SnapshotHalf \},?\s*\)/);
  assert.match(c, /authHeader !== expected/);
  assert.match(c, /status: 401/);
  assert.equal((c.match(/createAdminClient\(\{ fetch: noStoreFetch \}\)/g) ?? []).length, 1);
  assert.equal((c.match(/createAdminClient\(/g) ?? []).length, 1);
  assert.match(c, /half !== "status"\s*\?\s*\(await Promise\.allSettled\(\[writePlatformUsageSnapshot\(db\)\]\)\)\[0\]!/);
  assert.match(c, /half !== "usage"\s*\?\s*\(await Promise\.allSettled\(\[writeStatusSnapshot\(db\)\]\)\)\[0\]!/);
  // Every alert pass sits behind a fulfilled usage outcome; none reads the status one.
  assert.equal((c.match(/if \(platformOutcome\?\.status === "fulfilled"/g) ?? []).length, 2);
  assert.doesNotMatch(c, /statusOutcome\.value\.payload/);
});

test("FIX-1518: the status half waits for its start second on both and status only, after the usage write and before the status write", () => {
  const c = code(join(DIR, "_lib", "run-platform-snapshot.ts"));
  assert.match(c, /import \{ STATUS_START_SECOND, waitForStatusStart \} from "@\/lib\/status-start-second";/);
  // One wait, gated so the usage half never reaches it.
  assert.equal((c.match(/waitForStatusStart\(/g) ?? []).length, 1);
  assert.match(c, /const statusStartWaitMs = half !== "usage" \? await waitForStatusStart\(\) : null;/);
  // Order: the usage write, the wait, the status write, then the alert passes.
  const usage = c.search(/writePlatformUsageSnapshot\(db\)/);
  const wait = c.search(/await waitForStatusStart\(\)/);
  const status = c.search(/writeStatusSnapshot\(db\)/);
  const alerts = c.search(/if \(platformOutcome\?\.status === "fulfilled"/);
  assert.ok(usage >= 0, "the usage write is in the runner");
  assert.ok(usage < wait, "the wait follows the usage write");
  assert.ok(wait < status, "the wait precedes the status write");
  assert.ok(status < alerts, "the alert passes still follow the status write");
  // The ack and one log line carry the number.
  assert.match(c, /status_start_wait_ms: statusStartWaitMs,/);
  assert.equal((c.match(/console\.info\(`\[platform-snapshot\] status half waited \$\{statusStartWaitMs\} ms/g) ?? []).length, 1);
  // The wait sits outside writeStatusSnapshot, so query_time_ms does not include it.
  const snap = code(join(APP, "app", "api", "claude", "status", "_lib", "status-snapshot.ts"));
  assert.doesNotMatch(snap, /waitForStatusStart|status-start-second/);
});
