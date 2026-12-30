#!/usr/bin/env node
// scripts/test-cc-stop-hook.mjs — which reports the Stop hook re-verifies (FIX-1592).
//
// The rule is pure (.claude/hooks/lib/run-reports.mjs) and is pinned on git's
// own output lines. Then the REAL hook runs in throwaway repos whose
// scripts/cc-verify.mjs only writes down which numbers it was asked for.
//
// Run:   pnpm cc:stop-hook:test
// Exit:  0 on pass, 1 on fail.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUDGET_MS, MAX_REPORTS, leftLine, pickRunReports } from "../.claude/hooks/lib/run-reports.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "..", ".claude", "hooks", "cc-stop-hook.mjs");

let failed = 0;
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) return console.log(`  ✓ ${label}`);
  failed++;
  console.error(`  ✗ ${label}\n     expected: ${e}\n     actual:   ${a}`);
}

const R = "docs/cc/reports";
const pick = (status, branch) => pickRunReports({ status, branch });

console.log("pickRunReports");
eq("a clean checkout picks nothing", pick("", ""), { check: [], left: 0 });
eq("no input at all picks nothing", pickRunReports(), { check: [], left: 0 });
eq("untracked", pick(`?? ${R}/cc-526.md\n?? ${R}/cc-526.json\n`, ""), { check: [526], left: 0 });
eq("modified in the working tree", pick(` M ${R}/cc-500.md\n`, ""), { check: [500], left: 0 });
eq("staged", pick(`A  ${R}/cc-526.md\nM  ${R}/cc-500.md\n`, ""), { check: [526, 500], left: 0 });
eq("added on the branch", pick("", `A\t${R}/cc-526.md\nA\t${R}/cc-526.json\n`), { check: [526], left: 0 });
eq("only edited on the branch: an older run's claim", pick("", `M\t${R}/cc-400.md\n`), { check: [], left: 0 });
eq("the same report from both reads counts once", pick(` M ${R}/cc-526.md\n`, `A\t${R}/cc-526.md\n`), { check: [526], left: 0 });
eq("a deleted report is not verified", pick(` D ${R}/cc-526.md\n`, `A\t${R}/cc-526.md\n`), { check: [], left: 0 });
eq("other files under reports/ are not reports", pick(`?? ${R}/notes.md\n?? ${R}/cc-5x.md\n?? docs/cc/reports-old/cc-1.md\n`, ""), { check: [], left: 0 });
eq("CRLF lines", pick(`?? ${R}/cc-526.md\r\n`, `A\t${R}/cc-527.md\r\n`), { check: [527, 526], left: 0 });
eq(
  "seven picks: the newest five by number, two left",
  pick([9, 10, 100, 101, 102, 103, 104].map((n) => `?? ${R}/cc-${n}.md`).join("\n"), ""),
  { check: [104, 103, 102, 101, 100], left: 2 },
);
eq("the caps", [MAX_REPORTS, BUDGET_MS], [5, 60_000]);
eq("nothing left, no line", leftLine(0), null);
eq("the line says how many", /^2 more report\(s\)/.test(leftLine(2)), true);

// ── the hook itself ─────────────────────────────────────────────────────────
const roots = [];
const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** A repo on `main` with two landed reports, origin/main at that commit. */
function fixture({ verifyExit = 0 } = {}) {
  const root = mkdtempSync(join(tmpdir(), "cc-stop-hook-"));
  roots.push(root);
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, R), { recursive: true });
  writeFileSync(join(root, "scripts", "fixes-sync.mjs"), "process.exit(0);\n");
  writeFileSync(
    join(root, "scripts", "cc-verify.mjs"),
    `import { appendFileSync } from "node:fs";\nappendFileSync("asked.log", process.argv[2] + "\\n");\nif (${verifyExit}) console.log("FAIL  commits: no such sha");\nprocess.exit(${verifyExit});\n`,
  );
  writeFileSync(join(root, ".gitignore"), "asked.log\n");
  for (const n of [1, 2]) writeFileSync(join(root, R, `cc-${n}.md`), "landed\n");
  git(root, ["init", "-q", "--initial-branch=main"]);
  for (const [k, v] of [["user.email", "t@example.invalid"], ["user.name", "T"], ["commit.gpgsign", "false"], ["core.hooksPath", join(root, "no-hooks")]]) {
    git(root, ["config", k, v]);
  }
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "seed"]);
  git(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  return root;
}
function runHook(root) {
  const res = spawnSync(process.execPath, [HOOK], { cwd: root, encoding: "utf8", input: "{}", timeout: 60_000 });
  const log = join(root, "asked.log");
  return { status: res.status, stderr: res.stderr, asked: existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map(Number) : [] };
}

console.log("cc-stop-hook.mjs");
try {
  let root = fixture();
  let r = runHook(root);
  eq("fresh checkout, every file new: nothing verified, nothing said", [r.status, r.asked, r.stderr], [0, [], ""]);

  git(root, ["switch", "-q", "-c", "feature/x"]);
  writeFileSync(join(root, R, "cc-3.md"), "mine\n");
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "report"]);
  writeFileSync(join(root, R, "cc-4.md"), "untracked\n");
  r = runHook(root);
  eq("the branch's report and the untracked one, not the landed two", [r.status, r.asked], [0, [4, 3]]);

  root = fixture({ verifyExit: 1 });
  writeFileSync(join(root, R, "cc-9.md"), "wrong\n");
  r = runHook(root);
  eq("a FAIL is said and never blocks", [r.status, r.asked, /cc:verify 9 FAILED/.test(r.stderr), /no such sha/.test(r.stderr)], [0, [9], true, true]);

  root = fixture();
  for (const n of [11, 12, 13, 14, 15, 16, 17]) writeFileSync(join(root, R, `cc-${n}.md`), "x\n");
  r = runHook(root);
  eq("seven: five verified, one line for the two left", [r.asked, /2 more report\(s\)/.test(r.stderr)], [[17, 16, 15, 14, 13], true]);
} finally {
  for (const d of roots) rmSync(d, { recursive: true, force: true, maxRetries: 5 });
}

if (failed) {
  console.error(`\ntest-cc-stop-hook: ${failed} failed`);
  process.exit(1);
}
console.log("\ntest-cc-stop-hook: all passed");
