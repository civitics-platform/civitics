// The data suite's timing mode (cc-395). Off by default: run-tests.mjs imports
// this file only when CIVITICS_TEST_TIMINGS is set, and its default path is the
// same code with or without this file.
//
//   CIVITICS_TEST_TIMINGS=<path> [CIVITICS_CLONE_TESTS=1] pnpm --filter @civitics/data test
//
// Pass 1 runs as it does today (one `tsx --test` spawn, concurrent) and is timed
// as one wall. Then each pass-2 (clone-class) file runs in its own spawn, in the
// order the default run takes them, and is timed alone. Every spawn prints the
// spec reporter to stdout and writes TAP to a temp file. The TAP is parsed for the
// reporter's own counts (tests / suites / pass / fail / cancelled / skipped /
// todo) and, for a pass-2 file, every case's name, type, status and duration_ms.
// One JSON file is written at <path>.
//
// Positions: 0 is pass 1; 1..N are the pass-2 files in run order.
//   CIVITICS_TEST_TIMINGS_RANGE=<from>:<to>  run positions from..to, inclusive.
//     `to` may be empty (to the end). Default: 0: (everything).
//   CIVITICS_TEST_TIMINGS_BUDGET=<seconds>   start no pass-2 file once this many
//     seconds have passed. The JSON's `next` names the position to resume from.
// With a range, an existing JSON at <path> is merged into: entries for the
// positions run are replaced, the rest kept. So one run cut into parts (one
// tool call's time limit) is still one file. The exit is the first failure in
// run order, as in the default run.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const COUNT_KEYS = ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo", "duration_ms"];

/** The reporter's TAP: its closing counts, and every test it reports with its ancestors. */
export function parseTap(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const counts = {};
  const cases = [];
  const stack = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const top = line.match(/^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)$/);
    if (top) {
      counts[top[1]] = Number(top[2]);
      continue;
    }
    const sub = line.match(/^( *)# Subtest: (.*)$/);
    if (sub) {
      const depth = sub[1].length / 4;
      stack[depth] = sub[2];
      stack.length = depth + 1;
      continue;
    }
    const res = line.match(/^( *)(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO)\b.*)?$/);
    if (!res) continue;
    const indent = res[1].length;
    const depth = indent / 4;
    const entry = {
      name: res[3].replace(/\\#/g, "#"),
      path: stack.slice(0, depth),
      depth,
      status: res[4] === "SKIP" ? "skip" : res[4] === "TODO" ? "todo" : res[2] === "ok" ? "pass" : "fail",
      type: null,
      duration_ms: null,
      error: null,
    };
    // The YAML block that follows, two spaces deeper than the result line.
    const pad = " ".repeat(indent + 2);
    if (lines[i + 1] === `${pad}---`) {
      let j = i + 2;
      for (; j < lines.length && lines[j] !== `${pad}...`; j++) {
        const kv = lines[j].slice(pad.length).match(/^(\w+): ?(.*)$/);
        if (!kv || lines[j].startsWith(`${pad} `)) continue;
        const [, k, v] = kv;
        if (k === "duration_ms") entry.duration_ms = Number(v);
        else if (k === "type") entry.type = v.replace(/^'|'$/g, "");
        else if (k === "error") {
          entry.error = /^[|>]-?$/.test(v) ? (lines[j + 1] ?? "").trim() : v.replace(/^'|'$/g, "");
        }
      }
      i = j;
    }
    cases.push(entry);
  }
  return { counts, cases };
}

function spawnTimed(args, keepCases) {
  const dir = mkdtempSync(join(tmpdir(), "civitics-timings-"));
  const tap = join(dir, "run.tap");
  const started_at = new Date().toISOString();
  const t0 = performance.now();
  const res = spawnSync(
    "tsx",
    [
      "--test",
      "--test-reporter=spec",
      "--test-reporter-destination=stdout",
      "--test-reporter=tap",
      `--test-reporter-destination=${tap}`,
      ...args,
    ],
    { stdio: "inherit", shell: process.platform === "win32" },
  );
  const wall_ms = Math.round(performance.now() - t0);
  const finished_at = new Date().toISOString();
  const parsed = existsSync(tap) ? parseTap(readFileSync(tap, "utf8")) : { counts: {}, cases: [] };
  rmSync(dir, { recursive: true, force: true });
  const counts = Object.fromEntries(COUNT_KEYS.map((k) => [k, parsed.counts[k] ?? null]));
  const out = { wall_ms, status: res.status ?? 1, started_at, finished_at, counts };
  if (keepCases) out.cases = parsed.cases.filter((c) => c.type !== "suite");
  else out.failed = parsed.cases.filter((c) => c.status === "fail" && c.type !== "suite");
  return out;
}

function parseRange(spec, n) {
  if (!spec) return [0, n];
  const m = spec.match(/^(\d+):(\d*)$/);
  if (!m) throw new Error(`CIVITICS_TEST_TIMINGS_RANGE must be <from>:<to> (got ${spec})`);
  return [Number(m[1]), m[2] === "" ? n : Math.min(Number(m[2]), n)];
}

function gitHead() {
  const r = spawnSync("git", ["rev-parse", "--short=8", "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/** Returns the exit status: the first failure in run order, else 0. */
export function runTimed({ concurrent, cloneClass }) {
  const out = process.env.CIVITICS_TEST_TIMINGS;
  const rangeSpec = process.env.CIVITICS_TEST_TIMINGS_RANGE ?? "";
  const budgetS = process.env.CIVITICS_TEST_TIMINGS_BUDGET ? Number(process.env.CIVITICS_TEST_TIMINGS_BUDGET) : null;
  const [from, to] = parseRange(rangeSpec, cloneClass.length);
  const clone = process.env.CIVITICS_CLONE_TESTS === "1";

  const merging = rangeSpec !== "" && existsSync(out);
  const doc = merging
    ? JSON.parse(readFileSync(out, "utf8"))
    : { mode: "CIVITICS_TEST_TIMINGS", pass2_files: cloneClass.length, pass1: null, pass2: [], parts: [] };
  doc.node = process.version;
  doc.platform = process.platform;
  doc.head = gitHead();

  const part = { range: `${from}:${to}`, budget_s: budgetS, clone, started_at: new Date().toISOString() };
  const t0 = performance.now();
  let status = 0;
  let next = null;

  if (from === 0) {
    console.log(`\n── timings: pass 1, ${concurrent.length} file(s), concurrent, one wall`);
    const r = concurrent.length > 0 ? spawnTimed(concurrent, false) : null;
    if (r) {
      doc.pass1 = { position: 0, files: concurrent.length, clone, ...r };
      status = status || r.status;
    }
  }
  for (let p = Math.max(from, 1); p <= to; p++) {
    if (budgetS !== null && (performance.now() - t0) / 1000 >= budgetS) {
      next = p;
      break;
    }
    const file = cloneClass[p - 1];
    console.log(`\n── timings: pass 2, position ${p} of ${cloneClass.length}: ${file}`);
    const r = spawnTimed([file], true);
    doc.pass2 = doc.pass2.filter((e) => e.position !== p);
    doc.pass2.push({ position: p, file: file.split("\\").join("/"), clone, ...r });
    status = status || r.status;
  }
  doc.pass2.sort((a, b) => a.position - b.position);
  part.finished_at = new Date().toISOString();
  part.next = next;
  doc.parts.push(part);
  doc.next = next;
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`\n── timings written: ${out}${next !== null ? ` (budget reached; resume at ${next}:)` : ""}`);
  return status;
}
