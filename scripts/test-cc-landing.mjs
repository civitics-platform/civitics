#!/usr/bin/env node
// scripts/test-cc-landing.mjs — what the CC runner does when a run is over
// (cc-533): how it reads CI and the sweep, and its steps with every command a
// stand-in. No fetch, pull, sweep, board or gh runs. The same steps inside `watch`
// are in test-cc-queue.mjs; the pull's guards, in test-session-check.mjs.
//
// Run:   pnpm cc:runner:test
// Exit:  0 on pass, 1 on fail.

import { CI_WAIT_MS, ciFor, land, landingPlan, sweepText, verifyText } from "./lib/cc-landing.mjs";

let failed = 0;
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) return console.log(`  ✓ ${label}`);
  failed++;
  console.error(`  ✗ ${label}\n     expected: ${e}\n     actual:   ${a}`);
}
const thrown = (f) => {
  try {
    return f();
  } catch (e) {
    return `THREW ${e.message}`;
  }
};

console.log("ciFor");
const SHA = "abcdef1234567890abcdef1234567890abcdef12";
const ci = (status, conclusion, over = {}) => [{ headSha: SHA, status, conclusion, databaseId: 42, ...over }];
for (const [label, runs, want] of [
  ["a run that passed", ci("completed", "success"), "green"],
  ["a run that failed, with its id", ci("completed", "failure"), "red 42"],
  ["one that ran out of time is red too", ci("completed", "timed_out"), "red 42"],
  ["one a newer push cancelled is neither", ci("completed", "cancelled"), "cancelled 42"],
  ["in progress", ci("in_progress", ""), "running"],
  ["queued", ci("queued", ""), "running"],
  ["another commit's run only, as for a docs-only commit", ci("completed", "success", { headSha: "1234567890" }), "no run for this sha"],
  ["no runs at all", [], "no run for this sha"],
  ["two runs of one commit: the newest", [...ci("in_progress", ""), ...ci("completed", "failure")], "running"],
]) eq(label, ciFor("abcdef12", runs), want);
eq("a full sha, in capitals", ciFor(SHA.toUpperCase(), ci("completed", "success")), "green");
for (const [label, sha, runs] of [["no head_after", "", []], ["a head_after that is not a sha", "main", []], ["an answer with no headSha", "abcdef12", [{ status: "completed" }]], ["an answer that is no list", "abcdef12", {}]]) {
  eq(`cannot be read: ${label}`, thrown(() => ciFor(sha, runs)).startsWith("THREW"), true);
}
eq("half an hour", CI_WAIT_MS, 1_800_000);

console.log("sweepText");
const SWEPT = "tree  tip  class\nfix-1 ab ancestor removing\n\nremoving: 1 · kept: 1 · orphan dirs: 7\n\n[session:worktree] fetching origin ...";
eq("its count line", sweepText({ out: SWEPT, err: "" }), "removing: 1 · kept: 1 · orphan dirs: 7");
eq("a tree it had to leave", sweepText({ out: SWEPT, err: "worktree LEFT: cc-531 — session:worktree:done did not finish; its reason is above" }), "removing: 1 · kept: 1 · orphan dirs: 7 · LEFT: cc-531");
eq("a refusal is its last line", thrown(() => sweepText({ out: "", err: "⚠ git fetch failed: x\n✗ --apply refused: the classes would be read against an old main." })), "THREW ✗ --apply refused: the classes would be read against an old main.");
eq("nothing at all", thrown(() => sweepText({})), "THREW it printed no count");

console.log("land");
const GOOD = {
  pull: () => "primary: up to date", verify: () => ({ pass: 9, fail: 1, unchecked: 2, first: "x", key: "k" }), openCount: () => 46,
  ciRuns: () => ci("completed", "success"), sweep: () => "removing: 0 · kept: 1 · orphan dirs: 0", write: () => "written", board: () => "rendered",
};
function landed(over = {}, rest = {}) {
  const order = [];
  const notes = [];
  const body = {};
  const commands = Object.fromEntries(Object.entries({ ...GOOD, ...over }).map(([k, f]) => [k, (x) => (order.push(k), k === "write" && Object.assign(body, x), f(x))]));
  const returned = land({ n: 900, openBefore: 47, report: { head_after: "abcdef12", stopped_items: 3 }, at: "T", commands, note: (s, r) => notes.push([s, r]), ...rest });
  return { order, notes, body, returned };
}
const ORDER = ["pull", "verify", "openCount", "ciRuns", "sweep", "write", "board"];
let r = landed();
eq("every step once, in order, the record before the board that reads it", r.order, ORDER);
eq("the record, with the nine fields and no more", r.body, {
  cc: 900, landed_at: "T", verify: { pass: 9, fail: 1, unchecked: 2 }, open_before: 47, open_after: 46, ci: "green", stopped_items: 3,
  pulled: "primary: up to date", swept: "removing: 0 · kept: 1 · orphan dirs: 0",
});
const fail = () => { throw new Error("no answer in 30 s; stopped\nmore"); };
for (const [command, field, want] of [
  ["pull", "pulled", "failed — no answer in 30 s; stopped"],
  ["verify", "verify", "failed — no answer in 30 s; stopped"],
  ["openCount", "open_after", "failed — no answer in 30 s; stopped"],
  ["ciRuns", "ci", "unreadable — no answer in 30 s; stopped"],
  ["sweep", "swept", "failed — no answer in 30 s; stopped"],
]) {
  const x = landed({ [command]: fail });
  eq(`${command} fails: the record says so, the other fields stand, and each step ran once`, [x.body, x.order], [{ ...r.body, [field]: want }, ORDER]);
}
eq("the record cannot be written: the board still renders", landed({ write: fail }).notes.slice(-2), [["record", "failed — no answer in 30 s; stopped"], ["board", "rendered"]]);
eq("the board fails: that is the last note", landed({ board: fail }).notes.at(-1), ["board", "failed — no answer in 30 s; stopped"]);
eq("everything fails: seven notes, and a record all the same", ((x) => [x.notes.length, x.returned.ci])(landed(Object.fromEntries(ORDER.map((k) => [k, fail])))), [7, "unreadable — no answer in 30 s; stopped"]);
eq("no report when it is verified", landed({ verify: () => undefined }).body.verify, "failed — there is no report on main");
eq("an open count that was not taken at the start", landed({}, { openBefore: undefined }).body.open_before, null);

console.log("in words");
eq("verify", [verifyText({ pass: 9, fail: 1, unchecked: 2 }), verifyText("failed — x"), verifyText(undefined)], ["9 pass · 1 fail · 2 unchecked", "failed — x", "not read"]);
eq("a dry run names as many steps as a landing has", landingPlan({ n: 900, openBefore: 47, headAfter: "abcdef12" }).length, r.notes.length);

if (failed) {
  console.error(`\ntest-cc-landing: ${failed} failed`);
  process.exit(1);
}
console.log("\ntest-cc-landing: all passed");
