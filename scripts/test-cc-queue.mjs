#!/usr/bin/env node
// scripts/test-cc-queue.mjs — the CC runner's queue (cc-528, cc-529): every rule of
// decide() failing alone, every state, every timeout; then the commands, in a
// folder of this test's own with a stand-in for claude. No session is started or
// stopped, and prod's session:held is never read.
//
// Run:   pnpm cc:runner:test
// Exit:  0 on pass, 1 on fail.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOUNDARY_CLOSED, STATES, actionText, countsLine, decide, elapsed, liveProblem, readConfig, sessionFor, tableLines } from "./lib/cc-queue.mjs";
import { parseWhen, whenStatus } from "./lib/cc-front-matter.mjs";

let failed = 0;
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) return console.log(`  ✓ ${label}`);
  failed++;
  console.error(`  ✗ ${label}\n     expected: ${e}\n     actual:   ${a}`);
}

const NOW = Date.parse("2026-12-31T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60_000).toISOString();

/** An item that passes every rule, unless `over` changes it. cc-800 and cc-801 have reported. */
function item(n, over = {}) {
  const fm = { cc: String(n), lane: "hygiene", when: "any", attended: "unattended-ok", posture: "code-only", ...over.fm };
  const when = whenStatus(parseWhen(fm.when), { nowMs: NOW, reportFinishedMs: (d) => (d <= 801 ? NOW - 60_000 : undefined) });
  return { n, hasFrontMatter: true, fm, problems: [], when, report: false, ...over, files: over.files ?? {}, ...(over.fm ? { fm } : {}) };
}
const base = { sessions: [], verify: { 800: { fail: 0 }, 801: { fail: 2, first: "commit abc is on origin/main" } }, now: NOW };
const run = (items, over = {}) => decide({ ...base, items, ...over });
const state = (r, n) => { const s = r.states.find((x) => x.n === n); return s ? [s.state, s.why] : null; };
const starts = (r) => r.actions.filter((a) => a.do === "start").map((a) => a.n);
const RUNNING = { running: { started_at: ago(12) } };
const LAUNCHED = { launch: { session: "aaaaaaa1", launched_at: ago(20) } };
const WAITING = { id: "aaaaaaa1", name: "cc-900", status: "waiting", state: "blocked", waitingFor: "permission prompt" };
const IDLE = { id: "aaaaaaa1", name: "cc-900", status: "idle", state: "working" };
const DONE = { id: "aaaaaaa1", name: "cc-900", status: "idle", state: "done" };
const BUSY = { id: "aaaaaaa1", name: "cc-900", status: "busy", state: "working" };

console.log("decide: the rules, each failing alone");
let r = run([item(900)]);
eq("nothing in the way: ready, and started", [state(r, 900), starts(r)], [["ready", "any time"], [900]]);
/** [rule, item, what else, the state it must read, a piece of why] */
for (const [label, it, over, want, why] of [
  ["1 a front-matter problem", item(900, { problems: ["lane: not a lane"] }), {}, "held", "lane: not a lane"],
  ["1 front matter that does not parse", item(900, { fm: undefined, problems: ["front matter did not parse"] }), {}, "held", "did not parse"],
  ["2 not marked unattended-ok", item(900, { fm: { attended: undefined } }), {}, "held", "not marked unattended-ok"],
  ["2 prod-writes", item(900, { fm: { posture: "prod-writes" } }), {}, "held", "prod-writes is started by hand"],
  ["2 no posture", item(900, { fm: { posture: undefined } }), {}, "held", "no `posture:`"],
  ["2 kind: step", item(900, { fm: { kind: "step", step: "s1" } }), {}, "held", "kind not built yet"],
  ["3 a dependency with no report", item(900, { fm: { when: "after cc-850" } }), {}, "waiting", "waits on cc-850"],
  ["3 no when:", item(900, { when: undefined }), {}, "held", "no `when:`"],
  ["4 a .hold", item(900, { files: { hold: {} } }), {}, "held", "cc-900.hold"],
  ["4 a .stopped", item(900, { files: { stopped: { reason: "never started" } } }), {}, "stopped", "never started"],
  ["4 a .running", item(900, { files: RUNNING }), {}, "running", "0:12"],
  ["4 a .launch", item(900, { files: { launch: { launched_at: ago(2) } } }), {}, "starting", "0:02"],
  ["4 a report", item(900, { report: true }), {}, "landed", ""],
  ["8 a dependency whose report has a FAIL", item(900, { fm: { when: "after cc-801" } }), {}, "held", "cc-801's report has 2 FAIL"],
  ["8 a dependency not verified", item(900, { fm: { when: "after cc-800" } }), { verify: {} }, "held", "cc-800's report has not been verified"],
  ["9 under minCc", item(900), { config: { minCc: 901 } }, "held", "under minCc 901"],
  ["10 paused", item(900), { paused: true }, "held", "paused"],
  ["a session list that could not be read", item(900), { sessions: null }, "held", "session list could not be read"],
]) {
  r = run([it], over);
  const [s, w] = state(r, 900);
  eq(`rule ${label}`, [s, w.includes(why), starts(r)], [want, true, []]);
}
eq("rule 2: a kind: fix stub starts", starts(run([item(900, { fm: { kind: "fix", fix: "FIX-1" } })])), [900]);
eq("rule 8: a dependency that verified does not hold it", starts(run([item(900, { fm: { when: "after cc-800" } })])), [900]);
eq("rule 9: its own number is enough", starts(run([item(900)], { config: { minCc: 900 } })), [900]);

console.log("decide: rules 5 to 7, against what is in flight");
const other = (over = {}) => item(880, { files: RUNNING, ...over });
r = run([other(), item(900)]);
eq("rule 5: neither names the other", [state(r, 900), starts(r)], [["held", "cc-880 in flight, and neither names the other"], []]);
eq("rule 5: it names the one in flight", starts(run([other(), item(900, { fm: { concurrent_with: ["880"] } })])), [900]);
eq("rule 5: the one in flight names it, as a bare number", starts(run([other({ fm: { concurrent_with: 900 } }), item(900)])), [900]);
eq("rule 5: one of two is not named", starts(run([other(), item(881, { files: RUNNING }), item(900, { fm: { concurrent_with: [880] } })])), []);
eq("rule 5: a marker with no prompt is in flight, and has no state of its own", (() => {
  const x = run([{ n: 870, hasFrontMatter: false, fm: null, problems: [], report: false, files: RUNNING }, item(900)]);
  return [starts(x), state(x, 870)];
})(), [[], null]);
eq("rule 5: a report on main with its .running still there is in flight", starts(run([other({ report: true }), item(900)])), []);
eq("rule 5: a .launch left beside a report is not", starts(run([item(880, { report: true, files: LAUNCHED }), item(900)])), [900]);
eq("rule 5: a stopped run is not", starts(run([other({ files: { ...RUNNING, stopped: { reason: "x" } } }), item(900)])), [900]);
r = run([other({ files: { ...RUNNING, stopped: { reason: "never started" } } }), item(900)], { sessions: [{ ...BUSY, name: "cc-880" }] });
eq("rule 5: a stopped run whose session still works is, and says so", [starts(r), state(r, 880)[1]], [[], "never started · its session still reads working"]);
const two = [item(880, { files: { ...RUNNING, launch: {} } }), item(881, { files: { ...RUNNING, launch: {} } })];
const free = item(900, { fm: { concurrent_with: [880, 881] } });
eq("rule 6: two started by the runner is the default most", state(run([...two, free]), 900), ["held", "2 started by the runner, and maxParallel is 2"]);
eq("rule 6: maxParallel 3 lets it start", starts(run([...two, free], { config: { maxParallel: 3 } })), [900]);
eq("rule 6: hand-started runs do not count", starts(run([other(), item(881, { files: RUNNING }), free])), [900]);
const reads = (n, over = {}) => item(n, { ...over, fm: { posture: "prod-reads", ...over.fm } });
eq("rule 7: another prod-reads item in flight", state(run([reads(880, { files: RUNNING }), reads(900, { fm: { concurrent_with: [880] } })], { held: 0 }), 900), ["held", "cc-880 is a prod-reads item in flight"]);
const landing = item(880, { files: RUNNING, fm: { attended: "supervised", posture: "prod-writes" } });
eq("rule 7: a supervised prod-writes run in flight", state(run([landing, reads(900, { fm: { concurrent_with: [880] } })], { held: 0 }), 900), ["held", "cc-880 is a supervised prod-writes run in flight"]);
eq("rule 7: code-only beside that one is fine when named", starts(run([landing, item(900, { fm: { concurrent_with: [880] } })])), [900]);
for (const [label, held, want] of [
  ["free", 0, [["ready", "any time"], [900], []]],
  ["held", 1, [["held", "session:held says prod is held"], [], []]],
  ["unreadable", 2, [["held", "session:held could not be read"], [], []]],
  ["not read yet, so it is asked for", undefined, [["held", "session:held has not been read"], [], [900]]],
]) {
  r = run([reads(900)], { held });
  eq(`rule 7: session:held ${label}`, [state(r, 900), starts(r), r.needsHeld], want);
}
eq("rule 7: it is not asked for when another rule fails", [run([reads(900)], { paused: true }).needsHeld, run([other(), reads(900)]).needsHeld, run([item(900)]).needsHeld], [[], [], []]);

console.log("decide: the order of starts");
eq("lowest first; the next one waits for the floor and stays ready", (() => {
  const x = run([item(900), item(901)]);
  return [starts(x), state(x, 901)[0]];
})(), [[900], "ready"]);
eq("two that name each other start together, a third does not", starts(run([item(900, { fm: { concurrent_with: [901, 902] } }), item(901, { fm: { concurrent_with: [902] } }), item(902)])), [900, 901]);
eq("two prod-reads never start together", starts(run([reads(900, { fm: { concurrent_with: [901] } }), reads(901)], { held: 0 })), [900]);

console.log("decide: the states not met above");
eq("yours: supervised, whatever else holds", state(run([item(900, { fm: { attended: "supervised", posture: "prod-writes" } })]), 900), ["yours", "any time"]);
r = run([landing], { sessions: [{ ...WAITING, name: "cc-880", id: "bbbbbbb1" }] });
eq("yours while it runs, and never timed out", [state(r, 880), r.actions], [["yours", "running 0:12"], []]);
const reported = (n, minCc, over = {}) => state(run([item(n, { report: true, ...over })], { config: { minCc } }), n);
eq("landed · verify FAILs, at minCc", reported(801, 801), ["landed · verify FAILs", "2 FAIL: commit abc is on origin/main"]);
eq("awaiting review, at minCc and above it", [reported(800, 800), reported(800, 799)], [["awaiting review", ""], ["awaiting review", ""]]);
eq("a supervised run that landed awaits review too", reported(800, 800, { fm: { attended: "supervised" } })[0], "awaiting review");
eq("under minCc, or with none, a report is landed, whatever it verifies as", [reported(800, 801), reported(801, 802), reported(800), reported(801)], Array(4).fill(["landed", ""]));
eq(".reviewed: no state", run([item(900, { report: true, files: { reviewed: {} } })]).states, []);
eq("no front matter: no state", run([{ n: 100, hasFrontMatter: false, fm: null, problems: [], report: true, files: {} }]).states, []);
eq("running past four hours is long, and is left alone", (() => {
  const x = run([item(900, { files: { ...LAUNCHED, running: { started_at: ago(241) } } })], { sessions: [BUSY] });
  return [state(x, 900), x.actions];
})(), [["running", "4:01 · long"], []]);
eq("a session that reads done with no report is shown", (() => {
  const x = run([item(900, { files: { ...LAUNCHED, ...RUNNING } })], { sessions: [DONE] });
  return [state(x, 900), x.actions, x.seen];
})(), [["running", "0:12 · its session reads done, and there is no report"], [], { 900: { reading: "done", at: NOW } }]);
eq("every state has a fixture", STATES.filter((s) => !readFileSync(new URL(import.meta.url), "utf8").includes(`"${s}"`)), []);

console.log("decide: the timeouts");
const launched = (min) => run([item(900, { files: { launch: { session: "aaaaaaa1", launched_at: ago(min) } } })]).actions;
eq("a .launch with no .running: 9 minutes, then 10", [launched(9), launched(10)], [[], [{ do: "mark", n: 900, reason: "never started" }]]);
const both = { ...LAUNCHED, ...RUNNING };
const timed = (session, min, over = {}) => {
  const reading = { [WAITING.state]: "needs input", [IDLE.state]: "stopped · not working", [DONE.state]: "done" }[session.state];
  const x = run([item(900, { files: both, ...over })], { sessions: [session], seen: { 900: { reading, at: NOW - min * 60_000 } } });
  return [state(x, 900), x.actions];
};
eq("needs input for 29 minutes", timed(WAITING, 29), [["needs input", "for 0:29"], []]);
eq("needs input for 30: its session is stopped", timed(WAITING, 30), [["needs input", "for 0:30"], [{ do: "stop", n: 900, session: "aaaaaaa1", reason: "waited on a prompt" }]]);
eq("not working for 9 minutes", timed(IDLE, 9), [["stopped · not working", "for 0:09"], []]);
eq("not working for 10, no report", timed(IDLE, 10), [["stopped · not working", "for 0:10"], [{ do: "mark", n: 900, reason: "ended without a report" }]]);
eq("not working for 10, with its report on main", timed(IDLE, 10, { report: true })[1], []);
const doneFor = "0:12 · its session reads done, and there is no report";
eq("done for 29 minutes, no report", timed(DONE, 29), [["running", doneFor], []]);
eq("done for 30, no report", timed(DONE, 30), [["running", doneFor], [{ do: "mark", n: 900, reason: "ended without a report" }]]);
eq("done for 30, with its report on main", timed(DONE, 30, { report: true }), [["running", "0:12"], []]);
eq("and once marked it holds the floor no longer", starts(run([item(900, { files: { ...both, stopped: { reason: "ended without a report" } } }), item(901)], { sessions: [DONE] })), [901]);
eq("a run nobody launched here is never timed out", [WAITING, IDLE, DONE].map((s) => timed(s, 99, { files: RUNNING })[1]), [[], [], []]);
r = run([item(900, { files: both })], { sessions: [WAITING], seen: { 900: { reading: "stopped · not working", at: NOW - 3_600_000 } } });
eq("another reading starts the clock again", [r.actions, r.seen], [[], { 900: { reading: "needs input", at: NOW } }]);
eq("a session back at work forgets it", run([item(900, { files: both })], { sessions: [BUSY], seen: r.seen }).seen, {});
eq("a stopped item is never started again", starts(run([item(900, { files: { stopped: {} } })])), []);

console.log("sessionFor");
eq("the id in .launch wins over a newer session of the same name", sessionFor(item(900, { files: LAUNCHED }), [{ ...BUSY, id: "ccccccc3", startedAt: 9 }, BUSY])?.id, "aaaaaaa1");
eq("by name, the newest", sessionFor(item(900), [{ ...BUSY, startedAt: 1 }, { ...BUSY, id: "ccccccc3", startedAt: 9 }])?.id, "ccccccc3");
eq("an interactive session is nobody's", sessionFor(item(900), [{ name: "cc-900", kind: "interactive", status: "busy" }]), null);

console.log("the switch, the config, the text");
const on = { switchOn: true, config: { minCc: 529 }, boundaryClosed: true };
eq("live: closed boundary, switch and minCc", liveProblem(on), null);
eq("each one missing is a reason", [{ boundaryClosed: false }, { switchOn: false }, { config: {} }, { config: { problem: "p" } }].map((o) => liveProblem({ ...on, ...o })?.slice(0, 12)), ["the unattend", "there is no ", "minCc is not", "p"]);
eq("as shipped the boundary is closed, and the switch and minCc are still needed", [BOUNDARY_CLOSED, liveProblem({ switchOn: false })], [true, "there is no runner.live file; minCc is not set in config.json"]);
eq("marked open, it starts nothing, whatever the switch says", liveProblem({ ...on, boundaryClosed: false }), "the unattended boundary is marked open in the code (BOUNDARY_CLOSED), and this version starts nothing");
eq("no config", readConfig(null), { maxParallel: 2 });
eq("a config with PowerShell's BOM", readConfig('\uFEFF{"maxParallel":1,"minCc":529}'), { maxParallel: 1, minCc: 529 });
eq("a config that is not one", ["{", "[]", '{"minCc":"529"}', '{"maxParallel":0}'].map((t) => typeof readConfig(t).problem), ["string", "string", "string", "string"]);
eq("elapsed", [elapsed(0), elapsed(59 * 60_000), elapsed(223 * 60_000), elapsed(Number.NaN)], ["0:00", "0:59", "3:43", "?"]);
r = run([item(799, { report: true }), item(800, { report: true }), other(), item(900)], { config: { minCc: 800 } });
eq("the table: landed first, running last", tableLines(r.states), ["cc-799   landed", "cc-800   awaiting review", "cc-900   held             cc-880 in flight, and neither names the other", "cc-880   running          0:12"]);
eq("the counts", [countsLine(r.states), countsLine([])], ["4 items: 1 landed, 1 awaiting review, 1 held, 1 running", "0 items: none"]);
eq("an action in words", [{ do: "start", n: 9 }, { do: "stop", n: 9, reason: "r" }, { do: "mark", n: 9, reason: "r" }].map(actionText), ["start cc-9", "stop cc-9: r", "mark as stopped cc-9: r"]);

// ── the commands ────────────────────────────────────────────────────────────
const { run: cc } = await import("./cc-runner.mjs");
const { parseBatch } = await import("./lib/cc-trunk-reports.mjs");
const top = mkdtempSync(join(tmpdir(), "cc-queue-test-"));

/** A prompts folder, a primary checkout and a claude of the test's own. */
function world({ prompts = { 900: {} }, bg = () => ({ ok: true, out: "backgrounded · 92d4a35f · cc\n" }), live = true } = {}) {
  const root = mkdtempSync(join(top, "w-"));
  const dir = join(root, "prompts");
  const primary = join(root, "repo");
  mkdirSync(join(dir, "runner"), { recursive: true });
  mkdirSync(join(primary, ".claude/hooks"), { recursive: true });
  writeFileSync(join(primary, ".claude/hooks/unattended-guard-hook.mjs"), "");
  writeFileSync(join(primary, ".claude/settings.local.json"), '{"permissions":{"ask":["Bash(rm *)"]}}');
  for (const [n, fm] of Object.entries(prompts)) {
    const all = { cc: n, lane: "hygiene", when: "any", attended: "unattended-ok", posture: "code-only", ...fm };
    writeFileSync(join(dir, `cc-prompt-${n}-x.md`), `---\n${Object.entries(all).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n# cc-${n} — x\n`);
  }
  if (live) {
    writeFileSync(join(dir, "runner/runner.live"), "");
    writeFileSync(join(dir, "runner/config.json"), '{"maxParallel":2,"minCc":900}');
  }
  const w = { dir, calls: [], lines: [], sessions: [], heldReads: 0, held: 0, clock: NOW, results: {}, slept: () => {} };
  w.deps = {
    cfg: { promptsDir: dir, mainCheckoutRoot: primary, lanes: ["hygiene"], desks: ["ops"] },
    exec: (args) => {
      w.calls.push(args.join(" "));
      if (args[0] === "--version") return { ok: true, out: "2.1.358 (Claude Code)\n" };
      if (args[0] === "agents") return { ok: true, out: JSON.stringify(w.sessions) };
      if (args[0] === "stop") return w.stop ? w.stop(args[1]) : { ok: true, out: "stopped" };
      return bg(w);
    },
    reports: () => ({ results: w.results, plans: new Set(), kept: w.results, ran: 0 }),
    heldExit: () => (w.heldReads++, w.held),
    now: () => w.clock,
    sleep: async () => w.slept(),
    out: (l) => w.lines.push(...String(l).split("\n")),
    boundaryClosed: true,
  };
  /** Run one command; the refusal's message, or what it printed. */
  w.cc = async (line, over = {}) => {
    w.lines = [];
    try {
      await cc(line.split(" "), { ...w.deps, ...over });
    } catch (e) {
      return `REFUSED ${e.message}`;
    }
    return w.lines.join("\n");
  };
  w.has = (name) => existsSync(join(dir, name));
  w.read = (name) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  w.log = () => (w.has("runner/runner.log") ? readFileSync(join(dir, "runner/runner.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
  w.started = () => w.calls.filter((c) => c.startsWith("--bg"));
  return w;
}

console.log("launch <n>");
let w = world({ live: false });
eq("as shipped, it says each reason and starts nothing", [await w.cc("launch 900", { boundaryClosed: BOUNDARY_CLOSED }), w.calls, w.has("cc-900.launch")], [
  "REFUSED cc-900 was not started: there is no runner.live file; minCc is not set in config.json", [], false,
]);
w = world();
eq("the switch and minCc do not start it while the boundary is open", [(await w.cc("launch 900", { boundaryClosed: false })).startsWith("REFUSED"), w.started()], [true, []]);
w = world({ bg: (x) => ((x.atLaunch = [x.read("cc-900.launch"), x.has("runner/profile.json")]), { ok: true, out: "backgrounded · 92d4a35f · cc-900\n" }) });
eq("live: it starts", await w.cc("launch 900"), "cc-900 started: session 92d4a35f");
eq("by claude --bg, with the profile and no MCP server", w.started(), [`--bg /cc 900 --name cc-900 --settings ${join(w.dir, "runner", "profile.json")} --strict-mcp-config --no-chrome`]);
const launchFile = { cc: 900, kind: "prompt", session: null, launched_at: "2026-12-31T12:00:00.000Z", version: "2.1.358 (Claude Code)" };
eq(".launch and the profile were there before claude ran", w.atLaunch, [launchFile, true]);
eq("and .launch then names the session", w.read("cc-900.launch"), { ...launchFile, session: "92d4a35f" });
eq("one line in the log", w.log(), [{ at: "2026-12-31T12:00:00.000Z", event: "start", cc: 900, session: "92d4a35f", claude_version: "2.1.358 (Claude Code)" }]);
eq("a second launch of it refuses", [await w.cc("launch 900"), w.started().length], ["REFUSED cc-900 was not started: it is starting (0:00)", 1]);
w = world({ prompts: { 900: { kind: "fix", fix: "FIX-1" } } });
eq("a FIX stub starts by its number, and .launch says what it is", [await w.cc("launch 900"), w.started()[0]?.slice(0, 12), w.read("cc-900.launch").kind], ["cc-900 started: session 92d4a35f", "--bg /cc 900", "fix"]);
w = world({ prompts: { 900: { kind: "fix", fix: "FIX-1" } } });
await ticks(w, "watch", []);
eq("and watch starts it the same way", [w.started().length, w.read("cc-900.launch").kind], [1, "fix"]);
w = world({ bg: () => ({ ok: false, out: "no" }) });
eq("a launch that fails leaves .stopped beside .launch", [(await w.cc("launch 900")).startsWith("REFUSED cc-900 did not start"), w.read("cc-900.stopped").reason, w.has("cc-900.launch")], [true, "launch failed: claude --bg did not report a session: no", true]);
w = world({ prompts: { 900: { posture: "prod-reads" }, 901: {} } });
eq("a code-only launch does not read session:held for another item", [await w.cc("launch 901"), w.heldReads], ["cc-901 started: session 92d4a35f", 0]);
w = world({ prompts: { 900: { posture: "prod-reads" } } });
w.held = 1;
eq("a prod-reads one does, once", [await w.cc("launch 900"), w.heldReads, w.started()], ["REFUSED cc-900 was not started: it is held (session:held says prod is held)", 1, []]);
eq("no such prompt", (await w.cc("launch 999")).startsWith("REFUSED no cc-prompt-999"), true);

console.log("watch");
w = world({ live: false, prompts: { 899: { attended: "supervised", posture: "prod-writes" }, 900: {}, 901: {} } });
const dryOnce = await w.cc("watch --dry-run --once");
eq("one dry tick, whole", dryOnce.split("\n"), [
  "12-31 12:00Z  dry (--dry-run): nothing is started or stopped; no minCc is set, so every number counts",
  "12-31 12:00Z  3 items: 1 yours, 2 ready",
  "12-31 12:00Z  cc-899   yours  any time",
  "12-31 12:00Z  cc-900   ready  any time",
  "12-31 12:00Z  cc-901   ready  any time",
  "12-31 12:00Z  would start cc-900",
]);
eq("it started nothing, wrote no marker and took no lock", [w.started(), ["cc-900.launch", "runner/watch.lock"].filter(w.has), w.log().map((l) => l.action)], [[], [], ["start cc-900"]]);
eq("without --dry-run it is as dry, and says why", [(await w.cc("watch --once")).includes("dry (there is no runner.live file; minCc is not set in config.json)"), w.started()], [true, []]);

/** Run watch for as many ticks as there are steps; each step changes the world between two ticks. */
async function ticks(x, line, steps) {
  const blocks = [];
  x.slept = async () => {
    blocks.push(x.lines.splice(0));
    const step = steps.shift();
    if (!step) throw new Error("end of test");
    x.clock += 60_000;
    await step();
  };
  const end = await x.cc(line);
  if (end !== "REFUSED end of test") blocks.push(end);
  return blocks;
}
let second;
w = world({ live: false, prompts: { 900: {}, 901: { when: "after cc-900" } } });
const day = await ticks(w, "watch --dry-run", [
  async () => {
    const mine = w.lines;
    second = [await w.cc("watch --dry-run"), w.has("runner/watch.lock")];
    w.lines = mine;
  },
  () => writeFileSync(join(w.dir, "cc-900.running"), JSON.stringify({ started_at: ago(0) })),
  () => { rmSync(join(w.dir, "cc-900.running")); w.results = { 900: { fail: 0, first: "", finished_ms: NOW } }; },
  () => writeFileSync(join(w.dir, "cc-900.reviewed"), "{}"),
]);
eq("a second watch refuses while the first holds the lock", [second[0].startsWith(`REFUSED a watch is already running: process ${process.pid}`), second[1]], [true, true]);
eq("a tick where nothing changed prints nothing", day[1], []);
eq("a hand start is one line", day[2], ["12-31 12:02Z  cc-900  ready → running  0:02"]);
eq("its landing opens the next one", day[3], ["12-31 12:03Z  cc-900  running → landed", "12-31 12:03Z  cc-901  waiting → ready  cc-900 reported · ready since 2026-12-31T12:00:00Z", "12-31 12:03Z  would start cc-901"]);
eq("a reviewed item leaves the table", day[4], ["12-31 12:04Z  cc-900  landed → gone from the table"]);
eq("the lock is gone when watch ends", w.has("runner/watch.lock"), false);
writeFileSync(join(w.dir, "runner/watch.lock"), '{"pid":999999999,"started_at":"x"}');
eq("a lock whose process is gone is taken over", (await ticks(w, "watch --dry-run", [])).length, 1);
eq("a watch that lost its lock ends, and leaves it to the other", [(await ticks(w, "watch --dry-run", [() => writeFileSync(join(w.dir, "runner/watch.lock"), '{"pid":1}')])).at(-1), w.read("runner/watch.lock")], ["REFUSED another watch has taken the lock; this one ends", { pid: 1 }]);

w = world({ prompts: { 900: { concurrent_with: "[901]" }, 901: {}, 902: { posture: "prod-reads", concurrent_with: "[900, 901]" } } });
const liveDay = await ticks(w, "watch", [
  () => writeFileSync(join(w.dir, "runner/runner.paused"), "{}"),
  () => { rmSync(join(w.dir, "runner/runner.live")); rmSync(join(w.dir, "runner/runner.paused")); },
]);
eq("live: it starts two that name each other, and never a third", [liveDay[0][0], w.started().map((c) => c.slice(5, 12))], ["12-31 12:00Z  live: at most 2 at once, from cc-900 up", ["/cc 900", "/cc 901"]]);
eq("taking the switch away turns it dry at the next tick", liveDay[2][0], "12-31 12:02Z  dry (there is no runner.live file): nothing is started or stopped");
eq("session:held is read once a tick at the most", w.heldReads <= 3, true);
w = world();
w.sessions = [{ id: "92d4a35f", name: "cc-900", status: "waiting", state: "blocked", waitingFor: "permission prompt" }];
await ticks(w, "watch", [() => {}, () => { w.clock += 30 * 60_000; }]);
eq("live: a session at a prompt for half an hour is stopped", [w.calls.filter((c) => c.startsWith("stop")), w.read("cc-900.stopped").reason], [["stop 92d4a35f"], "waited on a prompt"]);
w = world();
writeFileSync(join(w.dir, "cc-900.launch"), JSON.stringify({ session: "92d4a35f", launched_at: ago(10) }));
await ticks(w, "watch", []);
eq("live: a launch that never ran is marked, and nothing is started or stopped", [w.read("cc-900.stopped").reason, w.calls.filter((c) => !c.startsWith("agents"))], ["never started", []]);
w = world({ prompts: { 900: {}, 901: {} } });
writeFileSync(join(w.dir, "cc-900.launch"), JSON.stringify({ session: "92d4a35f", launched_at: ago(60) }));
writeFileSync(join(w.dir, "cc-900.running"), JSON.stringify({ started_at: ago(59) }));
w.sessions = [{ id: "92d4a35f", name: "cc-900", status: "idle", state: "done" }];
const over = await ticks(w, "watch", [() => { w.clock += 28 * 60_000; }, () => {}, () => {}]);
eq("live: a session that ended without a report is marked at 30 minutes, not 29, and the next one starts a tick later", [over[1], over[2], w.read("cc-900.stopped").reason, w.started().map((c) => c.slice(5, 12))], [
  [], ["12-31 12:30Z  cc-900 marked as stopped: ended without a report"], "ended without a report", ["/cc 901"],
]);
w = world();
const failing = await ticks(w, "watch --dry-run", [() => { w.deps.cfg.promptsDir = w.dir; writeFileSync(join(w.dir, "runner/config.json"), "{"); }]);
eq("a config that breaks while it runs turns it dry, not off", failing.length, 2);

console.log("status, pause, hold, stop");
w = world({ live: false });
eq("status", (await w.cc("status")).split("\n"), ["cc-900   ready  any time", "1 items: 1 ready. Nothing is started: there is no runner.live file; minCc is not set in config.json"]);
w = world({ prompts: { 898: {}, 899: {}, 900: {}, 901: {} } });
w.results = { 898: { fail: 0 }, 899: { fail: 1, first: "x" }, 900: { fail: 0 } };
const counted = "4 items: 2 landed, 1 awaiting review, 1 ready";
eq("status counts the landed ones under minCc and does not list them", (await w.cc("status")).split("\n"), ["cc-900   awaiting review", "cc-901   ready            any time", counted]);
eq("status --all lists them", (await w.cc("status --all")).split("\n"), ["cc-898   landed", "cc-899   landed", "cc-900   awaiting review", "cc-901   ready            any time", counted]);
w = world({ prompts: { 900: { posture: "prod-reads" } } });
eq("status never reads session:held", [(await w.cc("status")).split("\n")[0], w.heldReads], ["cc-900   held  session:held has not been read", 0]);
w = world();
eq("pause, twice", [await w.cc("pause"), await w.cc("pause"), w.has("runner/runner.paused")], ["paused: nothing new starts. Runs in flight go on.", "already paused", true]);
eq("a paused runner does not launch", await w.cc("launch 900"), "REFUSED cc-900 was not started: it is held (paused)");
eq("resume, twice", [await w.cc("resume"), await w.cc("resume"), w.has("runner/runner.paused")], ["resumed", "not paused", false]);
eq("hold", [await w.cc("hold 900"), await w.cc("hold 900"), await w.cc("launch 900")], ["cc-900 is held", "cc-900 is already held", "REFUSED cc-900 was not started: it is held (cc-900.hold)"]);
eq("release", [await w.cc("release 900"), await w.cc("release 900"), w.has("cc-900.hold")], ["cc-900 is released", "cc-900 is not held", false]);
eq("stop with no session says what to do instead", [(await w.cc("stop 900")).includes("pnpm cc:runner hold 900"), w.has("cc-900.stopped")], [true, false]);
await w.cc("launch 900");
writeFileSync(join(w.dir, "cc-900.running"), "{}");
eq("stop, with a reason", [(await w.cc("stop 900 wrong branch")).startsWith("cc-900 stopped: wrong branch."), w.calls.at(-1), w.read("cc-900.stopped"), w.has("cc-900.running")], [true, "stop 92d4a35f", { cc: 900, reason: "wrong branch", session: "92d4a35f", stopped_at: "2026-12-31T12:00:00.000Z" }, true]);
eq("a stopped item is not launched again", await w.cc("launch 900"), "REFUSED cc-900 was not started: it is stopped (wrong branch)");
w = world();
await w.cc("launch 900");
w.stop = () => ({ ok: false, out: "no such session" });
w.sessions = [{ id: "92d4a35f", name: "cc-900", status: "busy", state: "working" }];
eq("a session that would not stop is not called stopped", [await w.cc("stop 900"), w.has("cc-900.stopped")], ["REFUSED cc-900's session 92d4a35f did not stop: no such session", false]);
w.sessions = [];
eq("one that is already gone is", [(await w.cc("stop 900")).startsWith("cc-900 stopped: stopped by hand."), w.has("cc-900.stopped")], [true, true]);

console.log("reports on main");
eq("git's batch output, with a missing blob and text that is not ASCII", parseBatch(Buffer.from("aa blob 4\nä·\nbb missing\ncc blob 3\nx\ny\n"), ["aa", "bb", "cc"]), { aa: "ä·", cc: "x\ny" });
const { trunkReports } = await import("./lib/cc-trunk-reports.mjs");
const { loadCcConfig } = await import("./lib/cc-config.mjs");
const first = trunkReports({ cfg: loadCcConfig() });
const again = trunkReports({ cfg: loadCcConfig(), kept: first.kept });
eq("this repo's reports: verified once, then kept", [first.ran > 390, again.ran, again.results[527]], [true, 0, first.results[527]]);
eq("cc-527's reads as cc:verify had it", [first.results[527].fail, first.results[527].finished_ms, first.plans.has("cc-runner")], [0, Date.parse("2026-12-31T03:20:33Z"), true]);

rmSync(top, { recursive: true, force: true }); // this test's own folder
if (failed) {
  console.error(`\ntest-cc-queue: ${failed} failed`);
  process.exit(1);
}
console.log("\ntest-cc-queue: all passed");
