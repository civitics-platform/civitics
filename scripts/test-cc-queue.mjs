#!/usr/bin/env node
// scripts/test-cc-queue.mjs — the CC runner's queue (cc-528, cc-529, cc-533): every rule of
// decide() failing alone, every state, every timeout; then the commands, in a
// folder of this test's own with a stand-in for claude, and for every command of a
// tick or a landing. No session is started or stopped, prod's session:held is never
// read, and no fetch, pull, sweep, board or gh runs.
//
// Run:   pnpm cc:runner:test
// Exit:  0 on pass, 1 on fail.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOUNDARY_CLOSED, STATES, actionText, countsLine, decide, elapsed, liveProblem, readConfig, reviewDue, reviewText, sessionFor, tableLines } from "./lib/cc-queue.mjs";
import { localDay } from "./lib/cc-reviews.mjs";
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
const unmarked = (min, sessions) => {
  const x = run([item(900, { files: { launch: { session: "aaaaaaa1", launched_at: ago(min) } } })], { sessions });
  return [state(x, 900), x.actions.map((a) => [a.do, a.reason])];
};
for (const [min, working, none] of [
  [9, [["starting", "0:09"], []], [["starting", "0:09"], []]],
  [10, [["starting", "0:10 · its session is working"], []], [["starting", "0:10"], [["mark", "never started"]]]],
  [29, [["starting", "0:29 · its session is working"], []], [["starting", "0:29"], [["mark", "never started"]]]],
  [30, [["starting", "0:30 · its session is working"], [["mark", "never marked itself"]]], [["starting", "0:30"], [["mark", "never started"]]]],
]) eq(`no marker after ${min} minutes: its session works, then there is none (cc-534)`, [unmarked(min, [BUSY]), unmarked(min, [])], [working, none]);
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

console.log("decide: the session list cannot be read (cc-534)");
for (const [label, files, reading, min, want] of [
  ["needs input", both, "needs input", 30, ["needs input", "for 0:30"]],
  ["not working", both, "stopped · not working", 10, ["stopped · not working", "for 0:10"]],
  ["done", both, "done", 30, ["running", doneFor]],
  ["landing", { launch: { ...LAUNCHED.launch, running_seen_at: ago(18) } }, "landing", 15, ["landing", "its marker is gone, no report on main yet · 0:15"]],
]) {
  const kept = { 900: { reading, at: NOW - min * 60_000 } };
  const x = run([item(900, { files })], { sessions: null, seen: kept });
  eq(`${label}, past its limit: the wait goes on, its start is kept, and nothing is timed out`, [state(x, 900), x.actions, x.seen], [want, [], kept]);
}
eq("nor is a launch with no marker, and no clock is started", ((x) => [x.actions, x.seen])(run([item(900, { files: LAUNCHED }), item(901, { files: { launch: { ...LAUNCHED.launch, running_seen_at: ago(1) } } })], { sessions: null })), [[], {}]);

console.log("decide: a run that is over (cc-533)");
const SEEN = { launch: { session: "aaaaaaa1", launched_at: ago(90), running_seen_at: ago(88) } };
const gone = (min, session = DONE) => {
  const x = run([item(900, { files: SEEN }), item(901)], { sessions: [session], seen: { 900: { reading: "landing", at: NOW - min * 60_000 } } });
  return [state(x, 900), x.actions];
};
const goneFor = (t) => ["landing", `its marker is gone, no report on main yet · ${t}`];
eq("its marker was there and is gone, with no report: landing, and it holds the floor", gone(0), [goneFor("0:00"), []]);
eq("for 14 minutes", gone(14), [goneFor("0:14"), []]);
eq("for 15: it is marked, and the next tick's floor is free", gone(15), [goneFor("0:15"), [{ do: "mark", n: 900, reason: "its marker went and no report came" }]]);
eq("whatever its session reads", [BUSY, WAITING, IDLE].map((s) => gone(15, s)[0][0]), ["landing", "landing", "landing"]);
eq("the clock starts when the marker is first missed, not at the launch", run([item(900, { files: SEEN })], { sessions: [DONE], seen: { 900: { reading: "done", at: NOW - 3_600_000 } } }).seen, { 900: { reading: "landing", at: NOW } });
eq("a marker that was never seen still reads starting, and then never started", [1, 10].map((min) => {
  const x = run([item(900, { files: { launch: { launched_at: ago(min) } } })]);
  return [state(x, 900)[0], x.actions.map((a) => a.reason)];
}), [["starting", []], ["starting", ["never started"]]]);
const lands = (over) => run([item(900, { report: true, files: SEEN, ...over })]).actions;
eq("its report on main and its marker gone: it lands", lands({}), [{ do: "land", n: 900 }]);
eq("also one that was marked stopped before its report came", lands({ files: { ...SEEN, stopped: { reason: "x" } } }), [{ do: "land", n: 900 }]);
eq("not while its marker is there, nor twice, nor a run started by hand, nor one already reviewed", [{ ...SEEN, ...RUNNING }, { ...SEEN, landed: {} }, {}, { ...SEEN, reviewed: {} }].map((files) => lands({ files })), [[], [], [], []]);
eq("a yours item says whether it is ready", run([item(900, { fm: { attended: "supervised" } }), item(901, { fm: { attended: "supervised", when: "after cc-850" } }), item(902, { fm: { attended: "supervised" }, files: RUNNING })]).states.map((s) => s.ready), [true, false, false]);

console.log("reviewDue: what keeps a desk from draining (cc-534)");
const VERIFIED = { 800: { fail: 0, finished_ms: NOW - 60_000 }, 801: { fail: 2, first: "x", finished_ms: NOW - 60_000 }, 802: { fail: 0, finished_ms: NOW - 60_000 } };
/** The review half of a tick over `items`, from cc-800 up. */
function review(items, { claim, ...over } = {}) {
  const inputs = { ...base, verify: VERIFIED, config: { minCc: 800 }, items, ...over };
  return reviewDue({ ...inputs, claim, states: decide(inputs).states });
}
const ops = (n, over = {}) => item(n, { ...over, fm: { desk: "ops", ...over.fm } });
const app = (n, over = {}) => item(n, { ...over, fm: { desk: "app", ...over.fm } });
const reportOf = (n, over = {}) => ops(n, { report: true, ...over });
const supervised = { attended: "supervised", posture: "prod-writes" };
const DRAINED = "the desk has drained";
/** [the state cc-900 reads, when, cc-900 and what it needs beside it on another desk, what else, whether it keeps ops from draining] */
const KEEPS = [
  ["landed", "", [reportOf(799)], {}, false],
  ["awaiting review", "", [reportOf(802)], {}, false],
  ["landed · verify FAILs", "", [reportOf(801)], {}, false],
  ["yours", "not running", [ops(900, { fm: supervised })], {}, false],
  ["yours", "running", [ops(900, { fm: supervised, files: RUNNING })], {}, true],
  ["waiting", "on a date", [ops(900, { fm: { when: "after 2027-02-01T00:00Z" } })], {}, false],
  ["waiting", "on a window that is not open", [ops(900, { fm: { when: "2027-02-01T00:00Z..2027-02-02T00:00Z" } })], {}, false],
  ["waiting", "on a window that closed", [ops(900, { fm: { when: "2026-12-01T00:00Z..2026-12-02T00:00Z" } })], {}, false],
  ["waiting", "on a prompt that is running", [ops(900, { fm: { when: "after cc-880" } }), app(880, { files: RUNNING })], {}, true],
  ["waiting", "on a prompt that is running, and on a date", [ops(900, { fm: { when: "after cc-880, 2027-02-01T00:00Z" } }), app(880, { files: RUNNING })], {}, false],
  ["waiting", "on a prompt that waits on a running one", [ops(900, { fm: { when: "after cc-881" } }), app(881, { fm: { when: "after cc-880" } }), app(880, { files: RUNNING })], {}, true],
  ["waiting", "on a supervised prompt nobody has started", [ops(900, { fm: { when: "after cc-880" } }), app(880, { fm: supervised })], {}, false],
  ["waiting", "on a running prompt and on one that was stopped", [ops(900, { fm: { when: "after cc-880, cc-881" } }), app(880, { files: RUNNING }), app(881, { files: { stopped: {} } })], {}, false],
  ["waiting", "on a prompt that is not written", [ops(900, { fm: { when: "after cc-999" } })], {}, false],
  ["waiting", "on each other", [ops(900, { fm: { when: "after cc-901" } }), app(901, { fm: { when: "after cc-900" } })], {}, false],
  ["held", "by a run in flight", [ops(900), app(880, { files: RUNNING })], {}, true],
  ["held", "by maxParallel", [ops(900, { fm: { concurrent_with: [880] } }), app(880, { files: { ...RUNNING, launch: {} } })], { config: { minCc: 800, maxParallel: 1 } }, true],
  ["held", "by session:held", [ops(900, { fm: { posture: "prod-reads" } })], { held: 1 }, true],
  ["held", "by a report that has not been verified", [ops(900, { fm: { when: "after cc-801" } })], { verify: { 800: VERIFIED[800] } }, true],
  ["held", "by a session list that cannot be read", [ops(900)], { sessions: null }, true],
  ["held", "by a .hold", [ops(900, { files: { hold: {} } })], {}, false],
  ["held", "by its front matter", [ops(900, { problems: ["x"] })], {}, false],
  ["held", "because the runner is paused", [ops(900)], { paused: true }, false],
  ["held", "under minCc", [ops(790)], {}, false],
  ["held", "by a report with a FAIL", [ops(900, { fm: { when: "after cc-801" } })], {}, false],
  ["held", "by a report with a FAIL, and the session list cannot be read", [ops(900, { fm: { when: "after cc-801" } })], { sessions: null }, false],
  ["stopped", "", [ops(900, { files: { stopped: { reason: "x" } } })], {}, false],
  ["ready", "", [ops(900)], {}, true],
  ["starting", "", [ops(900, { files: { launch: { launched_at: ago(2) } } })], {}, true],
  ["running", "", [ops(900, { files: RUNNING })], {}, true],
  ["landing", "", [ops(900, { files: { launch: { session: "aaaaaaa1", launched_at: ago(20), running_seen_at: ago(18) } } })], {}, true],
  ["stopped · not working", "", [ops(900, { files: both })], { sessions: [IDLE] }, true],
  ["needs input", "", [ops(900, { files: both })], { sessions: [WAITING] }, true],
];
for (const [want, label, items, over, keeps] of KEEPS) {
  const all = [reportOf(800), ...items];
  const reads = decide({ ...base, verify: VERIFIED, config: { minCc: 800 }, ...over, items: all }).states.find((s) => s.n === items[0].n).state;
  const why = review(all, over).due.find((d) => d.desk === "ops")?.why ?? "";
  eq(`${want}${label && `, ${label}`}: ${keeps ? "keeps it from draining" : "does not"}`, [reads, why.includes(DRAINED)], [want, !keeps]);
}
eq("every state is in that table", STATES.filter((s) => !KEEPS.some(([state]) => state === s)), []);

console.log("reviewDue: when a review is due");
const oldest = new Date(NOW - 60_000).toISOString();
const reading = ops(900, { files: RUNNING }); // keeps ops from draining
eq("nothing to review: nothing due, drained or stopped or not", [review([]), review([ops(900, { files: { stopped: {} } })])], [{ due: [], awaiting: [] }, { due: [], awaiting: [] }]);
eq("a report, and a run of the desk in flight: it waits", review([reportOf(800), reading]), { due: [], awaiting: [{ desk: "ops", cc: [800] }] });
eq("two desks: one has drained and one has not", review([reportOf(800), app(802, { report: true }), reading]), {
  due: [{ desk: "app", cc: [802], why: DRAINED, reasons: ["drained"], oldest }], awaiting: [{ desk: "ops", cc: [800] }, { desk: "app", cc: [802] }],
});
eq("a run that was stopped with no report: at once", review([reportOf(800), reading, ops(901, { files: { stopped: { reason: "x" } } })]).due, [{ desk: "ops", cc: [800], why: "cc-901 was stopped with no report", reasons: ["stopped"], oldest }]);
eq("one that was stopped and has a report: not for that", review([reportOf(800), reading, reportOf(802, { files: { stopped: { reason: "x" } } })]).due, []);
eq("nor one whose report is there and its .running still is", review([reportOf(800), reading, reportOf(802, { files: { ...RUNNING, stopped: { reason: "x" } } })]).due, []);
eq("another desk's stop is not this one's", review([reportOf(800), reading, app(901, { files: { stopped: {} } })]).due, []);
eq("a report with a verify FAIL: at once", review([reportOf(800), reportOf(801), reading]).due, [{ desk: "ops", cc: [800, 801], why: "cc-801 has a verify FAIL", reasons: ["verify"], oldest }]);
const landedFor = (min) => ({ files: { landed: { landed_at: ago(min) } } });
eq("the oldest landed 3:59 ago, then four hours ago; a newer one beside it changes nothing", [239, 240].map((min) => review([reportOf(800), reportOf(802, landedFor(min)), reading]).due), [[], [{ desk: "ops", cc: [800, 802], why: "cc-802 has waited four hours", reasons: ["waited"], oldest: ago(240) }]]);
eq("with no .landed it is the report's own finished_at", [239, 240].map((min) => review([reportOf(802), reading], { verify: { 802: { fail: 0, finished_ms: NOW - min * 60_000 } } }).due.map((d) => d.why)), [[], ["cc-802 has waited four hours"]]);
eq("with no time at all it still drains, and has no oldest", review([reportOf(802)], { verify: { 802: { fail: 0, finished_ms: null } } }).due, [{ desk: "ops", cc: [802], why: DRAINED, reasons: ["drained"], oldest: null }]);
const everyReason = review([reportOf(801, landedFor(300)), ops(901, { files: { stopped: {} } })]).due[0];
eq("every reason there is, in one line", everyReason.why, `cc-801 has a verify FAIL; cc-901 was stopped with no report; ${DRAINED}; cc-801 has waited four hours`);
eq("and as a list of kinds beside it", everyReason.reasons, ["verify", "stopped", "drained", "waited"]);
eq("two reports with a FAIL are one kind", review([reportOf(801), reportOf(802), reading], { verify: { 801: VERIFIED[801], 802: VERIFIED[801] } }).due.map((d) => [d.why, d.reasons]), [["cc-801 has a verify FAIL; cc-802 has a verify FAIL", ["verify"]]]);
eq("no desk: is a group of its own", review([item(800, { report: true }), item(802, { report: true, fm: { desk: "" } }), reading]).due, [{ desk: "none", cc: [800, 802], why: DRAINED, reasons: ["drained"], oldest }]);
eq("a report someone has read is not counted", review([reportOf(800, { files: { reviewed: {} } }), reportOf(802)]).due[0].cc, [802]);

console.log("reviewDue: a review that began");
const began = (claim, items = [reportOf(800), reportOf(802)]) => review(items, { claim }).due[0].began;
eq("fresh, and it names one of them", began({ at: ago(119), cc: [800, 700], by: "x" }), ago(119));
eq("two hours old is stale", began({ at: ago(120), cc: [800] }), undefined);
eq("it names only what someone has read", began({ at: ago(5), cc: [801] }, [reportOf(800), reportOf(801, { files: { reviewed: {} } })]), undefined);
eq("one that is not a claim", [{}, { at: "soon", cc: [800] }, { at: ago(5) }, { at: ago(5), cc: "x" }, []].map((c) => began(c)), Array(5).fill(undefined));
eq("only its own desk's line says so", review([reportOf(800), app(802, { report: true })], { claim: { at: ago(5), cc: [802] } }).due.map((d) => [d.desk, d.began]), [["ops", undefined], ["app", ago(5)]]);
eq("in words", [reviewText({ desk: "ops", cc: [540, 541], why: DRAINED }), reviewText({ desk: "ops", cc: [540], why: DRAINED, began: "2027-01-01T09:26:39.113Z" })], [
  "review due · ops: cc-540, cc-541 — the desk has drained", "review due · ops: cc-540 — the desk has drained · a review began at 01-01 09:26Z",
]);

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
const DEFAULTS = { maxParallel: 2, reviewDesks: ["ops", "app"], maxStartsPerDay: 12, maxReviewsPerDay: 6, minReviewGapMinutes: 120 };
eq("no config", readConfig(null), DEFAULTS);
eq("a config with PowerShell's BOM", readConfig('\uFEFF{"maxParallel":1,"minCc":529}'), { ...DEFAULTS, maxParallel: 1, minCc: 529 });
eq("a config that is not one", ["{", "[]", '{"minCc":"529"}', '{"maxParallel":0}'].map((t) => typeof readConfig(t).problem), ["string", "string", "string", "string"]);
eq("elapsed", [elapsed(0), elapsed(59 * 60_000), elapsed(223 * 60_000), elapsed(Number.NaN)], ["0:00", "0:59", "3:43", "?"]);
r = run([item(799, { report: true }), item(800, { report: true }), other(), item(900)], { config: { minCc: 800 } });
eq("the table: landed first, running last", tableLines(r.states), ["cc-799   landed", "cc-800   awaiting review", "cc-900   held             cc-880 in flight, and neither names the other", "cc-880   running          0:12"]);
eq("the counts", [countsLine(r.states), countsLine([])], ["4 items: 1 landed, 1 awaiting review, 1 held, 1 running", "0 items: none"]);
eq("an action in words", [{ do: "land", n: 9 }, { do: "start", n: 9 }, { do: "stop", n: 9, reason: "r" }, { do: "mark", n: 9, reason: "r" }].map(actionText), ["land cc-9", "start cc-9", "stop cc-9: r", "mark as stopped cc-9: r"]);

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
  const w = { dir, calls: [], lines: [], sessions: [], heldReads: 0, held: 0, clock: NOW, results: {}, slept: () => {}, did: [], ci: [{ headSha: "abcdef1234", status: "completed", conclusion: "success", databaseId: 7 }] };
  /** A stand-in for one command: it notes the call, and does what the test put in w.on. */
  const stand = (name, value) => () => {
    w.did.push(name);
    return w.on?.[name] ? w.on[name]() : typeof value === "function" ? value() : value;
  };
  w.deps = {
    cfg: { promptsDir: dir, mainCheckoutRoot: primary, lanes: ["hygiene"], desks: ["ops"] },
    exec: (args) => {
      w.calls.push(args.join(" "));
      if (args[0] === "--version") return { ok: true, out: "2.1.358 (Claude Code)\n" };
      if (args[0] === "agents") return { ok: true, out: JSON.stringify(w.sessions) };
      if (args[0] === "stop") return w.stop ? w.stop(args[1]) : { ok: true, out: "stopped" };
      return bg(w);
    },
    reports: (kept) => ({ results: w.results, plans: new Set(), kept: w.results, ran: Object.keys(w.results).filter((n) => !kept[n]).length }),
    heldExit: () => (w.heldReads++, w.held),
    commands: {
      fetch: stand("fetch"),
      openCount: stand("openCount", 46),
      pull: stand("pull", "primary: pulled 3 commit(s) → abcdef12"),
      ciRuns: stand("ciRuns", () => w.ci),
      sweep: stand("sweep", "removing: 1 · kept: 1 · orphan dirs: 7"),
      board: stand("board", "board — interlock free"),
    },
    codeChanges: () => (w.snapshots = (w.snapshots ?? 0) + 1, () => w.changed ?? []),
    now: () => w.clock,
    sleep: async () => w.slept(),
    out: (l) => w.lines.push(...String(l).split("\n")),
    boundaryClosed: true,
    reviewBoundaryClosed: false, // whatever the constant says: a test that wants a review sets it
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
const launchFile = { cc: 900, kind: "prompt", session: null, launched_at: "2026-12-31T12:00:00.000Z", version: "2.1.358 (Claude Code)", open_before: 46 };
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
w = world();
writeFileSync(join(w.dir, "cc-901.claim"), "{}");
writeFileSync(join(w.dir, "cc-900.claim"), "{}");
eq("a number that is claimed and has no prompt is not an item; a claim beside a prompt changes nothing", [await w.cc("launch 901"), (await w.cc("status")).split("\n").length, await w.cc("launch 900")], [`REFUSED no cc-prompt-901-*.md in ${w.dir}`, 2, "cc-900 started: session 92d4a35f"]);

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

w = world();
const unstampedFile = join(w.dir, "cc-prompt-900-x.md");
const unstamped = readFileSync(unstampedFile, "utf8");
writeFileSync(unstampedFile, `${unstamped}\nRevised in place at {{now}}.\n`);
const stampHold = "the text holds {{now}}: pnpm cc:prompt --stamp 900 after the last edit";
eq("a prompt whose writer has not stamped it is held (cc-551)", [(await w.cc("watch --once")).split("\n").at(-1).slice(14), await w.cc("launch 900"), w.started()], [`cc-900   held  ${stampHold}`, `REFUSED cc-900 was not started: it is held (${stampHold})`, []]);
writeFileSync(unstampedFile, `${unstamped}\nRevised in place at Thu 12-31 04:00 PST (12:00Z). The token is \`{{now}}\`.\n`);
await w.cc("watch --once");
eq("and once it has, it starts", w.started().length, 1);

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

console.log("watch: a landing (cc-533)");
const REPORT = { pass: 13, fail: 0, unchecked: 1, finished_ms: NOW, head_after: "abcdef12", stopped_items: 2 };
const put = (x, name, body = {}) => writeFileSync(join(x.dir, name), JSON.stringify(body));
/** A world with cc-900 launched by the runner and running, and cc-901 behind it. */
function inFlightWorld(over = {}) {
  const x = world({ prompts: { 900: {}, 901: {} }, ...over });
  put(x, "cc-900.launch", { cc: 900, session: "92d4a35f", launched_at: ago(30), open_before: 48 });
  put(x, "cc-900.running", { started_at: ago(29) });
  x.sessions = [{ id: "92d4a35f", name: "cc-900", status: "busy", state: "working" }];
  return x;
}
const markerGoes = (x) => () => {
  rmSync(join(x.dir, "cc-900.running"));
  x.sessions = [{ ...x.sessions[0], status: "idle", state: "done" }];
};
const reportIsFetched = (x) => () => { x.on = { ...x.on, fetch: () => { x.results = { 900: REPORT }; } }; };
w = inFlightWorld();
let blocks = await ticks(w, "watch", [markerGoes(w), reportIsFetched(w), () => {}]);
eq("its marker goes, no report yet: landing", blocks[1], ["12-31 12:01Z  cc-900  running → landing  its marker is gone, no report on main yet · 0:00"]);
eq("the next fetch brings the report: seven steps, in order, each printed", blocks[2], [
  "12-31 12:02Z  cc-900  landing → awaiting review",
  "12-31 12:02Z  cc-901  held → ready  any time",
  "12-31 12:02Z  cc-900 landing · pull: primary: pulled 3 commit(s) → abcdef12",
  "12-31 12:02Z  cc-900 landing · verify: 13 pass · 0 fail · 1 unchecked",
  "12-31 12:02Z  cc-900 landing · open count: 46 open now, 48 when it started",
  "12-31 12:02Z  cc-900 landing · ci: green (abcdef12)",
  "12-31 12:02Z  cc-900 landing · sweep: removing: 1 · kept: 1 · orphan dirs: 7",
  "12-31 12:02Z  cc-900 landing · record: cc-900.landed",
  "12-31 12:02Z  cc-900 landing · board: board — interlock free",
]);
eq("the record", w.read("cc-900.landed"), { cc: 900, landed_at: "2026-12-31T12:02:00.000Z", verify: { pass: 13, fail: 0, unchecked: 1 }, open_before: 48, open_after: 46, ci: "green", ci_sha: "abcdef12", stopped_items: 2, pulled: "primary: pulled 3 commit(s) → abcdef12", swept: "removing: 1 · kept: 1 · orphan dirs: 7" });
eq("each step is a line in the log", w.log().filter((l) => l.event === "landing").map((l) => l.step), ["pull", "verify", "open count", "ci", "sweep", "record", "board"]);
eq("the next prompt starts a tick later, and nothing lands twice", [blocks[3], w.did.filter((d) => d === "pull").length], [["12-31 12:03Z  cc-901 started: session 92d4a35f"], 1]);
eq("one fetch a tick while something the runner started is in flight, and none after", [w.did.filter((d) => d === "fetch").length, (await ticks(w, "watch", [() => {}]), w.did.filter((d) => d === "fetch").length)], [3, 5]);
w = world({ prompts: { 900: {} } });
put(w, "cc-900.running", { started_at: ago(5) });
await ticks(w, "watch", [() => {}, () => { rmSync(join(w.dir, "cc-900.running")); w.results = { 900: REPORT }; }]);
eq("a run started by hand: no fetch, and no landing", [w.did, w.has("cc-900.landed")], [[], false]);

w = inFlightWorld();
await ticks(w, "watch", []);
markerGoes(w)();
blocks = await ticks(w, "watch", []);
eq("a watch started later still knows the marker was there", [w.read("cc-900.launch").running_seen_at, blocks[0].at(-1).includes("cc-900   landing"), w.has("cc-900.stopped")], ["2026-12-31T12:00:00.000Z", true, false]);
w = inFlightWorld();
blocks = await ticks(w, "watch", [markerGoes(w), () => { w.clock += 13 * 60_000; }, () => {}, () => {}]);
eq("no report for 15 minutes: marked, and the next one starts a tick later", [blocks[2], blocks[3], w.read("cc-900.stopped").reason, w.started().length, w.has("cc-900.landed")], [[], ["12-31 12:16Z  cc-900 marked as stopped: its marker went and no report came"], "its marker went and no report came", 1, false]);

/** Land cc-900 at once, with some commands replaced. */
async function landWith(on, over = {}) {
  const x = inFlightWorld(over);
  x.on = on;
  x.results = { 900: REPORT };
  markerGoes(x)();
  x.blocks = await ticks(x, over.line ?? "watch", over.steps?.(x) ?? []);
  return x;
}
const boom = () => { throw new Error("planted\nsecond line"); };
const whole = { pull: "primary: pulled 3 commit(s) → abcdef12", verify: { pass: 13, fail: 0, unchecked: 1 }, "open count": 46, ci: { ci: "green", ci_sha: "abcdef12" }, sweep: "removing: 1 · kept: 1 · orphan dirs: 7", record: "cc-900.landed", board: "board — interlock free" };
for (const [command, step, want] of [["pull", "pull", "failed — planted"], ["openCount", "open count", "failed — planted"], ["ciRuns", "ci", "unreadable — planted"], ["sweep", "sweep", "failed — planted"], ["board", "board", "failed — planted"]]) {
  w = await landWith({ [command]: boom });
  eq(`${step} failing alone: it says so, and every other step runs`, [Object.fromEntries(w.log().filter((l) => l.event === "landing").map((l) => [l.step, l.result])), w.did.filter((d) => d === command).length], [{ ...whole, [step]: want }, 1]);
}
w = await landWith({}, { steps: (x) => {
  x.on = { sweep: () => (mkdirSync(join(x.dir, "cc-900.landed")), "swept"), board: () => (rmSync(join(x.dir, "cc-900.landed"), { recursive: true }), "rendered") };
  return [() => {}, () => {}];
} });
eq("a record that cannot be written: said, and the landing is not done again", [w.log().filter((l) => l.step === "record").map((l) => l.result.slice(0, 8)), w.did.filter((d) => d === "pull").length, w.has("cc-900.landed")], [["failed —"], 1, false]);
w = await landWith({ openCount: boom });
eq("a count that failed reads as one", w.blocks[0].find((l) => l.includes("open count")).slice(14), "cc-900 landing · open count: failed — planted, 48 when it started");
w = await landWith({ pull: () => "primary NOT pulled: 1 uncommitted path(s)" });
eq("a dirty primary: not pulled, recorded, and the rest runs", [w.read("cc-900.landed").pulled, w.read("cc-900.landed").ci, w.did.includes("sweep")], ["primary NOT pulled: 1 uncommitted path(s)", "green", true]);
w = inFlightWorld();
w.results = { 900: REPORT };
markerGoes(w)();
const realReports = w.deps.reports;
let verifies = 0;
w.deps.reports = (kept) => (kept[900] || !verifies++ ? realReports(kept) : { results: {}, plans: new Set(), kept: {}, ran: 0 });
await ticks(w, "watch", []);
eq("verify failing alone: no report when it is read again", [w.read("cc-900.landed").verify, w.read("cc-900.landed").ci], ["failed — there is no report on main", "green"]);

for (const [conclusion, want] of [["success", "green"], ["failure", "red 7"]]) {
  w = await landWith({}, { steps: (x) => { x.ci = [{ headSha: "abcdef1234", status: "in_progress", conclusion: "", databaseId: 7 }]; return [() => {}, () => { x.atTwo = x.read("cc-900.landed").ci; x.ci = [{ headSha: "abcdef1234", status: "completed", conclusion, databaseId: 7 }]; }, () => {}]; } });
  eq(`CI running at the landing, then ${want}: the record follows`, [w.atTwo, w.blocks[2].filter((l) => l.includes("landing")), w.read("cc-900.landed").ci, w.did.filter((d) => d === "ciRuns").length], ["running", [`12-31 12:02Z  cc-900 landing · ci: ${want} (abcdef12)`], want, 3]);
}
w = await landWith({}, { steps: (x) => { x.ci = [{ headSha: "abcdef1234", status: "queued", conclusion: "", databaseId: 7 }]; return [() => { x.clock += 28 * 60_000; }, () => { x.at29 = x.read("cc-900.landed").ci; }, () => {}]; } });
eq("still running at 29 minutes, and nothing said; unknown at 30, and then left", [w.blocks[1].filter((l) => l.includes("landing")), w.at29, w.read("cc-900.landed").ci, w.did.filter((d) => d === "ciRuns").length], [[], "running", "unknown", 2]);
w = await landWith({}, { steps: (x) => { x.ci = []; return []; } });
eq("no commit of it has a run", [w.read("cc-900.landed").ci, w.read("cc-900.landed").ci_sha], ["no run for any commit of this run", null]);
w = await landWith({}, { steps: (x) => {
  // A FIX run: its last commit is docs only. The code commit's CI runs on past the landing.
  x.results = { 900: { ...REPORT, head_after: "dddddddd", commits: ["abcdef12", "dddddddd"] } };
  x.ci = [{ headSha: "abcdef1234", status: "in_progress", conclusion: "", databaseId: 7 }];
  return [() => { x.atOne = x.read("cc-900.landed"); x.ci = [{ headSha: "dddddddd00", status: "completed", conclusion: "success", databaseId: 8 }, { headSha: "abcdef1234", status: "completed", conclusion: "failure", databaseId: 7 }]; }, () => {}];
} });
eq("`running` is read again for the same commit, whatever another one gives by then", [w.atOne, w.read("cc-900.landed")].map((l) => [l.ci, l.ci_sha]), [["running", "abcdef12"], ["red 7", "abcdef12"]]);
w = await landWith({ sweep: () => ((w.clock += 92_000), "swept") }, { steps: (x) => { w = x; return []; } });
eq("each step's line in the log has its milliseconds", w.log().filter((l) => l.event === "landing").map((l) => l.ms), [0, 0, 0, 0, 92_000, 0, 0]);

w = await landWith({}, { line: "watch --dry-run", steps: () => [() => {}] });
const would = [
  "would land cc-900: git pull --ff-only in the primary checkout", "would land cc-900: cc:verify 900", "would land cc-900: count the open FIXes (48 when it started)",
  "would land cc-900: read CI for abcdef12", "would land cc-900: session:worktree:sweep --apply", "would land cc-900: write cc-900.landed", "would land cc-900: pnpm board",
];
eq("a dry run: every step is a would, said once", [w.blocks[0].filter((l) => l.includes("would land")).map((l) => l.slice(14)), w.blocks[1]], [would, []]);
eq("and nothing ran but the fetch", [w.did, w.has("cc-900.landed"), w.started()], [["fetch"], false, []]);
w = await landWith({}, { live: false });
eq("with no switch it is as dry", [w.blocks[0].filter((l) => l.includes("would land")).length, w.did], [7, ["fetch"]]);
w = inFlightWorld();
await w.cc("watch --dry-run --once");
eq("a dry tick fetches while a run is in flight, and writes nothing into its marker", [w.did, w.read("cc-900.launch").running_seen_at], [["fetch"], undefined]);
w = inFlightWorld();
w.on = { fetch: boom };
blocks = await ticks(w, "watch", [() => {}, () => { w.on = {}; }]);
eq("a fetch that fails is said once, and when it works again", [blocks[0][0], blocks[1], blocks[2]], ["12-31 12:00Z  git fetch origin main failed, and the next tick tries again: planted\nsecond line".split("\n")[0], [], ["12-31 12:02Z  git fetch origin main works again"]]);

console.log("watch: a second one goes on from the first one's times (FIX-1596)");
/** cc-900's session, as the runner started it, reading `session`. */
function waits(session) {
  const x = inFlightWorld();
  x.sessions = [{ ...session, id: "92d4a35f", name: "cc-900" }];
  return x;
}
const at = (min) => NOW + min * 60_000;
const SEEN_FILE = "runner/seen.json";
const stoppedAs = (x) => (x.has("cc-900.stopped") ? x.read("cc-900.stopped").reason : null);
const lineOf = (block) => block.find((l) => l.includes("Z  cc-900 "))?.slice(14).replace(/ {2,}/g, "  ");
for (const [session, reading, min, reason] of [[WAITING, "needs input", 30, "waited on a prompt"], [IDLE, "stopped · not working", 10, "ended without a report"], [DONE, "done", 30, "ended without a report"]]) {
  w = waits(session);
  await ticks(w, "watch", []);
  const left = w.read(SEEN_FILE);
  w.clock = at(min - 1);
  let early;
  await ticks(w, "watch", [() => { early = stoppedAs(w); }]);
  eq(`${reading}: stopped ${min} minutes after the first watch saw it, not ${min - 1}`, [left, early, stoppedAs(w)], [{ 900: { reading, at: NOW } }, null, reason]);
}
w = inFlightWorld();
markerGoes(w)();
put(w, "cc-900.launch", { ...w.read("cc-900.launch"), running_seen_at: ago(1) });
await ticks(w, "watch", []);
w.clock = at(15);
await ticks(w, "watch", []);
eq("landing: its 15 minutes go on too", stoppedAs(w), "its marker went and no report came");
w = waits(WAITING);
await ticks(w, "watch", []);
w.clock = at(31);
const asked = w.sessions;
w.sessions = [{ ...asked[0], waitingFor: undefined, status: "busy", state: "working" }];
let dropped;
blocks = await ticks(w, "watch", [() => { dropped = w.read(SEEN_FILE); w.sessions = asked; }]);
eq("back at work in between: its next prompt starts from 0:00", [dropped, lineOf(blocks[1]), w.read(SEEN_FILE), stoppedAs(w)], [{}, "cc-900  running → needs input  for 0:00", { 900: { reading: "needs input", at: at(32) } }, null]);
w = waits(WAITING);
await w.cc("watch --dry-run --once");
eq("the single dry tick leaves no file", w.has(SEEN_FILE), false);
put(w, SEEN_FILE, { 900: { reading: "needs input", at: at(-30) } });
blocks = (await w.cc("watch --dry-run --once")).split("\n");
eq("and reads the one there is, as it was", [lineOf(blocks), blocks.at(-1).slice(14), w.read(SEEN_FILE)], ["cc-900  needs input  for 0:30", "would stop cc-900: waited on a prompt", { 900: { reading: "needs input", at: at(-30) } }]);
w = waits(WAITING);
put(w, SEEN_FILE, { 900: { reading: "needs input", at: at(-31) } });
await ticks(w, "watch", []);
eq("a time from before its .launch is another session's", [stoppedAs(w), w.read(SEEN_FILE)], [null, { 900: { reading: "needs input", at: NOW } }]);
w = waits(WAITING);
writeFileSync(join(w.dir, SEEN_FILE), '{"900":{"reading":"needs in');
blocks = await ticks(w, "watch", []);
eq("a file that does not parse is an empty one, and is written again", [lineOf(blocks[0]), w.read(SEEN_FILE)], ["cc-900  needs input  for 0:00", { 900: { reading: "needs input", at: NOW } }]);

console.log("watch: a tick that cannot read the session list (cc-534)");
for (const [session, reading, min, reason] of [[WAITING, "needs input", 30, "waited on a prompt"], [IDLE, "stopped · not working", 10, "ended without a report"], [DONE, "done", 30, "ended without a report"], [null, "landing", 15, "its marker went and no report came"]]) {
  w = session ? waits(session) : inFlightWorld();
  if (!session) {
    markerGoes(w)();
    put(w, "cc-900.launch", { ...w.read("cc-900.launch"), running_seen_at: ago(1) });
  }
  const list = w.sessions;
  const found = [];
  const look = () => found.push([w.read(SEEN_FILE), stoppedAs(w)]);
  blocks = await ticks(w, "watch", [
    // Past its limit, and the list cannot be read. A file of its own shows that the tick leaves it alone.
    () => { look(); w.sessions = "no list"; w.clock = at(min); writeFileSync(join(w.dir, SEEN_FILE), JSON.stringify({ 900: { reading, at: NOW }, mark: 1 })); },
    () => { look(); w.sessions = list; },
    () => look(),
  ]);
  const kept = { 900: { reading, at: NOW } };
  eq(`${reading}: not stopped at ${min} minutes while it cannot be read, its start kept and the file left alone; stopped once it can`, [found, blocks[1], blocks[2][0]], [
    [[kept, null], [{ ...kept, mark: 1 }, null], [kept, reason]],
    [`12-31 12:${min}Z  the session list could not be read: nothing starts or times out until it can, and every wait goes on`],
    `12-31 12:${min + 1}Z  the session list can be read again`,
  ]);
}
eq("one line in the log when it stops being readable, and one when it reads again", w.log().filter((l) => l.event === "sessions").map((l) => l.ok), [false, true]);

console.log("watch: its own code changes on disk (cc-534)");
const { RESTART, keepWatching } = await import("./lib/cc-restart.mjs");
w = inFlightWorld();
w.sessions = [{ ...WAITING, id: "92d4a35f", name: "cc-900" }];
let child = 0;
const between = [];
w.lines = [];
const ended = await keepWatching(async () => {
  between.push(w.has("runner/watch.lock"));
  child++;
  let tickOf = 0;
  w.slept = async () => {
    w.clock += 60_000;
    if (child === 2) throw new Error("end of test");
    if (++tickOf === 2) w.changed = ["scripts/lib/cc-queue.mjs", "scripts/cc-runner.mjs"];
  };
  try {
    return await cc(["watch", "--child"], w.deps);
  } catch (e) {
    return e.message;
  } finally {
    w.changed = [];
  }
});
eq("a second child starts and goes on; the lock is free before each, and after the last", [ended, child, between, w.has("runner/watch.lock"), w.snapshots], ["end of test", 2, [false, false], false, 2]);
eq("it says which files, before that tick looks at anything", w.lines.slice(-5).map((l) => l.replace(/ {2,}/g, "  ")), [
  "12-31 12:02Z  the runner's code changed on disk (scripts/lib/cc-queue.mjs, scripts/cc-runner.mjs): restarting",
  "12-31 12:02Z  live: at most 2 at once, from cc-900 up",
  "12-31 12:02Z  2 items: 1 held, 1 needs input",
  "12-31 12:02Z  cc-901  held  cc-900 in flight, and neither names the other",
  "12-31 12:02Z  cc-900  needs input  for 0:02",
]);
eq("and logs them", w.log().filter((l) => l.event === "restart").map((l) => l.files), [["scripts/lib/cc-queue.mjs", "scripts/cc-runner.mjs"]]);
w = world();
w.changed = ["scripts/cc-runner.mjs"];
eq("--once never restarts, and does not look", [(await w.cc("watch --once")).includes("restarting"), w.snapshots, w.started().length], [false, undefined, 1]);
w = world();
w.changed = ["scripts/cc-runner.mjs"];
eq("a watch that ends this way returns the restart code, having started nothing", [await cc(["watch"], w.deps), w.started()], [RESTART, []]);

console.log("watch and status: a review is due (cc-534)");
w = inFlightWorld({ prompts: { 900: { desk: "ops" }, 901: { desk: "ops" } } });
put(w, "cc-901.hold");
blocks = await ticks(w, "watch", [
  markerGoes(w), reportIsFetched(w), () => {}, () => put(w, "runner/review.claim", { at: "2026-12-31T04:04:00-08:00", cc: [900], by: "x" }),
  async () => { const mine = w.lines; w.said = await w.cc("status"); w.lines = mine; put(w, "cc-900.reviewed"); }, () => {},
]);
const dueLine = "review due · ops: cc-900 — the desk has drained";
const reviewsIn = (b) => b.filter((l) => l.includes("review ") && l.includes("due"));
eq("said once, when the report has landed and its steps are done", [blocks[1], blocks[2], blocks[3]].map(reviewsIn), [[], [`12-31 12:02Z  ${dueLine}`], []]);
eq("it is the last line of that tick, after the board's", [blocks[2].at(-1).slice(14), blocks[2].at(-2).includes("landing · board")], [dueLine, true]);
eq("a review that begins is not a new line; `status` says it, under its table", [blocks[4], w.said.split("\n").slice(-2)], [[], ["2 items: 1 awaiting review, 1 held", `${dueLine} · a review began at 12-31 12:04Z`]]);
eq("once it has been read: one line, and then none", [blocks[5], blocks[6]], [["12-31 12:05Z  cc-900  awaiting review → gone from the table", "12-31 12:05Z  review no longer due · ops"], []]);
eq("each is a line in the log", w.log().filter((l) => l.event === "review").map(({ at: _, ...l }) => l), [{ event: "review", desk: "ops", cc: [900], why: "the desk has drained" }, { event: "review", desk: "ops", cc: [] }]);
eq("nothing was started for it, and the claim is as it was", [w.started(), w.read("runner/review.claim").at], [[], "2026-12-31T04:04:00-08:00"]);
w = world({ prompts: { 900: { desk: "ops" }, 901: { desk: "ops" } } });
put(w, "cc-901.hold");
w.results = { 900: REPORT };
writeFileSync(join(w.dir, "runner/review.claim"), '{"at":"2026-');
await w.cc("status");
eq("status writes it into status.json, and a claim that does not parse is none", w.read("runner/status.json").review, { due: [{ desk: "ops", cc: [900], why: "the desk has drained", reasons: ["drained"], oldest: "2026-12-31T12:00:00.000Z" }], awaiting: [{ desk: "ops", cc: [900] }] });
eq("a dry tick says it too", reviewsIn((await w.cc("watch --dry-run --once")).split("\n")), [`12-31 12:00Z  ${dueLine}`]);

console.log("watch: the runner starts the review (cc-535)");
/** A world where cc-900 of ops has landed and its review is due; `more` are other prompts. */
function dueWorld({ prompts = {}, config = {}, ...over } = {}) {
  const x = world({ prompts: { 900: { desk: "ops" }, ...prompts }, ...over });
  for (const n of Object.keys({ 900: 1, ...prompts })) writtenAt(x, n, -60);
  x.deps.reviewBoundaryClosed = true;
  x.results = { 900: REPORT };
  put(x, "runner/config.json", { maxParallel: 2, minCc: 900, ...config });
  return x;
}
/** When a prompt's file was written, in minutes from NOW. */
const writtenAt = (x, n, min) => utimesSync(join(x.dir, `cc-prompt-${n}-x.md`), at(min) / 1000, at(min) / 1000);
const REVIEWER = { id: "92d4a35f", name: "review-ops", kind: "background", startedAt: NOW };
const reviewsStarted = (x) => x.started().filter((c) => c.includes("/cc-review")).length;
const tail = (block) => block.map((l) => l.slice(14)).filter((l) => l.startsWith("review"));
w = dueWorld({ prompts: { 901: { desk: "ops", when: "after cc-900" } } });
put(w, "cc-901.hold");
blocks = await ticks(w, "watch", [
  () => { w.sessions = [{ ...REVIEWER, status: "busy", state: "working" }]; },
  () => {
    w.statusDuring = w.read("runner/status.json").reviews.now;
    // The review writes cc-902, and takes cc-901's hold away: that one is older than it.
    writeFileSync(join(w.dir, "cc-prompt-902-x.md"), "---\ncc: 902\nlane: hygiene\ndesk: ops\nwhen: any\nattended: unattended-ok\nposture: code-only\nconcurrent_with: [901]\n---\n# cc-902 — x\n");
    writtenAt(w, 902, 1);
    rmSync(join(w.dir, "cc-901.hold"));
  },
  () => { w.during = w.started().slice(); put(w, "cc-900.reviewed", { cc: 900, reviewed_at: new Date(at(3)).toISOString(), desk: "ops", handoff: "desk/handoffs/ops/h.md", by: "cc-review ops", for_craig: 2 }); },
  () => {},
]);
eq("due, then started, in the same tick", tail(blocks[0]), ["review due · ops: cc-900 — the desk has drained", "review of ops started: session 92d4a35f · cc-900"]);
eq("by claude --bg, with the review profile and no MCP server", w.started()[0], `--bg /cc-review ops --name review-ops --settings ${join(w.dir, "runner", "profile-review.json")} --strict-mcp-config --no-chrome`);
eq("the profile's guard is told this folder", w.read("runner/profile-review.json").hooks.PreToolUse[0].hooks[0].command.includes(`--review "${w.dir.replace(/\\/g, "/")}"`), true);
eq("review.launch says what it reviews", w.read("runner/review.launch"), { desk: "ops", cc: [900], session: "92d4a35f", launched_at: "2026-12-31T12:00:00.000Z", version: "2.1.358 (Claude Code)" });
eq("while it works: nothing said, and status.json has it", [tail(blocks[1]), w.statusDuring], [[], { desk: "ops", cc: [900], since: "2026-12-31T12:00:00.000Z", reading: "working" }]);
eq("an older prompt starts beside it; one written since waits", [w.during.map((c) => c.split(" ").slice(1, 3).join(" ")), blocks[2].some((l) => l.includes("cc-902  new → held  written during the review of ops, which is not over"))], [["/cc-review ops", "/cc 901"], true]);
eq("over: one line, with the handoff and what waits for Craig", blocks[3].map((l) => l.slice(14)).filter((l) => l.startsWith("review of")), ["review of ops is over: cc-900 · 2 for Craig · desk/handoffs/ops/h.md"]);
eq("and the newer prompt is free of it", blocks[3].some((l) => l.includes("cc-902  held → ready")), true);
eq("nothing more is said of it, and no second one starts", [blocks[4].some((l) => l.includes("review of")), reviewsStarted(w)], [false, 1]);
eq("its lines in the log", w.log().filter((l) => /^review (start|over|ended)$/.test(l.event)).map(({ at: _, ...l }) => l), [
  { event: "review start", desk: "ops", cc: [900], session: "92d4a35f", launched_at: "2026-12-31T12:00:00.000Z", claude_version: "2.1.358 (Claude Code)" },
  { event: "review over", desk: "ops", cc: [900], launched_at: "2026-12-31T12:00:00.000Z", handoff: "desk/handoffs/ops/h.md", for_craig: 2 },
]);
await w.cc("status");
eq("status.json keeps that desk's last review, and the day's counts", (({ now: n, last, today }) => [n, last.ops, today.runs, today.reviews])(w.read("runner/status.json").reviews), [null, { at: new Date(at(3)).toISOString(), cc: [900], result: "reviewed", handoff: "desk/handoffs/ops/h.md", for_craig: 2 }, 2, 1]);

w = inFlightWorld({ prompts: { 900: { desk: "ops" } } });
w.deps.reviewBoundaryClosed = true;
w.results = { 900: REPORT };
markerGoes(w)();
blocks = await ticks(w, "watch", [() => {}]);
eq("after a landing it starts a tick later, when the landing is done", [tail(blocks[0]), tail(blocks[1])], [["review due · ops: cc-900 — the desk has drained"], ["review of ops started: session 92d4a35f · cc-900"]]);

w = dueWorld();
await ticks(w, "watch", []);
w.sessions = [{ ...REVIEWER, status: "busy", state: "working" }];
w.clock = at(2);
blocks = await ticks(w, "watch", [() => { w.sessions = [{ ...REVIEWER, state: "done" }]; }, () => { w.clock = at(12); }, () => {}, () => {}]);
eq("a watch started in the middle of it says it is in flight, and starts no other", [tail(blocks[0]), reviewsStarted(w)], [["review due · ops: cc-900 — the desk has drained", "review of ops in flight · cc-900 · 0:02 · working"], 1]);
eq("its session ends with nothing marked: said", tail(blocks[1]), ["review of ops in flight · cc-900 · 0:03 · its session has stopped, and cc-900 is not marked · 0:00"]);
eq("nothing at 9 minutes, ended at 10, once", [tail(blocks[2]), tail(blocks[3]), tail(blocks[4])], [[], ["review of ops ended without marking cc-900: its session stopped working. The runner does not start it again; you can: pnpm cc:runner review ops"], []]);
const leftLine = "review due · ops: cc-900 — the desk has drained · the last review ended without marking cc-900";
eq("it is not started again, by this watch or the next, and its due line says so", [(await ticks(w, "watch", []))[0].at(-1).slice(14), reviewsStarted(w), (await w.cc("status")).split("\n").at(-1)], [leftLine, 1, leftLine]);
put(w, "cc-900.launch", {});
writeFileSync(join(w.dir, "cc-prompt-901-x.md"), "---\ncc: 901\nlane: hygiene\ndesk: ops\nwhen: any\nattended: unattended-ok\nposture: code-only\n---\n# cc-901 — x\n");
w.results = { 900: REPORT, 901: REPORT };
put(w, "cc-900.landed", { landed_at: ago(0) });
// The last review began at 12:00Z. The batch is a new one, and it waits for the gap.
const gapText = "the last review of ops began at 12-31 12:00Z: the next is not before 14:00Z, unless a run stops or fails verify";
const gained = `review due · ops: cc-900, cc-901 — the desk has drained · the last review ended without marking cc-900 · ${gapText}`;
blocks = await ticks(w, "watch", [() => {}, () => { w.clock = at(119); }, () => { w.clock = at(120); }]);
eq("a batch that gains a report is a new one, and waits two hours from the last start: said once, with the time", [tail(blocks[0]), tail(blocks[1]), tail(blocks[2])], [[gained], [], []]);
eq("then it starts", [tail(blocks[3]), reviewsStarted(w), w.read("runner/review.launch").cc], [["review of ops started: session 92d4a35f · cc-900, cc-901"], 2, [900, 901]]);
eq("the log has the hold beside the reason", w.log().filter((l) => l.event === "review").at(-1).held, gapText);

console.log("watch: a desk's reviews are two hours apart (cc-551)");
/** A world where cc-900 is due and a review of cc-899 of that desk began `min` minutes ago. */
function gapWorld(min, { over = {}, desk = "ops", by, ...world } = {}) {
  const x = dueWorld(world);
  writeFileSync(join(x.dir, "runner/runner.log"), `${JSON.stringify({ at: ago(min), event: "review start", desk, cc: [899], launched_at: ago(min), ...(by ? { by } : {}) })}\n`);
  Object.assign(x, over);
  return x;
}
const startedNow = async (x) => [tail((await ticks(x, "watch", []))[0]), reviewsStarted(x)];
const OPS = "review due · ops: cc-900 — ";
const STARTED = "review of ops started: session 92d4a35f · cc-900";
const heldFor = (began, next) => `the last review of ops began at ${began}: the next is not before ${next}, unless a run stops or fails verify`;
const HELD = [[`${OPS}the desk has drained · ${heldFor("12-31 11:30Z", "13:30Z")}`], 0];
w = gapWorld(30);
eq("drained, 30 minutes after the last one: held, with the time", await startedNow(w), HELD);
eq("`status` says it on the same line", (await w.cc("status")).split("\n").at(-1), HELD[0][0]);
eq("and status.json has it, which is what the board's strip reads", w.read("runner/status.json").review.due[0].held, heldFor("12-31 11:30Z", "13:30Z"));
eq("one that was started by hand counts as the last", await startedNow(gapWorld(30, { by: "hand" })), HELD);
eq("121 minutes after: it starts", await startedNow(gapWorld(121)), [[`${OPS}the desk has drained`, STARTED], 1]);
eq("a verify FAIL five minutes after: it starts", await startedNow(gapWorld(5, { over: { results: { 900: { ...REPORT, fail: 1, first: "x" } } } })), [[`${OPS}cc-900 has a verify FAIL; the desk has drained`, STARTED], 1]);
w = gapWorld(5, { prompts: { 901: { desk: "ops" } } });
put(w, "cc-901.stopped", { reason: "x" });
eq("a run stopped with no report: it starts", await startedNow(w), [[`${OPS}cc-901 was stopped with no report; the desk has drained`, STARTED], 1]);
w = gapWorld(5);
put(w, "cc-900.landed", { landed_at: ago(240) });
eq("a report that has waited four hours: it starts", await startedNow(w), [[`${OPS}the desk has drained; cc-900 has waited four hours`, STARTED], 1]);
eq("the key at 0: never held", await startedNow(gapWorld(1, { config: { minReviewGapMinutes: 0 } })), [[`${OPS}the desk has drained`, STARTED], 1]);
eq("another desk's review ten minutes ago holds nobody", await startedNow(gapWorld(10, { desk: "app" })), [[`${OPS}the desk has drained`, STARTED], 1]);
eq("a dry tick does not say it would start one that is held", (await gapWorld(30).cc("watch --dry-run --once")).includes("would start a review"), false);
w = gapWorld(30);
eq("`review ops` by hand is not held", [await w.cc("review ops"), reviewsStarted(w)], [STARTED, 1]);
w = gapWorld(30, { config: { minReviewGapMinutes: "120" } });
eq("the key as text turns the runner dry, and says which key", [(await w.cc("watch --once")).includes("dry (minReviewGapMinutes in config.json is not a whole number, 0 or more)"), reviewsStarted(w)], [true, 0]);

w = dueWorld();
await ticks(w, "watch", [() => { w.sessions = [{ ...REVIEWER, status: "waiting", state: "blocked", waitingFor: "permission prompt" }]; }, () => { w.clock = at(30); }, () => { w.at29 = w.calls.filter((c) => c.startsWith("stop")); }]);
eq("at a prompt: not stopped at 29 minutes, stopped at 30", [w.at29, w.calls.filter((c) => c.startsWith("stop")), w.log().at(-1).why], [[], ["stop 92d4a35f"], "it waited on a prompt"]);

w = dueWorld({ bg: () => ({ ok: false, out: "no" }) });
blocks = await ticks(w, "watch", [() => {}]);
eq("one that does not start is said, is not tried again, and is left to end by itself", [blocks[0].at(-1).slice(14), reviewsStarted(w), w.read("runner/review.launch").session], ["the review of ops did not start: claude --bg did not report a session: no", 1, null]);
w = dueWorld();
w.deps.cfg.promptsDirFromEnv = true;
await ticks(w, "watch", []);
eq("a folder that is not the configured one is named to the session", w.started()[0].startsWith(`--bg /cc-review ops --folder ${w.dir.replace(/\\/g, "/")} --name review-ops`), true);

console.log("watch: no review starts (cc-535)");
/** One tick of `line`, and what it said of reviews; no session may have started for one. */
async function noReview(x, line = "watch") {
  const block = line.includes("--once") ? (await x.cc(line)).split("\n") : (await ticks(x, line, []))[0];
  return [block.map((l) => l.slice(14)).filter((l) => /review/.test(l) && !/^\d+ items: /.test(l)), reviewsStarted(x), x.has("runner/review.launch")];
}
const DUE = "review due · ops: cc-900 — the desk has drained";
eq("dry: it says which it would", await noReview(dueWorld(), "watch --dry-run --once"), [["would start a review of ops: cc-900", DUE], 0, false]);
w = dueWorld();
rmSync(join(w.dir, "runner/runner.live"));
eq("with no switch, the same", await noReview(w), [["would start a review of ops: cc-900", DUE], 0, false]);
w = dueWorld();
w.deps.reviewBoundaryClosed = false;
eq("the review boundary is open: due is said, and nothing else", await noReview(w), [[DUE], 0, false]);
w = dueWorld({ prompts: { 901: { desk: "runner" } }, config: { reviewDesks: ["app"] } });
eq("a desk that reviewDesks does not name", await noReview(w), [[DUE], 0, false]);
w = dueWorld();
put(w, "runner/runner.paused");
eq("paused", await noReview(w), [[DUE], 0, false]);
w = dueWorld();
put(w, "runner/review.claim", { at: ago(5), cc: [900], by: "Cowork" });
eq("another review has claimed it", await noReview(w), [[`${DUE} · a review began at 12-31 11:55Z`], 0, false]);

console.log("watch: a day's limits (cc-535)");
const dayEnds = `${new Date(localDay(NOW).to).toISOString().slice(5, 16).replace("T", " ")}Z`;
w = dueWorld({ prompts: { 901: {}, 902: {} }, config: { maxStartsPerDay: 1, maxReviewsPerDay: 1 } });
put(w, "cc-900.reviewed", {});
const limited = await ticks(w, "watch", [() => { w.sessions = [{ id: "92d4a35f", name: "cc-901", status: "busy", state: "working" }]; }, () => {}]);
const runsOut = `1 run started today, and maxStartsPerDay is 1: none until ${dayEnds}`;
eq("one run starts, and then the limit is said, once", [w.started().length, limited.map((b) => b.filter((l) => l.slice(14) === runsOut).length)], [1, [0, 1, 0]]);
eq("a watch started later counts the same starts, and does not say it again", [(await ticks(w, "watch", []))[0].some((l) => l.slice(14) === runsOut), w.started().length, (await w.cc("status")).split("\n").includes(runsOut)], [false, 1, true]);
eq("what would start is held, and says until when", w.read("runner/status.json").items.find((i) => i.n === 902), { n: 902, state: "held", why: runsOut });
rmSync(join(w.dir, "cc-901.launch"));
eq("by hand it still starts, and is counted", [await w.cc("launch 902"), w.log().filter((l) => l.event === "start").length], ["cc-902 started: session 92d4a35f", 2]);
w.clock = localDay(NOW).to + 60_000;
rmSync(join(w.dir, "cc-902.launch"));
await ticks(w, "watch", []);
eq("the next local day one may start again", w.log().filter((l) => l.event === "start").length, 3);
w = dueWorld({ config: { maxReviewsPerDay: 1 } });
writeFileSync(join(w.dir, "runner/runner.log"), `${JSON.stringify({ at: ago(5), event: "review start", desk: "app", cc: [1], launched_at: ago(5) })}\n`);
const reviewsOut = `1 review started today, and maxReviewsPerDay is 1: none until ${dayEnds}`;
eq("reviews: at the limit it says so and starts none", await noReview(w), [[DUE, reviewsOut], 0, false]);
eq("by hand one still starts", [await w.cc("review ops"), w.log().at(-1).by], ["review of ops started: session 92d4a35f · cc-900", "hand"]);

console.log("review <desk>");
/** The refusal of `review <desk>` in a world that `change` has changed. */
async function refused(change, desk = "ops") {
  const x = dueWorld({ prompts: { 901: { desk: "ops" } } });
  change(x);
  return [(await x.cc(`review ${desk}`)).replace("REFUSED no review of ops was started: ", ""), reviewsStarted(x)];
}
eq("no such desk", [(await refused(() => {}, "fec"))[0].slice(0, 41), (await refused(() => {}, ""))[1]], ["REFUSED review needs a desk: ops, none. u", 0]);
eq("nothing awaits one", await refused((x) => put(x, "cc-900.reviewed")), ["nothing awaits one", 0]);
eq("the boundary is open", await refused((x) => { x.deps.reviewBoundaryClosed = false; }), ["the review boundary is marked open in the code (REVIEW_BOUNDARY_CLOSED), and this version starts none", 0]);
eq("no switch", await refused((x) => rmSync(join(x.dir, "runner/runner.live"))), ["there is no runner.live file", 0]);
eq("paused", await refused((x) => put(x, "runner/runner.paused")), ["paused", 0]);
eq("the session list cannot be read", await refused((x) => { x.sessions = "no list"; }), ["the session list could not be read", 0]);
eq("another is in flight", await refused((x) => { put(x, "runner/review.launch", { desk: "app", cc: [901], session: "92d4a35f", launched_at: ago(3) }); x.sessions = [{ ...REVIEWER, name: "review-app", status: "busy", state: "working" }]; }), ["review of app in flight · cc-901 · 0:03 · working", 0]);
eq("another has claimed one of them, and which file says so", await refused((x) => put(x, "runner/review.claim", { at: ago(5), cc: [900] })).then(([t, k]) => [t.startsWith("one of cc-900 began at 12-31 11:55Z. If it is no longer at work, remove "), k]), [true, 0]);
w = dueWorld({ prompts: { 901: { desk: "ops" } } });
put(w, "cc-901.running", { started_at: ago(5) });
eq("not due, because the desk has not drained: it starts all the same, with a fresh status.json to read", [await w.cc("review ops"), w.read("runner/status.json").review], ["review of ops started: session 92d4a35f · cc-900", { due: [], awaiting: [{ desk: "ops", cc: [900] }] }]);
eq("and a second refuses", (await w.cc("review ops")).startsWith("REFUSED no review of ops was started: review of ops in flight"), true);
w = dueWorld({ prompts: { 901: {} } });
w.results = { 900: REPORT, 901: REPORT };
eq("reports with no desk: are a desk here too", [await w.cc("review none"), w.started()[0].startsWith("--bg /cc-review none ")], ["review of none started: session 92d4a35f · cc-901", true]);

console.log("status.json");
w = waits(WAITING);
put(w, SEEN_FILE, { 900: { reading: "needs input", at: at(-20) } });
eq("status shows a wait at its real length, there and in the file, and leaves the kept times alone", [(await w.cc("status")).split("\n").at(-2), w.read("runner/status.json").items.find((i) => i.n === 900), w.read(SEEN_FILE)], [
  "cc-900   needs input  for 0:20", { n: 900, state: "needs input", why: "for 0:20" }, { 900: { reading: "needs input", at: at(-20) } },
]);
w = inFlightWorld({ prompts: { 890: {}, 900: {}, 901: {} } });
w.results = { 890: REPORT };
await w.cc("watch --once");
const items = [{ n: 900, state: "running", why: "0:29" }, { n: 901, state: "held", why: "cc-900 in flight, and neither names the other" }];
eq("a live tick writes what it saw, and leaves out what only counts as landed", w.read("runner/status.json"), { at: "2026-12-31T12:00:00.000Z", watched_at: "2026-12-31T12:00:00.000Z", mode: "live", paused: false, maxParallel: 2, minCc: 900, items, review: { due: [], awaiting: [] }, reviews: { now: null, last: {}, today: { runs: 0, max_runs: 12, reviews: 0, max_reviews: 6, ends: new Date(localDay(NOW).to).toISOString() } } });
w.clock += 120_000;
await w.cc("pause");
await w.cc("status");
eq("status writes the same file, and keeps the time of the last tick", (({ at, watched_at, mode, paused }) => [at, watched_at, mode, paused])(w.read("runner/status.json")), ["2026-12-31T12:02:00.000Z", "2026-12-31T12:00:00.000Z", "live", true]);
w = world({ live: false });
await w.cc("status");
eq("with no switch it is dry and says why; no tick has run", (({ mode, why, watched_at, minCc }) => [mode, why, watched_at, minCc])(w.read("runner/status.json")), ["dry", "there is no runner.live file; minCc is not set in config.json", undefined, undefined]);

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
const { trunkOpenCount, trunkReports } = await import("./lib/cc-trunk-reports.mjs");
const { loadCcConfig } = await import("./lib/cc-config.mjs");
const first = trunkReports({ cfg: loadCcConfig() });
const again = trunkReports({ cfg: loadCcConfig(), kept: first.kept });
eq("this repo's reports: verified once, then kept", [first.ran > 390, again.ran, again.results[527]], [true, 0, first.results[527]]);
const { commits: _, ...old } = first.results[527];
eq("its commits are there, and a row kept from before they were is verified again", [first.results[527].commits.length > 0, ((r) => [r.ran, r.results[527]])(trunkReports({ cfg: loadCcConfig(), kept: { ...first.kept, 527: old } }))], [true, [1, first.results[527]]]);
eq("cc-527's reads as cc:verify had it", [first.results[527].pass > 5, first.results[527].head_after.length, first.results[527].stopped_items, first.results[527].fail, first.results[527].finished_ms, first.plans.has("cc-runner")], [true, 8, 2, 0, Date.parse("2026-12-31T03:20:33Z"), true]);
eq("the open count is a number of FIXes", trunkOpenCount({ cfg: loadCcConfig() }) > 0, true);

rmSync(top, { recursive: true, force: true }); // this test's own folder
if (failed) {
  console.error(`\ntest-cc-queue: ${failed} failed`);
  process.exit(1);
}
console.log("\ntest-cc-queue: all passed");
