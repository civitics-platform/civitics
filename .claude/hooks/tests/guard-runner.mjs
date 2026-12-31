// Pipe-tests unattended-guard-hook.mjs against the case files in ./guard-cases.
// deny-<rule>-NN-* must produce a permissionDecision "deny" whose reason tells
// the agent what to do; pass-* must produce NO output (the guard never allows and
// never asks). A .txt file is one Bash command; a .json file is a whole tool call,
// {tool_name, tool_input}. Every rule needs two deny cases, and a rule that reads
// commands needs one of them inside a compound command.
// Run: pnpm hook:guard:test
// Add a case: drop a file in guard-cases/ named for the expected verdict.
import { readFileSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const HOOK = join(here, "..", "unattended-guard-hook.mjs");
const casesDir = join(here, "guard-cases");
const RULES = ["push", "flag", "env", "query", "psql", "gh"];
const TOOL_RULES = ["anytool", "mcp", "session"]; // their cases are .json: whole tool calls
const BY_NAME = ["mcp", "session"]; // denied for the tool, not for a command it carries

function runHook(input) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [HOOK], { timeout: 15000 });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (status) => done({ status, out: out.trim(), err }));
    p.stdin.end(input);
  });
}
const forCommand = (command) =>
  JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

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
];

const failures = [];
const queue = [...jobs];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let j = queue.shift(); j; j = queue.shift()) {
      const res = await runHook(j.input);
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

for (const f of failures.sort()) console.log(`FAIL  ${f}`);
console.log(`\n${jobs.length} run, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
