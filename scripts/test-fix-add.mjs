#!/usr/bin/env node
// scripts/test-fix-add.mjs
//
// Tiny assertion harness for the fix:add id allocator (scripts/fix-add.mjs).
// Covers the pure, git-free helpers: `markerIds` (FIX-368 markers-only rule),
// `looseIds` (done.log orphan blocking), and `computeNextId` (the FIX-771
// origin/main fold-in + divergence signal, and FIX-1506's unlanded branches
// and worktrees with the two parsers that read them), plus the FIX-1243
// `--lane` check and the lane marker's place on the line. The git-dependent wrapper
// (readOriginMainFixes/allocateNextId) is exercised for real every time
// `pnpm fix:add` runs; this guards the logic that decides the number.
//
// Run:   pnpm fix:add:test
// Exit:  0 on pass, 1 on fail with expected-vs-actual.

import {
  markerIds,
  looseIds,
  computeNextId,
  laneArgProblem,
  parseWorktreePorcelain,
  parseCatFileBatch,
} from "./fix-add.mjs";
import { formatFixBullet, parseFixBullet, bulletFacts } from "./lib/fixes-md.mjs";

const failures = [];
function assertEq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) failures.push(`  ✗ ${label}\n     expected: ${e}\n     actual:   ${a}`);
  else console.log(`  ✓ ${label}`);
}
function assertTrue(label, cond) {
  if (!cond) failures.push(`  ✗ ${label}`);
  else console.log(`  ✓ ${label}`);
}

console.log("markerIds — markers only (FIX-368):");
// A forward-ref [[FIX-999]] and a prose "FIX-998" must NOT count — only the
// canonical <!--id:FIX-NNN--> marker does. This is the exact regression that
// burned FIX-362 under the old loose /FIX-\d{3}/g.
assertEq("ignores [[FIX-NNN]] + prose mentions",
  markerIds("- body [[FIX-999]] refs FIX-998 <!--id:FIX-767-->"), [767]);
assertEq("counts every marker", markerIds("<!--id:FIX-100--> … <!--id:FIX-205-->"), [100, 205]);
assertEq("no markers → []", markerIds("plain text, [[FIX-500]] only"), []);
assertEq("4-digit future-proof", markerIds("<!--id:FIX-1000-->"), [1000]);

console.log("\nlooseIds — done.log real allocations block reuse:");
assertEq("bare + referenced ids", looseIds("FIX-766 | abc123 | note about FIX-700"), [766, 700]);

console.log("\ncomputeNextId — max across every source (FIX-771):");
// origin/main ahead of a stale worktree FIXES.md: origin wins so the id can't
// collide with a concurrent hand-add on main.
assertEq("origin ahead of local wins",
  computeNextId({ fixes: "<!--id:FIX-760-->", origin: "<!--id:FIX-766-->" }),
  { nextId: "FIX-767", localMax: 760, originMax: 766, othersMax: 0, othersMaxAt: -1 });
// Mid-wave worktree: local (with freshly-filed bullets) ahead of origin.
assertEq("local ahead of origin",
  computeNextId({ fixes: "<!--id:FIX-772-->", origin: "<!--id:FIX-766-->" }),
  { nextId: "FIX-773", localMax: 772, originMax: 766, othersMax: 0, othersMaxAt: -1 });
// done.log / archive still block reuse even when FIXES.md is behind them.
assertEq("done.log orphan blocks reuse",
  computeNextId({ fixes: "<!--id:FIX-700-->", done: "FIX-800 | reopen" }).nextId, "FIX-801");
assertEq("archive marker blocks reuse",
  computeNextId({ fixes: "<!--id:FIX-700-->", archive: "<!--id:FIX-850-->" }).nextId, "FIX-851");
// Offline / no-origin degrades to the working tree alone (origin === "").
assertEq("no origin → working tree alone",
  computeNextId({ fixes: "<!--id:FIX-766-->", origin: "" }),
  { nextId: "FIX-767", localMax: 766, originMax: 0, othersMax: 0, othersMaxAt: -1 });
assertEq("empty everything → FIX-001", computeNextId({ fixes: "" }).nextId, "FIX-001");

console.log("\ncomputeNextId — ids filed on a branch or worktree not landed yet (FIX-1506):");
// 2026-12-11: cc-393 drew FIX-1499 while cc-398's worktree already held it.
assertEq("an unlanded id above this tree and origin wins, and says which",
  computeNextId({
    fixes: "<!--id:FIX-1497-->",
    origin: "<!--id:FIX-1498-->",
    others: ["<!--id:FIX-1497-->", "<!--id:FIX-1499-->", ""],
  }),
  { nextId: "FIX-1500", localMax: 1497, originMax: 1498, othersMax: 1499, othersMaxAt: 1 });
assertEq("an unlanded copy at or below origin changes nothing and names nothing",
  computeNextId({ fixes: "<!--id:FIX-1497-->", origin: "<!--id:FIX-1498-->", others: ["<!--id:FIX-1498-->"] }),
  { nextId: "FIX-1499", localMax: 1497, originMax: 1498, othersMax: 1498, othersMaxAt: -1 });
assertEq("the highest of several unlanded copies is the one named",
  computeNextId({ fixes: "<!--id:FIX-10-->", others: ["<!--id:FIX-12-->", "<!--id:FIX-14-->", "<!--id:FIX-13-->"] }).othersMaxAt,
  1);
assertEq("markers only: a [[FIX-NNN]] or prose id on a branch does not consume an id",
  computeNextId({ fixes: "<!--id:FIX-20-->", others: ["see [[FIX-99]] and FIX-98 <!--id:FIX-20-->"] }).nextId,
  "FIX-021");
assertEq("a null or missing copy is skipped",
  computeNextId({ fixes: "<!--id:FIX-5-->", others: [null, undefined] }).nextId, "FIX-006");
assertEq("done.log still outranks every copy",
  computeNextId({ fixes: "<!--id:FIX-5-->", done: "FIX-50 | x", others: ["<!--id:FIX-40-->"] }),
  { nextId: "FIX-051", localMax: 5, originMax: 0, othersMax: 40, othersMaxAt: 0 });

console.log("\nparseWorktreePorcelain — every worktree's path:");
assertEq("three worktrees, a detached one, CRLF",
  parseWorktreePorcelain(
    "worktree C:/repo/App\r\nHEAD abc\r\nbranch refs/heads/main\r\n\r\n" +
      "worktree C:/repo/wt/fix-1\r\nHEAD def\r\nbranch refs/heads/feature/fix-1\r\n\r\n" +
      "worktree C:/repo/wt/detached\r\nHEAD 123\r\ndetached\r\n",
  ),
  ["C:/repo/App", "C:/repo/wt/fix-1", "C:/repo/wt/detached"]);
assertEq("no worktrees → []", parseWorktreePorcelain(""), []);

console.log("\nparseCatFileBatch — one process reads every branch's copy:");
{
  const a = "x <!--id:FIX-7--> é\n"; // a multi-byte character: sizes are bytes
  const b = "<!--id:FIX-9-->";
  const out = Buffer.concat([
    Buffer.from(`aaaa blob ${Buffer.byteLength(a)}\n`), Buffer.from(a), Buffer.from("\n"),
    Buffer.from("main:docs/FIXES.md missing\n"),
    Buffer.from(`bbbb blob ${Buffer.byteLength(b)}\n`), Buffer.from(b), Buffer.from("\n"),
  ]);
  assertEq("blob, missing, blob — in request order, byte-sized",
    parseCatFileBatch(out, ["feature/a:docs/FIXES.md", "main:docs/FIXES.md", "feature/b:docs/FIXES.md"]),
    [
      { name: "feature/a:docs/FIXES.md", text: a },
      { name: "main:docs/FIXES.md", text: null },
      { name: "feature/b:docs/FIXES.md", text: b },
    ]);
  assertEq("a truncated answer returns what it read",
    parseCatFileBatch(Buffer.from(`aaaa blob ${Buffer.byteLength(a)}\n${a}\n`), ["x:docs/FIXES.md", "y:docs/FIXES.md"]).length,
    1);
}

console.log("\n--lane — required, one of the configured lanes (FIX-1243):");
const LANES = ["ops", "fec", "app", "hygiene", "design"];
assertEq("a configured lane passes", laneArgProblem("fec", LANES), null);
assertEq("missing → refused", laneArgProblem(undefined, LANES), "missing --lane");
assertEq("empty → refused", laneArgProblem("", LANES), "missing --lane");
// `bugs` is the board's pseudo-lane for the BUGS section — a bullet cannot name it.
assertTrue("the board-only `bugs` pseudo-lane → refused", laneArgProblem("bugs", LANES)?.includes('got "bugs"'));
assertTrue("an unknown lane → refused, naming the list", laneArgProblem("infra", LANES)?.includes("ops, fec, app, hygiene, design"));

console.log("\nthe lane marker rides the same line, after the id marker:");
const withLane = formatFixBullet({ severity: "🟡", size: "M", title: "t", body: "b.", id: "FIX-1243", lane: "hygiene" });
assertEq("shape", withLane, "- 🟡 M — **t** — b. <!--id:FIX-1243--> <!--lane:hygiene-->");
assertEq("ID_MARKER_RE still reads the id", parseFixBullet(withLane)?.id, "FIX-1243");
assertEq("markerIds counts the id marker only", markerIds(withLane), [1243]);
assertEq("bulletFacts reads the lane marker", bulletFacts(parseFixBullet(withLane).rest).lane_marker, "hygiene");
assertEq("no lane → no second marker",
  formatFixBullet({ severity: "🟡", size: "M", title: "t", body: "b.", id: "FIX-7" }),
  "- 🟡 M — **t** — b. <!--id:FIX-7-->");

if (failures.length) {
  console.error(`\n${failures.length} failure(s):\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("\n✓ All fix-add allocator assertions passed.");
