/**
 * FIX-1194 P1-B / FIX-1125 — the box_health probe, box_is_saturated() and the
 * on-box memory stamp (20260920130000_fix1194_box_health_probe.sql).
 *
 * Runs via:  tsx --test src/__tests__/box-health-probe.test.ts
 *
 * Source anchors (no DB, run in CI): each function's SET clause is search_path
 * only (check:proconfig — no transaction control here, so proconfig is legal,
 * and a statement_timeout one would be inert); the startup-timeout predicate is
 * prod_op_gate()'s, byte for byte (rule 93 — one predicate, and two copies that
 * could drift are the thing this test exists to stop); box_is_saturated()'s
 * watchdog-wall constant is prod_op_gate()'s c_wd_max_wall_s; the job is
 * `* * * * *` with a 60 s cron_job_budget row (rule 120).
 *
 * Behavioural, against the local clone, inside BEGIN … ROLLBACK. The probe
 * case writes synthetic cron.job_run_details rows at a p_now in 2030 — where
 * no real row exists — with explicit runids, and finds the watchdogs by NAME
 * (jobids differ between prod and the clone). Skips when the DB is unreachable
 * or the migration is not applied.
 *
 * FIX-1505: the cases that open the local clone are in box-health-probe.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WL_FILE, WL_MD5 } from "./lib/box-health-probe";

const MIGRATIONS = path.join(__dirname, "..", "..", "..", "..", "supabase", "migrations");
const MIGRATION = path.join(MIGRATIONS, "20260920130000_fix1194_box_health_probe.sql");
/** The LATEST migration that (re)defines `fn` — a pinned file keeps passing on a replaced body. */
const latest = (fn: string): string =>
  path.join(
    MIGRATIONS,
    fs
      .readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .filter((f) => fs.readFileSync(path.join(MIGRATIONS, f), "utf8").includes(`CREATE OR REPLACE FUNCTION public.${fn}(`))
      .pop()!,
  );
// cc-153: the LATEST migration that (re)defines prod_op_gate, derived as
// prod-op-gate.test.ts derives it. Pinned to 20260920120000, the rule-93 and
// c_wd_max_wall_s anchors kept passing on a body two later migrations replaced.
const GATE = latest("prod_op_gate");
// cc-183: box_is_saturated() was redefined (4 args) by FIX-1194 P1-A; cc-251
// (FIX-1354) redefines it again with the same 4 args and the memory reason.
const SAT = latest("box_is_saturated");
const P1A = path.join(MIGRATIONS, "20261003030000_fix1194_p1a_box_backoff_gates.sql");
// cc-153's migration carries the service_role revoke on record_box_health.
const REVOKE_SRC = path.join(MIGRATIONS, "20260920150000_fix1220_1194_streak_minutes_gate_d_one_scan_revoke.sql");

/** The one startup-timeout predicate (rule 93), whitespace-normalised. */
const PREDICATE = "d.status = 'failed' AND d.return_message ILIKE '%startup timeout%'";
const norm = (s: string) => s.replace(/\s+/g, " ");

function header(src: string, fn: string): string {
  const i = src.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  assert.notEqual(i, -1, `${fn} is defined in the migration`);
  return src.slice(i, src.indexOf("AS $function$", i));
}

function body(src: string, fn: string): string {
  const i = src.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  const a = src.indexOf("AS $function$", i);
  return src.slice(a, src.indexOf("$function$;", a + 13));
}

// ---------------------------------------------------------------------------
// Source anchors — no database.
// ---------------------------------------------------------------------------

const SRC = fs.readFileSync(MIGRATION, "utf8");
const SAT_SRC = fs.readFileSync(SAT, "utf8");

test("FIX-1194: every function's only SET clause is search_path; DEFINER only on the mem stamp", () => {
  for (const [fn, security, src] of [
    ["record_box_health", "SECURITY INVOKER", SRC],
    ["box_is_saturated", "SECURITY INVOKER", SRC],
    ["box_is_saturated", "SECURITY INVOKER", SAT_SRC],
    ["record_box_health_mem", "SECURITY DEFINER", SRC],
  ] as const) {
    const h = header(src, fn);
    assert.match(h, new RegExp(`\\b${security}\\b`), `${fn} is ${security}`);
    assert.match(h, /\bVOLATILE\b/, `${fn} is VOLATILE`);
    assert.equal((h.match(/\bSET\s+\w+/g) ?? []).length, 1, `${fn}: exactly one SET clause`);
    assert.match(h, /SET search_path TO /, `${fn}: the one SET is search_path`);
    assert.doesNotMatch(body(src, fn), /\bCOMMIT\b|statement_timeout/i, `${fn}: no txn control, no timeout`);
  }
});

test("FIX-1194 P1-A: box_is_saturated() takes p_include_watchdog_wall DEFAULT true, and the 3-arg overload is dropped", () => {
  assert.notEqual(SAT, MIGRATION, "the live definition is the P1-A migration's");
  assert.match(header(SAT_SRC, "box_is_saturated"), /p_include_watchdog_wall\s+boolean\s+DEFAULT true/);
  // Two overloads would make a bare box_is_saturated() ambiguous. P1-A dropped
  // the 3-arg one; a later CREATE OR REPLACE (FIX-1354) keeps the 4-arg list.
  assert.match(fs.readFileSync(P1A, "utf8"), /DROP FUNCTION IF EXISTS public\.box_is_saturated\(int, int, timestamptz\);/);
  // The wall rule is the ONE rule the switch guards.
  assert.match(body(SAT_SRC, "box_is_saturated"), /ELSIF v_walls AND v_wall > c_watchdog_wall_s THEN/);
});

test("FIX-1194: the startup-timeout predicate is prod_op_gate()'s, byte for byte (rule 93)", () => {
  const gate = fs.readFileSync(GATE, "utf8");
  assert.ok(norm(gate).includes(PREDICATE), "prod_op_gate() carries the predicate");
  assert.ok(norm(body(SRC, "record_box_health")).includes(PREDICATE), "the probe carries the SAME predicate");
  // No second spelling of the idea anywhere in the probe.
  assert.equal((body(SRC, "record_box_health").match(/startup timeout/g) ?? []).length, 1);
});

test("FIX-1194: box_is_saturated()'s watchdog wall is prod_op_gate()'s c_wd_max_wall_s", () => {
  const gate = fs.readFileSync(GATE, "utf8");
  const g = /c_wd_max_wall_s\s+CONSTANT numeric\s+:=\s+([\d.]+);/.exec(gate);
  const b = /c_watchdog_wall_s CONSTANT numeric := ([\d.]+);/.exec(body(SAT_SRC, "box_is_saturated"));
  assert.ok(g && b, "both constants found");
  assert.equal(Number(b![1]), Number(g![1]));
});

test("FIX-1194: the probe scans cron.job_run_details ONCE (the cost section's whole argument)", () => {
  const b = body(SRC, "record_box_health").split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
  assert.equal((b.match(/cron\.job_run_details/g) ?? []).length, 1);
  assert.match(b, /WITH d AS MATERIALIZED/);
  // It stamps on every firing and has no handler that could keep `at` fresh
  // while the readings are absent.
  assert.match(b, /INSERT INTO public\.pipeline_state[\s\S]*'box_health'/);
  assert.doesNotMatch(b, /\bEXCEPTION\b/);
});

test("FIX-1194: the job is * * * * *, single-statement, with a 60 s budget row (rule 120)", () => {
  assert.match(SRC, /cron\.schedule\('box-health-probe', '\* \* \* \* \*',\s*\$job\$SELECT public\.record_box_health\(\)\$job\$\)/);
  assert.match(SRC, /\('box-health-probe', 60,/);
  assert.match(SRC, /ON CONFLICT \(jobname\) DO NOTHING/);
});

test("FIX-1194: grants — the probe runs as postgres only; the reader and the stamp go to service_role", () => {
  assert.match(SRC, /REVOKE ALL ON FUNCTION public\.record_box_health\(timestamptz\) FROM PUBLIC, anon, authenticated;/);
  assert.doesNotMatch(SRC, /GRANT EXECUTE ON FUNCTION public\.record_box_health\(/);
  for (const [sig, src] of [
    ["box_is_saturated(int, int, timestamptz)", SRC],
    ["box_is_saturated(int, int, timestamptz, boolean)", SAT_SRC],
    ["record_box_health_mem(jsonb)", SRC],
  ] as const) {
    const s = sig.replace(/[()]/g, "\\$&");
    assert.match(src, new RegExp(`REVOKE ALL ON FUNCTION public\\.${s} FROM PUBLIC, anon, authenticated;`));
    assert.match(src, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${s} TO service_role;`));
  }
});

test("FIX-1194: record_box_health() — Supabase's default service_role grant is revoked (cc-153), and nothing re-grants it", () => {
  // Supabase default-grants EXECUTE on every new public function to service_role,
  // which a PUBLIC/anon/authenticated revoke never reaches — so it is named.
  assert.match(
    fs.readFileSync(REVOKE_SRC, "utf8"),
    /REVOKE EXECUTE ON FUNCTION public\.record_box_health\(timestamptz\) FROM service_role;/,
  );
  for (const f of fs.readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql"))) {
    assert.doesNotMatch(
      fs.readFileSync(path.join(MIGRATIONS, f), "utf8"),
      /GRANT EXECUTE ON FUNCTION public\.record_box_health\(/,
      `${f} re-grants record_box_health`,
    );
  }
});

// ---------------------------------------------------------------------------
// FIX-1375 (cc-259) — the mirror stores the sampler's disk keys.
// ---------------------------------------------------------------------------

const DISK_RATES = [
  "disk_read_mbps", "disk_write_mbps", "io_time_pct", "io_queue",
  "disk_reads_ps", "disk_writes_ps", "disk_all_read_mbps", "disk_all_write_mbps",
] as const;
const DISK_COUNTERS = [
  "disk_clock_s", "disk_read_bytes", "disk_written_bytes", "disk_reads", "disk_writes",
  "disk_io_time_s", "disk_io_weighted_s", "disk_all_read_bytes", "disk_all_written_bytes",
] as const;
/** cc-264's rung is the latest definer: this whitelist plus the streak (its pin: dispatcher-r15.test.ts). */
const RUNG_FILE = "20261108000000_fix1375_io_rung_box_is_saturated_mirror_streak_dials.sql";
/** cc-267 (FIX-1397): the rung's body + disk_all_reads / disk_all_reads_ps — now the latest definer (dispatcher-r16.test.ts). */
const READS_FILE = "20261111001000_fix1397_fix1398_mirror_disk_all_reads_status_readings_io.sql";

test("FIX-1375: cc-267's file B is the latest definer (the rung before it); the whitelist file's signature, DEFINER, search_path, grants, the md5 guard", () => {
  assert.equal(path.basename(latest("record_box_health_mem")), READS_FILE);
  assert.ok(fs.existsSync(path.join(MIGRATIONS, RUNG_FILE)), "the rung's file, the one before it");
  const src = fs.readFileSync(path.join(MIGRATIONS, WL_FILE), "utf8");
  const h = header(src, "record_box_health_mem");
  assert.match(h, /record_box_health_mem\(p jsonb\)\s+RETURNS jsonb\s+LANGUAGE plpgsql\s+VOLATILE\s+SECURITY DEFINER\s+SET search_path TO 'public', 'pg_catalog'/);
  assert.equal((h.match(/\bSET\s+\w+/g) ?? []).length, 1, "search_path is the only SET");
  assert.match(src, /REVOKE ALL ON FUNCTION public\.record_box_health_mem\(jsonb\) FROM PUBLIC, anon, authenticated;/);
  assert.match(src, /GRANT EXECUTE ON FUNCTION public\.record_box_health_mem\(jsonb\) TO service_role;/);
  assert.match(src, /IF v_md5 = '98fba835ce2f00e9d04dc3658060f934' THEN/, "the guard admits fix1194's body");
  assert.match(src, new RegExp(`ELSIF v_md5 = '${WL_MD5}' THEN`), "and its own (a re-apply)");
  const b = body(src, "record_box_health_mem").slice("AS $function$".length);
  assert.equal(crypto.createHash("md5").update(b, "utf8").digest("hex"), WL_MD5, "the md5 the guard names is this body's");
});

test("FIX-1375: c_numeric = fix1194's ten + the eight rates + the nine counters; no string key; nothing else changed", () => {
  const src = fs.readFileSync(path.join(MIGRATIONS, WL_FILE), "utf8");
  const arr = /c_numeric\s+CONSTANT text\[\] := ARRAY\[([\s\S]*?)\];/.exec(body(src, "record_box_health_mem"));
  assert.ok(arr, "c_numeric");
  const keys = [...arr![1]!.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]);
  const ten = ["mem_available_bytes", "mem_total_bytes", "swap_total_bytes", "swap_free_bytes", "load1", "pswpin", "pswpout", "pgmajfault", "oom_kill", "scrape_ms"];
  assert.deepEqual(keys, [...ten, ...DISK_RATES, ...DISK_COUNTERS]);
  assert.ok(!keys.includes("disk_device") && !keys.includes("disk_missing"), "the strings stay in ignored_keys");
  // Every listed disk key is one the route emits (box-health-store.ts names it).
  const store = fs.readFileSync(path.join(__dirname, "..", "..", "..", "db", "src", "box-health-store.ts"), "utf8");
  for (const k of [...DISK_RATES, ...DISK_COUNTERS]) assert.ok(store.includes(`${k}:`), `box-health-store.ts emits ${k}`);
  // fix1194's body with the array widened and one comment added: nothing else.
  const strip = (s: string) =>
    body(s, "record_box_health_mem")
      .replace(/c_numeric\s+CONSTANT text\[\] := ARRAY\[[\s\S]*?\];/, "c_numeric")
      .replace(/^[ \t]*--[^\n]*\n/gm, "");
  assert.equal(strip(src), strip(SRC));
});
