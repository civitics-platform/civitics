// The clone proofs' report (cc-402): what the gate in src/__tests__/lib/proof-gate.ts
// decided in a clone run, and the stamp of the last full run. run-tests.mjs and
// run-tests-timings.mjs import it only when CIVITICS_CLONE_TESTS=1.
//
// Each gated case appends its decision to the file CIVITICS_PROOF_GATE_LOG names
// (one JSON line). After pass 2 the runner prints them as one block: how many
// cases are gated, which ran and on what, which skipped and the seconds those
// took in cc-395's runs. Then the stamp: with CIVITICS_CLONE_PROOFS=all and no
// failure, <promptsDir>/suite/proofs-last-full.json gets the instant, the head,
// the counts and the wall. Every clone run prints its age, and FULL RUN DUE when
// it is absent or over 8 days old. Nothing fails on it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

export const MODE_VAR = "CIVITICS_CLONE_PROOFS";
export const LOG_VAR = "CIVITICS_PROOF_GATE_LOG";
export const DUE_DAYS = 8;

export const proofsMode = () => (process.env[MODE_VAR] ?? "").trim() || "auto";
export const isAll = () => proofsMode().toLowerCase() === "all";

/** A fresh, empty log file in its own temp dir; `done()` removes the dir. */
export function newGateLog() {
  const dir = mkdtempSync(join(tmpdir(), "civitics-proof-gate-"));
  return { path: join(dir, "gate.jsonl"), done: () => rmSync(dir, { recursive: true, force: true }) };
}

export function readGateLog(path) {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

const s1 = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const stem = (f) => f.replace(/^.*\//, "").replace(/\.test\.ts$/, "");

/** The block's lines, from every gated case's decision in this run. */
export function gateBlock(entries, mode = proofsMode()) {
  if (entries.length === 0) return [`── clone proofs (cc-402): ${MODE_VAR}=${mode} — no gated case was read in this run`];
  const ran = entries.filter((e) => e.run);
  const skipped = entries.filter((e) => !e.run);
  const files = new Set(entries.map((e) => e.file)).size;
  const saved = skipped.reduce((a, e) => a + e.seconds, 0);
  const lines = [
    `── clone proofs (cc-402): ${MODE_VAR}=${mode} — ${entries.length} gated case(s) in ${files} file(s): ` +
      `${ran.length} ran, ${skipped.length} skipped (${s1(saved)} s in cc-395's runs)`,
  ];
  for (const e of ran) lines.push(`   ran   ${stem(e.file)} · ${e.case} — ${e.on ? `on ${e.on}` : e.reason}`);
  for (const e of skipped) lines.push(`   skip  ${stem(e.file)} · ${e.case} · ${s1(e.seconds)} s`);
  if (skipped.length > 0 && mode.toLowerCase() === "auto") lines.push(`   (${skipped[0].reason})`);
  const listed = mode.toLowerCase();
  if (!["auto", "all", "none"].includes(listed)) {
    const names = listed.split(",").map((s) => s.trim()).filter(Boolean);
    // cc-406: a state key is declared as an object is.
    const declared = new Set(entries.flatMap((e) => [...e.objects, ...(e.stateKeys ?? [])].map((o) => o.toLowerCase())));
    const unknown = names.filter((n) => !declared.has(n));
    if (unknown.length) lines.push(`   ${MODE_VAR} names ${unknown.join(", ")}, which no gated case declares`);
  }
  return lines;
}

/** <promptsDir>/suite/proofs-last-full.json, or null when promptsDir cannot be read. */
export async function stampPath() {
  try {
    const { loadCcConfig } = await import(new URL("../../scripts/lib/cc-config.mjs", import.meta.url).href);
    return join(loadCcConfig().promptsDir, "suite", "proofs-last-full.json");
  } catch {
    return null;
  }
}

/** The stamp's one line: its age, and FULL RUN DUE when absent, unreadable or over DUE_DAYS. */
export function stampLine(file, now = Date.now()) {
  const due = `FULL RUN DUE (${MODE_VAR}=all)`;
  if (!file) return `── last full run: unknown (promptsDir unreadable) — ${due}`;
  if (!existsSync(file)) return `── last full run: none recorded at ${file} — ${due}`;
  let s;
  try {
    s = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    return `── last full run: ${file} is unreadable (${e.message}) — ${due}`;
  }
  const days = (now - Date.parse(s.at)) / 86_400_000;
  const tail = Number.isFinite(days) && days <= DUE_DAYS ? "" : ` — ${due}`;
  return (
    `── last full run: ${s.at} at ${s.head}, ${Number.isFinite(days) ? days.toFixed(1) : "?"} day(s) ago — ` +
    `${s.gate?.ran ?? "?"} of ${s.gate?.gated ?? "?"} gated ran, ${s.failed ?? "?"} failed, wall ${s1(s.wall_s ?? 0)} s${tail}`
  );
}

export function gitHead() {
  const r = spawnSync("git", ["rev-parse", "--short=8", "HEAD"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function writeStamp(file, stamp) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(stamp, null, 2)}\n`);
}

/**
 * After a clone run: print the block, write the stamp on `all` with no failure,
 * print the stamp's age. `complete` says the run covered every pass-2 file
 * (a timing run cut to a range does not, until its last part).
 */
export async function reportGate({ entries, failed, wall_s, counts = null, complete = true, at = new Date().toISOString() }) {
  console.log("");
  for (const l of gateBlock(entries)) console.log(l);
  const file = await stampPath();
  if (isAll() && complete && failed === 0 && entries.length > 0 && entries.every((e) => e.run) && file) {
    const stamp = {
      at,
      head: gitHead(),
      mode: "all",
      gate: { gated: entries.length, ran: entries.length, files: new Set(entries.map((e) => e.file)).size },
      failed,
      counts,
      wall_s: Math.round(wall_s * 10) / 10,
      by: "packages/data/run-tests.mjs (cc-402)",
    };
    writeStamp(file, stamp);
    console.log(`── stamp written: ${file}`);
  }
  console.log(stampLine(file));
}
