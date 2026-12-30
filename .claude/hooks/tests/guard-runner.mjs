// Pipe-tests unattended-guard-hook.mjs against the case files in ./guard-cases.
// deny-<rule>-NN-*.txt must produce a permissionDecision "deny" whose reason
// tells the agent what to do; pass-*.txt must produce NO output (the guard never
// allows and never asks). Every rule needs two deny cases, one of them inside a
// compound command.
// Run: pnpm hook:guard:test
// Add a case: drop a .txt file in guard-cases/ named for the expected verdict.
import { readFileSync, readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const HOOK = join(here, "..", "unattended-guard-hook.mjs");
const casesDir = join(here, "guard-cases");
const RULES = ["push", "flag", "env", "query", "psql", "gh"];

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
function wrong(expect, { status, out, err }) {
  if (status !== 0) return `exit ${status}: ${err.slice(0, 200)}`;
  if (expect === "pass") return out === "" ? null : `expected no output, got ${out.slice(0, 300)}`;
  if (out === "") return "expected a deny, got no output";
  const o = JSON.parse(out).hookSpecificOutput;
  if (o?.hookEventName !== "PreToolUse" || o.permissionDecision !== "deny") return `not a deny: ${out}`;
  return /stopped_items/.test(o.permissionDecisionReason) ? null : `the reason gives no next step: ${o.permissionDecisionReason}`;
}

const files = readdirSync(casesDir).filter((f) => f.endsWith(".txt")).sort();
const cases = files.map((f) => ({
  name: f,
  expect: f.split("-")[0],
  rule: f.split("-")[1],
  command: readFileSync(join(casesDir, f), "utf8").replace(/\r\n/g, "\n").trimEnd(),
}));
const jobs = [
  ...cases.map((c) => ({ ...c, input: forCommand(c.command) })),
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
        why = wrong(j.expect, res);
      } catch (e) {
        why = `unreadable output: ${e.message}`;
      }
      if (why) failures.push(`${j.name}: ${why}`);
      if (process.argv.includes("--verbose") && res.out) console.log(`${j.name}\n    ${JSON.parse(res.out).hookSpecificOutput.permissionDecisionReason}`);
    }
  }),
);

const compound = (c) => /&&|\|\||[|;\n]/.test(c.command);
for (const rule of RULES) {
  const own = cases.filter((c) => c.expect === "deny" && c.rule === rule);
  console.log(`  ${rule.padEnd(6)} ${own.length} deny case(s), ${own.filter(compound).length} compound`);
  if (own.length < 2 || !own.some(compound)) failures.push(`rule ${rule} needs two deny cases, one of them compound`);
}
console.log(`  pass   ${cases.filter((c) => c.expect === "pass").length} case(s)`);
for (const c of cases) if (!["deny", "pass"].includes(c.expect)) failures.push(`${c.name}: name it deny-<rule>-… or pass-…`);

for (const f of failures.sort()) console.log(`FAIL  ${f}`);
console.log(`\n${jobs.length} run, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
