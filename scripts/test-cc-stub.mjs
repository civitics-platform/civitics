#!/usr/bin/env node
// scripts/test-cc-stub.mjs — cc:stub (cc-530): what it refuses, the file it writes,
// and two stubbers never taking one number; and `cc:prompt --claim` (cc-535), which
// takes a number the same way and keeps it. Everything happens in folders of this
// test's own; the real prompts folder is never touched.
//
// Run:   pnpm cc:stub:test
// Exit:  0 on pass, 1 on fail.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stubFix, writeStub } from "./cc-stub.mjs";
import { claimNumber, trunkReportNumbers } from "./lib/cc-number.mjs";
import { readPrompt } from "./cc-prompt.mjs";

let failed = 0;
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) return console.log(`  ✓ ${label}`);
  failed++;
  console.error(`  ✗ ${label}\n     expected: ${e}\n     actual:   ${a}`);
}

const CLI = join(dirname(fileURLToPath(import.meta.url)), "cc-stub.mjs");
const top = mkdtempSync(join(tmpdir(), "cc-stub-test-"));
const bullet = (id, { size = "S", lane = "hygiene", title = `fault ${id}` } = {}) =>
  `- 🟡 ${size} — **${title}** — body of ${id} <!--id:FIX-${id}-->${lane ? ` <!--lane:${lane}-->` : ""}`;
const RACERS = Array.from({ length: 8 }, (_, i) => 120 + i);
const FIXES = `# Fixes

## GENERAL / CROSS-CUTTING

${[
  bullet(101, { title: "a `title` with: a colon" }),
  bullet(102),
  bullet(103, { size: "M" }),
  bullet(104),
  bullet(105),
  ...RACERS.map((id) => bullet(id)),
].join("\n")}

## A SECTION NO LANE IS MAPPED TO

${bullet(106, { lane: null })}

## BUGS — Fix These First

${bullet(107, { lane: null })}

## HOMEPAGE

${bullet(108, { lane: null })}
`;
const DONE = `2026-12-01 | FIX-102 | abc1234 | local-only | closed
2026-12-01 | FIX-104 | abc1234 | local-only | closed
2026-12-02 | FIX-104 | reopen | reopen | came back
2026-12-01 | FIX-109 | abc1234 | local-only | closed, and its bullet archived
`;
const LANES = ["ops", "app", "hygiene", "design"];
const DESKS = ["ops", "app"];

/** A prompts folder holding cc-530, and a stubber that writes into it. */
function folder(files = {}) {
  const promptsDir = mkdtempSync(join(top, "prompts-"));
  for (const [name, text] of Object.entries({ "cc-prompt-530-x.md": "---\ncc: 530\nlane: hygiene\n---\n# x\n", ...files })) writeFileSync(join(promptsDir, name), text);
  const cfg = { promptsDir, lanes: LANES, desks: DESKS, sectionLanes: { "BUGS — Fix These First": "bugs", HOMEPAGE: "app" } };
  const stub = (id, desk) => stubFix({ id, desk, cfg, fixesText: FIXES, doneText: DONE });
  const made = () => readdirSync(promptsDir).filter((f) => !(f in files) && f !== "cc-prompt-530-x.md").sort();
  return { promptsDir, stub, made };
}

console.log("the file it writes");
let f = folder();
let res = f.stub("FIX-101", "ops");
eq("its path, and nothing else in the folder", [res, f.made()], [{ path: join(f.promptsDir, "cc-prompt-531-fix101-direct.md") }, ["cc-prompt-531-fix101-direct.md"]]);
const text = readFileSync(res.path, "utf8");
eq("the whole text", text, `---
cc: 531
kind: fix
fix: FIX-101
lane: hygiene
when: any
attended: unattended-ok
posture: code-only
desk: ops
---

# cc-531 — FIX-101: a \`title\` with: a colon

The bullet is the spec: \`pnpm fixes:status FIX-101\`, then its line in \`docs/FIXES.md\`.

The contract is \`docs/cc/DIRECT_FIX.md\`.
`);
const read = readPrompt(text, { n: 531, lanes: LANES, desks: DESKS });
eq("cc:prompt reads it: no problems, ready, titled", [read.abort, read.problems, read.when_status.ready, read.title], [null, [], true, "FIX-101: a `title` with: a colon"]);
res = f.stub("FIX-105");
eq("the next one takes the next number; no --desk, no desk: line", [f.made()[1], readFileSync(res.path, "utf8").includes("desk:")], ["cc-prompt-532-fix105-direct.md", false]);
eq("a reopened FIX is open", typeof f.stub("FIX-104").path, "string");
eq("a bullet with no marker takes its section's lane", readFileSync(f.stub("FIX-108").path, "utf8").includes("\nlane: app\n"), true);

console.log("what it refuses");
f = folder({ "cc-prompt-200-y.md": "---\ncc: 200\nlane: ops\nkind: fix\nfix: FIX-105\n---\n# y\n", "cc-prompt-9-old.md": "# cc-9, about FIX-101, with no front matter\n" });
for (const [label, id, desk, want] of [
  ["closed", "FIX-102", undefined, "FIX-102 is closed (done.log: 2026-12-01 abc1234)"],
  ["closed, its bullet archived", "FIX-109", undefined, "FIX-109 is closed (done.log: 2026-12-01 abc1234)"],
  ["unknown", "FIX-999", undefined, "FIX-999 has no bullet in docs/FIXES.md"],
  ["no lane", "FIX-106", undefined, "FIX-106 has no lane: `unmapped` is not one of cc.config.json's lanes (ops, app, hygiene, design)"],
  ["the board's bugs row is not a lane", "FIX-107", undefined, "FIX-107 has no lane: `bugs` is not one of cc.config.json's lanes (ops, app, hygiene, design)"],
  ["not size S", "FIX-103", undefined, "FIX-103 is size M; only an S runs from its bullet"],
  ["a prompt's fix: names it", "FIX-105", undefined, "cc-200 already names FIX-105: cc-prompt-200-y.md"],
  ["a desk there is not", "FIX-101", "night", '--desk must be one of ops, app (got "night")'],
]) {
  eq(label, [f.stub(id, desk), f.made()], [{ problem: want }, []]);
}
eq("a prompt that only mentions a FIX does not name it", typeof f.stub("FIX-101").path, "string");
eq("its own stub does", f.stub("FIX-101").problem, "cc-531 already names FIX-101: cc-prompt-531-fix101-direct.md");

console.log("one number each");
const write = (promptsDir, id, from) => writeStub({ promptsDir, from, name: (n) => `cc-prompt-${n}-fix${id}-direct.md`, text: (n) => `${n}` });
f = folder({ "cc-531.claim": "" });
write(f.promptsDir, 101);
eq("another stubber holds the number: the next one, and its claim is left alone", readdirSync(f.promptsDir).sort(), ["cc-531.claim", "cc-prompt-530-x.md", "cc-prompt-532-fix101-direct.md"]);
f = folder();
write(f.promptsDir, 101, 531);
write(f.promptsDir, 102, 531);
eq("another took it after this one read the folder: the next one", f.made(), ["cc-prompt-531-fix101-direct.md", "cc-prompt-532-fix102-direct.md"]);
let code = null;
try {
  write(join(top, "no-such-folder"), 101, 1);
} catch (e) {
  code = e.code;
}
eq("no folder: it says so, and does not try for ever", code, "ENOENT");

// The command itself, in a repo of this test's own.
const repo = join(top, "repo");
mkdirSync(join(repo, "docs"), { recursive: true });
writeFileSync(join(repo, "docs/FIXES.md"), FIXES);
writeFileSync(join(repo, "docs/done.log"), DONE);
spawnSync("git", ["init", "-q"], { cwd: repo });
const command = (args, promptsDir, script = CLI, cwd = repo) =>
  new Promise((done) => {
    const p = spawn(process.execPath, [script, ...args], { cwd, env: { ...process.env, CIVITICS_CC_PROMPTS_DIR: promptsDir } });
    const r = { out: "", err: "" };
    p.stdout.on("data", (d) => (r.out += d));
    p.stderr.on("data", (d) => (r.err += d));
    p.on("close", (status) => done([status, r.out, r.err]));
  });

f = folder();
const raced = await Promise.all(RACERS.map((id) => command(["fix", `FIX-${id}`], f.promptsDir)));
const numbers = f.made().map((name) => Number(/^cc-prompt-(\d+)-fix/.exec(name)?.[1]));
eq("eight at once: eight stubs, eight numbers, no claim left", [raced.map((r) => r[0]), numbers.length, new Set(numbers).size], [RACERS.map(() => 0), 8, 8]);

console.log("the command");
f = folder();
const usage = [1, "", "cc:stub — usage: pnpm cc:stub fix <FIX-id> [--desk <desk>]\n"];
const [ok, closed, step, ...wrong] = await Promise.all([
  command(["fix", "FIX-101", "--desk", "ops"], f.promptsDir),
  command(["fix", "FIX-102"], f.promptsDir),
  command(["step", "cc-runner", "s4"], f.promptsDir),
  command([], f.promptsDir),
  command(["fix"], f.promptsDir),
  command(["fix", "FIX-105", "--desk"], f.promptsDir),
  command(["fix", "FIX-105", "FIX-101"], f.promptsDir),
]);
eq("it prints the path and nothing else", ok, [0, `${join(f.promptsDir, "cc-prompt-531-fix101-direct.md")}\n`, ""]);
eq("a refusal goes to stderr, exit 1", closed, [1, "", "cc:stub — FIX-102 is closed (done.log: 2026-12-01 abc1234)\n"]);
eq("step is not built", step, [1, "", "cc:stub — cc:stub step is not built: it is step s10 of docs/cc/projects/cc-runner.md\n"]);
eq("anything else is the usage line", wrong, wrong.map(() => usage));
eq("and only the one stub was written", f.made(), ["cc-prompt-531-fix101-direct.md"]);

console.log("cc:prompt --claim: a number for a prompt that is not written yet");
const PROMPT_CLI = join(dirname(CLI), "cc-prompt.mjs");
const claim = (promptsDir, ...more) => command(["--claim", ...more], promptsDir, PROMPT_CLI);
f = folder();
eq("it prints the number and nothing else, and leaves the claim", [await claim(f.promptsDir), f.made()], [[0, "531\n", ""], ["cc-531.claim"]]);
const body = JSON.parse(readFileSync(join(f.promptsDir, "cc-531.claim"), "utf8"));
eq("the claim says which number, and when", [body.cc, Number.isNaN(Date.parse(body.claimed_at))], [531, false]);
eq("the next one takes the next number", (await claim(f.promptsDir))[1], "532\n");
eq("a stub goes past both, and leaves them", [f.stub("FIX-101").path.endsWith("cc-prompt-533-fix101-direct.md"), f.made()], [true, ["cc-531.claim", "cc-532.claim", "cc-prompt-533-fix101-direct.md"]]);
f = folder();
const both = await Promise.all([claim(f.promptsDir), claim(f.promptsDir)]);
eq("two at once: two numbers", [both.map((r) => r[0]), both.map((r) => r[1]).sort(), f.made()], [[0, 0], ["531\n", "532\n"], ["cc-531.claim", "cc-532.claim"]]);
f = folder();
const mixed = await Promise.all([claim(f.promptsDir), command(["fix", "FIX-101"], f.promptsDir), claim(f.promptsDir), command(["fix", "FIX-105"], f.promptsDir)]);
const taken = [...new Set(f.made().map((name) => /^cc-(?:prompt-)?(\d+)/.exec(name)[1]))];
eq("two beside two stubs: four numbers", [mixed.map((r) => r[0]), taken.length], [[0, 0, 0, 0], 4]);
f = folder({ "cc-prompt-531-y.md": "x" });
const between = claimNumber({ promptsDir: f.promptsDir, from: 531 });
eq("the number filled in after the folder was read: the next one, and no claim on the first", [between.n, f.made()], [532, ["cc-532.claim"]]);
f = folder();
eq("beside another flag, or a number, it is the usage line", [(await claim(f.promptsDir, "530"))[0], (await claim(f.promptsDir, "--start"))[0], f.made()], [1, 1, []]);

console.log("a number above everything that carries one (cc-536)");
const files = { "cc-540.landed": "{}", "cc-0539.hold": "{}", "cc-notes.txt": "", "cc-prompt-claim-flow.md": "" };
f = folder(files);
eq("a marker file above every prompt: the next after it", [(await claim(f.promptsDir))[1], f.made()], ["541\n", ["cc-541.claim"]]);
f = folder(files);
eq("a stub clears it too", f.stub("FIX-101").path, join(f.promptsDir, "cc-prompt-541-fix101-direct.md"));
// A repo of this test's own whose origin/main holds cc-550's report, with cc-560's only on disk.
const withMain = join(top, "repo-with-main");
mkdirSync(join(withMain, "docs/cc/reports"), { recursive: true });
writeFileSync(join(withMain, "docs/FIXES.md"), FIXES);
writeFileSync(join(withMain, "docs/done.log"), DONE);
for (const name of ["cc-12.md", "cc-550.md", "cc-550.json"]) writeFileSync(join(withMain, "docs/cc/reports", name), "x");
for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "x"], ["update-ref", "refs/remotes/origin/main", "HEAD"]]) spawnSync("git", args, { cwd: withMain });
writeFileSync(join(withMain, "docs/cc/reports/cc-560.md"), "x");
f = folder(files);
eq("a report on main above both: the next after it, and a stub the one after", [(await command(["--claim"], f.promptsDir, PROMPT_CLI, withMain))[1], (await command(["fix", "FIX-101"], f.promptsDir, CLI, withMain))[1]], ["551\n", `${join(f.promptsDir, "cc-prompt-552-fix101-direct.md")}\n`]);
eq("the reports it read: main's, not the disk's; none where there is no origin/main", [trunkReportNumbers({ repoRoot: withMain }), trunkReportNumbers({ repoRoot: repo })], [[12, 550], []]);
f = folder({ ...files, "cc-prompt-570-z.md": "x" });
eq("a prompt above all three: the next after it", (await command(["--claim"], f.promptsDir, PROMPT_CLI, withMain))[1], "571\n");

rmSync(top, { recursive: true, force: true });
if (failed) {
  console.error(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
