// Pipe-tests unattended-guard-hook.mjs against the case files in ./guard-cases.
// deny-<rule>-NN-* must produce a permissionDecision "deny" whose reason tells
// the agent what to do; pass-* must produce NO output (the guard never allows and
// never asks). A .txt file is one Bash command; a .json file is a whole tool call,
// {tool_name, tool_input}. Every rule needs two deny cases, and a rule that reads
// commands needs one of them inside a compound command.
// Then the review mode (cc-535): its own cases (guard-review-cases.mjs), and every
// unattended deny again, because a review is denied what a run is.
// After the cases: what the guard does when it fails itself, and its denial log.
// Run: pnpm hook:guard:test
// Add a case: drop a file in guard-cases/ named for the expected verdict.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewCases } from "./guard-review-cases.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const HOOK = join(here, "..", "unattended-guard-hook.mjs");
const casesDir = join(here, "guard-cases");
const RULES = ["push", "flag", "env", "query", "psql", "gh", "claude", "runner", "stub"];
const TOOL_RULES = ["anytool", "mcp", "session"]; // their cases are .json: whole tool calls
const BY_NAME = ["mcp", "session"]; // denied for the tool, not for a command it carries

function runHook(input, { node = [], args = [], env = {} } = {}) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [...node, HOOK, ...args], { timeout: 15000, env: { ...process.env, CIVITICS_CC_PROMPTS_DIR: "", ...env } });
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

/** What the reason says for each rule the review mode adds or changes: a deny for another reason is not the case's. */
const REVIEW_SAYS = {
  file: /a review (?:writes only|deletes nothing)|\.running file|this review's prompts folder/,
  git: /one of the git reads|git status, which|makes a git worktree/,
  query: /a review never reads prod/,
  gh: /a review starts none/,
};

/** null when the output is what `expect` wants, else what is wrong with it. */
function wrong({ expect, rule, review }, { status, out, err }) {
  if (status !== 0) return `exit ${status}: ${err.slice(0, 200)}`;
  if (expect === "pass") return out === "" ? null : `expected no output, got ${out.slice(0, 300)}`;
  if (out === "") return "expected a deny, got no output";
  const o = JSON.parse(out).hookSpecificOutput;
  if (o?.hookEventName !== "PreToolUse" || o.permissionDecision !== "deny") return `not a deny: ${out}`;
  const reason = o.permissionDecisionReason;
  if (review) {
    if (!/^Denied in a review: [\s\S]*name it in the handoff/.test(reason)) return `the reason gives no next step: ${reason}`;
    return !REVIEW_SAYS[rule] || REVIEW_SAYS[rule].test(reason) ? null : `denied, and not for ${rule}: ${reason}`;
  }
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

// ── the review mode ─────────────────────────────────────────────────────────
const slashed = (p) => p.replace(/\\/g, "/");
const reviewTop = mkdtempSync(join(tmpdir(), "guard-review-"));
const places = { F: slashed(join(reviewTop, "prompts")), T: slashed(tmpdir()), R: slashed(join(here, "..", "..", "..")) };
mkdirSync(join(places.F, "desk/memory"), { recursive: true });
mkdirSync(join(places.F, "runner"));
mkdirSync(join(places.F, "desk/handoffs/ops"), { recursive: true });
const inReview = (folder = places.F, env = { CIVITICS_CC_PROMPTS_DIR: folder }) => ({ args: ["--review", folder], env });
const reviewCall = (call) => JSON.stringify({ hook_event_name: "PreToolUse", cwd: places.R, ...(typeof call === "string" ? { tool_name: "Bash", tool_input: { command: call } } : call) });
const writeTo = (file_path) => reviewCall({ tool_name: "Write", tool_input: { file_path, content: "x" } });
const own = reviewCases(places).map(([expect, rule, what, call]) => ({ name: `(review) ${rule}: ${what}`, expect, rule, input: reviewCall(call), how: inReview(), review: true }));
const again = cases
  .filter((c) => c.expect === "deny" && !["stub"].includes(c.rule))
  .map((c) => ({ ...c, name: `(review) ${c.name}`, rule: undefined, how: inReview(), review: true })); // whichever rule says it
const more = [
  // A folder that is not in the temp folder, as the real one is not.
  ["pass", "a marker, in a folder outside the temp one", writeTo(`${places.R}/docs/cc/cc-540.hold`), inReview(`${places.R}/docs/cc`)],
  ["deny", "anything else there", writeTo(`${places.R}/docs/cc/README.md`), inReview(`${places.R}/docs/cc`)],
  ["pass", "the temp folder is open beside it", writeTo(`${places.T}/x.md`), inReview(`${places.R}/docs/cc`)],
  ["deny", "another prompts folder's marker", writeTo(`${places.R}/docs/cc/cc-540.hold`), inReview()],
  ["deny", "a stub, when nothing says which folder it writes in", reviewCall("pnpm cc:stub fix FIX-1559"), inReview(places.F, {})],
  ["deny", "a claim, the same", reviewCall("pnpm cc:prompt --claim"), inReview(places.F, {})],
  ["pass", "a stub with the folder in front of it", reviewCall(`CIVITICS_CC_PROMPTS_DIR=${places.F} pnpm cc:stub fix FIX-1559`), inReview(places.F, {})],
  ["deny", "a review told no folder: everything", reviewCall("ls"), { args: ["--review"] }],
  ["deny", "a review told a folder that is not there: everything", reviewCall("ls"), { args: ["--review", `${places.F}/none`] }],
].map(([expect, name, input, how]) => ({ name: `(review) ${name}`, expect, input, how, review: true }));
const reviewJobs = [...own, ...again, ...more];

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
const queue = [...jobs, ...reviewJobs];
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

for (const rule of ["file", "git", "query", "gh", "stub"]) {
  const mine = own.filter((c) => c.rule === rule);
  const count = (expect) => mine.filter((c) => c.expect === expect).length;
  console.log(`  review  ${rule.padEnd(5)} ${count("deny")} deny, ${count("pass")} pass`);
  if (!count("pass") || (!count("deny") && rule !== "stub")) failures.push(`the review mode's ${rule} needs a deny case and a pass case`);
}
console.log(`  review  ${again.length} unattended deny case(s) again, ${more.length} on its folder`);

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
const reviewLog = join(reviewTop, "guard.log");
await runHook(writeTo(`${places.R}/x.md`), { args: ["--review", places.F, "--log", reviewLog] });
const reviewLine = existsSync(reviewLog) ? JSON.parse(readFileSync(reviewLog, "utf8")) : {};
check("in a review, a tool's denial names the file", reviewLine.rule === "file" && reviewLine.command === null && reviewLine.file === `${places.R}/x.md`, JSON.stringify(reviewLine));
rmSync(dir, { recursive: true, force: true }); // this test's own folders
rmSync(reviewTop, { recursive: true, force: true });
console.log(`  log     ${checks} check(s)`);

for (const f of failures.sort()) console.log(`FAIL  ${f}`);
console.log(`\n${jobs.length + checks - 1} run in the unattended mode, ${reviewJobs.length + 1} in the review mode, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
