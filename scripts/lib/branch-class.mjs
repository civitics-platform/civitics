// scripts/lib/branch-class.mjs — one classifier for a branch ref against
// origin/main (cc-398 B1), shared by `session:worktree:done`, `session:check`
// and `session:branches:sweep`.
//
// The classes, for a branch ref against the trunk:
//
//   ancestor     an ancestor of the trunk: every commit on it is on main.
//   patch-equal  not an ancestor, and `git cherry <trunk> <ref>` prints no `+`
//                line: every commit has a patch-equal twin on main. This is
//                the landed branch a prompt pushed for branch CI and then
//                rebased before its `:main` push — the remote keeps the
//                pre-rebase tip.
//   ahead        `git cherry` prints at least one `+` line: a commit main
//                lacks. Also any branch carrying a merge commit main lacks —
//                `git cherry` skips merges (measured, git 2.53), so a merge's
//                conflict resolution would otherwise read as nothing.
//   live         a worktree is on the branch (`git worktree list --porcelain`),
//                or a `cc-<n>.running` marker in the prompts folder names its
//                slot. Wins over the three above.
//   not-ours     the name is not `feature/fix-*`. Never deleted by anything.
//
// Only `ancestor` and `patch-equal` are DELETABLE. A row keeps its content
// class in `base` whatever its `class` is, so a reader can say "live · ahead".
//
// Dependency-free Node, like its siblings.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { loadCcConfig } from "./cc-config.mjs";

export const DELETABLE = new Set(["ancestor", "patch-equal"]);
export const OURS_RE = /^feature\/fix-/;

function gitIn(cwd) {
  return (...args) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return { ok: !r.error && r.status === 0, out: (r.stdout || "").replace(/\s+$/, ""), err: (r.stderr || "").trim() };
  };
}

/** `git cherry -v` text → [{sign, sha, subject}]. Pure. */
export function parseCherry(text) {
  const out = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = /^([+-]) ([0-9a-f]{7,64})(?: (.*))?$/.exec(line.trim());
    if (m) out.push({ sign: m[1], sha: m[2], subject: m[3] ?? "" });
  }
  return out;
}

/**
 * The content class from the ancestry facts. Pure.
 * `cherry` is parseCherry's output (ignored for an ancestor); `merges` counts
 * merge commits on the ref that the trunk lacks; `failed` means a git read
 * failed, which is never read as "safe".
 */
export function contentClass({ isAncestor, cherry = [], merges = 0, failed = false }) {
  if (isAncestor) return "ancestor";
  if (failed) return "ahead";
  if (cherry.some((c) => c.sign === "+")) return "ahead";
  if (merges > 0) return "ahead";
  return "patch-equal";
}

/** The final class: live, then not-ours, then the content class. Pure. */
export function finalClass({ name, live, base }) {
  if (live) return "live";
  if (!OURS_RE.test(name)) return "not-ours";
  return base;
}

/** The branches checked out in any worktree, from `git worktree list --porcelain`. Pure. */
export function worktreeBranches(porcelain) {
  const out = new Set();
  for (const m of String(porcelain ?? "").matchAll(/^branch refs\/heads\/(.+?)\s*$/gm)) out.add(m[1]);
  return out;
}

/**
 * The branches the `cc-<n>.running` markers name. A marker names its slot two
 * ways and both count: the `worktree` it recorded (`…/fix-<slot>` →
 * `feature/fix-<slot>`) and its own number (`feature/fix-cc-<n>`, the slot
 * `/cc` creates). Pure over [{n, body}].
 */
export function markerBranches(markers) {
  const out = new Set();
  for (const { n, body } of markers) {
    if (Number.isFinite(n)) out.add(`feature/fix-cc-${n}`);
    const wt = body && typeof body.worktree === "string" ? body.worktree : "";
    const slot = /^fix-(.+)$/.exec(basename(wt.replace(/[\\/]+$/, "")));
    if (slot) out.add(`feature/fix-${slot[1]}`);
  }
  return out;
}

/** Read every `cc-<n>.running` marker in promptsDir. An unreadable body still names its number. */
export function readRunningMarkers(promptsDir) {
  if (!promptsDir || !existsSync(promptsDir)) return [];
  const markers = [];
  for (const name of readdirSync(promptsDir).filter((x) => /^cc-\d+\.running$/.test(x))) {
    let body = {};
    try {
      body = JSON.parse(readFileSync(resolve(promptsDir, name), "utf8"));
    } catch {
      /* the number alone still names the slot */
    }
    markers.push({ n: Number(/\d+/.exec(name)[0]), name, body });
  }
  return markers;
}

/**
 * The prompts folder as `/cc` resolves it from the current directory
 * (`CIVITICS_CC_PROMPTS_DIR`, then the config); null when it cannot be resolved.
 */
export function defaultPromptsDir() {
  try {
    return loadCcConfig().promptsDir;
  } catch {
    return null;
  }
}

/**
 * Classify branch refs against the trunk. Reads git in `cwd`.
 *
 * opts.scopes   ["remote", "local"] (default both)
 * opts.remote   "origin"
 * opts.trunk    "origin/main"
 * opts.names    restrict to these branch names (e.g. one slot's branch)
 * opts.promptsDir  where the `.running` markers live (null → none)
 * opts.cherry   false → skip `git cherry` (the slow part): a non-ancestor's
 *               `base` is then "unchecked", which is never deletable. The
 *               ancestry and live reads still run. session:check uses this
 *               (cc-398 read 3: the full read of 111 refs took 14.2 s, since
 *               each `git cherry` patch-ids every main commit since its
 *               branch's merge-base).
 *
 * Returns { rows, trunk, ms } — one row per ref, `main` and symbolic refs
 * excluded: { scope, ref, short, name, sha, date, class, base, plus, merges,
 * liveWhy, error }. `plus` lists the `+` commits ({sha, subject, date}).
 */
export function classifyBranches(cwd, opts = {}) {
  const t0 = Date.now();
  const git = gitIn(cwd);
  const remote = opts.remote ?? "origin";
  const trunk = opts.trunk ?? `${remote}/main`;
  const scopes = opts.scopes ?? ["remote", "local"];
  const names = opts.names ? new Set(opts.names) : null;

  const patterns = [];
  if (scopes.includes("remote")) patterns.push(`refs/remotes/${remote}/`);
  if (scopes.includes("local")) patterns.push("refs/heads/");
  const fmt = "%(refname)%09%(objectname)%09%(committerdate:iso-strict)%09%(symref)";
  const all = git("for-each-ref", `--format=${fmt}`, ...patterns);
  if (!all.ok) throw new Error(`git for-each-ref failed: ${all.err}`);
  const merged = git("for-each-ref", "--merged", trunk, "--format=%(refname)", ...patterns);
  if (!merged.ok) throw new Error(`git for-each-ref --merged ${trunk} failed: ${merged.err}`);
  const ancestors = new Set(merged.out.split(/\r?\n/).filter(Boolean));

  const wtBranches = worktreeBranches(git("worktree", "list", "--porcelain").out);
  const mkBranches = markerBranches(readRunningMarkers(opts.promptsDir));
  const doCherry = opts.cherry !== false;
  const bySha = new Map(); // a local and a remote ref at one tip are read once

  const rows = [];
  for (const line of all.out.split(/\r?\n/).filter(Boolean)) {
    const [ref, sha, date, symref] = line.split("\t");
    if (symref) continue; // origin/HEAD
    const remotePrefix = `refs/remotes/${remote}/`;
    const scope = ref.startsWith(remotePrefix) ? "remote" : "local";
    const name = scope === "remote" ? ref.slice(remotePrefix.length) : ref.slice("refs/heads/".length);
    if (name === "main" || name === "HEAD") continue;
    if (names && !names.has(name)) continue;

    const isAncestor = ancestors.has(ref);
    let base = "ancestor";
    let plus = [];
    let merges = 0;
    let error = "";
    if (!isAncestor && !doCherry) {
      base = "unchecked";
    } else if (!isAncestor && bySha.has(sha)) {
      ({ base, plus, merges, error } = bySha.get(sha));
    } else if (!isAncestor) {
      let cherry = [];
      const c = git("cherry", "-v", trunk, ref);
      if (!c.ok) error = `git cherry failed: ${c.err}`;
      else cherry = parseCherry(c.out);
      if (!error && !cherry.some((x) => x.sign === "+")) {
        const m = git("rev-list", "--count", "--merges", `${trunk}..${ref}`);
        if (!m.ok) error = `git rev-list --merges failed: ${m.err}`;
        else merges = Number(m.out) || 0;
      }
      base = contentClass({ isAncestor, cherry, merges, failed: Boolean(error) });
      plus = cherry.filter((x) => x.sign === "+").map((x) => ({ sha: x.sha, subject: x.subject, date: "" }));
      if (plus.length) {
        const d = git("show", "-s", "--format=%H%x09%cI", ...plus.map((p) => p.sha));
        if (d.ok) {
          const dates = new Map(d.out.split(/\r?\n/).map((l) => l.split("\t")));
          for (const p of plus) p.date = dates.get(p.sha) ?? "";
        }
      }
      bySha.set(sha, { base, plus, merges, error });
    }
    const liveWhy = [
      wtBranches.has(name) ? "a worktree is on it" : "",
      mkBranches.has(name) ? "a .running marker names its slot" : "",
    ].filter(Boolean).join("; ");
    rows.push({
      scope,
      ref,
      short: scope === "remote" ? `${remote}/${name}` : name,
      name,
      sha,
      date,
      class: finalClass({ name, live: Boolean(liveWhy), base }),
      base,
      plus,
      merges,
      liveWhy,
      error,
    });
  }
  rows.sort((a, b) => (a.scope === b.scope ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.scope === "remote" ? -1 : 1));
  return { rows, trunk, ms: Date.now() - t0 };
}

/** Counts by class. Pure. */
export function countByClass(rows) {
  const out = { ancestor: 0, "patch-equal": 0, ahead: 0, live: 0, "not-ours": 0 };
  for (const r of rows) out[r.class] = (out[r.class] ?? 0) + 1;
  return out;
}
