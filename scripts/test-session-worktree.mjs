#!/usr/bin/env node
// scripts/test-session-worktree.mjs
//
// Unit test for the FIX-480 containment guard in scripts/session-worktree.mjs.
// The guard decides whether the fs.rm fallback in done() is allowed to delete a
// path — it must accept ONLY paths strictly inside the sibling
// civitics-worktrees dir, and reject anything that climbs out via ../, lands on
// the repo itself, or resolves to a different drive.
//
// FIX-1276: also parseWorktreeList + worktreeDisposition — a REGISTERED tree
// that git reports `prunable` (its .git file gone) takes the FIX-879 orphan
// path instead of being refused as dirty; a registered tree whose status merely
// fails to read is still refused. Runs in CI (fixes-integrity.yml) and in
// `pnpm fixes:test`.
//
// FIX-1282: slotRoot + slotPaths — every path create() and done() build hangs
// off the PRIMARY checkout (the parent of --git-common-dir), from any tree. A
// real throwaway primary + worktree pins it, because the bug only shows from
// inside a linked worktree, where --show-toplevel is that worktree.
//
// cc-398: the branch classifier's pure parts, and done() against a local bare
// repository — a landed remote branch (ancestor or patch-equal) is deleted, an
// `ahead` or `live` one is kept, --keep-remote keeps it, a failed delete warns
// with exit 0, and --force never widens the remote delete.
//
// Run:   pnpm session:worktree:test
// Exit:  0 on pass, 1 on fail.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isContainedWorktreePath, parseWorktreeList, worktreeDisposition, slotPaths, slotRoot } from "./session-worktree.mjs";
import { rootFromCommonDir } from "./lib/cc-config.mjs";
import {
  parseCherry,
  contentClass,
  finalClass,
  worktreeBranches,
  markerBranches,
  DELETABLE,
} from "./lib/branch-class.mjs";

const ROOT = resolve("/repos/civitics/App");          // pretend repo root
const WT_BASE = resolve(ROOT, "..", "civitics-worktrees");

const failures = [];
function assert(label, actual, expected) {
  if (actual !== expected) {
    failures.push(`  ✗ ${label}\n     expected: ${expected}\n     actual:   ${actual}`);
  } else {
    console.log(`  ✓ ${label}`);
  }
}

console.log("isContainedWorktreePath:");

// Contained — the normal create() target shape.
assert("fix-123 worktree is contained", isContainedWorktreePath(resolve(WT_BASE, "fix-123"), ROOT), true);
assert("fix-480abc worktree is contained", isContainedWorktreePath(resolve(WT_BASE, "fix-480abc"), ROOT), true);
assert("nested path under base is contained", isContainedWorktreePath(resolve(WT_BASE, "fix-1", "sub"), ROOT), true);

// Rejected — the base dir itself (would nuke ALL worktrees).
assert("base dir itself is NOT contained", isContainedWorktreePath(WT_BASE, ROOT), false);

// Rejected — climbs out of the base with ../.
assert("../ escape is NOT contained", isContainedWorktreePath(resolve(WT_BASE, "..", "App"), ROOT), false);
assert("repo root is NOT contained", isContainedWorktreePath(ROOT, ROOT), false);
assert("arbitrary sibling is NOT contained", isContainedWorktreePath(resolve(ROOT, "..", "something-else"), ROOT), false);

// Rejected — a raw ../ suffix that a Bash string-prefix rule would miss.
assert(
  "civitics-worktrees/../escape is NOT contained",
  isContainedWorktreePath(resolve(WT_BASE, "fix-1", "..", "..", "App"), ROOT),
  false,
);

// Rejected — absolute path outside the tree entirely.
assert("absolute /tmp is NOT contained", isContainedWorktreePath(resolve("/tmp/whatever"), ROOT), false);

// FIX-1276 fixtures — the porcelain shapes quoted by cc-201 read 2, git 2.53.0.
const PRIMARY = "C:/Users/Craig/Documents/Civitics/App";
const LIVE_PATH = "C:/Users/Craig/Documents/Civitics/civitics-worktrees/fix-1276";
const PRUNABLE_PATH = "C:/Users/Craig/Documents/Civitics/civitics-worktrees/civitics-worktrees/fix-9999";
const LIVE_BLOCK = [
  `worktree ${LIVE_PATH}`,
  "HEAD 82abe5b3db1e596b274f9b1a9fe56780413a355c",
  "branch refs/heads/feature/fix-1276",
  "",
].join("\n");
const PRUNABLE_BLOCK = [
  `worktree ${PRUNABLE_PATH}`,
  "HEAD 82abe5b3db1e596b274f9b1a9fe56780413a355c",
  "branch refs/heads/feature/fix-9999",
  "prunable gitdir file points to non-existent location",
  "",
].join("\n");
const MAIN_BLOCK = [
  `worktree ${PRIMARY}`,
  "HEAD 82abe5b3db1e596b274f9b1a9fe56780413a355c",
  "branch refs/heads/main",
  "",
].join("\n");

console.log("\nparseWorktreeList:");

const live = parseWorktreeList(LIVE_BLOCK);
assert("live block → one entry", live.length, 1);
assert("live block → path", live[0]?.path, LIVE_PATH);
assert("live block → branch", live[0]?.branch, "refs/heads/feature/fix-1276");
assert("live block → not detached", live[0]?.detached, false);
assert("live block → prunable null", live[0]?.prunable, null);

const prunable = parseWorktreeList(PRUNABLE_BLOCK);
assert("prunable block → one entry", prunable.length, 1);
assert(
  "prunable block → reason captured verbatim",
  prunable[0]?.prunable,
  "gitdir file points to non-existent location",
);

const two = parseWorktreeList(MAIN_BLOCK + "\n" + PRUNABLE_BLOCK);
assert("main + prunable → two entries", two.length, 2);
assert("main + prunable → main first", two[0]?.path, PRIMARY);
assert("main + prunable → main not prunable", two[0]?.prunable, null);
assert("main + prunable → prunable second", two[1]?.path, PRUNABLE_PATH);
assert("main + prunable → second is prunable", two[1]?.prunable, "gitdir file points to non-existent location");

const crlf = parseWorktreeList((MAIN_BLOCK + "\n" + LIVE_BLOCK).replace(/\n/g, "\r\n"));
assert("CRLF text → two entries", crlf.length, 2);

const detached = parseWorktreeList(`worktree ${LIVE_PATH}\nHEAD 82abe5b3\ndetached\n`);
assert("detached block → detached true", detached[0]?.detached, true);
assert("detached block → no branch", detached[0]?.branch, undefined);

console.log("\nworktreeDisposition:");

const both = parseWorktreeList(MAIN_BLOCK + "\n" + LIVE_BLOCK + "\n" + PRUNABLE_BLOCK);

// Registered, status unreadable, NOT prunable → today's refusal stands: a
// live tree whose status git cannot read is not assumed clean.
let d = worktreeDisposition({ entries: both, wtDir: LIVE_PATH, statusOk: false, statusOut: "" });
assert("registered + status failed + not prunable → registered", d.registered, true);
assert("registered + status failed + not prunable → orphan false", d.orphan, false);
assert("registered + status failed + not prunable → NOT clean (refused)", d.cleanIgnoringArtifacts, false);

// Registered, status unreadable, PRUNABLE → the FIX-1276 case: orphan path.
d = worktreeDisposition({ entries: both, wtDir: PRUNABLE_PATH, statusOk: false, statusOut: "" });
assert("registered + status failed + prunable → registered", d.registered, true);
assert("registered + status failed + prunable → prunable", d.prunable, true);
assert("registered + status failed + prunable → orphan true", d.orphan, true);
assert("registered + status failed + prunable → clean (orphan path)", d.cleanIgnoringArtifacts, true);

// Not registered at all → the FIX-879 orphan, unchanged.
d = worktreeDisposition({
  entries: parseWorktreeList(MAIN_BLOCK),
  wtDir: PRUNABLE_PATH,
  statusOk: false,
  statusOut: "",
});
assert("not registered → registered false", d.registered, false);
assert("not registered → prunable false", d.prunable, false);
assert("not registered → orphan true", d.orphan, true);
assert("not registered → clean (orphan path)", d.cleanIgnoringArtifacts, true);

// Registered, status ok + empty → clean, not an orphan.
d = worktreeDisposition({ entries: both, wtDir: LIVE_PATH, statusOk: true, statusOut: "" });
assert("registered + status clean → orphan false", d.orphan, false);
assert("registered + status clean → clean", d.cleanIgnoringArtifacts, true);

// Registered, status ok + dirty → refused.
d = worktreeDisposition({ entries: both, wtDir: LIVE_PATH, statusOk: true, statusOut: " M package.json" });
assert("registered + status dirty → NOT clean (refused)", d.cleanIgnoringArtifacts, false);

// The prunable path still ends in the contained fs.rm — the containment guard
// stays the gate. Assert it on the fixture's own shape: from the worktree it
// ran in, the nested throwaway is inside that root's sibling base; from the
// primary checkout, a canonical slot is.
assert(
  "prunable fixture path is contained (root = the worktree it was created from)",
  isContainedWorktreePath(resolve(PRUNABLE_PATH), resolve(LIVE_PATH)),
  true,
);
assert(
  "canonical slot is contained (root = primary checkout)",
  isContainedWorktreePath(resolve("C:/Users/Craig/Documents/Civitics/civitics-worktrees/fix-9999"), resolve(PRIMARY)),
  true,
);
assert(
  "primary checkout is NOT contained (an orphan verdict never reaches it)",
  isContainedWorktreePath(resolve(PRIMARY), resolve(PRIMARY)),
  false,
);

// ── FIX-1282: the slot is anchored on the primary checkout ───────────────────
console.log("\nslotPaths / slotRoot (FIX-1282):");

// Pure: a --git-common-dir value → the canonical slot, never nested.
{
  const root = rootFromCommonDir("C:/Users/Craig/Documents/Civitics/App/.git");
  const p = slotPaths(root, "9999");
  assert("common dir C:/…/App/.git → root C:/…/App", resolve(root), resolve("C:/Users/Craig/Documents/Civitics/App"));
  assert("…→ slot C:/…/civitics-worktrees/fix-9999", p.wtDir, resolve("C:/Users/Craig/Documents/Civitics/civitics-worktrees/fix-9999"));
  assert("…→ seed template is the PRIMARY's .env.local.dev", resolve(p.tmpl), resolve("C:/Users/Craig/Documents/Civitics/App/.env.local.dev"));
  assert("a trailing separator on the common dir changes nothing", resolve(rootFromCommonDir("C:/Users/Craig/Documents/Civitics/App/.git/")), resolve(root));
  assert("the slot passes the containment guard keyed on the same root", isContainedWorktreePath(p.wtDir, root), true);
}

// Real: a throwaway primary + linked worktree. From INSIDE the worktree the
// anchor must still be the primary — the case the bullet's evidence ran.
{
  const tmp = mkdtempSync(join(tmpdir(), "fix1282-"));
  const repo = join(tmp, "App");
  mkdirSync(repo);
  const g = (args, cwd = repo) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" });
  const norm = (x) => resolve(x).toLowerCase().replace(/\\/g, "/");
  const real = (x) => norm(realpathSync.native(x));
  try {
    g(["init", "-q", "-b", "main"]);
    g(["config", "user.email", "t@example.invalid"]);
    g(["config", "user.name", "T"]);
    writeFileSync(join(repo, "f.txt"), "x\n");
    g(["add", "f.txt"]);
    g(["commit", "-qm", "root"]);
    mkdirSync(join(tmp, "civitics-worktrees"));
    const wt = join(tmp, "civitics-worktrees", "fix-1");
    g(["worktree", "add", "-q", "-b", "feature/fix-1", wt]);
    const want = real(join(tmp, "civitics-worktrees")) + "/fix-9999";
    const fromWt = slotPaths(slotRoot(wt), "9999");
    assert("from INSIDE a worktree: the root is the primary", real(slotRoot(wt)), real(repo));
    assert("from INSIDE a worktree: the slot is NOT nested", norm(fromWt.wtDir), want);
    assert("from INSIDE a worktree: the seed template is the primary's", norm(fromWt.tmpl), real(repo) + "/.env.local.dev");
    assert("from the primary: the same slot", norm(slotPaths(slotRoot(repo), "9999").wtDir), want);
    try { g(["worktree", "remove", "--force", wt]); } catch {}
  } finally {
    try { rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
}

// ── cc-398 B1: the classifier's pure parts ──────────────────────────────────
console.log("\nbranch-class (cc-398 B1):");
{
  const c = parseCherry("- 1111111 landed one\n+ 2222222 not on main\r\n\nnoise\n- 3333333\n");
  assert("parseCherry → three lines", c.length, 3);
  assert("parseCherry → sign", c[1].sign, "+");
  assert("parseCherry → subject", c[1].subject, "not on main");
  assert("parseCherry → no subject is empty", c[2].subject, "");
  assert("ancestor wins", contentClass({ isAncestor: true, cherry: [{ sign: "+" }] }), "ancestor");
  assert("all `-` → patch-equal", contentClass({ isAncestor: false, cherry: [{ sign: "-" }, { sign: "-" }] }), "patch-equal");
  assert("one `+` → ahead", contentClass({ isAncestor: false, cherry: [{ sign: "-" }, { sign: "+" }] }), "ahead");
  assert("a merge main lacks → ahead (git cherry skips merges)", contentClass({ isAncestor: false, cherry: [{ sign: "-" }], merges: 1 }), "ahead");
  assert("a failed read → ahead, never deletable", contentClass({ isAncestor: false, failed: true }), "ahead");
  assert("live wins over ancestor", finalClass({ name: "feature/fix-1", live: true, base: "ancestor" }), "live");
  assert("not-ours wins over patch-equal", finalClass({ name: "chore/x", live: false, base: "patch-equal" }), "not-ours");
  assert("ours keeps its content class", finalClass({ name: "feature/fix-cc-9", live: false, base: "patch-equal" }), "patch-equal");
  assert("DELETABLE is exactly ancestor + patch-equal", [...DELETABLE].sort().join(","), "ancestor,patch-equal");
  const wb = worktreeBranches(MAIN_BLOCK + "\n" + LIVE_BLOCK + "\n" + `worktree ${LIVE_PATH}x\nHEAD 1\ndetached\n`);
  assert("worktreeBranches → main + the live tree's branch", [...wb].sort().join(","), "feature/fix-1276,main");
  const mb = markerBranches([
    { n: 401, body: { worktree: "C:/x/civitics-worktrees/fix-cc-401" } },
    { n: 402, body: { worktree: "C:/x/civitics-worktrees/fix-1500/" } },
    { n: 403, body: { worktree: "C:/Users/Craig/Documents/Civitics/App" } },
    { n: 404, body: {} },
  ]);
  assert(
    "markerBranches → the number's slot and the recorded worktree's slot",
    [...mb].sort().join(","),
    "feature/fix-1500,feature/fix-cc-401,feature/fix-cc-402,feature/fix-cc-403,feature/fix-cc-404",
  );
}

// ── cc-398 B2: done() and the remote branch, against a local bare repo ──────
// Every case runs the REAL `session-worktree.mjs done` in a child process from
// a throwaway primary whose `origin` is a bare repository in the temp dir.
// Nothing here can reach the real origin.
console.log("\ndone() and the remote branch (cc-398 B2):");
{
  const SCRIPT = fileURLToPath(new URL("./session-worktree.mjs", import.meta.url));
  const tmp = mkdtempSync(join(tmpdir(), "cc398-done-"));
  const origin = join(tmp, "origin.git");
  const repo = join(tmp, "App");
  const prompts = join(tmp, "prompts");
  mkdirSync(prompts);
  const g = (args, cwd = repo) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();
  const commit = (name, msg) => {
    writeFileSync(join(repo, name), `${name} ${msg}\n`);
    g(["add", name]);
    g(["commit", "-qm", msg]);
    return g(["rev-parse", "HEAD"]);
  };
  const onOrigin = (branch) => g(["ls-remote", "--heads", origin, `refs/heads/${branch}`], tmp) !== "";
  const hasLocal = (branch) => {
    try {
      g(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
      return true;
    } catch {
      return false;
    }
  };
  const done = (id, args = []) => {
    const r = spawnSync(process.execPath, [SCRIPT, "done", id, ...args], {
      cwd: repo,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, CIVITICS_CC_PROMPTS_DIR: prompts },
    });
    return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  /** A branch with one commit, pushed for "branch CI", then landed by a ff `:main` push. */
  const landed = (id) => {
    const b = `feature/fix-${id}`;
    g(["switch", "-q", "-c", b, "origin/main"]);
    commit(`${id}.txt`, `work for ${id}`);
    g(["push", "-q", "origin", b]);
    g(["push", "-q", "origin", `${b}:main`]);
    g(["switch", "-q", "main"]);
    g(["merge", "-q", "--ff-only", "origin/main"]);
    return b;
  };
  try {
    execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", origin], { stdio: "ignore" });
    execFileSync("git", ["clone", "-q", origin, repo], { stdio: "ignore" });
    g(["config", "user.email", "t@example.invalid"]);
    g(["config", "user.name", "T"]);
    g(["config", "commit.gpgsign", "false"]);
    g(["config", "core.hooksPath", join(tmp, "no-hooks")]);
    g(["switch", "-q", "-c", "main"]);
    commit("seed.txt", "seed");
    g(["push", "-q", "-u", "origin", "main"]);

    // ancestor: pushed, landed as-is.
    {
      const b = landed("1");
      const r = done("1");
      assert("ancestor → exit 0", r.status, 0);
      assert("ancestor → the remote branch is deleted", onOrigin(b), false);
      assert("ancestor → the local branch is deleted", hasLocal(b), false);
      assert("ancestor → says what it deleted", /deleted remote branch origin\/feature\/fix-1 \(tip [0-9a-f]{40}, ancestor/.test(r.out), true);
      assert("ancestor → the old `left in place` note is gone", r.out.includes("was left in place"), false);
    }

    // patch-equal: pushed, then rebased over a newer main and landed — the
    // remote keeps its pre-rebase tip.
    {
      const b = "feature/fix-2";
      g(["switch", "-q", "-c", b, "origin/main"]);
      commit("2.txt", "work for 2");
      g(["push", "-q", "origin", b]);
      g(["switch", "-q", "main"]);
      commit("other.txt", "someone else landed first");
      g(["push", "-q", "origin", "main"]);
      g(["switch", "-q", b]);
      g(["rebase", "-q", "origin/main"]);
      g(["push", "-q", "origin", `${b}:main`]);
      g(["switch", "-q", "main"]);
      g(["merge", "-q", "--ff-only", "origin/main"]);
      let ancestor = true;
      try {
        g(["merge-base", "--is-ancestor", `origin/${b}`, "origin/main"]);
      } catch {
        ancestor = false;
      }
      assert("patch-equal fixture → origin's branch is NOT an ancestor", ancestor, false);
      const r = done("2");
      assert("patch-equal → exit 0", r.status, 0);
      assert("patch-equal → the remote branch is deleted", onOrigin(b), false);
      assert("patch-equal → names the class", /deleted remote branch origin\/feature\/fix-2 .*patch-equal/.test(r.out), true);
    }

    // ahead: landed, then a commit pushed to the remote branch only.
    {
      const b = landed("3");
      g(["switch", "-q", "-c", "tmp-3", b]);
      commit("3b.txt", "late commit main lacks");
      g(["push", "-q", "origin", `tmp-3:${b}`]);
      g(["switch", "-q", "main"]);
      g(["branch", "-qD", "tmp-3"]);
      const r = done("3");
      assert("ahead → exit 0 (the local branch is landed)", r.status, 0);
      assert("ahead → the local branch is deleted", hasLocal(b), false);
      assert("ahead → the remote branch is KEPT", onOrigin(b), true);
      assert("ahead → names its `+` commit", /\+ [0-9a-f]{8} \d{4}-\d{2}-\d{2} late commit main lacks/.test(r.out), true);
    }

    // --keep-remote keeps an ancestor.
    {
      const b = landed("4");
      const r = done("4", ["--keep-remote"]);
      assert("--keep-remote → exit 0", r.status, 0);
      assert("--keep-remote → the remote branch is kept", onOrigin(b), true);
      assert("--keep-remote → says so", r.out.includes("--keep-remote: origin/feature/fix-4 left in place"), true);
    }

    // A delete that fails warns, and done still exits 0. The push URL points
    // nowhere; fetch still reads the real bare repo.
    {
      const b = landed("5");
      g(["remote", "set-url", "--push", "origin", join(tmp, "no-such-origin.git")]);
      const r = done("5");
      g(["remote", "set-url", "--push", "origin", origin]);
      assert("failed delete → exit 0", r.status, 0);
      assert("failed delete → warns", /could not delete origin\/feature\/fix-5 .*left in place; the exit code is unchanged/.test(r.out), true);
      assert("failed delete → the remote branch is still there", onOrigin(b), true);
      assert("failed delete → the local branch is still deleted", hasLocal(b), false);
    }

    // --force on unmerged local work never widens the remote delete.
    {
      const b = "feature/fix-6";
      g(["switch", "-q", "-c", b, "origin/main"]);
      commit("6.txt", "unlanded work");
      g(["push", "-q", "origin", b]);
      g(["switch", "-q", "main"]);
      const refused = done("6");
      assert("unmerged, no --force → refused (exit 1)", refused.status, 1);
      assert("unmerged, no --force → the remote branch is untouched", onOrigin(b), true);
      const r = done("6", ["--force"]);
      assert("--force → exit 0", r.status, 0);
      assert("--force → the local branch is discarded", hasLocal(b), false);
      assert("--force → an `ahead` remote branch is KEPT", onOrigin(b), true);
      assert("--force → names the unlanded commit", r.out.includes("unlanded work"), true);
    }

    // live: a `.running` marker names the slot → kept, whatever its content.
    {
      const b = landed("7");
      writeFileSync(join(prompts, "cc-907.running"), JSON.stringify({ cc: 907, worktree: join(tmp, "civitics-worktrees", "fix-7") }));
      const r = done("7");
      assert("marker-live → exit 0", r.status, 0);
      assert("marker-live → the remote branch is kept", onOrigin(b), true);
      assert("marker-live → says why", /origin\/feature\/fix-7 left in place .*live — a \.running marker names its slot/.test(r.out), true);
    }

    // No remote branch at all → nothing to delete, exit 0.
    {
      const b = "feature/fix-8";
      g(["branch", b, "origin/main"]);
      const r = done("8");
      assert("never pushed → exit 0", r.status, 0);
      assert("never pushed → says there is nothing on the remote", r.out.includes("no origin/feature/fix-8"), true);
      assert("never pushed → the local branch is deleted", hasLocal(b), false);
    }
  } finally {
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {}
  }
}

if (failures.length > 0) {
  console.error(`\n${failures.length} failure(s):\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("\n✓ all session-worktree cases pass");
