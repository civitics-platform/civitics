#!/usr/bin/env node
// scripts/test-session-branches-sweep.mjs — cc-398 B4.
//
// Builds a bare "origin" and a primary clone in a temp dir with one branch of
// each class, runs the REAL scripts/session-branches-sweep.mjs in a child
// process (dry run, then --apply), and reads the result off git. Nothing here
// can reach the real origin.
//
// Run:   pnpm session:branches:sweep:test   (also part of pnpm fixes:test)
// Exit:  0 on pass, 1 on fail.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePushPorcelain, deleteSet } from "./session-branches-sweep.mjs";

const SCRIPT = fileURLToPath(new URL("./session-branches-sweep.mjs", import.meta.url));
const failures = [];
function assertTrue(label, cond, detail = "") {
  if (cond) console.log(`  ✓ ${label}`);
  else failures.push(`  ✗ ${label}${detail ? `\n     ${detail}` : ""}`);
}

console.log("parsePushPorcelain:");
{
  const { deleted, refused } = parsePushPorcelain(
    [
      "To C:/x/origin.git",
      "-\t:refs/heads/feature/fix-1\t[deleted]",
      "!\t:refs/heads/feature/fix-2\t[remote rejected] (protected)",
      "-\t:refs/heads/feature/fix-cc-3\t[deleted]",
      "Done",
    ].join("\n"),
  );
  assertTrue("two deleted", deleted.size === 2 && deleted.has("feature/fix-1") && deleted.has("feature/fix-cc-3"), [...deleted].join(","));
  assertTrue("one refused, with its reason", refused.get("feature/fix-2") === "[remote rejected] (protected)", JSON.stringify([...refused]));
}

console.log("\ndeleteSet (belt and braces over the classifier):");
{
  const row = (name, cls, liveWhy = "") => ({ name, class: cls, liveWhy });
  const set = deleteSet([
    row("feature/fix-1", "ancestor"),
    row("feature/fix-2", "patch-equal"),
    row("feature/fix-3", "ahead"),
    row("feature/fix-4", "live", "a worktree is on it"),
    row("chore/x", "ancestor"), // a class the classifier never gives a not-ours name
    row("main", "ancestor"),
    row("feature/fix-5", "ancestor", "a worktree is on it"),
    row("feature/fix-6", "unchecked"),
  ]).map((r) => r.name);
  assertTrue("only ours, deletable, not live, not main", set.join(",") === "feature/fix-1,feature/fix-2", set.join(","));
}

console.log("\nthe sweep against a local bare repository:");
const tmp = mkdtempSync(join(tmpdir(), "cc398-sweep-"));
try {
  const origin = join(tmp, "origin.git");
  const repo = join(tmp, "App");
  const prompts = join(tmp, "prompts");
  mkdirSync(prompts);
  const g = (args, cwd = repo) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf8" }).trim();
  const commit = (name, msg) => {
    writeFileSync(join(repo, name), `${name} ${msg}\n`);
    g(["add", name]);
    g(["commit", "-qm", msg]);
  };
  const onOrigin = (b) => g(["ls-remote", "--heads", origin, `refs/heads/${b}`], tmp) !== "";
  const hasLocal = (b) => {
    try {
      g(["rev-parse", "--verify", "--quiet", `refs/heads/${b}`]);
      return true;
    } catch {
      return false;
    }
  };
  const sweep = (args = []) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: repo,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, CIVITICS_CC_PROMPTS_DIR: prompts },
    });
    return { status: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
  };

  execFileSync("git", ["init", "-q", "--bare", "--initial-branch=main", origin], { stdio: "ignore" });
  execFileSync("git", ["clone", "-q", origin, repo], { stdio: "ignore" });
  g(["config", "user.email", "t@example.invalid"]);
  g(["config", "user.name", "T"]);
  g(["config", "commit.gpgsign", "false"]);
  g(["config", "core.hooksPath", join(tmp, "no-hooks")]);
  g(["switch", "-q", "-c", "main"]);
  commit("seed.txt", "seed");
  g(["push", "-q", "-u", "origin", "main"]);

  // ancestor: landed as pushed; local and remote.
  g(["switch", "-q", "-c", "feature/fix-1"]);
  commit("1.txt", "one");
  g(["push", "-q", "origin", "feature/fix-1", "feature/fix-1:main"]);
  g(["switch", "-q", "main"]);
  g(["merge", "-q", "--ff-only", "origin/main"]);
  // patch-equal: pushed, main moved, rebased, landed; remote keeps the old tip.
  g(["switch", "-q", "-c", "feature/fix-2"]);
  commit("2.txt", "two");
  g(["push", "-q", "origin", "feature/fix-2"]);
  g(["switch", "-q", "main"]);
  commit("m.txt", "main moved");
  g(["push", "-q", "origin", "main"]);
  g(["switch", "-q", "feature/fix-2"]);
  g(["rebase", "-q", "origin/main"]);
  g(["push", "-q", "origin", "feature/fix-2:main"]);
  g(["switch", "-q", "main"]);
  g(["merge", "-q", "--ff-only", "origin/main"]);
  // ahead: never landed.
  g(["switch", "-q", "-c", "feature/fix-3"]);
  commit("3.txt", "three is not on main");
  g(["push", "-q", "origin", "feature/fix-3"]);
  g(["switch", "-q", "main"]);
  // live: a worktree is on a landed branch.
  g(["branch", "feature/fix-4"]);
  g(["push", "-q", "origin", "feature/fix-4"]);
  g(["worktree", "add", "-q", join(tmp, "wt-4"), "feature/fix-4"]);
  // live: a .running marker names a landed branch's slot.
  g(["branch", "feature/fix-cc-5"]);
  g(["push", "-q", "origin", "feature/fix-cc-5"]);
  writeFileSync(join(prompts, "cc-5.running"), JSON.stringify({ cc: 5, worktree: join(tmp, "civitics-worktrees", "fix-cc-5") }));
  // not-ours: landed, but not a worktree's name.
  g(["branch", "chore/landed"]);
  g(["push", "-q", "origin", "chore/landed"]);

  const dry = sweep();
  assertTrue("dry run → exit 0", dry.status === 0, dry.out);
  assertTrue("dry run → names ancestor", /remote\s+feature\/fix-1\s+[0-9a-f]{8}\s+\S+\s+ancestor/.test(dry.out), dry.out);
  assertTrue("dry run → names patch-equal", /remote\s+feature\/fix-2\s+[0-9a-f]{8}\s+\S+\s+patch-equal/.test(dry.out), dry.out);
  assertTrue("dry run → names ahead with its + commit", /remote\s+feature\/fix-3\s+.*ahead/.test(dry.out) && /\+ [0-9a-f]{8} \S+ three is not on main/.test(dry.out), dry.out);
  assertTrue("dry run → worktree branch is live", /local\s+feature\/fix-4\s+.*live\s+\(a worktree is on it/.test(dry.out), dry.out);
  assertTrue("dry run → marker branch is live", /remote\s+feature\/fix-cc-5\s+.*live\s+\(a \.running marker names its slot/.test(dry.out), dry.out);
  assertTrue("dry run → chore/landed is not-ours", /remote\s+chore\/landed\s+.*not-ours/.test(dry.out), dry.out);
  assertTrue("dry run → would delete 2 on origin + 2 local", dry.out.includes("would delete: 2 on origin + 2 local (ancestor 3 · patch-equal 1)"), dry.out);
  assertTrue("dry run → deletes nothing", onOrigin("feature/fix-1") && onOrigin("feature/fix-2") && hasLocal("feature/fix-1"), dry.out);

  const applied = sweep(["--apply"]);
  assertTrue("--apply → exit 0", applied.status === 0, applied.out);
  assertTrue("--apply → ancestor gone from origin and local", !onOrigin("feature/fix-1") && !hasLocal("feature/fix-1"), applied.out);
  assertTrue("--apply → patch-equal gone from origin and local", !onOrigin("feature/fix-2") && !hasLocal("feature/fix-2"), applied.out);
  assertTrue("--apply → prints each with its full tip", /deleted origin\/feature\/fix-2 [0-9a-f]{40}/.test(applied.out) && /deleted feature\/fix-1 [0-9a-f]{40}/.test(applied.out), applied.out);
  assertTrue("--apply → ahead kept", onOrigin("feature/fix-3") && hasLocal("feature/fix-3"), applied.out);
  assertTrue("--apply → worktree branch kept", onOrigin("feature/fix-4") && hasLocal("feature/fix-4"), applied.out);
  assertTrue("--apply → marker branch kept", onOrigin("feature/fix-cc-5") && hasLocal("feature/fix-cc-5"), applied.out);
  assertTrue("--apply → not-ours kept", onOrigin("chore/landed") && hasLocal("chore/landed"), applied.out);
  assertTrue("--apply → main untouched", onOrigin("main") && hasLocal("main"), applied.out);

  // A refused batch: the push URL points nowhere → every ref LEFT, exit 1.
  g(["branch", "feature/fix-6"]);
  g(["push", "-q", "origin", "feature/fix-6"]);
  g(["remote", "set-url", "--push", "origin", join(tmp, "no-such-origin.git")]);
  const refused = sweep(["--apply"]);
  g(["remote", "set-url", "--push", "origin", origin]);
  assertTrue("refused batch → exit 1", refused.status === 1, refused.out);
  assertTrue("refused batch → names what is left", /LEFT\s+origin\/feature\/fix-6 [0-9a-f]{40}/.test(refused.out), refused.out);
  assertTrue("refused batch → the remote branch is still there", onOrigin("feature/fix-6"), refused.out);
  assertTrue("refused batch → the local branch still goes", !hasLocal("feature/fix-6"), refused.out);
} finally {
  try {
    execFileSync("git", ["worktree", "remove", "--force", join(tmp, "wt-4")], { cwd: join(tmp, "App"), stdio: "ignore" });
  } catch {}
  try {
    rmSync(tmp, { recursive: true, force: true });
  } catch {}
}

if (failures.length) {
  console.error(`\nFAIL:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("\nsession:branches:sweep:test — all assertions passed.");
