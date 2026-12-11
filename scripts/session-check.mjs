#!/usr/bin/env node
// scripts/session-check.mjs — start-of-session reconciliation.
//
// Run FIRST each session (`pnpm session:check`), before `pnpm fixes:sync`.
// It fetches and reports, and makes ONE write: on the PRIMARY checkout it
// runs `git pull --ff-only origin main` (FIX-1345 D8) — the one git write
// CLAUDE.md §Deployment already allows there. Every guard must hold, or it
// only reports what it would have done:
//   (i)   cwd is the primary checkout, not a linked worktree (--git-dir ==
//         --git-common-dir); in a worktree it prints no `primary` line at all
//   (ii)  the branch is `main`
//   (iii) `git status --porcelain` is empty — a dirty tree prints
//         `primary NOT pulled: N uncommitted path(s)` under ATTENTION
//   (iv)  main is strictly BEHIND origin/main, nothing local-ahead (ahead > 0
//         is the stranded-work signal below, never a pull)
// plus: the fetch succeeded, and `--no-pull` was not passed. Its job is to
// surface stranded work in the first seconds of a session: the failure mode
// that let a PR sit unmerged while `fixes:sync` recorded its FIXes as shipped
// (FIX-461), and any stray worktree/branch left by a parallel session.
//
// Reports:
//   1. main vs origin/main ahead/behind (after a quiet `git fetch origin`),
//      and the primary's guarded pull
//   2. every worktree and the branch it is on
//   3. branches not yet merged into origin/main  ← the stranded-work signal,
//      plus one count line of landed leftovers and the sweep's command (cc-398)
//   4. open PRs via `gh` (degrades gracefully if gh is absent/unauthenticated)
//   5. latest tests.yml run on main  ← the red-CI signal (FIX-794)
//   6. supabase CLI version vs the pinned sentinel (FIX-530)
//   7. `pnpm fixes:check` result
//  7b. derived FIX status — open count, closed in the last 7 days, reopened
//      (FIX-1016: docs/FIXES.md no longer carries a checkbox, so this is the
//      glance that replaces reading one off the markdown)
//   8. an OK / ⚠ ATTENTION summary so strays are obvious at a glance
//
// Matches the dependency-free `scripts/*.mjs` Node convention so it runs the
// same in PowerShell, Git Bash, and CI.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { classifyBranches, defaultPromptsDir } from "./lib/branch-class.mjs";

const attention = [];
const NO_PULL = process.argv.includes("--no-pull");

// Run a command, capture stdout/stderr, never throw. Returns { ok, out, err }.
function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    // git is a real .exe (no shell needed); pnpm/gh are .cmd shims that do.
    // Scoping shell to non-git avoids Node's DEP0190 warning on every git call.
    shell: process.platform === "win32" && cmd !== "git",
    ...opts,
  });
  return {
    ok: !res.error && res.status === 0,
    status: res.status,
    out: (res.stdout || "").trim(),
    err: (res.stderr || "").trim(),
    launchFailed: Boolean(res.error),
  };
}

function git(...args) {
  return run("git", args);
}

function section(title) {
  console.log(`\n── ${title} ${"─".repeat(Math.max(0, 56 - title.length))}`);
}

// An absolute, comparable form of `git rev-parse <flag>` (it may answer ".git").
function gitPath(flag) {
  const r = git("rev-parse", flag);
  if (!r.ok || !r.out) return null;
  const p = resolve(process.cwd(), r.out).replace(/\\/g, "/");
  return process.platform === "win32" ? p.toLowerCase() : p;
}

// FIX-1345 D8 — the guarded catch-up pull (see the header for the guards).
// Returns true when it pulled; otherwise it has said why not.
function catchUpPrimary({ behind, ahead, branch }) {
  const gitDir = gitPath("--git-dir");
  const commonDir = gitPath("--git-common-dir");
  if (!gitDir || !commonDir || gitDir !== commonDir) return false; // (i) a worktree: no line
  if (!fetched.ok) {
    console.log("primary NOT pulled: git fetch failed");
    return false;
  }
  if (branch !== "main") {
    console.log(`primary NOT pulled: on ${branch}, not main`); // (ii)
    return false;
  }
  if (ahead > 0) {
    console.log(`primary NOT pulled: ${ahead} local commit(s) ahead of origin/main`); // (iv)
    return false;
  }
  if (behind === 0) {
    console.log("primary: up to date");
    return false;
  }
  const status = git("status", "--porcelain");
  const dirty = status.ok ? status.out.split("\n").filter(Boolean).length : null;
  if (dirty !== 0) {
    const why = dirty === null ? "git status failed" : `${dirty} uncommitted path(s)`; // (iii)
    console.log(`primary NOT pulled: ${why}`);
    attention.push(`primary NOT pulled: ${why} — main is ${behind} behind origin/main`);
    return false;
  }
  if (NO_PULL) {
    console.log(`primary: would pull ${behind} commit(s) — skipped (--no-pull)`);
    return false;
  }
  const before = git("rev-parse", "HEAD").out;
  const pulled = git("pull", "--ff-only", "--quiet", "origin", "main");
  if (!pulled.ok) {
    const why = (pulled.err || pulled.out).split("\n")[0];
    console.log(`primary NOT pulled: git pull --ff-only failed — ${why}`);
    attention.push(`primary NOT pulled: git pull --ff-only failed — ${why}`);
    return false;
  }
  const after = git("rev-parse", "HEAD").out;
  const n = git("rev-list", "--count", `${before}..${after}`).out;
  console.log(`primary: pulled ${n} commit(s) → ${after.slice(0, 8)}`);
  return true;
}

// ── 1. fetch + ahead/behind ──────────────────────────────────────────────
section("Fetch + main vs origin/main");
const fetched = git("fetch", "origin", "--quiet");
if (!fetched.ok) {
  console.log("⚠ git fetch origin failed — reporting against possibly-stale refs.");
  if (fetched.err) console.log(`  ${fetched.err.split("\n")[0]}`);
  attention.push("git fetch failed (offline or auth?) — ahead/behind may be stale");
}

const hasOriginMain = git("rev-parse", "--verify", "--quiet", "origin/main").ok;
if (!hasOriginMain) {
  console.log("⚠ origin/main not found — cannot compute ahead/behind.");
  attention.push("origin/main missing");
} else {
  const counts = git("rev-list", "--left-right", "--count", "origin/main...HEAD");
  if (counts.ok) {
    const [behind, ahead] = counts.out.split(/\s+/).map((n) => parseInt(n, 10));
    const branch = git("rev-parse", "--abbrev-ref", "HEAD").out;
    console.log(`HEAD (${branch}): ${ahead} ahead, ${behind} behind origin/main`);
    if (ahead > 0) attention.push(`local HEAD is ${ahead} commit(s) ahead of origin/main (unpushed)`);
    const pulled = catchUpPrimary({ behind, ahead, branch });
    if (behind > 0 && !pulled) console.log(`  → 'git pull --ff-only' to catch up.`);
  }
}

// ── 2. worktrees ─────────────────────────────────────────────────────────
section("Worktrees");
const wt = git("worktree", "list");
console.log(wt.out || "(none)");
const wtLines = wt.out.split("\n").filter(Boolean);
if (wtLines.length > 1) {
  console.log(`  → ${wtLines.length - 1} added worktree(s) beyond the primary checkout.`);
}

// ── 3. unmerged branches (the stranded-work signal) ──────────────────────
section("Branches NOT merged into origin/main");
if (hasOriginMain) {
  const nm = git("branch", "-a", "--no-merged", "origin/main");
  const branches = nm.out
    .split("\n")
    .map((l) => l.replace(/^[*+]?\s*/, "").trim())
    .filter(Boolean)
    .filter((b) => !/\/?main$/.test(b) && !/\bHEAD\b/.test(b) && !b.includes("-> "));
  if (branches.length === 0) {
    console.log("(none — all branches merged)");
  } else {
    for (const b of branches) console.log(`  • ${b}`);
    attention.push(`${branches.length} branch(es) not merged into origin/main — stranded work?`);
  }
  // cc-398 B6, in the form read 3's STOP row set: the full classifier (one
  // `git cherry` per non-ancestor) took 14.2 s over 111 refs, so this section
  // keeps the ancestry test above and adds one count line. The landed
  // leftovers — ancestors of origin/main that no worktree or `.running` marker
  // holds — are not attention items; the sweep deletes them, and classes the
  // rebased-and-landed (`patch-equal`) branches among those listed above.
  try {
    const { rows } = classifyBranches(process.cwd(), { cherry: false, promptsDir: defaultPromptsDir() });
    const landed = rows.filter((r) => r.class === "ancestor");
    const nRemote = landed.filter((r) => r.scope === "remote").length;
    console.log(
      `landed leftovers: ${landed.length} branch(es) whose every commit is on origin/main ` +
        `(${nRemote} on origin, ${landed.length - nRemote} local) — 'pnpm session:branches:sweep' lists them ` +
        `with the rebased-and-landed ones above; '--apply' deletes both`,
    );
  } catch (e) {
    console.log(`landed leftovers: (could not classify: ${e.message})`);
  }
} else {
  console.log("(skipped — origin/main missing)");
}

// ── 4. open PRs ──────────────────────────────────────────────────────────
section("Open PRs (gh)");
const ghVersion = run("gh", ["--version"]);
if (ghVersion.launchFailed || !ghVersion.ok) {
  console.log("(gh not available — skipping PR check)");
} else {
  const prs = run("gh", ["pr", "list", "--state", "open"]);
  if (!prs.ok) {
    console.log("(gh present but `gh pr list` failed — not authenticated or no remote?)");
    if (prs.err) console.log(`  ${prs.err.split("\n")[0]}`);
  } else if (!prs.out) {
    console.log("(no open PRs)");
  } else {
    console.log(prs.out);
    attention.push(`open PR(s) exist — confirm none are stranded vs done.log`);
  }
}

// ── 5. latest tests.yml run on main (FIX-794) ────────────────────────────
// The FIX-793 typecheck breakage sat red on main for 3 runs (~21h): the gate
// fired correctly but nothing pulls CI status into the session loop (no
// branch protection, no failure notifications). WARN only, never block;
// degrades silently when gh is absent/unauthenticated.
section("Latest tests.yml run on main (FIX-794)");
if (ghVersion.launchFailed || !ghVersion.ok) {
  console.log("(gh not available — skipping CI check)");
} else {
  const ci = run("gh", [
    "run", "list", "--workflow", "tests.yml", "--branch", "main", "--limit", "1",
    "--json", "status,conclusion,displayTitle,headSha,url",
  ]);
  let latestRun = null;
  let probeOk = ci.ok;
  if (ci.ok) {
    try {
      latestRun = JSON.parse(ci.out)[0] ?? null;
    } catch {
      probeOk = false;
    }
  }
  if (!probeOk) {
    console.log("(gh present but `gh run list` failed — not authenticated or no remote?)");
    if (ci.err) console.log(`  ${ci.err.split("\n")[0]}`);
  } else if (!latestRun) {
    console.log("(no tests.yml runs found on main)");
  } else {
    const sha = (latestRun.headSha || "").slice(0, 8);
    const title = latestRun.displayTitle || "(untitled)";
    if (latestRun.status !== "completed") {
      console.log(`… ${latestRun.status} — ${sha} ${title}`);
      console.log(`  ${latestRun.url}`);
    } else if (latestRun.conclusion === "success") {
      console.log(`✓ success — ${sha} ${title}`);
    } else {
      console.log(`⚠ ${latestRun.conclusion} — ${sha} ${title}`);
      console.log(`  ${latestRun.url}`);
      attention.push(
        `latest tests.yml run on main is ${latestRun.conclusion} — fix CI before riding new work on it`,
      );
    }
  }
}

// ── 6. supabase CLI version vs pinned sentinel (FIX-530) ─────────────────
// The active CLI is a standalone exe (manual install — never self-updates);
// the sentinel at supabase/.cli-version is the project's expected version. A
// silent CLI bump once shipped a bundled PG17 image against a PG15 volume and
// crash-looped local (multi-hour recovery, 2026-06-08). WARN only, never block.
section("Supabase CLI version (FIX-530 sentinel)");
let pinnedCli = null;
try {
  pinnedCli = readFileSync(new URL("../supabase/.cli-version", import.meta.url), "utf8").trim();
} catch {
  /* sentinel absent — skip below */
}
if (!pinnedCli) {
  console.log("(supabase/.cli-version sentinel missing — skipping)");
} else {
  const ver = run("supabase", ["--version"]);
  // First semver-looking line; the CLI appends an update-nag line on stderr.
  const installedCli = (ver.out + "\n" + ver.err)
    .split("\n")
    .map((l) => l.trim())
    .find((l) => /^\d+\.\d+\.\d+$/.test(l));
  if (ver.launchFailed || !installedCli) {
    console.log("(supabase CLI not found on PATH — skipping)");
  } else if (installedCli === pinnedCli) {
    console.log(`✓ supabase CLI ${installedCli} matches pinned ${pinnedCli}`);
  } else {
    console.log(`⚠ supabase CLI ${installedCli} ≠ pinned ${pinnedCli} (supabase/.cli-version)`);
    console.log("  → intentional upgrade? Check bundled PG image major vs config.toml");
    console.log("    major_version FIRST, then update the sentinel + root devDependency.");
    attention.push(`supabase CLI ${installedCli} ≠ pinned ${pinnedCli} — see supabase/.cli-version`);
  }
}

// ── 7. fixes:check ───────────────────────────────────────────────────────
section("fixes:check");
const fc = run("pnpm", ["fixes:check"]);
if (fc.out) console.log(fc.out);
if (fc.err) console.log(fc.err);
if (!fc.ok) attention.push("pnpm fixes:check FAILED — done.log out of sync with trailers");

// ── 7b. FIX status (FIX-1016) ────────────────────────────────────────────
// docs/FIXES.md no longer carries a checkbox, so "how many are open / what
// closed / what came back" cannot be read off the markdown at a glance any
// more. Status derives from docs/done.log; this is the glance that replaces it.
// Read-only, dependency-free, and degrades to a note if the files are missing.
section("FIX status (derived from done.log)");
try {
  const { readFileSync: readF, existsSync: exists } = await import("node:fs");
  const { resolve: res } = await import("node:path");
  const { parseDoneLog, deriveStatus } = await import("./lib/fix-status.mjs");
  const { walkFixBullets, titleOf } = await import("./lib/fixes-md.mjs");

  const root = git("rev-parse", "--show-toplevel").out;
  const donePath = res(root, "docs/done.log");
  const fixesPath = res(root, "docs/FIXES.md");
  if (!exists(donePath) || !exists(fixesPath)) {
    console.log("(docs/done.log or docs/FIXES.md missing — skipping)");
  } else {
    const rows = parseDoneLog(readF(donePath, "utf8"));
    const status = deriveStatus(rows);
    const bullets = walkFixBullets(readF(fixesPath, "utf8")).filter((b) => b.id);
    const openBullets = bullets.filter((b) => (status.get(b.id)?.status ?? "open") === "open");
    console.log(
      `${openBullets.length} open of ${bullets.length} live bullets ` +
        `(${status.size} ids in done.log) — 'pnpm fixes:status' to list`,
    );

    // Closed in the last 7 days. "Since the last session" is not knowable — a
    // session boundary leaves no record — so a fixed window is the honest
    // approximation rather than a guess dressed up as one.
    const cutoff = new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10);
    const recent = [...status.entries()]
      .filter(([, v]) => v.status === "closed" && v.lastRow.date >= cutoff)
      .sort((a, b) => a[1].lastRow.date.localeCompare(b[1].lastRow.date));
    console.log(`closed since ${cutoff}: ${recent.length}`);
    for (const [id, v] of recent.slice(-8)) {
      console.log(`  ${v.lastRow.date}  ${id.padEnd(9)} ${v.lastRow.sha.padEnd(9)} ${v.lastRow.verified}`);
    }
    if (recent.length > 8) console.log(`  …and ${recent.length - 8} more`);

    // Reopened ids are the ones most likely to be mistaken for done — they have
    // a completion row in the log and reappear only because a LATER row undid
    // it. Always list them in full.
    const reopened = [...status.entries()].filter(([, v]) => v.status === "open" && v.lastRow.sha === "reopen");
    if (reopened.length === 0) {
      console.log("reopened: (none)");
    } else {
      console.log(`reopened (${reopened.length}) — closed once, open again:`);
      const titles = new Map(bullets.map((b) => [b.id, titleOf(b.rest)]));
      for (const [id, v] of reopened) {
        console.log(`  ${v.lastRow.date}  ${id.padEnd(9)} ${titles.get(id) ?? "(archived)"}`);
      }
      attention.push(`${reopened.length} FIX(es) are reopened — see 'pnpm fixes:status --open'`);
    }
  }
} catch (e) {
  console.log(`(could not derive FIX status: ${e.message})`);
}

// ── 8. summary ───────────────────────────────────────────────────────────
section("Summary");
if (attention.length === 0) {
  console.log("✓ OK — tree is tidy. No stranded work detected.");
  process.exit(0);
} else {
  console.log("⚠ ATTENTION:");
  for (const a of attention) console.log(`  • ${a}`);
  // A diagnostic: exit 0 so it never blocks a session; the ⚠ banner is the
  // signal. (The pre-push hook is the hard gate.)
  process.exit(0);
}
