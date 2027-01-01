#!/usr/bin/env node
// scripts/cc-runner.mjs — `pnpm cc:runner <command>` (cc-526 to cc-529, plan
// steps s2, s2a and s2b). For Craig: docs/OPERATIONS.md §The CC runner.
//
//   watch [--dry-run] [--once]   one tick a minute in the foreground: a line for
//                                each change of state and each action. --once is
//                                one tick, then exit
//   status [--all]               every item's state, then the counts. The `landed`
//                                ones are only counted, unless --all
//   pause · resume               writes or removes runner/runner.paused
//   hold <n> · release <n>       writes or removes cc-<n>.hold
//   stop <n> [reason]            stops the item's session, writes cc-<n>.stopped
//   launch <n>                   starts one item now, if its state is `ready`
//   launch --probe "<prompt>" --name cc-probe-<x> [--profile <file>]
//                                starts one background session that is no work item;
//                                --profile names another file in the runner folder
//   profile · sessions           builds the unattended profile · lists the sessions
//
// NOTHING IS STARTED until runner/runner.live exists and minCc is set in
// runner/config.json, nor while BOUNDARY_CLOSED in lib/cc-queue.mjs is false. Until
// then `watch` runs dry and `launch <n>` refuses.
//
// Every file it writes is in the prompts folder, never in the repo, and it runs
// no git command that writes. Which item starts is decide() in lib/cc-queue.mjs.
// The guard and the ask list are read from the PRIMARY checkout, where the
// sessions start, so a change to either counts once it is on main and pulled.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readPrompt } from "./cc-prompt.mjs";
import { findPromptFiles, listPromptFiles, loadCcConfig } from "./lib/cc-config.mjs";
import { splitFrontMatter } from "./lib/cc-front-matter.mjs";
import { BOUNDARY_CLOSED, LANDED, actionText, countsLine, decide, liveProblem, readConfig, sessionFor, tableLines } from "./lib/cc-queue.mjs";
import { GUARD_PATH, buildProfile, claudeVersion, launchProbe, probeProblem, profileProblem, readSession, sessionLines, startSession } from "./lib/cc-runner.mjs";
import { trunkReports } from "./lib/cc-trunk-reports.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLAUDE_TIMEOUT_MS = 60_000;
const TICK_MS = 60_000;
const USAGE = "usage: pnpm cc:runner watch [--dry-run] [--once] | status [--all] | pause | resume | hold <n> | release <n> | stop <n> [reason] | launch <n> | profile | sessions";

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
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    out: (line) => console.log(line),
    boundaryClosed: BOUNDARY_CLOSED,
  };
}

/** One command. Throws a Refusal when it will not do it. */
export async function run([command, ...argv], given = {}) {
  const { cfg, exec, reports, heldExit, now, sleep, out, boundaryClosed } = given.cfg ? given : { ...realDeps(), ...given };
  const primary = cfg.mainCheckoutRoot;
  const dir = cfg.promptsDir;
  const runnerDir = join(dir, "runner");
  const guardFile = join(primary, GUARD_PATH);
  const pausedFile = join(runnerDir, "runner.paused");
  const lockFile = join(runnerDir, "watch.lock");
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
    appendFileSync(join(runnerDir, "runner.log"), line, "utf8");
  };
  const log = (event) => append(`${JSON.stringify({ at: iso(), ...event })}\n`);

  // ── the profile ───────────────────────────────────────────────────────────

  /** Build and write the profile; returns its path. */
  function writeProfile() {
    if (!existsSync(guardFile)) refuse(`the guard is not in the primary checkout (${guardFile}). Land it and pull first: without it the profile guards nothing.`);
    const settings = JSON.parse(readFileSync(join(primary, ".claude/settings.local.json"), "utf8"));
    const file = join(runnerDir, "profile.json");
    mkdirSync(runnerDir, { recursive: true });
    writeFileSync(file, `${JSON.stringify(buildProfile({ ask: settings.permissions?.ask, guardFile, logFile: join(runnerDir, "guard.log") }), null, 2)}\n`, "utf8");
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

  /** { <n>: { running, launch, stopped, hold, reviewed } }: the parsed body of each marker there is. */
  function markers() {
    const all = {};
    for (const name of readdirSync(dir)) {
      const m = /^cc-(\d+)\.(running|launch|stopped|hold|reviewed)$/.exec(name);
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

  /** decide() over the folder as it is. `wantHeld(needs)` says whether prod's session:held may be read. */
  function evaluate({ seen, wantHeld = () => false } = {}) {
    const keptFile = join(runnerDir, "verify.json");
    const rep = reports(readJson(keptFile));
    if (rep.ran) writeJson(keptFile, rep.kept);
    const files = markers();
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
      return { n, hasFrontMatter: Boolean(read), fm: read?.front_matter ?? null, problems, when: read?.when_status, report: Boolean(rep.results[n]), files: files[n] ?? {} };
    });
    const { config, problem } = live();
    const inputs = { items, sessions: sessions(), verify: rep.results, config, paused: existsSync(pausedFile), now: now(), seen };
    const first = decide(inputs);
    const read = first.needsHeld.length > 0 && wantHeld(first.needsHeld);
    const kindOf = (n) => items.find((i) => i.n === n)?.fm?.kind || "prompt";
    return { ...(read ? decide({ ...inputs, held: heldExit() }) : first), config, problem, kindOf };
  }

  // ── acting ────────────────────────────────────────────────────────────────

  function markStopped(n, reason, session = null) {
    writeJson(marker(n, "stopped"), { cc: n, reason, session, stopped_at: iso() });
    log({ event: "stopped", cc: n, reason, session });
  }

  /** Decision G. The .launch comes first, and a launch that fails leaves a .stopped beside it. */
  function start(n, kind) {
    const version = claudeVersion(exec, primary);
    const body = { cc: n, kind, session: null, launched_at: iso(), version };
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
    if (locks) {
      takeLock();
      if (!once) {
        for (const sig of ["SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"]) {
          process.on(sig, () => {
            dropLock();
            process.exit(0);
          });
        }
      }
    }
    let seen = {};
    let before = null; // n → state at the last tick
    let mode = null;
    let offered = new Set(); // what a dry tick has already said it would do
    const say = (line) => out(`${iso().slice(5, 16).replace("T", " ")}Z  ${line}`);

    const tick = () => {
      const e = evaluate({ seen, wantHeld: () => true });
      seen = e.seen;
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

      if (dry) {
        const wanted = new Set(e.actions.map(actionText));
        for (const text of wanted) {
          if (offered.has(text)) continue;
          say(`would ${text}`);
          log({ event: "would", action: text });
        }
        offered = wanted;
        return;
      }
      offered = new Set();
      for (const a of e.actions) {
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
    };

    try {
      for (;;) {
        try {
          tick();
        } catch (err) {
          if (once) throw err;
          say(`this tick failed, and the next one tries again: ${err.message}`);
        }
        if (once) return;
        await sleep(TICK_MS);
        if (!lockIsMine()) refuse("another watch has taken the lock; this one ends");
      }
    } finally {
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
    const e = evaluate();
    for (const line of tableLines(e.states.filter((s) => argv.includes("--all") || s.state !== "landed"))) out(line);
    out(`${countsLine(e.states)}${e.problem ? `. Nothing is started: ${e.problem}` : ""}`);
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
    const e = evaluate({ wantHeld: (needs) => needs.includes(n) });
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
  if (command === "profile") return out(writeProfile());
  if (command === "sessions") {
    const res = exec(["agents", "--json", "--all"], { cwd: primary });
    if (!res.ok) refuse(`claude agents failed: ${res.out.trim()}`);
    return out(sessionLines(res.out).join("\n"));
  }
  return refuse(USAGE);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).catch((e) => {
    process.stderr.write(`cc:runner — ${e instanceof Refusal ? e.message : e.stack}\n`);
    process.exit(1);
  });
}
