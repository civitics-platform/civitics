#!/usr/bin/env node
// scripts/test-cc-runner.mjs — the CC runner's profile builder, its session
// reader and its launcher (cc-526, cc-527, cc-529); and how `watch` comes to run new
// code (cc-534). No session is started: `claude` is a function handed in. No watch is
// either: its child is a function, or a script this test writes in a folder of its own.
//
// Run:   pnpm cc:runner:test
// Exit:  0 on pass, 1 on fail.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CHILD, RESTART, changesSince, importGraph, keepWatching, startWatch } from "./lib/cc-restart.mjs";
import {
  GUARD_PATH,
  buildProfile,
  launchProbe,
  launchedId,
  probeProblem,
  profileProblem,
  readSession,
  sessionLines,
} from "./lib/cc-runner.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
let failed = 0;
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) return console.log(`  ✓ ${label}`);
  failed++;
  console.error(`  ✗ ${label}\n     expected: ${e}\n     actual:   ${a}`);
}

console.log("buildProfile");
const settings = JSON.parse(readFileSync(join(HERE, "..", ".claude/settings.local.json"), "utf8"));
const guardFile = "C:\\repo\\.claude\\hooks\\unattended-guard-hook.mjs";
const logFile = "C:\\prompts here\\runner\\guard.log";
const profile = buildProfile({ ask: settings.permissions.ask, guardFile, logFile });
eq("every ask rule of the tree's settings is a deny, and so is every MCP tool", profile.permissions.deny, [...settings.permissions.ask, "mcp__*"]);
eq("and there are some", settings.permissions.ask.length > 0, true);
eq("the built-in MCP server is off", profile.disableArtifact, true);
eq("auto mode", profile.permissions.defaultMode, "auto");
eq("no isolation: the session stays where it starts", profile.worktree, { bgIsolation: "none" });
eq("the guard, for every tool, by an absolute path with forward slashes, with its log, and a failure of it blocks", profile.hooks.PreToolUse, [
  { matcher: "*", hooks: [{ type: "command", command: 'node "C:/repo/.claude/hooks/unattended-guard-hook.mjs" --log "C:/prompts here/runner/guard.log"', onFailure: "block" }] },
]);
eq("nothing refers to a shell variable", /\$|%[A-Z_]+%/.test(JSON.stringify(profile)), false);
eq("whatever would still ask is denied, with or without ask rules", [
  profile.permissions.denyInsteadOfPrompting,
  buildProfile({ guardFile, logFile }).permissions,
], [true, { defaultMode: "auto", deny: ["mcp__*"], denyInsteadOfPrompting: true }]);
eq("a repeated ask rule is one deny", buildProfile({ ask: ["Bash(rm *)", "Bash(rm *)"], guardFile, logFile }).permissions.deny, ["Bash(rm *)", "mcp__*"]);
eq("the guard file is in the tree", existsSync(join(HERE, "..", GUARD_PATH)), true);
eq("a profile with the guard may be launched", profileProblem(profile, guardFile), null);
const guardFor = (matcher) => ({ hooks: { PreToolUse: [{ matcher, hooks: profile.hooks.PreToolUse[0].hooks }] } });
eq("so may one that leaves the matcher out", [undefined, ""].map((m) => profileProblem(guardFor(m), guardFile)), [null, null]);
eq("one without it may not", [{}, null].map((p) => profileProblem(p, guardFile) !== null), [true, true]);
eq("nor one that guards some tools only", ["Write", "Bash", "Bash|Monitor"].map((m) => profileProblem(guardFor(m), guardFile) !== null), [true, true, true]);

const reviewProfile = buildProfile({ ask: settings.permissions.ask, guardFile, logFile, review: "C:\\prompts here", boardDir: "C:\\prompts here\\board" });
eq("the review profile tells the guard its mode and its folder", reviewProfile.hooks.PreToolUse[0].hooks[0].command, 'node "C:/repo/.claude/hooks/unattended-guard-hook.mjs" --review "C:/prompts here" --log "C:/prompts here/runner/guard.log"');
eq("and its commands the same folder", reviewProfile.env, { CIVITICS_CC_PROMPTS_DIR: "C:/prompts here", CIVITICS_CC_BOARD_DIR: "C:/prompts here/board" });
const { env: _env, hooks: _hooks, ...rest } = reviewProfile;
eq("the rest of it is the unattended one", rest, (({ hooks: _, ...r }) => r)(profile));
eq("the unattended one has neither", ["env" in profile, profile.hooks.PreToolUse[0].hooks[0].command.includes("--review")], [false, false]);
eq("it may be launched: it carries the guard", profileProblem(reviewProfile, guardFile), null);

const guardWith = (over) => ({ hooks: { PreToolUse: [{ matcher: "*", hooks: [{ ...profile.hooks.PreToolUse[0].hooks[0], ...over }] }] } });
eq("nor one whose guard may fail and let the call through", [undefined, "continue", true].map((onFailure) => /onFailure/.test(profileProblem(guardWith({ onFailure }), guardFile))), [true, true, true]);
eq("another hook that blocks does not stand in for it", /onFailure/.test(profileProblem({ hooks: { PreToolUse: [...guardWith({ onFailure: undefined }).hooks.PreToolUse, { hooks: [{ type: "command", command: "node x.mjs", onFailure: "block" }] }] } }, guardFile)), true);
eq("a hook beside the guard is no problem", profileProblem({ hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "node x.mjs" }] }, ...profile.hooks.PreToolUse] } }, guardFile), null);

console.log("readSession (cc-525's table)");
for (const [label, s, want] of [
  ["at work", { status: "busy", state: "working" }, "working"],
  ["at a permission prompt", { status: "waiting", state: "blocked", waitingFor: "permission prompt" }, "needs input"],
  ["finished", { status: "idle", state: "done" }, "done"],
  ["finished, and its process is gone: the list then gives no status (cc-535)", { state: "done" }, "done"],
  ["prompt answered No, or stopped and respawned", { status: "idle", state: "working" }, "stopped · not working"],
  ["waitingFor wins over a state that says working", { status: "idle", state: "working", waitingFor: "permission prompt" }, "needs input"],
  ["blocked with no waitingFor: not seen yet", { status: "waiting", state: "blocked" }, "unknown"],
  ["an interactive session has no state", { status: "busy", kind: "interactive" }, "unknown"],
  ["a state word it does not know", { status: "busy", state: "hibernating" }, "unknown"],
  ["a status word it does not know", { status: "paused", state: "working" }, "unknown"],
  ["not an object", "working", "unknown"],
  ["null", null, "unknown"],
  ["a list", [], "unknown"],
]) eq(label, readSession(s), want);

console.log("sessionLines");
eq("one line a session, columns aligned", sessionLines(JSON.stringify([
  { id: "92d4a35f", name: "cc-probe-a", status: "idle", state: "done" },
  { sessionId: "4b1ce14a-e7e7-44d8", name: "Issue 526", status: "busy" },
  null,
])), ["cc-probe-a  92d4a35f  done", "Issue 526   4b1ce14a  unknown", "(no name)   (no id)   unknown"]);
eq("shapes it does not know never throw", ['{"sessions":[]}', "", "not json", "3"].map((t) => /unknown$/.test(sessionLines(t)[0])), [true, true, true, true]);
eq("none", sessionLines("[]"), ["(no sessions)"]);

console.log("launchProbe");
eq("the id in claude's own line", launchedId("backgrounded · 92d4a35f · cc-probe-a\n"), "92d4a35f");
eq("no id", launchedId("something else"), null);
for (const [label, a] of [
  ["a work item's name", { name: "cc-527", prompt: "x" }],
  ["the bare prefix", { name: "cc-probe-", prompt: "x" }],
  ["a name with a space", { name: "cc-probe-a b", prompt: "x" }],
  ["no name", { prompt: "x" }],
  ["no prompt", { name: "cc-probe-a", prompt: " " }],
  ["a slash command", { name: "cc-probe-a", prompt: "/cc 527" }],
  ["/cc inside the text", { name: "cc-probe-a", prompt: "Please run /cc 527" }],
]) eq(`refused: ${label}`, typeof probeProblem(a), "string");
eq("a path that contains /cc- is not a command", probeProblem({ name: "cc-probe-e", prompt: "Read docs/cc/README.md" }), null);

function fake({ bg = { ok: true, out: "backgrounded · 92d4a35f · cc-probe-a\n" } } = {}) {
  const calls = [];
  const log = [];
  const exec = (args, o) => {
    calls.push({ args, cwd: o.cwd });
    return args[0] === "--version" ? { ok: true, out: "2.1.358 (Claude Code)\n" } : bg;
  };
  const res = launchProbe({
    name: "cc-probe-a", prompt: 'Run: node -p "process.cwd()"', profileFile: "P.json", primary: "C:/repo",
    exec, append: (l) => log.push(l), now: () => new Date("2026-12-30T07:00:00Z"),
  });
  return { res, calls, log };
}
let f = fake();
eq("started in the primary, with the name, the profile and no MCP server", f.calls.at(-1), {
  args: ["--bg", 'Run: node -p "process.cwd()"', "--name", "cc-probe-a", "--settings", "P.json", "--strict-mcp-config", "--no-chrome"], cwd: "C:/repo",
});
eq("one JSON line in the log", f.log, [
  '{"at":"2026-12-30T07:00:00.000Z","event":"launch","name":"cc-probe-a","session":"92d4a35f","claude_version":"2.1.358 (Claude Code)"}\n',
]);
eq("ok", [f.res.ok, f.res.session], [true, "92d4a35f"]);
f = fake({ bg: { ok: false, out: "(no answer in 60 s; stopped)" } });
eq("a launch with no answer is logged and is a problem", [f.res.ok, f.log.length, JSON.parse(f.log[0]).session], [false, 1, null]);
let started = 0;
const refused = launchProbe({ name: "cc-1", prompt: "x", profileFile: "P", primary: "C:/", exec: () => started++, append: () => started++ });
eq("a refusal starts nothing and logs nothing", [refused.ok, started], [false, 0]);

console.log("the command line");
const cli = (...args) => spawnSync(process.execPath, [join(HERE, "cc-runner.mjs"), ...args], { encoding: "utf8", timeout: 30_000 });
for (const args of [[], ["launch", "527"], ["launch", "--probe", "/cc 527", "--name", "cc-probe-a"], ["launch", "--probe", "x", "--name", "cc-527"], ["hold"], ["stop", "x"], ["nonsense"]]) {
  eq(`exit 1: cc:runner ${args.join(" ")}`, cli(...args).status, 1);
}

console.log("watch: its own code (cc-534)");
const scratch = mkdtempSync(join(tmpdir(), "cc-restart-test-"));
const put = (name, text) => {
  mkdirSync(dirname(join(scratch, name)), { recursive: true });
  writeFileSync(join(scratch, name), text);
  return join(scratch, name);
};
const entry = put("s/a.mjs", 'import fs from "node:fs";\nimport { x } from "./lib/b.mjs";\nimport {\n  y,\n} from "./lib/c.mjs";\nimport "./d.mjs";\nawait import("./e.mjs");\n');
put("s/lib/b.mjs", 'export { z } from "../f.mjs";\nexport const x = 1;\n');
put("s/lib/c.mjs", 'import "../a.mjs";\nimport "../../outside.mjs";\nexport const y = 1;\n'); // a circle, and a file outside the folder
for (const f of ["s/d.mjs", "s/e.mjs", "s/f.mjs", "s/unused.mjs", "outside.mjs"]) put(f, "export const z = 1;\n");
const names = (files) => files.map((f) => f.slice(scratch.length + 1).replace(/\\/g, "/"));
const files = importGraph(entry);
eq("every form of import, through other files, a circle too; not what is outside, nor what nobody imports", names(files), ["s/a.mjs", "s/d.mjs", "s/e.mjs", "s/f.mjs", "s/lib/b.mjs", "s/lib/c.mjs"]);
const changes = changesSince(files, scratch);
const stages = [changes()];
put("s/unused.mjs", "changed");
put("s/d.mjs", "export const z = 1;\n"); // written again, the same
stages.push(changes());
put("s/lib/b.mjs", "changed");
rmSync(join(scratch, "s/f.mjs"));
stages.push(changes(), changesSince(files, scratch)());
eq("nothing; nothing for a file that is not its own or reads the same; then the changed and the missing one, until the next start", stages, [[], [], ["s/f.mjs", "s/lib/b.mjs"], []]);
const hook = 'import { writeSync } from "node:fs"; export async function load(url, context, next) { if (url.startsWith("file:")) writeSync(1, "LOADED " + url + "\\n"); return next(url, context); }';
const register = `import { register } from "node:module"; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hook)}`)});`;
const nodeLoads = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(register)}`, join(HERE, "cc-runner.mjs")], { encoding: "utf8", timeout: 30_000 }).stdout;
eq("for the runner it is exactly what Node loads", importGraph(join(HERE, "cc-runner.mjs")), [...new Set([...nodeLoads.matchAll(/^LOADED (.+)$/gm)].map((m) => fileURLToPath(m[1].trim())))].sort());

console.log("watch: the loop around it");
/** keepWatching over children that end with these codes; the code it gives back, and how many it started. */
const loop = async (codes) => {
  let n = 0;
  return [await keepWatching(async () => codes[n++]), n];
};
eq("a restart code starts another child; any other ends the loop with it", [await loop([RESTART, RESTART, 0]), await loop([1, 0]), await loop([0])], [[0, 3], [1, 1], [0, 1]]);
const { cli: commandLine } = await import("./cc-runner.mjs");
/** What the command line does with these words: [exit code, what it ran itself, what it gave each child]. */
const words = async (line, { ends = [0], returns } = {}) => {
  const ran = [];
  const children = [];
  const code = await commandLine(line.split(" "), { inner: async (argv) => (ran.push(argv.join(" ")), returns), startChild: async (flags) => (children.push(flags.join(" ")), ends[children.length - 1]) });
  return [code, ran, children];
};
eq("watch is a loop of children, each with its flags", [await words("watch", { ends: [RESTART, 0] }), await words("watch --dry-run", { ends: [1] })], [[0, [], ["", ""]], [1, [], ["--dry-run"]]]);
eq("--once has no loop around it, nor has any other command", [await words("watch --once"), await words("watch --dry-run --once"), await words("status")], [[0, ["watch --once"], []], [0, ["watch --dry-run --once"], []], [0, ["status"], []]]);
eq("the child runs the watch itself, and its restart is its exit code", await words(`watch ${CHILD} --dry-run`, { returns: RESTART }), [RESTART, [`watch ${CHILD} --dry-run`], []]);

const standIn = put("child.mjs", `import { appendFileSync, readFileSync } from "node:fs";
const log = ${JSON.stringify(join(scratch, "children.log"))};
appendFileSync(log, process.argv.slice(2).join(" ") + "\\n");
process.exitCode = readFileSync(log, "utf8").split("\\n").length > 2 ? 3 : ${RESTART};`);
eq("real processes: the second child starts when the first one asks, and the loop ends with its code", [await keepWatching(() => startWatch(standIn, ["--dry-run"])), readFileSync(join(scratch, "children.log"), "utf8")], [3, `watch ${CHILD} --dry-run\n`.repeat(2)]);
const before = process.listenerCount("SIGINT");
eq("a child that cannot even start is an exit code, and no signal is left handled", [await startWatch(join(scratch, "no-such.mjs"), []), process.listenerCount("SIGINT")], [1, before]);
rmSync(scratch, { recursive: true, force: true }); // this test's own folder

if (failed) {
  console.error(`\ntest-cc-runner: ${failed} failed`);
  process.exit(1);
}
console.log("\ntest-cc-runner: all passed");
