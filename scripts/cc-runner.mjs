#!/usr/bin/env node
// scripts/cc-runner.mjs — `pnpm cc:runner <command>` (cc-526 to cc-529, cc-533 to
// cc-535, plan steps s2, s2a, s2b, s4, s8 and s8a). For Craig: docs/OPERATIONS.md §The CC runner.
//
//   watch [--dry-run] [--once]   one tick a minute in the foreground: a line for
//                                each change of state, each action and each review
//                                that is due; does the landing steps of a run that
//                                is over; starts a review that is due; starts itself
//                                again when its own code changes on disk. --once is
//                                one tick, then exit
//   status [--all]               every item's state, then the counts and the reviews
//                                that are due. The `landed` ones are only counted,
//                                unless --all
//   pause · resume               writes or removes runner/runner.paused
//   hold <n> · release <n>       writes or removes cc-<n>.hold
//   stop <n> [reason]            stops the item's session, writes cc-<n>.stopped
//   launch <n>                   starts one item now, if its state is `ready`
//   review <desk>                starts a review of what awaits one on that desk, due or not
//   launch --probe "<prompt>" --name cc-probe-<x> [--profile <file>]
//                                starts one background session that is no work item;
//                                --profile names another file in the runner folder
//   profile [--review] · sessions  builds the unattended profile, or a review's · lists the sessions
//
// NOTHING IS STARTED until runner/runner.live exists and minCc is set in
// runner/config.json, nor while BOUNDARY_CLOSED in lib/cc-queue.mjs is false. Until
// then `watch` runs dry, and `launch <n>` and `review <desk>` refuse. No review starts
// while REVIEW_BOUNDARY_CLOSED in lib/cc-reviews.mjs is false, whatever else says.
//
// Every file it writes is in the prompts folder, never in the repo. Its only git
// writes are three, all in the primary checkout (cc-533): `git fetch origin main`
// while a run it started is in flight, and at a landing the `pull --ff-only` that
// session:check makes too, and the worktree sweep. What a landing does is land() in
// lib/cc-landing.mjs. Which item starts is decide() in lib/cc-queue.mjs; which review
// is due, reviewDue() there; which one starts, lib/cc-reviews.mjs.
// The guard and the ask list are read from the PRIMARY checkout, where the
// sessions start, so a change to either counts once it is on main and pulled.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readPrompt } from "./cc-prompt.mjs";
import { findPromptFiles, listPromptFiles, loadCcConfig } from "./lib/cc-config.mjs";
import { splitFrontMatter } from "./lib/cc-front-matter.mjs";
import { CI_WAIT_MS, ciFor, ciText, land, landingPlan, runShas, sweepText, verifyText } from "./lib/cc-landing.mjs";
import { BOUNDARY_CLOSED, LANDED, NO_DESK, actionText, claimedNumbers, countsLine, decide, inFlight, liveProblem, readConfig, reviewDue, reviewText, sessionFor, shortUtc, tableLines } from "./lib/cc-queue.mjs";
import { GUARD_PATH, buildProfile, claudeVersion, launchProbe, probeProblem, profileProblem, readSession, sessionLines, startSession } from "./lib/cc-runner.mjs";
import { REVIEW_BOUNDARY_CLOSED, endText, flightText, lastReviews, limitProblem, readHistory, reviewNow, reviewStarts, reviewsStatus, withGaps, withLeftovers } from "./lib/cc-reviews.mjs";
import { CHILD, RESTART, changesSince, importGraph, keepWatching, startWatch } from "./lib/cc-restart.mjs";
import { trunkOpenCount, trunkReports } from "./lib/cc-trunk-reports.mjs";
import { catchUpPrimary, trunkDistance } from "./lib/primary-pull.mjs";

const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
const CLAUDE_TIMEOUT_MS = 60_000;
const TICK_MS = 60_000;
const FETCH_EVERY_MS = 60_000;
/** How long each command of a tick or a landing may take. The sweep removes whole worktrees. */
const BOUNDS = { fetch: 30_000, pull: 120_000, gh: 30_000, sweep: 600_000, board: 120_000 };
const USAGE = "usage: pnpm cc:runner watch [--dry-run] [--once] | status [--all] | pause | resume | hold <n> | release <n> | stop <n> [reason] | launch <n> | review <desk> | profile [--review] | sessions";

/** A command that will not do what was asked. The CLI prints the message and exits 1. */
class Refusal extends Error {}
const refuse = (msg) => {
  throw new Refusal(msg);
};

/**
 * The claude binary. npm's Windows shim is a .cmd, which Node only starts
 * through a shell, and a shell would re-read the prompt's quotes. So: the .exe
 * on PATH, or the one the shim points at.
 */
function claudeBinary() {
  if (process.platform !== "win32") return "claude";
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const p of [join(dir, "claude.exe"), join(dir, "node_modules/@anthropic-ai/claude-code/bin/claude.exe")]) {
      if (existsSync(p)) return p;
    }
  }
  return refuse("no claude.exe on PATH");
}

let binary = null;
function claude(args, { cwd }) {
  binary ??= claudeBinary();
  const res = spawnSync(binary, args, { cwd, encoding: "utf8", timeout: CLAUDE_TIMEOUT_MS, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const out = `${res.stdout ?? ""}${res.status === 0 ? "" : (res.stderr ?? "")}`;
  if (res.error?.code === "ETIMEDOUT") return { ok: false, out: `${out}\n(no answer in ${CLAUDE_TIMEOUT_MS / 1000} s; stopped)` };
  return { ok: res.status === 0, out: res.error ? String(res.error.message) : out };
}

/** One bounded command, its output trimmed; it throws when the time is up. git may not stop to ask for a password. */
function command(file, args, { cwd, timeout }) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
  const res = spawnSync(file, args, { cwd, timeout, env, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  if (res.error?.code === "ETIMEDOUT") throw new Error(`no answer in ${timeout / 1000} s; stopped`);
  return { ok: !res.error && res.status === 0, out: (res.stdout ?? "").trim(), err: (res.error?.message ?? res.stderr ?? "").trim() };
}

/** The outside half of a tick and of a landing. Each throws, or returns what it found. */
export function realCommands(cfg) {
  const primary = cfg.mainCheckoutRoot;
  const must = (r) => {
    if (!r.ok) throw new Error(r.err.split("\n")[0] || "it failed and said nothing");
    return r.out;
  };
  const git = (timeout) => (...args) => command("git", args, { cwd: primary, timeout });
  const script = (name, args, timeout) => command(process.execPath, [join(primary, "scripts", name), ...args], { cwd: primary, timeout });
  return {
    fetch: () => must(git(BOUNDS.fetch)("fetch", "--quiet", "origin", "main")),
    openCount: () => trunkOpenCount({ cfg }),
    pull: () => {
      const bounded = git(BOUNDS.pull);
      const distance = trunkDistance(bounded);
      if (!distance) throw new Error("git could not compare the primary with origin/main");
      return catchUpPrimary({ git: bounded, cwd: primary, ...distance }).line ?? "primary NOT pulled: it is a linked worktree";
    },
    ciRuns: () => JSON.parse(must(command("gh", ["run", "list", "--workflow", "tests.yml", "--branch", "main", "-L", "100", "--json", "headSha,status,conclusion,databaseId"], { cwd: primary, timeout: BOUNDS.gh }))),
    sweep: () => sweepText(script("session-worktree-sweep.mjs", ["--apply"], BOUNDS.sweep)),
    board: () => must(script("board.mjs", [], BOUNDS.board)).split("\n")[0],
  };
}

/** session:held's exit code: 0 free, 1 held, 2 unreadable. A read of prod. */
function readHeld(cwd) {
  const { status } = spawnSync(process.execPath, [join(HERE, "session-held.mjs")], { cwd, stdio: "ignore", timeout: 60_000, windowsHide: true });
  return status === 0 || status === 1 ? status : 2;
}

function alive(pid) {
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

function flag(argv, name) {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

/** Everything that reaches outside the prompts folder; the tests hand in their own. */
function realDeps() {
  const cfg = loadCcConfig();
  return {
    cfg,
    exec: claude,
    reports: (kept) => trunkReports({ kept, cfg }),
    heldExit: () => readHeld(cfg.mainCheckoutRoot),
    commands: realCommands(cfg),
    codeChanges: () => changesSince(importGraph(SELF), dirname(HERE)),
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    out: (line) => console.log(line),
    boundaryClosed: BOUNDARY_CLOSED,
    reviewBoundaryClosed: REVIEW_BOUNDARY_CLOSED,
  };
}

/** One command. Throws a Refusal when it will not do it. `watch` here is the child; cli() below has the loop around it. */
export async function run([command, ...argv], given = {}) {
  const { cfg, exec, reports, heldExit, commands, codeChanges, now, sleep, out, boundaryClosed, reviewBoundaryClosed } = given.cfg ? given : { ...realDeps(), ...given };
  const primary = cfg.mainCheckoutRoot;
  const dir = cfg.promptsDir;
  const runnerDir = join(dir, "runner");
  const guardFile = join(primary, GUARD_PATH);
  const pausedFile = join(runnerDir, "runner.paused");
  const lockFile = join(runnerDir, "watch.lock");
  const keptFile = join(runnerDir, "verify.json");
  const statusFile = join(runnerDir, "status.json");
  const seenFile = join(runnerDir, "seen.json");
  const claimFile = join(runnerDir, "review.claim");
  const reviewFile = join(runnerDir, "review.launch");
  const logFile = join(runnerDir, "runner.log");
  const marker = (n, kind) => join(dir, `cc-${n}.${kind}`);
  const iso = () => new Date(now()).toISOString();

  const readJson = (file) => {
    try {
      const v = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
      return v && typeof v === "object" ? v : {};
    } catch {
      return {}; // a marker counts by being there, whatever is in it
    }
  };
  const writeJson = (file, body, how = "w") => {
    mkdirSync(runnerDir, { recursive: true });
    writeFileSync(file, `${JSON.stringify(body)}\n`, { encoding: "utf8", flag: how });
  };
  const append = (line) => {
    mkdirSync(runnerDir, { recursive: true });
    appendFileSync(logFile, line, "utf8");
  };
  const log = (event) => append(`${JSON.stringify({ at: iso(), ...event })}\n`);

  // ── the profile ───────────────────────────────────────────────────────────

  /** Build and write the unattended profile, or a review's; returns its path. */
  function writeProfile({ review = false } = {}) {
    if (!existsSync(guardFile)) refuse(`the guard is not in the primary checkout (${guardFile}). Land it and pull first: without it the profile guards nothing.`);
    const settings = JSON.parse(readFileSync(join(primary, ".claude/settings.local.json"), "utf8"));
    const file = join(runnerDir, review ? "profile-review.json" : "profile.json");
    mkdirSync(runnerDir, { recursive: true });
    const profile = buildProfile({ ask: settings.permissions?.ask, guardFile, logFile: join(runnerDir, "guard.log"), ...(review ? { review: dir, boardDir: cfg.boardDir } : {}) });
    writeFileSync(file, `${JSON.stringify(profile, null, 2)}\n`, "utf8");
    return file;
  }

  /** A profile named by hand: in the runner folder, and carrying the guard. */
  function namedProfile(name) {
    const file = resolve(runnerDir, name);
    if (dirname(file) !== resolve(runnerDir)) refuse(`--profile must name a file in ${runnerDir}`);
    if (!existsSync(file)) refuse(`no such profile: ${file}`);
    const problem = existsSync(guardFile) ? profileProblem(JSON.parse(readFileSync(file, "utf8")), guardFile) : `the guard is not at ${guardFile}`;
    if (problem) refuse(problem);
    return file;
  }

  // ── reading ───────────────────────────────────────────────────────────────

  /** { <n>: { running, launch, stopped, hold, landed, reviewed } }: the parsed body of each marker there is. */
  function markers() {
    const all = {};
    for (const name of readdirSync(dir)) {
      const m = /^cc-(\d+)\.(running|launch|stopped|hold|landed|reviewed)$/.exec(name);
      if (m) (all[Number(m[1])] ??= {})[m[2]] = readJson(join(dir, name));
    }
    return all;
  }

  /** claude's session list, or null when it could not be read. */
  function sessions() {
    const res = exec(["agents", "--json", "--all"], { cwd: primary });
    try {
      const v = res.ok ? JSON.parse(res.out) : null;
      return Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }

  function live() {
    const file = join(runnerDir, "config.json");
    const config = readConfig(existsSync(file) ? readFileSync(file, "utf8") : null);
    return { config, problem: liveProblem({ switchOn: existsSync(join(runnerDir, "runner.live")), config, boundaryClosed }) };
  }

  /** The reports on main with their cc:verify results; only those `kept` does not have are verified. */
  function readReports(kept) {
    const rep = reports(kept);
    if (rep.ran) writeJson(keptFile, rep.kept);
    return rep;
  }

  /**
   * decide() over the folder as it is. `wantHeld(needs)` says whether prod's
   * session:held may be read. `beforeReports(files, list)` is called once the
   * markers and the sessions are read: a run pushes its report before its .running
   * file goes, so a fetch there cannot miss the report of a marker that has gone.
   * `byHand` leaves the day's limit out: a start by hand is counted, never refused for it.
   */
  function evaluate({ seen, wantHeld = () => false, beforeReports = () => {}, byHand = false } = {}) {
    const files = markers();
    const list = sessions();
    beforeReports(files, list);
    const rep = readReports(readJson(keptFile));
    const prompts = {};
    for (const p of listPromptFiles(cfg)) (prompts[p.n] ??= []).push(p);
    const items = [...new Set([...Object.keys(prompts), ...Object.keys(files)])].map(Number).sort((a, b) => a - b).map((n) => {
      const texts = (prompts[n] ?? []).map((p) => readFileSync(p.path, "utf8")).filter((t) => splitFrontMatter(t).hasFrontMatter);
      const read = texts.length
        ? readPrompt(texts[0], {
            n,
            lanes: cfg.lanes,
            desks: cfg.desks,
            projectExists: (slug) => rep.plans.has(slug),
            nowMs: now(),
            reportFinishedMs: (d) => rep.results[d]?.finished_ms,
          })
        : null;
      const problems = read ? [read.abort, ...read.problems.filter((p) => !p.startsWith("no front matter"))].filter(Boolean) : [];
      if (read && prompts[n].length > 1) problems.push(`${prompts[n].length} prompt files for this number`);
      const written = prompts[n] ? statSync(prompts[n][0].path).mtimeMs : 0;
      return { n, written, hasFrontMatter: Boolean(read), fm: read?.front_matter ?? null, problems, when: read?.when_status, report: Boolean(rep.results[n]), files: files[n] ?? {} };
    });
    const { config, problem } = live();
    const paused = existsSync(pausedFile);
    const at = now();
    const history = readHistory(existsSync(logFile) ? readFileSync(logFile, "utf8") : "", at);
    const reviewed = Object.fromEntries(Object.entries(files).filter(([, f]) => f.reviewed).map(([n, f]) => [n, f.reviewed]));
    const reviewing = reviewNow({ launch: readJson(reviewFile), history, reviewed, sessions: list, seen: seen?.review, now: at });
    const { flight } = reviewing;
    const inputs = {
      items, sessions: list, verify: rep.results, config, paused, now: at, seen, review: flight,
      ...(byHand ? {} : { limit: limitProblem("runs", { history, config }), startsLeft: config.maxStartsPerDay - history.runs }),
    };
    const first = decide(inputs);
    const read = first.needsHeld.length > 0 && wantHeld(first.needsHeld);
    const decided = read ? decide({ ...inputs, held: heldExit() }) : first;
    const review = reviewDue({ items, states: decided.states, verify: rep.results, claim: readJson(claimFile), now: at });
    review.due = withLeftovers(review.due, history);
    const starts = reviewStarts({ due: review.due, config, flight, history, now: at, paused, boundaryClosed: reviewBoundaryClosed });
    review.due = withGaps(review.due, starts);
    // With no session list decide() hands `seen` back whole, and this is then what it was.
    const allSeen = reviewing.seen ? { ...decided.seen, review: reviewing.seen } : decided.seen;
    const kindOf = (n) => items.find((i) => i.n === n)?.fm?.kind || "prompt";
    return { ...decided, seen: allSeen, review, flight, reviewEnd: reviewing.end, reviewStarts: starts, history, reviewed, listed: Boolean(list), config, problem, paused, kindOf, files, reports: rep.results };
  }

  /** runner/status.json, for the board's strip: what was just seen. `watched_at` is the last tick's, and `status` keeps it. */
  function writeStatus(e, { dry, watching }) {
    const { maxParallel, minCc } = e.config;
    writeJson(statusFile, {
      at: iso(),
      watched_at: watching ? iso() : readJson(statusFile).watched_at,
      mode: dry ? "dry" : "live",
      ...(dry ? { why: dry } : {}),
      paused: e.paused,
      maxParallel,
      minCc,
      items: e.states.filter((s) => s.state !== "landed").map(({ n, state, why, ready }) => ({ n, state, why, ready })),
      review: e.review,
      reviews: reviewsStatus(e),
    });
  }

  /**
   * How long each session has read the same, as the last watch left it: claude's list
   * does not say. An entry from before the item's .launch is another session's; so is
   * the review's from before its own.
   */
  function readSeen() {
    const files = markers();
    const launched = (key) => (key === "review" ? readJson(reviewFile) : files[key]?.launch)?.launched_at;
    return Object.fromEntries(Object.entries(readJson(seenFile)).filter(([key, s]) => s?.at >= (Date.parse(launched(key)) || 0)));
  }

  // ── acting ────────────────────────────────────────────────────────────────

  function markStopped(n, reason, session = null) {
    writeJson(marker(n, "stopped"), { cc: n, reason, session, stopped_at: iso() });
    log({ event: "stopped", cc: n, reason, session });
  }

  /** Decision G. The .launch comes first, and a launch that fails leaves a .stopped beside it. */
  function start(n, kind) {
    const version = claudeVersion(exec, primary);
    let open_before = null;
    try {
      open_before = commands.openCount();
    } catch {
      // the landing says it was not counted
    }
    const body = { cc: n, kind, session: null, launched_at: iso(), version, open_before };
    writeJson(marker(n, "launch"), body, "wx"); // throws if another start got here first
    let res;
    try {
      res = startSession({ name: `cc-${n}`, prompt: `/cc ${n}`, profileFile: writeProfile(), primary, exec });
    } catch (e) {
      res = { ok: false, session: null, problem: e.message };
    }
    log({ event: "start", cc: n, session: res.session, claude_version: version, ...(res.ok ? {} : { problem: res.problem }) });
    if (!res.ok) {
      markStopped(n, `launch failed: ${res.problem}`, res.session);
      return refuse(`cc-${n} did not start: ${res.problem}`);
    }
    writeJson(marker(n, "launch"), { ...body, session: res.session });
    return `cc-${n} started: session ${res.session}`;
  }

  /**
   * Start a review of these reports of one desk. review.launch comes first. A start that
   * fails leaves it there: a session may be at work all the same, and if none is, the
   * review ends without marking, as any other that does nothing.
   */
  function startReview({ desk, cc }, by = null) {
    const version = claudeVersion(exec, primary);
    const body = { desk, cc, session: null, launched_at: iso(), version };
    writeJson(reviewFile, body);
    const folder = dir.replace(/\\/g, "/");
    const where = cfg.promptsDirFromEnv ? ` --folder ${/\s/.test(folder) ? `"${folder}"` : folder}` : "";
    let res;
    try {
      res = startSession({ name: `review-${desk}`, prompt: `/cc-review ${desk}${where}`, profileFile: writeProfile({ review: true }), primary, exec });
    } catch (e) {
      res = { ok: false, session: null, problem: e.message };
    }
    log({ event: "review start", desk, cc, session: res.session, launched_at: body.launched_at, claude_version: version, ...(by ? { by } : {}), ...(res.ok ? {} : { problem: res.problem }) });
    if (!res.ok) return refuse(`the review of ${desk} did not start: ${res.problem}`);
    writeJson(reviewFile, { ...body, session: res.session });
    return `review of ${desk} started: session ${res.session} · ${cc.map((n) => `cc-${n}`).join(", ")}`;
  }

  /** Log how the review that has just ended ended, and stop a session that waits on a prompt. Returns the line. */
  function endReview({ end: { stop, ...end }, reviewed, history }) {
    const res = stop ? exec(["stop", stop], { cwd: primary }) : null;
    const last = lastReviews(history, reviewed)[end.desk];
    const { desk, cc, launched_at, result, unmarked, why } = end;
    log(result === "reviewed"
      ? { event: "review over", desk, cc, launched_at, handoff: last?.handoff ?? null, for_craig: last?.for_craig ?? null }
      : { event: "review ended", desk, cc, launched_at, unmarked, why });
    return `${endText(end, last)}${res && !res.ok ? ` (its session ${stop} did not stop: ${res.out.trim()})` : ""}`;
  }

  function stopItem(n, reason) {
    const item = { n, files: markers()[n] ?? {} };
    const found = sessionFor(item, sessions());
    const id = found?.id ?? found?.sessionId ?? item.files.launch?.session;
    if (!id) return refuse(`no background session for cc-${n} was found, so nothing was stopped. To keep an item from starting: pnpm cc:runner hold ${n}`);
    const res = exec(["stop", id], { cwd: primary });
    if (!res.ok) {
      // Already gone or finished is as good as stopped; anything else is not.
      const list = sessions();
      const still = sessionFor(item, list);
      if (!list || (still && !["done", "stopped · not working"].includes(readSession(still)))) return refuse(`cc-${n}'s session ${id} did not stop: ${res.out.trim()}`);
    }
    markStopped(n, reason, id);
    return `cc-${n} stopped: ${reason}. Its worktree and its .running file, if any, are as they were.`;
  }

  // ── watch ─────────────────────────────────────────────────────────────────

  function takeLock() {
    const body = { pid: process.pid, started_at: iso() };
    try {
      writeJson(lockFile, body, "wx");
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      const held = readJson(lockFile);
      if (alive(held.pid)) refuse(`a watch is already running: process ${held.pid}, since ${held.started_at}. If that process is not a watch, remove ${lockFile}`);
      writeJson(lockFile, body); // the process it names is gone
    }
  }
  const lockIsMine = () => readJson(lockFile).pid === process.pid;
  const dropLock = () => {
    if (lockIsMine()) unlinkSync(lockFile);
  };

  async function watch({ dryRun, once }) {
    // One dry tick starts nothing, so it can be run beside a watch.
    const locks = !(dryRun && once);
    const signals = locks && !once ? ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"] : [];
    const onSignal = () => {
      dropLock();
      process.exit(0);
    };
    if (locks) takeLock();
    for (const sig of signals) process.on(sig, onSignal);
    let seen = null;
    let before = null; // n → state at the last tick
    let mode = null;
    let offered = new Set(); // what a dry tick has already said it would do
    const landed = new Set(); // one landing each, even if its .landed could not be written
    let fetchedAt = -Infinity;
    let fetchProblem = null;
    let listed = true; // whether the last tick could read claude's session list
    let due = new Map(); // desk → the reports a review was due for at the last tick
    let flying = null; // the review in flight and how it read, as last said
    const changed = once ? () => [] : codeChanges();
    const say = (line) => out(`${shortUtc(iso())}  ${line}`);

    /** A run that pushed from another clone, or a push this clone has not heard of, is seen by this. */
    function fetchMain() {
      if (now() - fetchedAt < FETCH_EVERY_MS) return;
      fetchedAt = now();
      let problem = null;
      try {
        commands.fetch();
      } catch (err) {
        problem = err.message;
      }
      if (problem !== fetchProblem) {
        say(problem ? `git fetch origin main failed, and the next tick tries again: ${problem}` : "git fetch origin main works again");
        log({ event: "fetch", ok: !problem, ...(problem ? { problem } : {}) });
      }
      fetchProblem = problem;
    }

    function beforeReports(files, list) {
      const kept = readJson(keptFile);
      let flying = false;
      for (const [n, f] of Object.entries(files)) {
        if (!f.launch) continue;
        flying ||= inFlight({ n: Number(n), files: f, report: Boolean(kept[n]) }, list);
        if (!f.running || f.launch.running_seen_at) continue;
        f.launch = { ...f.launch, running_seen_at: iso() };
        // On disk, so that a watch started later still tells `landing` from `starting`.
        if (locks) writeJson(marker(n, "launch"), { ...readJson(marker(n, "launch")), running_seen_at: iso() });
      }
      if (flying) fetchMain();
    }

    /** The landing steps for one run, each printed and logged as it ends. */
    function landItem(n, e) {
      const openBefore = e.files[n].launch.open_before;
      const words = { verify: verifyText, ci: ciText, "open count": (v) => `${Number.isInteger(v) ? `${v} open now` : v}, ${openBefore ?? "not counted"} when it started` };
      land({
        n,
        openBefore,
        report: e.reports[n],
        at: iso(),
        commands: {
          ...commands,
          // Verified again, now that the primary has pulled.
          verify: () => readReports(Object.fromEntries(Object.entries(readJson(keptFile)).filter(([k]) => Number(k) !== n))).results[n],
          write: (body) => {
            writeJson(marker(n, "landed"), body);
            return `cc-${n}.landed`;
          },
        },
        now,
        note: (step, result, ms) => {
          say(`cc-${n} landing · ${step}: ${(words[step] ?? String)(result)}`);
          log({ event: "landing", cc: n, step, result, ms });
        },
      });
    }

    /** CI that was still running at the landing: read again each tick for the same commit, for half an hour. */
    function settleCi(n, e) {
      const from = now();
      const was = e.files[n].landed;
      let result = { ci: "unknown", ci_sha: was.ci_sha ?? null };
      if (from - Date.parse(was.landed_at) < CI_WAIT_MS) {
        try {
          result = ciFor(was.ci_sha ? [was.ci_sha] : runShas(e.reports[n]), commands.ciRuns());
        } catch {
          return; // the next tick reads it
        }
        if (result.ci === "running") return;
      }
      writeJson(marker(n, "landed"), { ...was, ...result });
      say(`cc-${n} landing · ci: ${ciText(result)}`);
      log({ event: "landing", cc: n, step: "ci", result, ms: now() - from });
    }

    /** One line for each desk whose due reports are not the ones of the last tick. It starts no review. */
    function sayReviews(e) {
      const was = due;
      due = new Map(e.review.due.map((d) => [d.desk, d.cc.join()]));
      for (const d of e.review.due) {
        if (was.get(d.desk) === due.get(d.desk)) continue;
        say(reviewText(d));
        log({ event: "review", desk: d.desk, cc: d.cc, why: d.why, ...(d.held ? { held: d.held } : {}) });
      }
      for (const desk of was.keys()) {
        if (due.has(desk)) continue;
        say(`review no longer due · ${desk}`);
        log({ event: "review", desk, cc: [] });
      }
    }

    /**
     * The review in flight: a line when this watch first sees it and when it reads
     * otherwise, one when it ends. Then the review that is due, unless a landing has just
     * made what was read old: the next tick starts it. Dry, `act` has said what it would.
     */
    function tendReview(e, dry, landedNow) {
      const reads = e.flight && `${e.flight.since} ${e.flight.reading}${e.flight.long ? " long" : ""}`;
      if (reads && reads !== flying) say(flightText(e.flight, now()));
      flying = reads;
      if (dry) return;
      if (e.reviewEnd) say(endReview({ end: e.reviewEnd, reviewed: e.reviewed, history: e.history }));
      for (const kind of ["runs", "reviews"]) {
        const problem = limitProblem(kind, e);
        if (!problem || e.history.limitsSaid.includes(kind)) continue;
        say(problem);
        log({ event: "limit", kind, count: e.history[kind], until: new Date(e.history.day.to).toISOString() });
      }
      const next = e.reviewStarts.find((s) => !s.why);
      if (!next || landedNow) return;
      try {
        say(startReview(next));
      } catch (err) {
        say(err.message);
      }
      const { launched_at } = readJson(reviewFile);
      flying = `${launched_at} working`; // just said
    }

    const tick = () => {
      seen ??= readSeen();
      const e = evaluate({ seen, wantHeld: () => true, beforeReports });
      seen = e.seen;
      if (e.listed !== listed) {
        say(e.listed ? "the session list can be read again" : "the session list could not be read: nothing starts or times out until it can, and every wait goes on");
        log({ event: "sessions", ok: e.listed });
      }
      listed = e.listed;
      const dry = dryRun ? "--dry-run" : e.problem;
      const line = dry
        ? `dry (${dry}): nothing is started or stopped${e.config.minCc === undefined ? "; no minCc is set, so every number counts" : ""}`
        : `live: at most ${e.config.maxParallel} at once, from cc-${e.config.minCc} up`;
      if (line !== mode) say(line);
      mode = line;

      const after = new Map(e.states.map((s) => [s.n, s.state]));
      if (!before) {
        say(countsLine(e.states));
        for (const l of tableLines(e.states.filter((s) => !LANDED.has(s.state)))) say(l);
      } else {
        for (const s of e.states) {
          if (before.get(s.n) === s.state) continue;
          say(`cc-${s.n}  ${before.get(s.n) ?? "new"} → ${s.state}${s.why ? `  ${s.why}` : ""}`);
          log({ event: "state", cc: s.n, from: before.get(s.n) ?? null, to: s.state });
        }
        for (const [n, state] of before) if (!after.has(n)) say(`cc-${n}  ${state} → gone from the table`);
      }
      before = after;
      writeStatus(e, { dry, watching: true });
      // On disk, so that a watch started later goes on from the same times.
      if (locks && listed && JSON.stringify(readJson(seenFile)) !== JSON.stringify(seen)) writeJson(seenFile, seen);
      const landedNow = act(e, dry);
      sayReviews(e); // after a landing's steps: its record is what a review starts from
      tendReview(e, dry, landedNow);
    };

    /** The actions on runs. Returns whether it landed one. */
    function act(e, dry) {
      const settling = Object.keys(e.files).map(Number).filter((n) => e.files[n].landed?.ci === "running");
      if (dry) {
        const plan = (n) => landingPlan({ n, openBefore: e.files[n].launch.open_before, report: e.reports[n] });
        const wanted = new Set([
          ...e.actions.flatMap((a) => (a.do === "land" ? plan(a.n).map((step) => `${actionText(a)}: ${step}`) : [actionText(a)])),
          ...settling.map((n) => `read CI again for cc-${n}`),
          ...(e.reviewEnd?.stop ? [`stop the review of ${e.reviewEnd.desk}: ${e.reviewEnd.why}`] : []),
          ...e.reviewStarts.filter((s) => !s.why).map((s) => `start a review of ${s.desk}: ${s.cc.map((n) => `cc-${n}`).join(", ")}`),
        ]);
        for (const text of wanted) {
          if (offered.has(text)) continue;
          say(`would ${text}`);
          log({ event: "would", action: text });
        }
        offered = wanted;
        return false;
      }
      offered = new Set();
      for (const n of settling) settleCi(n, e);
      const due = e.actions.filter((a) => a.do === "land" && !landed.has(a.n));
      for (const { n } of due) {
        landed.add(n);
        landItem(n, e);
      }
      // A landing can take minutes, so what was read before it is old: the next tick acts.
      if (due.length) return true;
      for (const a of e.actions.filter((x) => x.do !== "land")) {
        try {
          if (a.do === "start") say(start(a.n, e.kindOf(a.n)));
          else if (a.do === "stop") say(stopItem(a.n, a.reason));
          else {
            markStopped(a.n, a.reason);
            say(`cc-${a.n} marked as stopped: ${a.reason}`);
          }
        } catch (err) {
          say(`${actionText(a)} failed: ${err.message}`);
        }
      }
      return false;
    }

    try {
      for (;;) {
        // Between two ticks, so no landing is half done.
        const files = changed();
        if (files.length) {
          say(`the runner's code changed on disk (${files.join(", ")}): restarting`);
          log({ event: "restart", files });
          return RESTART;
        }
        try {
          tick();
        } catch (err) {
          if (once) throw err;
          say(`this tick failed, and the next one tries again: ${err.message}`);
        }
        if (once) return undefined;
        await sleep(TICK_MS);
        if (!lockIsMine()) refuse("another watch has taken the lock; this one ends");
      }
    } finally {
      for (const sig of signals) process.off(sig, onSignal);
      if (locks) dropLock();
    }
  }

  // ── the commands ──────────────────────────────────────────────────────────

  const number = () => {
    if (!/^\d+$/.test(argv[0] ?? "")) refuse(`${command} needs a cc number. ${USAGE}`);
    const n = Number(argv[0]);
    if (!findPromptFiles(n, cfg).length) refuse(`no cc-prompt-${n}-*.md in ${dir}`);
    return n;
  };
  /** Write a file that counts by being there, or remove it; says what was already so. */
  const toggle = (file, on, done, already) => {
    if (existsSync(file) === on) return out(already);
    if (on) writeJson(file, { at: iso() });
    else unlinkSync(file);
    log({ event: command, ...(argv[0] ? { cc: Number(argv[0]) } : {}) });
    return out(done);
  };

  if (command === "watch") return watch({ dryRun: argv.includes("--dry-run"), once: argv.includes("--once") });
  if (command === "status") {
    const e = evaluate({ seen: readSeen() });
    writeStatus(e, { dry: e.problem, watching: false });
    for (const line of tableLines(e.states.filter((s) => argv.includes("--all") || s.state !== "landed"))) out(line);
    out(`${countsLine(e.states)}${e.problem ? `. Nothing is started: ${e.problem}` : ""}`);
    if (e.flight) out(flightText(e.flight, now()));
    for (const d of e.review.due) out(reviewText(d));
    for (const kind of ["runs", "reviews"]) if (limitProblem(kind, e)) out(limitProblem(kind, e));
    return undefined;
  }
  if (command === "pause") return toggle(pausedFile, true, "paused: nothing new starts. Runs in flight go on.", "already paused");
  if (command === "resume") return toggle(pausedFile, false, "resumed", "not paused");
  if (command === "hold" || command === "release") {
    const n = number();
    const on = command === "hold";
    return toggle(marker(n, "hold"), on, on ? `cc-${n} is held` : `cc-${n} is released`, on ? `cc-${n} is already held` : `cc-${n} is not held`);
  }
  if (command === "stop") return out(stopItem(number(), argv.slice(1).join(" ").trim() || "stopped by hand"));
  if (command === "launch" && !argv.includes("--probe")) {
    const n = number();
    const { problem } = live();
    if (problem) refuse(`cc-${n} was not started: ${problem}`);
    const e = evaluate({ byHand: true, wantHeld: (needs) => needs.includes(n) });
    const s = e.states.find((x) => x.n === n);
    if (s?.state !== "ready") refuse(`cc-${n} was not started: it is ${s ? `${s.state}${s.why ? ` (${s.why})` : ""}` : "not in the table"}`);
    return out(start(n, e.kindOf(n)));
  }
  if (command === "launch") {
    const name = flag(argv, "--name");
    const prompt = flag(argv, "--probe");
    const problem = probeProblem({ name, prompt });
    if (problem) refuse(problem); // before a profile is written
    const file = flag(argv, "--profile");
    const res = launchProbe({ name, prompt, profileFile: file ? namedProfile(file) : writeProfile(), primary, exec, append });
    if (!res.ok) refuse(res.problem);
    return out(res.out);
  }
  if (command === "review") {
    const desks = [...cfg.desks, NO_DESK];
    const [desk] = argv;
    if (!desks.includes(desk)) refuse(`review needs a desk: ${desks.join(", ")}. ${USAGE}`);
    const no = (why) => refuse(`no review of ${desk} was started: ${why}`);
    if (!reviewBoundaryClosed) no("the review boundary is marked open in the code (REVIEW_BOUNDARY_CLOSED), and this version starts none");
    const { problem } = live();
    if (problem) no(problem);
    const e = evaluate({ seen: readSeen() });
    if (e.paused) no("paused");
    if (!e.listed) no("the session list could not be read");
    if (e.flight) no(flightText(e.flight, now()));
    const mine = e.review.awaiting.find((d) => d.desk === desk);
    if (!mine) return no("nothing awaits one");
    const claim = readJson(claimFile);
    const claimed = claimedNumbers(claim, now()).filter((n) => mine.cc.includes(n));
    if (claimed.length) no(`one of ${claimed.map((n) => `cc-${n}`).join(", ")} began at ${shortUtc(new Date(claim.at).toISOString())}. If it is no longer at work, remove ${claimFile}`);
    if (e.reviewEnd) out(endReview({ end: e.reviewEnd, reviewed: e.reviewed, history: e.history }));
    writeStatus(e, { dry: null, watching: false }); // what it reads first
    return out(startReview(mine, "hand"));
  }
  if (command === "profile") return out(writeProfile({ review: argv.includes("--review") }));
  if (command === "sessions") {
    const res = exec(["agents", "--json", "--all"], { cwd: primary });
    if (!res.ok) refuse(`claude agents failed: ${res.out.trim()}`);
    return out(sessionLines(res.out).join("\n"));
  }
  return refuse(USAGE);
}

/** The command line: `watch` goes on through new code, everything else runs once. Returns the exit code. */
export async function cli([command, ...flags], { inner = run, startChild = (given) => startWatch(SELF, given) } = {}) {
  if (command === "watch" && !flags.includes("--once") && !flags.includes(CHILD)) return keepWatching(() => startChild(flags));
  return (await inner([command, ...flags])) === RESTART ? RESTART : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  cli(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`cc:runner — ${e instanceof Refusal ? e.message : e.stack}\n`);
      process.exit(1);
    },
  );
}
