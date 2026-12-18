/**
 * FIX-1521 (cc-431 G5) — the canary's `vacuum_left:<table>` condition, pure.
 * Present, absent, superseded by a later vacuum, a clean stamp, and malformed
 * values; and the one read canary-check.ts makes, by its text.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { classifyVacuumLeft, type VacuumLeftRow } from "./canary-vacuum-left";

const AT = "2026-12-18T04:23:00.116123+00:00";
const stamp = (o: Record<string, unknown> = {}): Record<string, unknown> => ({
  at: AT, job: "odr-mv-vacuum-analyze", rel: "public.official_donor_rollup_mv", n_dead_tup: 27358,
  trigger: 33493.8, pct: 60, line: 20096.28, over: true, relpages: 32784, relallvisible: 32176,
  run_end: "2026-12-18T04:22:59.0+00:00", armed_jobname: "disp-odr-mv-vacuum-analyze-1",
  ...o,
});
const row = (value: unknown, last: string | null = "2026-12-18T04:22:58.9Z", key = "vacuum_left:odr-mv-vacuum-analyze"): VacuumLeftRow =>
  ({ key, value, last_vacuum_any: last });

test("present: an over stamp with no vacuum since `at` is one report finding, keyed by the table", () => {
  const c = classifyVacuumLeft([row(stamp())]);
  assert.equal(c.findings.length, 1);
  assert.deepEqual(c.findings[0], {
    table: "official_donor_rollup_mv",
    severity: 27358,
    detail: `official_donor_rollup_mv: 27358 dead after its vacuum at ${AT}, line 20096.3, trigger 33493.8; 32176/32784 all-visible`,
  });
  assert.equal(c.detail, "1 key(s), 1 over its line");
  // no stats row (a dropped table): still a finding, nothing says it was vacuumed
  assert.equal(classifyVacuumLeft([row(stamp(), null)]).findings.length, 1);
});

test("absent: no key, or a clean stamp, is no condition", () => {
  const none = classifyVacuumLeft([]);
  assert.deepEqual(none.findings, []);
  assert.equal(none.detail, "0 key(s), 0 over its line");
  const clean = classifyVacuumLeft([row(stamp({ over: false, n_dead_tup: 12 }))]);
  assert.deepEqual(clean.findings, []);
  assert.deepEqual(clean.superseded, []);
});

test("superseded: a vacuum of any kind after `at` clears it", () => {
  const c = classifyVacuumLeft([row(stamp(), "2026-12-18T05:00:00Z")]);
  assert.deepEqual(c.findings, []);
  assert.deepEqual(c.superseded, ["vacuum_left:odr-mv-vacuum-analyze"]);
  assert.equal(c.detail, "1 key(s), 0 over its line, 1 superseded by a later vacuum");
  // the dispatched vacuum itself ended before the reap: that is not a later vacuum
  assert.equal(classifyVacuumLeft([row(stamp(), "2026-12-18T04:23:00.000Z")]).findings.length, 1);
});

test("malformed: not an object, no `at`, an `at` that does not parse, `over` not a boolean, no rel or count — listed, never a finding", () => {
  const bad: unknown[] = [
    [true], "over", null, 42,
    stamp({ at: undefined }), stamp({ at: "not a date" }), stamp({ over: "yes" }),
    stamp({ rel: "" }), stamp({ n_dead_tup: "27358" }), stamp({ line: null }),
  ];
  const c = classifyVacuumLeft(bad.map((v, i) => row(v, null, `vacuum_left:k${i}`)));
  assert.deepEqual(c.findings, []);
  assert.equal(c.malformed.length, bad.length);
  assert.match(c.detail, /^10 key\(s\), 0 over its line, 10 unreadable \(vacuum_left:k0, /);
  // one bad key does not hide a good one
  const mixed = classifyVacuumLeft([row([1], null, "vacuum_left:x"), row(stamp())]);
  assert.equal(mixed.findings.length, 1);
  assert.deepEqual(mixed.malformed, ["vacuum_left:x"]);
});

test("canary-check.ts: one direct-pg read joins the keys to pg_stat_user_tables, and the condition is pushed at tier report beside vm_degraded", () => {
  const src = readFileSync(fileURLToPath(new URL("./canary-check.ts", import.meta.url)), "utf8");
  assert.match(src, /FROM public\.pipeline_state ps\s+LEFT JOIN pg_stat_user_tables s\s+ON jsonb_typeof\(ps\.value\) = 'object'\s+AND s\.schemaname \|\| '\.' \|\| s\.relname = ps\.value->>'rel'\s+WHERE ps\.key LIKE 'vacuum\\\\_left:%'/);
  const vm = src.indexOf("`vm_degraded:${t}`, \"escalate\"");
  const vl = src.indexOf("push(`vacuum_left:${f.table}`, \"report\", f.severity, f.detail);");
  assert.ok(vm > 0 && vl > vm, "beside the vm_degraded block, after it");
  assert.ok(vl < src.indexOf("for (const r of rollups) {", vm), "before the rollups");
});
