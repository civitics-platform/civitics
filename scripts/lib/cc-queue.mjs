// scripts/lib/cc-queue.mjs — which work item the CC runner starts, and what each
// one's state is (cc-528 and cc-529, plan step s2b; `kind: fix`, cc-530, s3; `landing` and
// the landings that are due, cc-533, s4; the reviews that are due, cc-534, s8; a day's limit,
// and what waits for a review to be over, cc-535, s8a). Pure: no file is read and no command is run here. scripts/cc-runner.mjs gathers the inputs and carries out the actions;
// scripts/test-cc-queue.mjs pins every rule, state and timeout.

import { parseWhen } from "./cc-front-matter.mjs";
import { readSession } from "./cc-runner.mjs";

/**
 * Whether the unattended boundary holds. While this is false nothing is started,
 * whatever runner.live says. True since cc-529's two probes closed plan step s2a
 * (docs/audits/2026-12-31-cc-runner-boundary-last-holes.md). A hole found later:
 * set it to false on main, and the runner is dry again.
 */
export const BOUNDARY_CLOSED = true;

/** The kinds `/cc` can run. `step` is the plan's step s10. */
const BUILT_KINDS = new Set(["prompt", "fix"]);

export const DEFAULT_MAX_PARALLEL = 2;
/** The desks whose due reviews the runner starts, and how many runs and reviews a day may hold (cc-535). */
export const DEFAULT_REVIEW_DESKS = ["ops", "app"];
const DEFAULT_PER_DAY = { maxStartsPerDay: 12, maxReviewsPerDay: 6 };
/** How many minutes from the start of a desk's last review to the next one that only a drain asks for (cc-551). 0 is off. */
export const DEFAULT_REVIEW_GAP = 120;
const MIN = 60_000;
/** How long each may last: decision D of cc-528; `done` with no report, G of cc-529; `landing`, A of cc-533; `unmarked`, E of cc-534;
 *  `review`, a report's wait for one, and `claim`, how long a review.claim counts, A of cc-534. */
export const LIMITS = { start: 10 * MIN, unmarked: 30 * MIN, input: 30 * MIN, idle: 10 * MIN, done: 30 * MIN, landing: 15 * MIN, long: 240 * MIN, review: 240 * MIN, claim: 120 * MIN };

/** Every state, in the order `status` prints them: what needs a look comes last. */
export const STATES = [
  "landed",
  "awaiting review",
  "landed · verify FAILs",
  "yours",
  "waiting",
  "held",
  "stopped",
  "ready",
  "starting",
  "running",
  "landing",
  "stopped · not working",
  "needs input",
];
export const LANDED = new Set(["landed", "awaiting review", "landed · verify FAILs"]);
const AWAITS_REVIEW = new Set(["awaiting review", "landed · verify FAILs"]);
/** The states the runner takes further with no person and no date. `yours`, `waiting` and `held` depend: reviewDue has them. */
const GOES_ON = new Set(["ready", "starting", "running", "landing", "stopped · not working", "needs input"]);

/** Why nothing may be started, or null when the runner is live (decision F). */
export function liveProblem({ switchOn, config = {}, boundaryClosed = BOUNDARY_CLOSED }) {
  const why = [];
  if (!boundaryClosed) why.push("the unattended boundary is marked open in the code (BOUNDARY_CLOSED), and this version starts nothing");
  if (!switchOn) why.push("there is no runner.live file");
  if (config.problem) why.push(config.problem);
  else if (config.minCc === undefined) why.push("minCc is not set in config.json");
  return why.length ? why.join("; ") : null;
}

/** runner/config.json's text → { maxParallel, minCc?, reviewDesks, maxStartsPerDay, maxReviewsPerDay, minReviewGapMinutes, problem? }. No file is an empty config. */
export function readConfig(text) {
  const out = { maxParallel: DEFAULT_MAX_PARALLEL, reviewDesks: DEFAULT_REVIEW_DESKS, ...DEFAULT_PER_DAY, minReviewGapMinutes: DEFAULT_REVIEW_GAP };
  if (text === null || text === undefined) return out;
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, "")); // PowerShell 5.1 writes a BOM
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...out, problem: "config.json is not a JSON object" };
  for (const key of ["maxParallel", "minCc", ...Object.keys(DEFAULT_PER_DAY), "minReviewGapMinutes"]) {
    if (raw[key] === undefined) continue;
    const least = key === "minReviewGapMinutes" ? 0 : 1;
    if (!Number.isInteger(raw[key]) || raw[key] < least) return { ...out, problem: `${key} in config.json is not a whole number${least ? " above 0" : ", 0 or more"}` };
    out[key] = raw[key];
  }
  if (raw.reviewDesks !== undefined) {
    if (!Array.isArray(raw.reviewDesks) || raw.reviewDesks.some((d) => typeof d !== "string" || !d)) return { ...out, problem: "reviewDesks in config.json is not a list of desks" };
    out.reviewDesks = raw.reviewDesks;
  }
  return out;
}

/** The background session that runs an item: the one its .launch names, else the newest called cc-<n>. */
export function sessionFor(item, sessions) {
  const mine = (sessions ?? []).filter((s) => s && typeof s === "object" && s.kind !== "interactive");
  const id = item.files.launch?.session;
  const named = () => mine.filter((s) => s.name === `cc-${item.n}`).sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
  return (id && mine.find((s) => s.id === id || String(s.sessionId ?? "").startsWith(id))) || named() || null;
}

const list = (v) => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);
const names = (a, b) => list(a.fm?.concurrent_with).some((x) => Number(x) === b.n);
/** Whether an item is in flight, whoever started it. A stopped one is, while its session still works. */
export function inFlight(item, sessions) {
  if (!item.files.running && (!item.files.launch || item.report)) return false;
  return !item.files.stopped || ["working", "needs input"].includes(readSession(sessionFor(item, sessions)));
}

const since = (iso, now) => now - Date.parse(String(iso ?? ""));

/** `0:07`, `4:12`; `?` for a time that cannot be read. */
export function elapsed(ms) {
  if (!Number.isFinite(ms)) return "?";
  const m = Math.max(0, Math.floor(ms / MIN));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

/**
 * One state for every item, and the actions to take.
 *
 *   items     [{ n, hasFrontMatter, fm, problems, when, report, files }], one a cc
 *             number, lowest first. `when` is readPrompt's when_status. `files`
 *             holds the parsed body of each marker that exists: running, launch,
 *             stopped, hold, landed, reviewed. An item with a marker and no prompt
 *             still counts as in flight. `launch.running_seen_at` is the runner's note
 *             that it has seen the item's .running file.
 *   sessions  `claude agents --json --all`'s list, or null when it could not be read. Then no
 *             clock changes: an item keeps the reading `seen` has for it, `seen` comes back
 *             as it was, and nothing is timed out
 *   verify    { <n>: { fail, first } } for the reports that are on main
 *   held      session:held's exit code; undefined while it has not been read
 *   seen      the `seen` the last call returned: how long a session has read the same
 *   limit     why no more runs start today (limitProblem() in cc-reviews.mjs), or null,
 *             and startsLeft how many still may
 *   review    { desk, since } while a review is in flight: an item whose prompt file is
 *             newer than that (`written`, in ms) waits for it to be over
 *
 * Returns { states: [{ n, state, why }], actions, seen, needsHeld: [n] }. A `yours`
 * state also says whether it is `ready`, and a `held` one whether it ends `byItself`:
 * with what is in flight, and not with something a person changes. An action is
 *   { do: "land", n }                    its run is over: do the steps of lib/cc-landing.mjs
 *   { do: "start", n }                   start it
 *   { do: "stop", n, session, reason }   stop its session and write .stopped
 *   { do: "mark", n, reason }            write .stopped
 * `needsHeld` lists the prod-reads items that pass every other rule: read
 * session:held and call again. It is the only way that read is asked for.
 */
export function decide({ items, sessions, verify = {}, config = {}, paused = false, held, now, seen = {}, limit = null, startsLeft = Number.POSITIVE_INFINITY, review = null }) {
  const readings = new Map(items.map((i) => [i.n, sessions ? readSession(sessionFor(i, sessions)) : (seen[i.n]?.reading ?? "unknown")]));
  const states = [];
  const actions = [];
  const nextSeen = {};
  const ready = [];
  const needsHeld = [];

  const flight = items.filter((i) => inFlight(i, sessions));

  /** Rules 5 to 7 against a floor; [] when the item may start beside it. */
  const floorProblems = (item, floor) => {
    const why = [];
    const alone = floor.filter((f) => f.n !== item.n && !names(item, f) && !names(f, item));
    if (alone.length) why.push(`${alone.map((f) => `cc-${f.n}`).join(", ")} in flight, and neither names the other`);
    const max = config.maxParallel ?? DEFAULT_MAX_PARALLEL;
    const started = floor.filter((f) => f.files.launch || f.picked).length;
    if (started >= max) why.push(`${started} started by the runner, and maxParallel is ${max}`);
    if (item.fm.posture === "prod-reads") {
      const reads = floor.find((f) => f.fm?.posture === "prod-reads");
      if (reads) why.push(`cc-${reads.n} is a prod-reads item in flight`);
      const writes = floor.find((f) => f.files.running && f.fm?.attended === "supervised" && f.fm?.posture === "prod-writes");
      if (writes) why.push(`cc-${writes.n} is a supervised prod-writes run in flight`);
      if (!why.length && held !== 0) {
        if (held === undefined) needsHeld.push(item.n);
        why.push(held === undefined ? "session:held has not been read" : held === 1 ? "session:held says prod is held" : "session:held could not be read");
      }
    }
    return why;
  };

  /** Where an item that has not landed and is not in flight stands: rules 1 to 10. */
  const queued = (item) => {
    const { fm } = item;
    const fixed = [...item.problems];
    if (fm) {
      if (!BUILT_KINDS.has(fm.kind || "prompt")) fixed.push("kind not built yet");
      if (fm.attended !== "unattended-ok") fixed.push("not marked unattended-ok");
      if (!["code-only", "prod-reads"].includes(fm.posture)) fixed.push(fm.posture ? `${fm.posture} is started by hand` : "no `posture:`");
      if (!item.when) fixed.push("no `when:` that can be read");
    }
    if (item.files.hold) fixed.push(`cc-${item.n}.hold`);
    if (fixed.length) return ["held", fixed.join(" · "), { byItself: false }];
    if (!item.when.ready) return ["waiting", item.when.reason];
    const why = []; // what a person has to change
    const soon = []; // what ends by itself
    for (const d of parseWhen(fm.when).deps ?? []) {
      if (!verify[d]) soon.push(`cc-${d}'s report has not been verified`);
      else if (verify[d].fail) why.push(`cc-${d}'s report has ${verify[d].fail} FAIL`);
    }
    if (config.minCc !== undefined && item.n < config.minCc) why.push(`under minCc ${config.minCc}`);
    if (paused) why.push("paused");
    if (limit) why.push(limit); // it ends with the day, and a desk that waits for a date has drained
    if (review && item.written > Date.parse(review.since)) soon.push(`written during the review of ${review.desk}, which is not over`);
    if (!sessions) soon.push("the session list could not be read");
    if (!why.length && !soon.length) soon.push(...floorProblems(item, flight));
    const all = [...why, ...soon];
    return all.length ? ["held", all.join(" · "), { byItself: !why.length }] : ["ready", item.when.reason];
  };

  for (const item of items) {
    if (!item.hasFrontMatter || item.files.reviewed) continue;
    const { n, files } = item;
    const add = (state, why = "", more = {}) => states.push({ n, state, why, ...more });
    const reading = readings.get(n);
    const ran = elapsed(since(files.running?.started_at, now));

    if (item.report && !files.running) {
      const v = verify[n];
      // A review is owed from minCc up. With no minCc, or under it, nobody owes one.
      if (config.minCc === undefined || n < config.minCc) add("landed");
      else if (v?.fail) add("landed · verify FAILs", `${v.fail} FAIL: ${v.first}`);
      else add("awaiting review");
      if (files.launch && !files.landed) actions.push({ do: "land", n });
      continue;
    }
    if (files.stopped) {
      const alive = ["working", "needs input"].includes(reading) ? ` · its session still reads ${reading}` : "";
      add("stopped", `${files.stopped.reason ?? "no reason given"}${alive}`);
      continue;
    }
    if (item.fm?.attended === "supervised") {
      add("yours", files.running ? `running ${ran}` : (item.when?.reason ?? item.problems[0] ?? ""), { ready: !files.running && Boolean(item.when?.ready) });
      continue;
    }
    if (!files.running && !files.launch) {
      const [state, why, more] = queued(item);
      add(state, why, more);
      if (state === "ready") ready.push(item);
      continue;
    }

    // In flight. Only a session the runner started (.launch) is ever timed out.
    const over = reading === "done" && !item.report;
    // Its .running file was there and is gone: read from files, whatever its session says.
    const landing = !files.running && Boolean(files.launch.running_seen_at);
    const waits = landing || over || reading === "needs input" || reading === "stopped · not working";
    const timed = landing ? "landing" : reading;
    if (waits) nextSeen[n] = seen[n]?.reading === timed ? seen[n] : { reading: timed, at: now };
    const waited = waits ? now - nextSeen[n].at : 0;
    /** Time this one out. Not while the sessions cannot be read: it may be back at work. */
    const mark = (reason) => sessions && actions.push({ do: "mark", n, reason });
    if (landing) {
      add("landing", `its marker is gone, no report on main yet · ${elapsed(waited)}`);
      if (waited >= LIMITS.landing) mark("its marker went and no report came");
    } else if (reading === "needs input") {
      add("needs input", `for ${elapsed(waited)}`);
      const s = sessionFor(item, sessions);
      if (s && files.launch && waited >= LIMITS.input) actions.push({ do: "stop", n, session: s.id ?? s.sessionId, reason: "waited on a prompt" });
    } else if (reading === "stopped · not working") {
      add("stopped · not working", `for ${elapsed(waited)}`);
      if (files.launch && !item.report && waited >= LIMITS.idle) mark("ended without a report");
    } else if (files.running) {
      const long = since(files.running.started_at, now) > LIMITS.long ? " · long" : "";
      add("running", `${ran}${long}${over ? " · its session reads done, and there is no report" : ""}`);
      if (files.launch && over && waited >= LIMITS.done) mark("ended without a report");
    } else {
      const waiting = since(files.launch.launched_at, now);
      const working = reading === "working";
      add("starting", `${elapsed(waiting)}${working && waiting >= LIMITS.start ? " · its session is working" : ""}`);
      if (waiting >= (working ? LIMITS.unmarked : LIMITS.start)) mark(working ? "never marked itself" : "never started");
    }
  }

  // Lowest number first; each one picked is on the floor for the next.
  const floor = [...flight];
  for (const item of ready) {
    if (floor.length - flight.length >= startsLeft) break;
    if (floorProblems(item, floor).length) continue;
    actions.push({ do: "start", n: item.n });
    floor.push({ ...item, picked: true });
  }
  return { states, actions, seen: sessions ? nextSeen : seen, needsHeld };
}

/** The reports a review that began under two hours ago has claimed (runner/review.claim). */
export const claimedNumbers = (claim, now) => (now - Date.parse(claim.at) < LIMITS.claim ? list(claim.cc).map(Number) : []);

/** The group of an item that names no `desk:`. */
export const NO_DESK = "none";

/**
 * Which desks have reports to review, and whether a review is due there now (cc-534).
 * It starts nothing: `due` is for whoever does.
 *
 *   items, states   as decide() takes and returns them
 *   verify          as decide() takes it, with each report's `finished_ms`
 *   claim           runner/review.claim's body, { at, cc: [n], by }; {} when there is none
 *
 * Returns { due: [{ desk, cc: [n], why, reasons, oldest, began? }], awaiting: [{ desk, cc: [n] }] }.
 * `awaiting` has every desk with a report nobody has read, `due` those of them where
 * a run was stopped with no report, a report has a verify FAIL, the desk has drained, or
 * the oldest report has waited LIMITS.review. `why` says which in words, for a person;
 * `reasons` has the kinds, for code: `stopped`, `verify`, `drained`, `waited`, each once.
 * `oldest` is when that report landed.
 * `began` is when a review of some of them began, while its claim counts.
 *
 * A desk has DRAINED when nothing of it is in flight, and the runner would start
 * nothing more of it without a person or a date.
 */
export function reviewDue({ items, states, verify = {}, claim = {}, now }) {
  const itemOf = new Map(items.map((i) => [i.n, i]));
  const stateOf = new Map(states.map((s) => [s.n, s]));
  const deskOf = (n) => String(itemOf.get(n).fm?.desk || NO_DESK);

  /** Whether cc-n is taken further with no person and no date. `behind`: what was asked about on the way here. */
  const goesOn = (n, behind = []) => {
    const s = stateOf.get(n);
    if (!s || behind.includes(n)) return false;
    const { files, fm, when } = itemOf.get(n);
    if (s.state === "yours") return Boolean(files.running);
    if (s.state === "held") return s.byItself;
    if (s.state !== "waiting") return GOES_ON.has(s.state);
    // On a date, or on other prompts: then each of those has to go on.
    if (!when.waiting_on.length || parseWhen(fm.when).startMs > now) return false;
    return when.waiting_on.every((d) => goesOn(Number(d.replace("cc-", "")), [...behind, n]));
  };
  const landedAt = (n) => {
    const at = Date.parse(itemOf.get(n).files.landed?.landed_at);
    return Number.isNaN(at) ? (verify[n]?.finished_ms ?? Number.NaN) : at;
  };

  const batches = new Map();
  for (const { n, state } of states) {
    if (!AWAITS_REVIEW.has(state)) continue;
    const desk = deskOf(n);
    if (!batches.has(desk)) batches.set(desk, []);
    batches.get(desk).push(n);
  }
  const claimed = claimedNumbers(claim, now);
  const awaiting = [...batches].map(([desk, cc]) => ({ desk, cc }));
  const due = [];
  for (const { desk, cc } of awaiting) {
    const mine = states.filter((s) => deskOf(s.n) === desk);
    const why = [];
    const reasons = new Set();
    const because = (reason, text) => {
      reasons.add(reason);
      why.push(text);
    };
    for (const { n, state } of mine) {
      if (state === "stopped" && !itemOf.get(n).report) because("stopped", `cc-${n} was stopped with no report`);
      if (state === "landed · verify FAILs") because("verify", `cc-${n} has a verify FAIL`);
    }
    if (!mine.some(({ n }) => goesOn(n))) because("drained", "the desk has drained");
    const [first] = cc.filter((n) => !Number.isNaN(landedAt(n))).sort((a, b) => landedAt(a) - landedAt(b));
    if (first && now - landedAt(first) >= LIMITS.review) because("waited", `cc-${first} has waited four hours`);
    if (!why.length) continue;
    due.push({
      desk, cc, why: why.join("; "), reasons: [...reasons], oldest: first ? new Date(landedAt(first)).toISOString() : null,
      ...(cc.some((n) => claimed.includes(n)) ? { began: new Date(claim.at).toISOString() } : {}),
    });
  }
  return { due, awaiting };
}

// ── text ────────────────────────────────────────────────────────────────────

/** `01-01 09:26Z`, for an instant in ISO form. */
export const shortUtc = (iso) => `${iso.slice(5, 16).replace("T", " ")}Z`;

/** One of reviewDue's `due`, as watch, status and the board say it. `unmarked` is what the last review there left (cc-535), `held` why the gap between two reviews keeps it from starting (cc-551). */
export const reviewText = ({ desk, cc, why, began, unmarked, held }) =>
  `review due · ${desk}: ${cc.map((n) => `cc-${n}`).join(", ")} — ${why}${began ? ` · a review began at ${shortUtc(began)}` : ""}${unmarked ? ` · the last review ended without marking ${unmarked.map((n) => `cc-${n}`).join(", ")}` : ""}${held ? ` · ${held}` : ""}`;

/** `3 waiting · 1 ready`, in STATES order; states nobody is in are left out. */
export function countsLine(states) {
  const parts = STATES.map((s) => [s, states.filter((x) => x.state === s).length]).filter(([, k]) => k);
  return `${states.length} items: ${parts.map(([s, k]) => `${k} ${s}`).join(", ") || "none"}`;
}

/** The status table: one line an item, grouped in STATES order, lowest number first. */
export function tableLines(states) {
  const wide = Math.max(0, ...states.map((s) => s.state.length));
  return [...states]
    .sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || a.n - b.n)
    .map((s) => `cc-${String(s.n).padEnd(5)} ${s.state.padEnd(wide)}  ${s.why}`.trimEnd());
}

/** One action as watch prints it; `would` goes in front of it when dry. */
export function actionText(a) {
  if (a.do === "start" || a.do === "land") return `${a.do} cc-${a.n}`;
  return `${a.do === "stop" ? "stop" : "mark as stopped"} cc-${a.n}: ${a.reason}`;
}
