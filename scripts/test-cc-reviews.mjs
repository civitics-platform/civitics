#!/usr/bin/env node
// scripts/test-cc-reviews.mjs — the reviews the CC runner starts (cc-535): the rules of
// scripts/lib/cc-reviews.mjs, each failing alone; the log a restart counts from; the
// clocks. No file is read and no session is started. The same rules through `watch`,
// `status` and `review <desk>` are in test-cc-queue.mjs.
//
// Run:   pnpm cc:runner:test
// Exit:  0 on pass, 1 on fail.

import { DEFAULT_REVIEW_DESKS, decide, readConfig, reviewText, shortUtc } from "./lib/cc-queue.mjs";
import { REVIEW_BOUNDARY_CLOSED, endText, flightText, gapProblem, lastReviews, limitProblem, localDay, readHistory, reviewNow, reviewSession, reviewStarts, reviewsStatus, withGaps, withLeftovers } from "./lib/cc-reviews.mjs";

let failed = 0;
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) return console.log(`  ✓ ${label}`);
  failed++;
  console.error(`  ✗ ${label}\n     expected: ${e}\n     actual:   ${a}`);
}

const NOW = new Date(2026, 11, 31, 12, 0, 0).getTime(); // noon, by this machine's clock
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();
const ago = (min) => iso(NOW - min * MIN);
const log = (...events) => events.map((e) => JSON.stringify(e)).join("\n");
const CONFIG = readConfig(null);
const empty = readHistory("", NOW);
const startOf = (desk, cc, min, more = {}) => ({ at: ago(min), event: "review start", desk, cc, launched_at: ago(min), ...more });

console.log("reviewStarts: each condition failing alone");
const due = [{ desk: "ops", cc: [540, 541], why: "the desk has drained", reasons: ["drained"] }];
const starts = (over = {}) => reviewStarts({ due, config: CONFIG, history: empty, now: NOW, boundaryClosed: true, ...over }).map((s) => s.why);
const FLIGHT = { desk: "app", cc: [530], since: ago(5) };
eq("nothing in the way: it starts", starts(), [null]);
eq("the boundary is open", starts({ boundaryClosed: false }), ["the review boundary is marked open in the code (REVIEW_BOUNDARY_CLOSED)"]);
eq("as shipped it is what the constant says", reviewStarts({ due, config: CONFIG, history: empty, now: NOW })[0].why === null, REVIEW_BOUNDARY_CLOSED);
eq("nothing is due", starts({ due: [] }), []);
eq("the desk is not in reviewDesks: the runner's own, by default", [starts({ due: [{ ...due[0], desk: "runner" }] }), starts({ due: [{ ...due[0], desk: "none" }] })], [["reviewDesks in config.json does not name runner"], ["reviewDesks in config.json does not name none"]]);
eq("nor ops, once the config leaves it out", starts({ config: { ...CONFIG, reviewDesks: [] } }), ["reviewDesks in config.json does not name ops"]);
eq("a review is in flight on another desk", starts({ flight: FLIGHT }), ["the review of app is not over"]);
eq("paused", starts({ paused: true }), ["paused"]);
eq("somebody else's review of one of them began", starts({ due: [{ ...due[0], began: ago(5) }] }), [`a review of some of them began at ${shortUtc(ago(5))}`]);
eq("two desks are due: the first starts, the second waits for it", starts({ due: [...due, { desk: "app", cc: [530], reasons: ["drained"] }] }), [null, "the review of ops is not over"]);

console.log("reviewStarts: a batch is started once");
const after = (...events) => ({ history: readHistory(log(...events), NOW) });
const BEFORE = ["a review of these was started before"];
eq("this desk and these numbers", starts(after(startOf("ops", [540, 541], 600))), BEFORE);
eq("whatever the order, and days later", starts(after(startOf("ops", [541, 540], 5 * 24 * 60))), BEFORE);
eq("also by hand, and also one that failed to start", [starts(after(startOf("ops", [540, 541], 9, { by: "hand" }))), starts(after(startOf("ops", [540, 541], 9, { problem: "x", session: null })))], [BEFORE, BEFORE]);
eq("what is left of one, when it marked some", starts({ due: [{ ...due[0], cc: [541] }], ...after(startOf("ops", [540, 541], 9)) }), BEFORE);
eq("a batch that gains a report is a new one", starts({ due: [{ ...due[0], cc: [540, 541, 542] }], ...after(startOf("ops", [540, 541], 120)) }), [null]);
eq("another desk's batch is not this one's", starts(after(startOf("app", [540, 541], 9))), [null]);

console.log("gapProblem: a desk's reviews are two hours apart (cc-551)");
/** Why a review of ops waits: `min` is how long ago its last one began, `reasons` what makes this one due. */
const gap = (min, reasons = ["drained"], { config = CONFIG, events = [startOf("ops", [530], min)] } = {}) => gapProblem({ desk: "ops", reasons }, { history: readHistory(log(...events), NOW), config, now: NOW });
/** What it says: the day is left out of the second time when it is the day of the first. */
const waitsFor = (from, until) => {
  const [a, b] = [from, until].map((ms) => shortUtc(iso(ms)));
  return `the last review of ops began at ${a}: the next is not before ${a.slice(0, 5) === b.slice(0, 5) ? b.slice(6) : b}, unless a run stops or fails verify`;
};
const min30 = waitsFor(NOW - 30 * MIN, NOW + 90 * MIN);
eq("drained, 30 and 119 minutes after: held, with the time", [gap(30), gap(119)], [min30, waitsFor(NOW - 119 * MIN, NOW + MIN)]);
eq("at 120, and after: free", [gap(120), gap(121)], [null, null]);
eq("no review before it", gap(0, ["drained"], { events: [] }), null);
eq("with a verify FAIL, a stop or the four-hour wait beside the drain, or alone: free", [["verify", "drained"], ["stopped", "drained"], ["drained", "waited"], ["verify"], ["stopped"], ["waited"]].map((reasons) => gap(5, reasons)), Array(6).fill(null));
eq("one started by hand counts, and so does one that failed to start", [gap(0, ["drained"], { events: [startOf("ops", [530], 30, { by: "hand" })] }), gap(0, ["drained"], { events: [startOf("ops", [530], 30, { problem: "x" })] })], [min30, min30]);
eq("another desk's does not", gap(0, ["drained"], { events: [startOf("app", [530], 10)] }), null);
eq("the newest of the desk's is the one", gap(0, ["drained"], { events: [startOf("ops", [529], 300), startOf("ops", [530], 30), startOf("app", [531], 1)] }), min30);
const ofGap = (minReviewGapMinutes) => ({ config: { ...CONFIG, minReviewGapMinutes } });
eq("0 turns it off; another number is that many minutes", [gap(0, ["drained"], ofGap(0)), gap(44, ["drained"], ofGap(45)), gap(45, ["drained"], ofGap(45))], [null, waitsFor(NOW - 44 * MIN, NOW + MIN), null]);
const midnight = Date.parse("2027-01-02T00:30:00Z");
eq("the day is there when the next one is another day's", gapProblem({ desk: "app", reasons: ["drained"] }, { history: { started: [{ desk: "app", launched_at: "2027-01-01T23:10:05.075Z" }] }, config: CONFIG, now: midnight }), "the last review of app began at 01-01 23:10Z: the next is not before 01-02 01:10Z, unless a run stops or fails verify");
const gapStarts = reviewStarts({ due: [{ ...due[0], cc: [542] }, { desk: "app", cc: [543], reasons: ["drained"] }], config: CONFIG, now: NOW, boundaryClosed: true, ...after(startOf("ops", [541], 30)) });
eq("a desk that is held leaves the next one free", gapStarts, [{ desk: "ops", cc: [542], why: min30, gap: true }, { desk: "app", cc: [543], why: null }]);
eq("the due line says it, for that desk alone", withGaps([{ desk: "ops", cc: [542], why: "w" }, { desk: "app", cc: [543], why: "w" }], gapStarts).map(reviewText), [`review due · ops: cc-542 — w · ${min30}`, "review due · app: cc-543 — w"]);
eq("nothing is said of the gap where something else keeps the review from starting", [{ paused: true }, { config: { ...CONFIG, reviewDesks: ["app"] } }].map((over) => reviewStarts({ due: [{ ...due[0], cc: [542] }], config: CONFIG, now: NOW, boundaryClosed: true, ...after(startOf("ops", [541], 30)), ...over })[0]), [{ desk: "ops", cc: [542], why: "paused" }, { desk: "ops", cc: [542], why: "reviewDesks in config.json does not name ops" }]);

console.log("limits: counted from the log, by the machine's day");
const day = localDay(NOW);
eq("a day is midnight to midnight here", [new Date(day.from).getHours(), new Date(day.from).getDate(), new Date(day.to).getHours(), new Date(day.to).getDate()], [0, 31, 0, 1]);
const runsAt = (times) => readHistory(log(...times.map((t, i) => ({ at: iso(t), event: "start", cc: 600 + i }))), NOW);
const many = (k) => Array.from({ length: k }, (_, i) => day.from + i * MIN);
const until = shortUtc(iso(day.to));
eq("runs: one under, at, and over", [11, 12, 13].map((k) => limitProblem("runs", { history: runsAt(many(k)), config: CONFIG })), [null, `12 runs started today, and maxStartsPerDay is 12: none until ${until}`, `13 runs started today, and maxStartsPerDay is 12: none until ${until}`]);
const reviewsOf = (k, now = NOW) => readHistory(log(...many(k).map((t, i) => ({ at: iso(t), event: "review start", desk: "app", cc: [i], launched_at: iso(t) }))), now);
eq("reviews: one under, and at", [5, 6].map((k) => starts({ history: reviewsOf(k) })), [[null], [`6 reviews started today, and maxReviewsPerDay is 6: none until ${until}`]]);
eq("the next day both are free again", [readHistory(log(...many(12).map((t) => ({ at: iso(t), event: "start", cc: 1 }))), day.to).runs, starts({ history: reviewsOf(6, day.to) })], [0, [null]]);
eq("the day before is not today, nor is the next midnight; its own is", [runsAt([day.from - 1]).runs, runsAt([day.from]).runs, runsAt([day.to]).runs], [0, 1, 0]);
eq("what else is in the log does not count", readHistory(`not json\n{"event":"start"\n${log({ at: ago(1), event: "launch", name: "cc-probe-x" }, { at: ago(1), event: "state", to: "starting" }, { at: ago(1), event: "review", desk: "ops", cc: [1] })}\n`, NOW), { ...empty });
eq("no log", [readHistory(null, NOW), limitProblem("runs", { history: empty, config: CONFIG })], [empty, null]);
eq("a limit that was said today, and one of yesterday's", readHistory(log({ at: iso(day.from - MIN), event: "limit", kind: "runs" }, { at: ago(1), event: "limit", kind: "reviews" }), NOW).limitsSaid, ["reviews"]);
eq("the config: the defaults, and its own", [[CONFIG.reviewDesks, CONFIG.maxStartsPerDay, CONFIG.maxReviewsPerDay, CONFIG.minReviewGapMinutes], (({ reviewDesks: d, maxStartsPerDay: s, maxReviewsPerDay: r, minReviewGapMinutes: g }) => [d, s, r, g])(readConfig('{"reviewDesks":["ops"],"maxStartsPerDay":3,"maxReviewsPerDay":1,"minReviewGapMinutes":0}'))], [[DEFAULT_REVIEW_DESKS, 12, 6, 120], [["ops"], 3, 1, 0]]);
eq("one that is not right turns the runner dry", ['{"reviewDesks":"ops"}', '{"reviewDesks":[1]}', '{"maxStartsPerDay":0}', '{"maxReviewsPerDay":"6"}'].map((t) => typeof readConfig(t).problem), Array(4).fill("string"));
eq("nor is a gap that is text, below 0, or no whole number", ['"120"', "-1", "1.5", "null"].map((v) => readConfig(`{"minReviewGapMinutes":${v}}`).problem), Array(4).fill("minReviewGapMinutes in config.json is not a whole number, 0 or more"));

console.log("decide: runs under a limit, and while a review is in flight");
const item = (n, over = {}) => ({ n, written: NOW - 60 * MIN, hasFrontMatter: true, fm: { when: "any", attended: "unattended-ok", posture: "code-only", concurrent_with: [900, 901, 902].filter((x) => x !== n) }, problems: [], when: { ready: true, waiting_on: [], reason: "any time" }, report: false, files: {}, ...over });
const decided = (items, over = {}) => {
  const r = decide({ items, sessions: [], now: NOW, config: { maxParallel: 9 }, ...over });
  return [r.states.map((s) => s.state), r.actions.map((a) => a.n)];
};
eq("one start left: the lowest number, and the other stays ready", decided([item(900), item(901)], { startsLeft: 1 }), [["ready", "ready"], [900]]);
eq("none left: held, and nothing starts", decided([item(900)], { limit: "12 runs started today", startsLeft: 0 }), [["held"], []]);
eq("that hold ends with a date, so it does not keep the desk from draining", decide({ items: [item(900)], sessions: [], now: NOW, limit: "x" }).states[0].byItself, false);
const during = { review: { desk: "ops", since: ago(10) } };
eq("a prompt written before the review began starts beside it, one written since waits", [decided([item(900, { written: NOW - 10 * MIN })], during), decided([item(900, { written: NOW - 10 * MIN + 1 })], during)], [[["ready"], [900]], [["held"], []]]);
const waits = decide({ items: [item(900, { written: NOW })], sessions: [], now: NOW, ...during }).states[0];
eq("and says what it waits for, which ends by itself", [waits.why, waits.byItself], ["written during the review of ops, which is not over", true]);

console.log("reviewNow: in flight, over, ended");
const launch = { desk: "ops", cc: [540, 541], session: "aaaaaaa1", launched_at: ago(20) };
const S = (over) => [{ id: "aaaaaaa1", name: "review-ops", kind: "background", startedAt: NOW - 20 * MIN, ...over }];
const BUSY = S({ status: "busy", state: "working" });
const ASKS = S({ status: "waiting", state: "blocked", waitingFor: "permission prompt" });
const DONE = S({ state: "done" });
const IDLE = S({ status: "idle", state: "working" });
const look = (over = {}) => reviewNow({ launch, history: empty, sessions: BUSY, now: NOW, ...over });
eq("no review.launch", look({ launch: {} }), { flight: null, end: null });
eq("at work: in flight, no clock", look(), { flight: { desk: "ops", cc: [540, 541], since: ago(20), reading: "working", waited: 0, unmarked: [540, 541], long: false }, end: null });
eq("one is marked, and it still works: in flight", look({ reviewed: { 540: {} } }).flight.unmarked, [541]);
eq("every one is marked: over, though it still works", look({ reviewed: { 540: {}, 541: {} } }), { flight: null, end: { desk: "ops", cc: [540, 541], launched_at: ago(20), result: "reviewed" } });
eq("its end is in the log: it is not said again", look({ reviewed: { 540: {}, 541: {} }, history: readHistory(log(startOf("ops", [540, 541], 20), { at: ago(1), event: "review over", launched_at: ago(20) }), NOW) }), { flight: null, end: null });
const first = look({ sessions: DONE });
eq("its session has ended and nothing is marked: a clock starts", [first.flight.reading, first.seen, first.end], ["done", { reading: "not working", was: "done", at: NOW }, null]);
const clockAt = (sessions, reading, min, over = {}) => look({ sessions, seen: { reading, was: "x", at: NOW - min * MIN }, ...over });
for (const [label, sessions, why] of [["done", DONE, "its session stopped working"], ["idle", IDLE, "its session stopped working"], ["gone from the list", [], "its session is not in claude's list"]]) {
  const [nine, ten] = [9, 10].map((min) => clockAt(sessions, "not working", min));
  eq(`${label}: in flight at 9 minutes, ended without marking at 10`, [nine.end, Boolean(nine.flight), ten.end, ten.flight], [null, true, { desk: "ops", cc: [540, 541], launched_at: ago(20), result: "ended", unmarked: [540, 541], why }, null]);
}
eq("only what is not marked is named", clockAt(DONE, "not working", 10, { reviewed: { 540: {} } }).end.unmarked, [541]);
const [at29, at30] = [29, 30].map((min) => clockAt(ASKS, "needs input", min));
eq("at a prompt: nothing at 29 minutes; at 30 its session is stopped and it has ended", [at29.end, at29.flight.reading, at30.end.why, at30.end.stop], [null, "needs input", "it waited on a prompt", "aaaaaaa1"]);
eq("back at work in between: the clock is gone", clockAt(BUSY, "not working", 9).seen, undefined);
eq("from a prompt to an end is a new wait", clockAt(DONE, "needs input", 29).seen, { reading: "not working", was: "done", at: NOW });
const blind = clockAt(null, "needs input", 45);
eq("the list cannot be read: in flight, its clock as it was, and nothing ends", [blind.seen.at, blind.end, Boolean(blind.flight)], [NOW - 45 * MIN, null, true]);
eq("and with no clock it was at work", look({ sessions: null }).flight.reading, "working");
eq("long is past two hours, and only said", [120, 121].map((min) => { const f = look({ launch: { ...launch, launched_at: ago(min) } }).flight; return [f.long, / · long · /.test(flightText(f, NOW))]; }), [[false, false], [true, true]]);
eq("a launch that noted no session is found by its name; an older one of that name is not it", [reviewSession({ ...launch, session: null }, BUSY)?.id, reviewSession({ ...launch, session: null }, S({ startedAt: NOW - 90 * MIN }))], ["aaaaaaa1", null]);
eq("nor is an interactive session", reviewSession(launch, S({ kind: "interactive" })), null);

console.log("what is left, and each desk's last review");
const ended = { at: ago(5), event: "review ended", desk: "ops", cc: [540, 541], launched_at: ago(20), unmarked: [541], why: "x" };
const left = readHistory(log(startOf("ops", [540, 541], 20), ended), NOW);
eq("the due line says what the last review left", withLeftovers([{ desk: "ops", cc: [541, 542], why: "w" }, { desk: "app", cc: [541], why: "w" }], left).map(reviewText), ["review due · ops: cc-541, cc-542 — w · the last review ended without marking cc-541", "review due · app: cc-541 — w"]);
eq("not once somebody has marked it, nor after a review that did", [withLeftovers([{ desk: "ops", cc: [542], why: "w" }], left)[0].unmarked, withLeftovers([{ desk: "ops", cc: [541], why: "w" }], readHistory(log(startOf("ops", [540, 541], 20), ended, startOf("ops", [541], 4)), NOW))[0].unmarked], [undefined, undefined]);
const mark = (min, over = {}) => ({ reviewed_at: ago(min), desk: "ops", handoff: "h2", by: "cc-review ops", for_craig: 2, ...over });
const marks = { 538: mark(300, { handoff: "h1", for_craig: 7 }), 540: mark(11), 541: mark(10), 530: mark(50, { desk: "app", by: "Cowork", handoff: "a", for_craig: undefined }), 529: {} };
eq("from the .reviewed files: the newest batch of each desk, its handoff, its count once", lastReviews(empty, marks), {
  app: { at: ago(50), cc: [530], result: "reviewed", handoff: "a", for_craig: null }, ops: { at: ago(10), cc: [540, 541], result: "reviewed", handoff: "h2", for_craig: 2 },
});
eq("one that ended without marking since is the last one", lastReviews(left, marks).ops, { at: ago(5), cc: [540, 541], result: "ended", unmarked: [541] });
eq("and not if it is older", lastReviews(left, { 541: mark(1) }).ops.result, "reviewed");
eq("status.json's key", reviewsStatus({ flight: look().flight, history: left, reviewed: {}, config: CONFIG }), {
  now: { desk: "ops", cc: [540, 541], since: ago(20), reading: "working" }, last: { ops: { at: ago(5), cc: [540, 541], result: "ended", unmarked: [541] } },
  today: { runs: 0, max_runs: 12, reviews: 1, max_reviews: 6, ends: iso(day.to) },
});

console.log("in words");
eq("in flight", [look(), look({ sessions: ASKS }), look({ sessions: DONE })].map((r) => flightText(r.flight, NOW)), ["working", "needs input for 0:00", "its session has stopped, and cc-540, cc-541 is not marked · 0:00"].map((t) => `review of ops in flight · cc-540, cc-541 · 0:20 · ${t}`));
eq("over, with the handoff and what waits for Craig", [endText({ desk: "ops", cc: [540, 541], result: "reviewed" }, { for_craig: 2, handoff: "desk/h.md" }), endText({ desk: "ops", cc: [540], result: "reviewed" }, undefined)], ["review of ops is over: cc-540, cc-541 · 2 for Craig · desk/h.md", "review of ops is over: cc-540"]);
eq("ended without marking, with what to type", endText({ desk: "ops", cc: [540, 541], result: "ended", unmarked: [541], why: "it waited on a prompt" }), "review of ops ended without marking cc-541: it waited on a prompt. The runner does not start it again; you can: pnpm cc:runner review ops");

if (failed) {
  console.error(`\ntest-cc-reviews: ${failed} failed`);
  process.exit(1);
}
console.log("\ntest-cc-reviews: all passed");
