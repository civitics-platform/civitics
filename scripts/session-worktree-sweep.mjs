#!/usr/bin/env node
// scripts/session-worktree-sweep.mjs — the worktrees finished runs left behind,
// classed, and (with --apply) torn down. FIX-1593, cc-527.
//
//   pnpm session:worktree:sweep            dry run: one table, nothing removed
//   pnpm session:worktree:sweep --apply    tear down the finished ones; from the
//                                          primary checkout only
//
// Why it exists: Claude Code tells a session that has moved into its worktree
// not to return to the primary checkout, and the teardown has to start outside
// the tree. So a /cc run cannot clear its own; the next run clears it, before it
// makes its own (.claude/commands/cc.md Step 2).
//
// Removed, by `session:worktree:done <slot>`: a tree that is all of
//   landed   scripts/lib/branch-class.mjs says ancestor or patch-equal
//   unnamed  no cc-<n>.running marker names its slot
//   clean    `git status --porcelain` prints nothing
//   used     its branch has had a commit. A tree just made for a run that has
//            not written its marker yet is an ancestor of main and clean too.
//   ours     it sits at <worktrees>/fix-<slot>, on feature/fix-<slot>, unlocked
//
// Everything else is kept, with the reason beside it. A folder under the
// worktrees root that git does not list is printed as `orphan dir` and left
// alone.
//
// Dependency-free Node, like its siblings.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyBranches, DELETABLE, defaultPromptsDir, finalClass, markerBranches, readRunningMarkers } from "./lib/branch-class.mjs";
import { parseWorktreeList, slotPaths, slotRoot } from "./session-worktree.mjs";

const DONE = join(dirname(fileURLToPath(import.meta.url)), "session-worktree.mjs");
const samePath = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

function git(...args) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

/** Whether a branch's reflog subjects show work done on it. Pure. */
export const everCommitted = (subjects) => subjects.some((s) => /^(commit|cherry-pick|am|merge)\b/.test(s));

/**
 * One linked tree's class, and why it is kept (null: --apply removes it). Pure.
 *   entry     parseWorktreeList's
 *   slot      <x> of fix-<x>, or null when the tree is not at a slot's path
 *   base      the branch's content class (branch-class.mjs)
 *   marked    a .running marker names it
 *   status    `git status --porcelain`'s text; null when it could not be read
 *   committed everCommitted
 */
export function treeVerdict({ entry, slot, base, marked, status, committed }) {
  const branch = (entry.branch ?? "").replace(/^refs\/heads\//, "");
  const cls = finalClass({ name: branch, live: marked, base });
  let keep = null;
  if (cls === "live") keep = "a .running marker names it";
  else if (cls === "not-ours") keep = branch ? "not a feature/fix-* branch" : "no branch is checked out";
  else if (slot === null || branch !== `feature/fix-${slot}`) keep = "its folder and its branch name different slots";
  else if (entry.locked !== null) keep = "locked";
  else if (entry.prunable !== null) keep = `git calls it prunable; run session:worktree:done ${slot} by hand`;
  else if (!DELETABLE.has(cls)) keep = "holds commits main lacks";
  else if (status === null) keep = "its git status could not be read";
  else if (status !== "") keep = `${status.split(/\r?\n/).length} uncommitted path(s)`;
  else if (!committed) keep = "no commit was ever made on it: it may be a run that is starting";
  return { branch, class: cls, keep };
}

/** Every linked worktree, classed. The primary is not one. */
function readTrees(root) {
  const { base } = slotPaths(root, "x");
  const marked = markerBranches(readRunningMarkers(defaultPromptsDir()));
  const entries = parseWorktreeList(git("worktree", "list", "--porcelain").out).filter((e) => !samePath(e.path, root));
  const names = entries.map((e) => (e.branch ?? "").replace(/^refs\/heads\//, "")).filter(Boolean);
  const { rows } = classifyBranches(process.cwd(), { scopes: ["local"], names });
  const trees = entries.map((entry) => {
    const slot = samePath(dirname(entry.path), base) ? (/^fix-(.+)$/.exec(basename(entry.path))?.[1] ?? null) : null;
    const name = (entry.branch ?? "").replace(/^refs\/heads\//, "");
    const status = git("-C", entry.path, "status", "--porcelain");
    return {
      path: entry.path,
      slot,
      sha: (entry.head ?? "").slice(0, 8),
      ...treeVerdict({
        entry,
        slot,
        base: rows.find((r) => r.name === name)?.base ?? "ahead", // unread is never removable
        marked: marked.has(name) || (slot !== null && marked.has(`feature/fix-${slot}`)),
        status: status.ok ? status.out : null,
        committed: name !== "" && everCommitted(git("reflog", "show", "--format=%gs", `refs/heads/${name}`).out.split(/\r?\n/)),
      }),
    };
  });
  const orphans = existsSync(base)
    ? readdirSync(base, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !entries.some((e) => samePath(e.path, join(base, d.name))))
        .map((d) => join(base, d.name))
    : [];
  return { trees, orphans };
}

function printTable(trees, orphans) {
  const rows = [
    ...trees.map((t) => [basename(t.path), t.sha, t.class, t.keep === null ? (process.argv.includes("--apply") ? "removing" : "would remove") : `kept: ${t.keep}`]),
    ...orphans.map((p) => [basename(p), "", "orphan dir", "left alone: git does not list it"]),
  ];
  if (!rows.length) return console.log("(no linked worktree, and no other folder beside them)");
  const wide = [0, 1, 2].map((c) => Math.max(...rows.map((r) => r[c].length), ["tree", "tip", "class"][c].length));
  for (const r of [["tree", "tip", "class", ""], ...rows]) console.log(r.map((v, c) => (c < 3 ? v.padEnd(wide[c]) : v)).join("  ").trimEnd());
}

function main() {
  const apply = process.argv.includes("--apply");
  const root = slotRoot();
  if (apply && !samePath(git("rev-parse", "--show-toplevel").out, root)) {
    console.error(`[worktree:sweep] ✗ --apply runs from the primary checkout only (${root}). Nothing was removed.`);
    process.exit(1);
  }
  const fetched = git("fetch", "origin", "--prune", "--quiet");
  if (!fetched.ok) {
    console.error(`[worktree:sweep] ⚠ git fetch failed: ${fetched.err.split("\n")[0]}`);
    if (apply) {
      console.error("[worktree:sweep] ✗ --apply refused: the classes would be read against an old main.");
      process.exit(1);
    }
  }

  const { trees, orphans } = readTrees(root);
  printTable(trees, orphans);
  const gone = trees.filter((t) => t.keep === null);
  console.log(`\n${apply ? "removing" : "would remove"}: ${gone.length} · kept: ${trees.length - gone.length} · orphan dirs: ${orphans.length}`);
  if (!apply) {
    if (gone.length) console.log("dry run — nothing removed. '--apply', from the primary checkout, removes them.");
    return;
  }

  const left = [];
  for (const t of gone) {
    console.log("");
    const r = spawnSync(process.execPath, [DONE, "done", t.slot], { cwd: root, stdio: "inherit" });
    if (r.status !== 0) left.push(t);
  }
  for (const t of left) console.error(`worktree LEFT: ${t.slot} — session:worktree:done did not finish; its reason is above`);
  if (left.length) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main();
