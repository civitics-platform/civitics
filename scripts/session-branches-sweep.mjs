#!/usr/bin/env node
// scripts/session-branches-sweep.mjs — the branches a landed worktree left
// behind, classed, and (with --apply) deleted. cc-398 B4.
//
//   pnpm session:branches:sweep            dry run: one table, nothing deleted
//   pnpm session:branches:sweep --apply    delete the landed ones
//
// After `git fetch origin --prune`, every remote branch but main and every
// local branch but main is classed by scripts/lib/branch-class.mjs:
//
//   ancestor     every commit is on origin/main                 → deleted by --apply
//   patch-equal  pushed for branch CI, rebased, landed: every
//                commit has a patch-equal twin on main           → deleted by --apply
//   ahead        holds a commit main lacks (named below it)      → kept
//   live         a worktree is on it, or a .running marker
//                names its slot                                  → kept
//   not-ours     not a feature/fix-* name                        → kept
//
// --apply deletes the remote ones first, in batches of at most 25 refs a
// `git push origin --delete`, then the local ones with `git branch -D`. Each
// deleted name is printed with its full tip, so it can be pushed back:
//   git push origin <sha>:refs/heads/<name>      git branch <name> <sha>
//
// Why it exists: before cc-398 `session:worktree:done` left every remote
// branch in place, and a prompt's branch-CI push keeps the pre-rebase tip, so
// origin held 72 branches besides main on 2026-12-11 and `session:check`
// listed the rebased-and-landed ones as stranded work. `done` now deletes the
// remote branch itself; this clears what was already there.
//
// Dependency-free Node, like its siblings.

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyBranches, countByClass, DELETABLE, OURS_RE, defaultPromptsDir } from "./lib/branch-class.mjs";

const APPLY = process.argv.includes("--apply");
const BATCH = 25;

function git(...args) {
  const r = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: !r.error && r.status === 0, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

/** What --apply may delete: belt and braces over the classifier. Pure. */
export function deleteSet(rows) {
  return rows.filter((r) => DELETABLE.has(r.class) && r.name !== "main" && OURS_RE.test(r.name) && !r.liveWhy);
}

/** `git push --porcelain` text → {deleted:Set, refused:Map(name → reason)}. Pure. */
export function parsePushPorcelain(text) {
  const deleted = new Set();
  const refused = new Map();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^([-!=* +])\t:?refs\/heads\/(\S+?)(?::refs\/heads\/\S+)?\t(.*)$/.exec(line);
    if (!m) continue;
    if (m[1] === "-") deleted.add(m[2]);
    else if (m[1] === "!") refused.set(m[2], m[3]);
  }
  return { deleted, refused };
}

function pad(s, n) {
  s = String(s);
  return s.length >= n ? s : s + " ".repeat(n - s.length);
}

function printTable(rows) {
  const w = Math.max(6, ...rows.map((r) => r.name.length));
  console.log(`${pad("scope", 6)}  ${pad("branch", w)}  ${pad("tip", 8)}  ${pad("date", 10)}  class`);
  for (const r of rows) {
    const note = r.class === "live" ? `  (${r.liveWhy}; content: ${r.base})`
      : r.class === "not-ours" ? `  (not a worktree's branch; content: ${r.base})`
      : r.error ? `  (${r.error})`
      : r.base === "ahead" && !r.plus.length && r.merges ? `  (${r.merges} merge commit(s) main lacks)`
      : "";
    console.log(`${pad(r.scope, 6)}  ${pad(r.name, w)}  ${r.sha.slice(0, 8)}  ${r.date.slice(0, 10)}  ${r.class}${note}`);
    if (r.base === "ahead") {
      for (const p of r.plus) console.log(`${" ".repeat(6 + 2 + w + 2)}+ ${p.sha.slice(0, 8)} ${p.date.slice(0, 10)} ${p.subject}`);
    }
  }
}

function summary(rows) {
  const fmt = (c) => Object.entries(c).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(" · ") || "none";
  const remote = rows.filter((r) => r.scope === "remote");
  const local = rows.filter((r) => r.scope === "local");
  console.log(`\norigin: ${remote.length} branch(es) besides main — ${fmt(countByClass(remote))}`);
  console.log(`local:  ${local.length} branch(es) besides main — ${fmt(countByClass(local))}`);
}

function main() {
  console.log(`[sweep] git fetch origin --prune ...`);
  const fetched = git("fetch", "origin", "--prune", "--quiet");
  if (!fetched.ok) {
    console.error(`[sweep] ⚠ git fetch failed: ${fetched.err.split("\n")[0]}`);
    if (APPLY) {
      console.error(`[sweep] ✗ --apply refused: classifying stale refs could delete a branch that has moved.`);
      process.exit(1);
    }
    console.error(`[sweep]   dry run continues against the refs as last fetched.`);
  }

  const { rows, trunk, ms } = classifyBranches(process.cwd(), { promptsDir: defaultPromptsDir() });
  const trunkSha = git("rev-parse", "--short=8", trunk).out;
  console.log(`[sweep] ${rows.length} ref(s) classed against ${trunk} (${trunkSha}) in ${(ms / 1000).toFixed(1)} s\n`);
  printTable(rows);
  summary(rows);

  const del = deleteSet(rows);
  const delRemote = del.filter((r) => r.scope === "remote");
  const delLocal = del.filter((r) => r.scope === "local");
  const kept = rows.filter((r) => !del.includes(r));
  console.log(
    `\n${APPLY ? "deleting" : "would delete"}: ${delRemote.length} on origin + ${delLocal.length} local ` +
      `(ancestor ${del.filter((r) => r.class === "ancestor").length} · patch-equal ${del.filter((r) => r.class === "patch-equal").length}); ` +
      `kept: ${kept.length}`,
  );
  if (!APPLY) {
    console.log(`dry run — nothing deleted. 'pnpm session:branches:sweep --apply' deletes the ${del.length} above.`);
    return;
  }

  // ── remote, in batches ────────────────────────────────────────────────────
  const tipOf = new Map(delRemote.map((r) => [r.name, r.sha]));
  const remoteLeft = [];
  for (let i = 0; i < delRemote.length; i += BATCH) {
    const names = delRemote.slice(i, i + BATCH).map((r) => r.name);
    console.log(`\n[sweep] git push origin --delete (batch ${i / BATCH + 1}, ${names.length} ref(s)) ...`);
    const r = spawnSync("git", ["push", "--porcelain", "origin", "--delete", ...names], { encoding: "utf8" });
    const { deleted, refused } = parsePushPorcelain(r.stdout);
    for (const n of names) {
      if (deleted.has(n)) {
        console.log(`  deleted origin/${n} ${tipOf.get(n)}`);
      } else {
        remoteLeft.push(n);
        console.log(`  LEFT    origin/${n} ${tipOf.get(n)} — ${refused.get(n) ?? "not reported deleted"}`);
      }
    }
    if (r.status !== 0) {
      const tail = `${r.stderr || ""}`.trim().split(/\r?\n/).filter(Boolean).slice(-6);
      console.log(`  push exited ${r.status}:`);
      for (const l of tail) console.log(`    ${l}`);
    }
  }

  // ── local ─────────────────────────────────────────────────────────────────
  const localLeft = [];
  if (delLocal.length) console.log(`\n[sweep] git branch -D ...`);
  for (const r of delLocal) {
    const d = git("branch", "-D", r.name);
    if (d.ok) console.log(`  deleted ${r.name} ${r.sha}`);
    else {
      localLeft.push(r.name);
      console.log(`  LEFT    ${r.name} ${r.sha} — ${(d.err || d.out).split("\n")[0]}`);
    }
  }

  console.log(
    `\n[sweep] deleted ${delRemote.length - remoteLeft.length} on origin + ${delLocal.length - localLeft.length} local; ` +
      `left ${remoteLeft.length} on origin + ${localLeft.length} local that were meant to go.`,
  );
  console.log(`[sweep] to restore one: git push origin <sha>:refs/heads/<name>   /   git branch <name> <sha>`);
  if (remoteLeft.length || localLeft.length) process.exit(1);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main();
