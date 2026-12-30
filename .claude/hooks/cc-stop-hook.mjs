#!/usr/bin/env node
// .claude/hooks/cc-stop-hook.mjs — Stop hook (FIX-1175).
//
// Before CC declares itself done, check two things the tree can settle on its
// own:
//
//   1. `pnpm fixes:check` — done.log in sync with trunk trailers, no off-trunk
//      completion, no checkbox contradicting the derived status.
//   2. `pnpm cc:verify <n>` for every report this checkout changed (git says
//      which: lib/run-reports.mjs, FIX-1592) — so a report whose claims the
//      tree contradicts never reaches the chat unremarked. At most five reports
//      and 60 seconds in all; one line says how many were left.
//
// ── What it does NOT do ─────────────────────────────────────────────────────
// It does not block. It writes what it found to stderr, which Claude Code
// surfaces, and exits 0. A Stop hook that blocks turns every genuine
// "I stopped because the prompt said to stop" into a fight, and the failure it
// is guarding against — a wrong claim in a report — is one a human should see
// rather than one a script should silently retry past. Surfaced, not swallowed;
// surfaced, not enforced.
//
// It is also quiet when there is nothing to say. A hook that prints on every
// stop trains you to ignore it.
//
// Wired from .claude/settings.local.json (the tracked settings file in this
// repo — .claude/settings.json is gitignored, so a hook there would live on one
// machine only).

import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { BUDGET_MS, leftLine, pickRunReports } from "./lib/run-reports.mjs";

const startedAt = Date.now();
const notes = [];
const problems = [];

function run(cmd, timeout = 120000) {
  try {
    return { ok: true, out: execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout }) };
  } catch (e) {
    return { ok: false, timedOut: e.code === "ETIMEDOUT", out: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

/** A git read's stdout, or "" when git cannot answer (no origin/main, say). */
function gitOut(args) {
  const res = run(`git ${args}`, 15000);
  return res.ok ? res.out : "";
}

function repoRoot() {
  try {
    return execSync("git rev-parse --show-toplevel", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

const root = repoRoot();
if (!root) process.exit(0); // not in a repo — nothing to check

// ── 1. fixes:check ──────────────────────────────────────────────────────────
const fc = run(`node "${resolve(root, "scripts/fixes-sync.mjs")}" --check`);
if (!fc.ok) {
  problems.push("fixes:check FAILED — docs/done.log is out of sync with the trailers on trunk,");
  problems.push("or a completion is backed only by off-trunk commits, or a bullet's checkbox");
  problems.push("contradicts the derived status. Run `pnpm fixes:check` for the detail.");
}

// ── 2. cc:verify on the reports this checkout changed ───────────────────────
// Not the ones with a new file time: a fresh worktree stamps every report with
// the time it was made (FIX-1592). A report that is already on origin/main is
// not picked — /cc verified it before it was pushed.
let left = 0;
if (existsSync(resolve(root, "docs/cc/reports"))) {
  const at = `-C "${root}"`;
  const base = gitOut(`${at} merge-base HEAD origin/main`).trim();
  const plan = pickRunReports({
    status: gitOut(`${at} status --porcelain --no-renames -uall -- docs/cc/reports`),
    branch: base ? gitOut(`${at} diff --name-status --no-renames ${base} HEAD -- docs/cc/reports`) : "",
  });
  left = plan.left;
  for (const [i, n] of plan.check.entries()) {
    const remaining = BUDGET_MS - (Date.now() - startedAt);
    const res = remaining > 0 ? run(`node "${resolve(root, "scripts/cc-verify.mjs")}" ${n}`, remaining) : { timedOut: true };
    if (res.timedOut) {
      left += plan.check.length - i; // out of time: unchecked, never "FAILED"
      break;
    }
    if (!res.ok) {
      problems.push(`cc:verify ${n} FAILED — the report claims something the tree contradicts:`);
      for (const line of res.out.split("\n").filter((l) => l.includes("FAIL"))) {
        problems.push(`  ${line.trim()}`);
      }
      problems.push(`  Run \`pnpm cc:verify ${n}\` for the full list.`);
    } else {
      notes.push(`cc:verify ${n} — all claims consistent with the tree.`);
    }
  }
}
const leftNote = leftLine(left);

if (problems.length) {
  process.stderr.write(`\n[cc-stop-hook] ${problems.length} thing(s) to look at before this is done:\n`);
  for (const p of problems) process.stderr.write(`  ${p}\n`);
  if (leftNote) process.stderr.write(`  ${leftNote}\n`);
  process.stderr.write("\n");
} else if (notes.length || leftNote) {
  process.stderr.write(`[cc-stop-hook] ${[...notes, leftNote].filter(Boolean).join(" ")}\n`);
}
// Never blocks. See the header.
process.exit(0);
