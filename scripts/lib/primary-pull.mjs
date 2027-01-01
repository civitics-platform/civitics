// scripts/lib/primary-pull.mjs — the primary checkout's guarded catch-up pull,
// `git pull --ff-only origin main` (FIX-1345 D8). It stood inside
// scripts/session-check.mjs until cc-533; the CC runner makes the same pull when
// a run has landed, so both call this. scripts/test-session-check.mjs pins every
// guard through the real session:check.
//
// `git(...args)` runs git in the checkout and returns { ok, out, err }, trimmed.
// It is handed in, so a caller decides its folder and its time limit.

import { resolve } from "node:path";

/** How HEAD stands against origin/main, as this clone last had it; null when git cannot say. */
export function trunkDistance(git) {
  const counts = git("rev-list", "--left-right", "--count", "origin/main...HEAD");
  if (!counts.ok) return null;
  const [behind, ahead] = counts.out.split(/\s+/).map((n) => parseInt(n, 10));
  return { behind, ahead, branch: git("rev-parse", "--abbrev-ref", "HEAD").out };
}

/**
 * Pull, when every guard holds: the primary checkout and no linked worktree, the
 * fetch went through, on `main`, nothing local ahead, behind, and a clean tree.
 *
 * Returns { pulled, line, attention }. `line` says what was done or why not, and
 * is null in a linked worktree. `attention` is set when it should have pulled and
 * could not.
 */
export function catchUpPrimary({ git, cwd, behind, ahead, branch, fetched = true, noPull = false }) {
  // An absolute, comparable form of `git rev-parse <flag>` (it may answer ".git").
  const gitPath = (flag) => {
    const r = git("rev-parse", flag);
    if (!r.ok || !r.out) return null;
    const p = resolve(cwd, r.out).replace(/\\/g, "/");
    return process.platform === "win32" ? p.toLowerCase() : p;
  };
  const not = (why) => ({ pulled: false, line: `primary NOT pulled: ${why}`, attention: null });

  const gitDir = gitPath("--git-dir");
  const commonDir = gitPath("--git-common-dir");
  if (!gitDir || !commonDir || gitDir !== commonDir) return { pulled: false, line: null, attention: null };
  if (!fetched) return not("git fetch failed");
  if (branch !== "main") return not(`on ${branch}, not main`);
  if (ahead > 0) return not(`${ahead} local commit(s) ahead of origin/main`);
  if (behind === 0) return { pulled: false, line: "primary: up to date", attention: null };
  const status = git("status", "--porcelain");
  const dirty = status.ok ? status.out.split("\n").filter(Boolean).length : null;
  if (dirty !== 0) {
    const r = not(dirty === null ? "git status failed" : `${dirty} uncommitted path(s)`);
    return { ...r, attention: `${r.line} — main is ${behind} behind origin/main` };
  }
  if (noPull) return { pulled: false, line: `primary: would pull ${behind} commit(s) — skipped (--no-pull)`, attention: null };
  const before = git("rev-parse", "HEAD").out;
  const pulled = git("pull", "--ff-only", "--quiet", "origin", "main");
  if (!pulled.ok) {
    const r = not(`git pull --ff-only failed — ${(pulled.err || pulled.out).split("\n")[0]}`);
    return { ...r, attention: r.line };
  }
  const after = git("rev-parse", "HEAD").out;
  const n = git("rev-list", "--count", `${before}..${after}`).out;
  return { pulled: true, line: `primary: pulled ${n} commit(s) → ${after.slice(0, 8)}`, attention: null };
}
