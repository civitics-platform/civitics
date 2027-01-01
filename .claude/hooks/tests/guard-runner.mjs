// Pipe-tests unattended-guard-hook.mjs against the case files in ./guard-cases.
// deny-<rule>-NN-* must produce a permissionDecision "deny" whose reason tells
// the agent what to do; pass-* must produce NO output (the guard never allows and
// never asks). A .txt file is one Bash command; a .json file is a whole tool call,
// {tool_name, tool_input}. Every rule needs two deny cases, and a rule that reads
// commands needs one of them inside a compound command.
// After the cases: what the guard does when it fails itself, and its denial log.
// Run: pnpm hook:guard:test
// Add a case: drop a file in guard-cases/ named for the expected verdict.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const HOOK = join(here, "..", "unattended-guard-hook.mjs");
const casesDir = join(here, "guard-cases");
const RULES = ["push", "flag", "env", "query", "psql", "gh", "claude", "runner", "stub"];
const TOOL_RULES = ["anytool", "mcp", "session"]; // their cases are .json: whole tool calls
const BY_NAME = ["mcp", "session"]; // denied for the tool, not for a command it carries

function runHook(input, { node = [], args = [] } = {}) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [...node, HOOK, ...args], { timeout: 15000 });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (status) => done({ status, out: out.trim(), err }));
    p.stdin.on("error", () => {}); // a hook that failed early has closed it
    p.stdin.end(input);
  });
}
const forCommand = (command) =>
  JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

/** A module to load before the guard, which changes node:fs under it. */
const failing = (change) =>
  `data:text/javascript,${encodeURIComponent(`import fs from "node:fs"; import { syncBuiltinESMExports } from "node:module"; ${change}; syncBuiltinESMExports();`)}`;

/** null when the output is what `expect` wants, else what is wrong with it. */
function wrong({ expect, rule }, { status, out, err }) {
  if (status !== 0) return `exit ${status}: ${err.slice(0, 200)}`;
  if (expect === "pass") return out === "" ? null : `expected no output, got ${out.slice(0, 300)}`;
  if (out === "") return "expected a deny, got no output";
  const o = JSON.parse(out).hookSpecificOutput;
  if (o?.hookEventName !== "PreToolUse" || o.permissionDecision !== "deny") return `not a deny: ${out}`;
  const reason = o.permissionDecisionReason;
  if (!/stopped_items/.test(reason)) return `the reason gives no next step: ${reason}`;
  // A command may only have written a file; a tool denied by its name cannot have.
  const saysHow = /write that file with the file tool and do not list it/.test(reason);
  return saysHow === !BY_NAME.includes(rule) ? null : `the file-writing sentence is ${saysHow ? "there" : "missing"}: ${reason}`;
}

const files = readdirSync(casesDir).filter((f) => /\.(txt|json)$/.test(f)).sort();
const cases = files.map((f) => {
  const text = readFileSync(join(casesDir, f), "utf8").replace(/\r\n/g, "\n").trimEnd();
  const call = f.endsWith(".json") ? JSON.parse(text) : null;
  return {
    name: f,
    expect: f.split("-")[0],
    rule: f.split("-")[1],
    command: call ? "" : text,
    input: call ? JSON.stringify({ hook_event_name: "PreToolUse", ...call }) : forCommand(text),
  };
});
const jobs = [
  ...cases,
  // Not files: what the harness sends, rather than a command.
  { name: "(a tool call with no command)", expect: "pass", input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: "x" } }) },
  { name: "(input that is not JSON)", expect: "deny", input: "not json" },
  { name: "(no input)", expect: "deny", input: "" },
  { name: "(JSON that is not a tool call)", expect: "deny", input: "null" },
  { name: "(a tool call that names no tool)", expect: "deny", input: JSON.stringify({ tool_input: { command: "ls" } }) },
  // The guard's own failure: standard input cannot be read at all.
  { name: "(a guard that fails)", expect: "deny", input: forCommand("ls"), how: { node: ["--import", failing('fs.readFileSync = () => { throw new Error("planted"); }')] } },
];

const failures = [];
const queue = [...jobs];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      const res = await runHook(j.input, j.how);
      let why;
      try {
        why = wrong(j, res);
      } catch (e) {
        why = `unreadable output: ${e.message}`;
      }
      if (why) failures.push(`${j.name}: ${why}`);
      if (process.argv.includes("--verbose") && res.out) console.log(`${j.name}\n    ${JSON.parse(res.out).hookSpecificOutput.permissionDecisionReason}`);
    }
  }),
);

const compound = (c) => /&&|\|\||[|;\n]/.test(c.command);
for (const rule of [...RULES, ...TOOL_RULES]) {
  const own = cases.filter((c) => c.expect === "deny" && c.rule === rule);
  const commands = RULES.includes(rule);
  console.log(`  ${rule.padEnd(7)} ${own.length} deny case(s)${commands ? `, ${own.filter(compound).length} compound` : ""}`);
  if (own.length < 2 || (commands && !own.some(compound))) failures.push(`rule ${rule} needs two deny cases${commands ? ", one of them compound" : ""}`);
}
console.log(`  pass    ${cases.filter((c) => c.expect === "pass").length} case(s)`);
for (const c of cases) if (!["deny", "pass"].includes(c.expect)) failures.push(`${c.name}: name it deny-<rule>-… or pass-…`);

// ── the denial log ──────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), "guard-log-"));
const logFile = join(dir, "guard.log");
let checks = 0;
function check(name, ok, detail = "") {
  checks++;
  if (!ok) failures.push(`(log) ${name} ${detail}`);
}
const denies = (res) => res.status === 0 && res.out.includes('"permissionDecision":"deny"');
const call = (more) => JSON.stringify({ session_id: "s-1", tool_name: "Bash", tool_input: { command: "ls" }, ...more });
const long = `pnpm db:push:prod\n${"x".repeat(300)}`;
const to = { args: ["--log", logFile] };
check("a call that passes writes nothing", (await runHook(call(), to)).out === "" && !existsSync(logFile));
check("a denied command is denied", denies(await runHook(call({ tool_input: { command: long } }), to)));
check("so is a subagent's", denies(await runHook(call({ agent_id: "a-1", tool_input: { command: "gh run cancel 0" } }), to)));
check("so is a tool with no command", denies(await runHook(call({ tool_name: "mcp__x__y", tool_input: {} }), to)));
check("so is what it cannot read", denies(await runHook("not json", to)));
const lines = existsSync(logFile) ? readFileSync(logFile, "utf8").trimEnd().split("\n").map((l) => JSON.parse(l)) : [];
check("each line has a time", lines.every((l) => !Number.isNaN(Date.parse(l.at))));
const want = [
  { session: "s-1", tool: "Bash", rule: "push", command: long.slice(0, 200) },
  { session: "s-1", agent: "a-1", tool: "Bash", rule: "gh", command: "gh run cancel 0" },
  { session: "s-1", tool: "mcp__x__y", rule: "mcp", command: null },
  { session: null, tool: null, rule: "unreadable", command: null },
];
const got = lines.map(({ at, ...rest }) => rest);
check("one line a denial, in order", JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
for (const [name, args] of [["a folder", ["--log", dir]], ["a folder that is not there", ["--log", join(dir, "no", "x.log")]], ["no name", ["--log"]]]) {
  check(`a log that is ${name} does not change the answer`, denies(await runHook(call({ tool_input: { command: "pnpm db:push:prod" } }), { args })));
}
rmSync(dir, { recursive: true, force: true }); // this test's own folder
console.log(`  log     ${checks} check(s)`);

for (const f of failures.sort()) console.log(`FAIL  ${f}`);
console.log(`\n${jobs.length + checks} run, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
