#!/usr/bin/env node
// scripts/test-session-worktree-sweep.mjs — FIX-1593 (cc-527).
//
// Builds a bare "origin", a primary clone and one linked worktree of each kind
// in a temp dir, runs the REAL scripts/session-worktree-sweep.mjs in a child
// process (dry run, then --apply), and reads the result off disk and git.
// Nothing here can reach this checkout's worktrees or the real origin.
//
// Run:   pnpm session:worktree:sweep:test
// Exit:  0 on pass, 1 on fail.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { everCommitted, treeVerdict } from "./session-worktree-sweep.mjs";

const SCRIPT = fileURLToPath(new URL("./session-worktree-sweep.mjs", import.meta.url));
let failed = 0;
function ok(label, cond, detail = "") {
  if (cond) return console.log(`  ✓ ${label}`);
  failed++;
  console.error(`  ✗ ${label}${detail ? `\n${String(detail).replace(/^/gm, "     ")}` : ""}`);
}

console.log("treeVerdict: every condition has to hold");
{
  const good = {
    entry: { branch: "refs/heads/feature/fix-1", locked: null, prunable: null },
    slot: "1", base: "ancestor", marked: false, status: "", committed: true,
  };
  const keep = (over) => treeVerdict({ ...good, ...over }).keep;
  ok("landed, unnamed, clean, used, at its slot → removed", keep({}) === null);
  ok("patch-equal → removed", keep({ base: "patch-equal" }) === null);
  for (const [label, over, why] of [
    ["ahead", { base: "ahead" }, /main lacks/],
    ["a marker names it", { marked: true }, /marker/],
    ["dirty", { status: " M a\n?? b" }, /2 uncommitted/],
    ["status unreadable", { status: null }, /could not be read/],
    ["never committed on", { committed: false }, /starting/],
    ["not our branch", { entry: { ...good.entry, branch: "refs/heads/chore/x" } }, /not a feature/],
    ["detached", { entry: { locked: null, prunable: null } }, /no branch/],
    ["another slot's folder", { slot: "2" }, /different slots/],
    ["not under the worktrees root", { slot: null }, /different slots/],
    ["locked", { entry: { ...good.entry, locked: "" } }, /locked/],
    ["prunable", { entry: { ...good.entry, prunable: "gone" } }, /prunable/],
  ]) ok(`${label} → kept`, why.test(keep(over) ?? ""), keep(over));
}
ok("everCommitted: only a branch point → no", !everCommitted(["branch: Created from origin/main"]));
ok("everCommitted: a rebase with nothing of its own → no", !everCommitted(["rebase (finish): refs/heads/feature/fix-1 onto 1a2b", "branch: Created from origin/main"]));
ok("everCommitted: a commit → yes", everCommitted(["commit: x", "branch: Created from origin/main"]));

console.log("\nthe sweep against a scratch repository:");
const tmp = mkdtempSync(join(tmpdir(), "cc527-sweep-"));
try {
  const origin = join(tmp, "origin.git");
  const repo = join(tmp, "App");
  const root = join(tmp, "civitics-worktrees");
  const prompts = join(tmp, "prompts");
  mkdirSync(prompts);
  mkdirSync(root);
  const g = (args, cwd = repo) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();
  const commit = (cwd, name) => {
    writeFileSync(join(cwd, name), `${name}\n`);
    g(["add", name], cwd);
    g(["commit", "-qm", `add ${name}`], cwd);
  };
  const tree = (slot, branch = `feature/fix-${slot}`) => {
    const dir = join(root, `fix-${slot}`);
    g(["worktree", "add", "-q", "-b", branch, dir, "origin/main"]);
    return dir;
  };
  /** A tree whose one commit is on main by a fast-forward. */
  const landed = (slot, branch) => {
    const dir = tree(slot, branch);
    commit(dir, `${slot}.txt`);
    g(["push", "-q", "origin", "HEAD:main"], dir);
    return dir;
  };
  const sweep = (args = [], cwd = repo) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd, encoding: "utf8", timeout: 120_000, env: { ...process.env, CIVITICS_CC_PROMPTS_DIR: prompts },
    });
    return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };
  const listed = () => g(["worktree", "list", "--porcelain"]);

  execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", origin], { stdio: "ignore" });
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "ignore" });
  for (const [k, v] of [["user.email", "t@example.invalid"], ["user.name", "T"], ["commit.gpgsign", "false"], ["core.hooksPath", join(tmp, "no-hooks")]]) g(["config", k, v]);
  g(["switch", "-q", "-c", "main"]);
  commit(repo, "seed.txt");
  g(["push", "-q", "-u", "origin", "main"]);

  // Two to remove: landed as pushed, and landed by content only.
  landed("cc-1");
  const twin = tree("2");
  commit(twin, "2.txt");
  g(["push", "-q", "origin", "feature/fix-2"], twin); // origin keeps this tip
  g(["fetch", "-q", "origin"]);
  g(["merge", "-q", "--ff-only", "origin/main"]);
  commit(repo, "between.txt");
  g(["cherry-pick", "feature/fix-2"]);
  g(["push", "-q", "origin", "main"]);
  // Everything else stays.
  commit(tree("3"), "3.txt"); // ahead
  const running = landed("cc-4");
  writeFileSync(join(prompts, "cc-4.running"), JSON.stringify({ cc: 4, worktree: running }));
  const other = landed("5"); // a marker whose number names another slot, recorded by path
  writeFileSync(join(prompts, "cc-99.running"), JSON.stringify({ cc: 99, worktree: other }));
  appendFileSync(join(landed("6"), "6.txt"), "edited\n");
  writeFileSync(join(landed("7"), "untracked.txt"), "x\n");
  tree("8"); // just made: nothing committed yet
  landed("9", "chore/landed");
  landed("10", "feature/fix-11");
  const locked = landed("12");
  g(["worktree", "lock", locked]);
  mkdirSync(join(root, "fix-13"));
  writeFileSync(join(root, "fix-13", "note.txt"), "x\n");
  writeFileSync(join(root, "a.log"), "a file is not a tree\n");

  const kept = ["fix-3", "fix-cc-4", "fix-5", "fix-6", "fix-7", "fix-8", "fix-9", "fix-10", "fix-12", "fix-13"];
  const before = listed();
  const dry = sweep();
  const line = (name) => dry.out.split(/\r?\n/).find((l) => l.startsWith(`${name} `)) ?? "";
  ok("dry run → exit 0", dry.status === 0, dry.out);
  ok("an ancestor would go", /ancestor +would remove$/.test(line("fix-cc-1")), dry.out);
  ok("a patch-equal one would go", /patch-equal +would remove$/.test(line("fix-2")), dry.out);
  for (const [name, want] of [
    ["fix-3", /ahead +kept/], ["fix-cc-4", /live +kept: a \.running marker/], ["fix-5", /live +kept: a \.running marker/],
    ["fix-6", /kept: 1 uncommitted/], ["fix-7", /kept: 1 uncommitted/], ["fix-8", /kept: no commit/],
    ["fix-9", /not-ours +kept/], ["fix-10", /kept: its folder/], ["fix-12", /kept: locked/], ["fix-13", /orphan dir +left alone/],
  ]) ok(`${name}: ${want.source}`, want.test(line(name)), dry.out);
  ok("a plain file is not listed", !dry.out.includes("a.log"), dry.out);
  ok("the count", /would remove: 2 · kept: 9 · orphan dirs: 1/.test(dry.out), dry.out);
  ok("nothing was removed", listed() === before && existsSync(join(root, "fix-cc-1")));

  const inside = sweep(["--apply"], join(root, "fix-3"));
  ok("--apply from a linked worktree → refused, nothing removed", inside.status === 1 && /primary checkout only/.test(inside.out) && listed() === before, inside.out);

  const applied = sweep(["--apply"]);
  ok("--apply → exit 0", applied.status === 0, applied.out);
  ok("the two are gone, branches and all", !existsSync(join(root, "fix-cc-1")) && !existsSync(join(root, "fix-2")) && g(["branch", "--list", "feature/fix-cc-1", "feature/fix-2"]) === "", applied.out);
  ok("the patch-equal remote branch went with its tree", g(["ls-remote", "--heads", origin, "feature/fix-2"], tmp) === "", applied.out);
  for (const name of kept) ok(`${name} is still there`, existsSync(join(root, name)), applied.out);
  ok("and so are the edits in it", existsSync(join(root, "fix-7", "untracked.txt")) && g(["status", "--porcelain"], join(root, "fix-6")) !== "");

  g(["remote", "set-url", "origin", join(tmp, "gone.git")]);
  const offline = sweep(["--apply"]);
  ok("--apply with no fetch → refused", offline.status === 1 && /old main/.test(offline.out), offline.out);
} finally {
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {
    // a handle Windows still holds: the temp sweep takes it
  }
}

if (failed) {
  console.error(`\ntest-session-worktree-sweep: ${failed} failed`);
  process.exit(1);
}
console.log("\ntest-session-worktree-sweep: all passed");
