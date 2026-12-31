#!/usr/bin/env node
// scripts/test-cc-queue.mjs — the CC runner's queue (cc-528): every rule of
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
  ["2 kind: fix", item(900, { fm: { kind: "fix", fix: "FIX-1" } }), {}, "held", "kind not built yet"],
  ["2 kind: step", item(900, { fm: { kind: "step", step: "s1" } }), {}, "held", "kind not built yet"],
  ["3 a dependency with no report", item(900, { fm: { when: "after cc-850" } }), {}, "waiting", "waits on cc-850"],
  ["3 no when:", item(900, { when: undefined }), {}, "held", "no `when:`"],
  ["4 a .hold", item(900, { files: { hold: {} } }), {}, "held", "cc-900.hold"],
  ["4 a .stopped", item(900, { files: { stopped: { reason: "never started" } } }), {}, "stopped", "never started"],
  ["4 a .running", item(900, { files: RUNNING }), {}, "running", "0:12"],
  ["4 a .launch", item(900, { files: { launch: { launched_at: ago(2) } } }), {}, "starting", "0:02"],
  ["4 a report", item(900, { report: true }), {}, "awaiting review", ""],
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
  ["free", 0, [["ready", "any time"], [900], false]],
  ["held", 1, [["held", "session:held says prod is held"], [], false]],
  ["unreadable", 2, [["held", "session:held could not be read"], [], false]],
  ["not read yet, so it is asked for", undefined, [["held", "session:held has not been read"], [], true]],
]) {
  r = run([reads(900)], { held });
  eq(`rule 7: session:held ${label}`, [state(r, 900), starts(r), r.needsHeld], want);
}
eq("rule 7: it is not asked for when another rule fails", [run([reads(900)], { paused: true }).needsHeld, run([other(), reads(900)]).needsHeld, run([item(900)]).needsHeld], [false, false, false]);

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
eq("landed · verify FAILs", state(run([item(801, { report: true })]), 801), ["landed · verify FAILs", "2 FAIL: commit abc is on origin/main"]);
eq("a supervised run that landed awaits review too", state(run([item(800, { report: true, fm: { attended: "supervised" } })]), 800)[0], "awaiting review");
eq(".reviewed: no state", run([item(900, { report: true, files: { reviewed: {} } })]).states, []);
eq("no front matter: no state", run([{ n: 100, hasFrontMatter: false, fm: null, problems: [], report: true, files: {} }]).states, []);
eq("running past four hours is long, and is left alone", (() => {
  const x = run([item(900, { files: { ...LAUNCHED, running: { started_at: ago(241) } } })], { sessions: [BUSY] });
  return [state(x, 900), x.actions];
})(), [["running", "4:01 · long"], []]);
eq("a session that reads done with no report is shown, and is left alone", (() => {
  const x = run([item(900, { files: { ...LAUNCHED, ...RUNNING } })], { sessions: [{ ...BUSY, status: "idle", state: "done" }] });
  return [state(x, 900), x.actions];
})(), [["running", "0:12 · its session reads done, and there is no report"], []]);
eq("every state has a fixture", STATES.filter((s) => !readFileSync(new URL(import.meta.url), "utf8").includes(`"${s}"`)), []);

console.log("decide: the timeouts");
const launched = (min) => run([item(900, { files: { launch: { session: "aaaaaaa1", launched_at: ago(min) } } })]).actions;
eq("a .launch with no .running: 9 minutes, then 10", [launched(9), launched(10)], [[], [{ do: "mark", n: 900, reason: "never started" }]]);
const both = { ...LAUNCHED, ...RUNNING };
const timed = (session, min, over = {}) => {
  const reading = session === WAITING ? "needs input" : "stopped · not working";
  const x = run([item(900, { files: both, ...over })], { sessions: [session], seen: { 900: { reading, at: NOW - min * 60_000 } } });
  return [state(x, 900), x.actions];
};
eq("needs input for 29 minutes", timed(WAITING, 29), [["needs input", "for 0:29"], []]);
eq("needs input for 30: its session is stopped", timed(WAITING, 30), [["needs input", "for 0:30"], [{ do: "stop", n: 900, session: "aaaaaaa1", reason: "waited on a prompt" }]]);
eq("not working for 9 minutes", timed(IDLE, 9), [["stopped · not working", "for 0:09"], []]);
eq("not working for 10, no report", timed(IDLE, 10), [["stopped · not working", "for 0:10"], [{ do: "mark", n: 900, reason: "ended without a report" }]]);
eq("not working for 10, with its report on main", timed(IDLE, 10, { report: true })[1], []);
eq("a run nobody launched here is never timed out", [timed(WAITING, 99, { files: RUNNING })[1], timed(IDLE, 99, { files: RUNNING })[1]], [[], []]);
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
eq("each one missing is a reason", [{ boundaryClosed: false }, { switchOn: false }, { config: {} }, { config: { problem: "p" } }].map((o) => liveProblem({ ...on, ...o })?.slice(0, 12)), ["plan step s2", "there is no ", "minCc is not", "p"]);
eq("as shipped the boundary is open, whatever the switch says", [BOUNDARY_CLOSED, liveProblem({ switchOn: true, config: { minCc: 529 } }) !== null], [false, true]);
eq("no config", readConfig(null), { maxParallel: 2 });
eq("a config with PowerShell's BOM", readConfig('\uFEFF{"maxParallel":1,"minCc":529}'), { maxParallel: 1, minCc: 529 });
eq("a config that is not one", ["{", "[]", '{"minCc":"529"}', '{"maxParallel":0}'].map((t) => typeof readConfig(t).problem), ["string", "string", "string", "string"]);
eq("elapsed", [elapsed(0), elapsed(59 * 60_000), elapsed(223 * 60_000), elapsed(Number.NaN)], ["0:00", "0:59", "3:43", "?"]);
r = run([item(800, { report: true }), other(), item(900)]);
eq("the table: landed first, running last", tableLines(r.states), ["cc-800   awaiting review", "cc-900   held             cc-880 in flight, and neither names the other", "cc-880   running          0:12"]);
eq("the counts", [countsLine(r.states), countsLine([])], ["3 items: 1 awaiting review, 1 held, 1 running", "0 items: none"]);
eq("an action in words", [{ do: "start", n: 9 }, { do: "stop", n: 9, reason: "r" }, { do: "mark", n: 9, reason: "r" }].map(actionText), ["start cc-9", "stop cc-9: r", "mark as stopped cc-9: r"]);

if (failed) {
  console.error(`\ntest-cc-queue: ${failed} failed`);
  process.exit(1);
}
console.log("\ntest-cc-queue: all passed");
