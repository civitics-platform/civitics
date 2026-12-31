#!/usr/bin/env node
// scripts/cc-runner.mjs — `pnpm cc:runner <command>` (cc-526 and cc-527, plan
// steps s2 and s2a)
//
//   pnpm cc:runner profile
//       Build the unattended profile from tracked code, write it to
//       <promptsDir>/runner/profile.json and print its path.
//   pnpm cc:runner sessions
//       One line a session from `claude agents --json --all`: name, id, reading.
//   pnpm cc:runner launch --probe "<prompt>" --name cc-probe-<x> [--profile <file>]
//       Start one background session in the primary checkout with the profile
//       and no MCP server, and append a line to <promptsDir>/runner/runner.log.
//       --profile names another file in the runner folder; it has to register
//       the guard for every tool too.
//
// It cannot start a work item. The queue is step s2b of
// docs/cc/projects/cc-runner.md.
//
// The guard and the ask list are read from the PRIMARY checkout, where the
// sessions start, so a change to either counts once it is on main and pulled.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { loadCcConfig } from "./lib/cc-config.mjs";
import { GUARD_PATH, buildProfile, launchProbe, probeProblem, profileProblem, sessionLines } from "./lib/cc-runner.mjs";

const CLAUDE_TIMEOUT_MS = 60_000;

function die(msg) {
  process.stderr.write(`cc:runner — ${msg}\n`);
  process.exit(1);
}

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
  return die("no claude.exe on PATH");
}

let binary = null;
function claude(args, { cwd }) {
  binary ??= claudeBinary();
  const res = spawnSync(binary, args, { cwd, encoding: "utf8", timeout: CLAUDE_TIMEOUT_MS, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const out = `${res.stdout ?? ""}${res.status === 0 ? "" : (res.stderr ?? "")}`;
  if (res.error?.code === "ETIMEDOUT") return { ok: false, out: `${out}\n(no answer in ${CLAUDE_TIMEOUT_MS / 1000} s; stopped)` };
  return { ok: res.status === 0, out: res.error ? String(res.error.message) : out };
}

function flag(argv, name) {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

const cfg = loadCcConfig();
const primary = cfg.mainCheckoutRoot;
const runnerDir = join(cfg.promptsDir, "runner");
const guardFile = join(primary, GUARD_PATH);

/** Build and write the profile; returns its path. */
function writeProfile() {
  if (!existsSync(guardFile)) die(`the guard is not in the primary checkout (${guardFile}). Land it and pull first: without it the profile guards nothing.`);
  const settings = JSON.parse(readFileSync(join(primary, ".claude/settings.local.json"), "utf8"));
  const file = join(runnerDir, "profile.json");
  mkdirSync(runnerDir, { recursive: true });
  writeFileSync(file, `${JSON.stringify(buildProfile({ ask: settings.permissions?.ask, guardFile }), null, 2)}\n`, "utf8");
  return file;
}

/** A profile named by hand: in the runner folder, and carrying the guard. */
function namedProfile(given) {
  const file = resolve(runnerDir, given);
  if (dirname(file) !== resolve(runnerDir)) die(`--profile must name a file in ${runnerDir}`);
  if (!existsSync(file)) die(`no such profile: ${file}`);
  const problem = existsSync(guardFile) ? profileProblem(JSON.parse(readFileSync(file, "utf8")), guardFile) : `the guard is not at ${guardFile}`;
  if (problem) die(problem);
  return file;
}

const [command, ...argv] = process.argv.slice(2);
if (command === "profile") {
  console.log(writeProfile());
} else if (command === "sessions") {
  const res = claude(["agents", "--json", "--all"], { cwd: primary });
  if (!res.ok) die(`claude agents failed: ${res.out.trim()}`);
  console.log(sessionLines(res.out).join("\n"));
} else if (command === "launch") {
  if (!argv.includes("--probe")) die('only `launch --probe "<prompt>" --name cc-probe-<x>` exists; starting a work item is step s2b');
  const name = flag(argv, "--name");
  const prompt = flag(argv, "--probe");
  const problem = probeProblem({ name, prompt });
  if (problem) die(problem); // before a profile is written
  const given = flag(argv, "--profile");
  const res = launchProbe({
    name,
    prompt,
    profileFile: given ? namedProfile(given) : writeProfile(),
    primary,
    exec: claude,
    append: (line) => {
      mkdirSync(runnerDir, { recursive: true });
      appendFileSync(join(runnerDir, "runner.log"), line, "utf8");
    },
  });
  if (!res.ok) die(res.problem);
  console.log(res.out);
} else {
  die('usage: pnpm cc:runner profile | sessions | launch --probe "<prompt>" --name cc-probe-<x> [--profile <file>]');
}
