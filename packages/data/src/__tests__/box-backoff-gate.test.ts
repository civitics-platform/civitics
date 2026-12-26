/**
 * FIX-1194 P1-A — box_backoff_gate() and the three rollups that call it
 * (20261003030000_fix1194_p1a_box_backoff_gates.sql, cc-183).
 *
 * Runs via:  tsx --test src/__tests__/box-backoff-gate.test.ts
 *
 * Source anchors (no DB, run in CI): the gate is INVOKER / VOLATILE with one
 * search_path SET and no transaction control; each procedure calls it with its
 * own job name and wait, reads box_is_saturated with the wall switched OFF
 * (D2 — the 1.0 s wall is not a backoff input), and takes the gate BEFORE its
 * advisory lock; contract-flow carries no SET clause (it COMMITs now — FIX-1128)
 * and a SESSION lock; no new skip_reason starts with the FIX-950 hold prefix.
 *
 * Behavioural, against the local clone, inside BEGIN … ROLLBACK: the gate's
 * three readings (stale / fork_failures / a 5.0 s wall it must IGNORE), the
 * zero-wait answer, and the civitics.box_gate_wait_max_s override. The stamp is
 * seeded at the DB clock, because the gate calls box_is_saturated() with its
 * default p_now. Skips when the DB is unreachable or the migration is not
 * applied. The procedures' own runs (partial at a chunk, resume, skip after a
 * short wait, Σ unchanged) are the cc-183 report's clone runs, not this file.
 *
 * FIX-1505: the cases that open the local clone are in box-backoff-gate.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { SESSION_HOLD_PREFIX } from "../lib/prod-session";

const MIGRATIONS = path.join(__dirname, "..", "..", "..", "..", "supabase", "migrations");
const MIGRATION = path.join(MIGRATIONS, "20261003030000_fix1194_p1a_box_backoff_gates.sql");

const SRC = fs.readFileSync(MIGRATION, "utf8");

/** One routine's definition: CREATE through its closing dollar-quote. */
function definition(name: string): string {
  const i = SRC.indexOf(`CREATE OR REPLACE PROCEDURE public.${name}(`) >= 0
    ? SRC.indexOf(`CREATE OR REPLACE PROCEDURE public.${name}(`)
    : SRC.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.notEqual(i, -1, `${name} is defined in the migration`);
  const tag = /AS (\$[a-z_]*\$)\n/.exec(SRC.slice(i))!;
  const a = i + tag.index + tag[0].length;
  return SRC.slice(i, SRC.indexOf(tag[1]!, a));
}

/** The body with `--` comments removed, so an anchor never matches prose. */
const code = (name: string) => definition(name).replace(/--[^\n]*/g, "");

const PROCS = [
  { name: "donor_rollup_rebuild_bulk", job: "donor-rollup-refresh", wait: 600, units: true },
  { name: "refresh_contract_flow_rollups", job: "contract-flow-rollups-refresh", wait: 1800, units: false },
  { name: "refresh_agency_staffing_rollup", job: "agency-staffing-rollup-refresh", wait: 600, units: true },
] as const;

// ---------------------------------------------------------------------------
// Source anchors — no database.
// ---------------------------------------------------------------------------

test("FIX-1194 P1-A: box_backoff_gate is INVOKER, VOLATILE, search_path only, no txn control; grants to service_role", () => {
  const d = definition("box_backoff_gate");
  const head = d.slice(0, d.indexOf("AS $function$"));
  assert.match(head, /\bSECURITY INVOKER\b/);
  assert.match(head, /\bVOLATILE\b/);
  assert.equal((head.match(/\bSET\s+\w+/g) ?? []).length, 1);
  assert.match(head, /SET search_path TO 'public', 'pg_catalog'/);
  assert.doesNotMatch(code("box_backoff_gate"), /\bCOMMIT\b|statement_timeout/i);
  // It reads the sensor the gates are allowed to read, and nothing else.
  assert.match(code("box_backoff_gate"), /public\.box_is_saturated\(p_include_watchdog_wall := false\)/);
  assert.match(SRC, /REVOKE ALL ON FUNCTION public\.box_backoff_gate\(text, int\) FROM PUBLIC, anon, authenticated;/);
  assert.match(SRC, /GRANT EXECUTE ON FUNCTION public\.box_backoff_gate\(text, int\) TO service_role;/);
});

for (const p of PROCS) {
  test(`FIX-1194 P1-A: ${p.name} — gate('${p.job}', ${p.wait}) BEFORE the lock; the wall is never an input`, () => {
    const b = code(p.name);
    const gate = b.indexOf(`public.box_backoff_gate('${p.job}', ${p.wait})`);
    const lock = b.search(/pg_try_advisory(?:_xact)?_lock\(/);
    assert.ok(gate > 0, `${p.name} calls the gate with its own job name and wait`);
    assert.ok(lock > gate, `${p.name}: gate → lock (a waiting firing must hold nothing)`);
    // Every saturation read in the body switches the wall off (D2).
    for (const m of b.matchAll(/box_is_saturated\(([^)]*)\)/g)) {
      assert.equal(m[1], "p_include_watchdog_wall := false", `${p.name}: ${m[0]}`);
    }
    if (p.units) {
      assert.ok(
        b.match(/box_is_saturated\(p_include_watchdog_wall := false\)/g)!.length >= 1,
        `${p.name} reads the box at its chunk boundary`,
      );
    }
    // The new skip vocabulary never collides with the FIX-950 hold prefix.
    assert.match(b, /'box saturated after %s s: %s'/);
    assert.ok(!"box saturated after".startsWith(SESSION_HOLD_PREFIX.trim()));
    assert.equal(SESSION_HOLD_PREFIX, "prod session held: ");
    // Procedures that COMMIT must carry no SET clause (FIX-1128).
    const head = definition(p.name).slice(0, definition(p.name).indexOf("AS $procedure$"));
    assert.doesNotMatch(head, /\bSET\s+\w+/, `${p.name}: no proconfig on a COMMITting procedure`);
    assert.match(b, /\bCOMMIT\b/);
  });
}

test("FIX-1194 P1-A: contract-flow — session lock (an xact lock dies at the running row's COMMIT), released on every exit", () => {
  const b = code("refresh_contract_flow_rollups");
  assert.doesNotMatch(b, /pg_try_advisory_xact_lock/);
  assert.match(b, /pg_try_advisory_lock\(c_lock_key\)/);
  // Exits after the lock: the defer, the cancel/failure close, the success close.
  assert.equal((b.match(/pg_advisory_unlock\(c_lock_key\)/g) ?? []).length, 3);
  // The running row is COMMITted before the sub-block; the cancel handler is by name.
  assert.ok(b.indexOf("'running'") < b.indexOf("WHEN query_canceled THEN"));
  assert.match(b, /WHEN OTHERS THEN[\s\S]*RAISE EXCEPTION '\[contract-flow rollups\] %', v_failed USING ERRCODE = v_sqlstate;/);
});

test("FIX-1194 P1-A: donor + agency — a backoff never advances a watermark", () => {
  // donor: the backoff close RETURNs before the watermark write at the end.
  const d = code("donor_rollup_rebuild_bulk");
  const write = d.indexOf("VALUES ('donor_rollup_watermark'");
  assert.ok(write > 0, "the watermark write");
  assert.ok(d.indexOf("IF v_backoff IS NOT NULL THEN") < write);
  // agency: the watermark write is guarded on both the cancel and the backoff.
  assert.match(code("refresh_agency_staffing_rollup"), /IF v_canceled IS NULL AND v_backoff IS NULL THEN/);
});
