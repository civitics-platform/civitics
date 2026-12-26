/**
 * FIX-1215 — prod_op_gate(): every branch, with time injected.
 *
 * Runs via:  tsx --test src/__tests__/prod-op-gate.test.ts
 *
 * Source anchors (no DB, run in CI): the function is VOLATILE / SECURITY
 * INVOKER with search_path as its ONLY SET clause (check:proconfig), and the
 * guarded-set regexes are byte-identical to cron-job-pipelines.ts — two
 * derivations of one set that could drift is exactly what rule 122 forbids.
 *
 * Behavioural, against the local clone. `cron.job_run_details` there is LOCAL
 * HISTORY (CLAUDE.md: "cron.job is a prod-only read"), so every case runs at a
 * p_now in 2030 — where no real row exists — inside BEGIN … ROLLBACK, with
 * the synthetic rows it needs. Explicit runids (postgres has no USAGE on
 * cron.runid_seq). Jobs are found by NAME: jobids differ between prod and the
 * clone. Skips when the DB is unreachable or the function is not migrated.
 * Cheap (milliseconds per case), so not behind CIVITICS_DB_HEAVY_TESTS.
 *
 * FIX-1505: the cases that open the local clone are in prod-op-gate.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  RE_COMMENT_ONLY_LINE,
  RE_PIPELINE_FROM_INSERT,
  RE_PIPELINE_FROM_LOCAL,
  RE_PROC_FROM_COMMAND,
} from "../lib/cron-job-pipelines";

const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "..", "..", "supabase", "migrations");
// FIX-1218: the LATEST migration that (re)defines prod_op_gate, derived rather
// than named — the anchors must read the body prod actually runs. Pinned to
// 20260920120000 they kept passing on a body 20260920140000 had replaced.
const MIGRATION = path.join(
  MIGRATIONS_DIR,
  fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) =>
      fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8").includes("CREATE OR REPLACE FUNCTION public.prod_op_gate("),
    )
    .pop()!,
);

function header(src: string): string {
  const i = src.indexOf("CREATE OR REPLACE FUNCTION public.prod_op_gate(");
  assert.notEqual(i, -1);
  return src.slice(i, src.indexOf("AS $function$", i));
}

// ---------------------------------------------------------------------------
// Source anchors — no database.
// ---------------------------------------------------------------------------

test("FIX-1215: VOLATILE, SECURITY INVOKER, search_path the only SET clause", () => {
  const h = header(fs.readFileSync(MIGRATION, "utf8"));
  assert.match(h, /\bVOLATILE\b/);
  assert.match(h, /\bSECURITY INVOKER\b/);
  assert.match(h, /SET search_path TO 'public', 'pg_catalog'/);
  assert.equal((h.match(/\bSET\s+\w+/g) ?? []).length, 1, "exactly one SET clause");
  assert.match(h, /p_now\s+timestamptz DEFAULT clock_timestamp\(\)/);
});

test("FIX-1215: the guarded-set regexes are the cron-job-pipelines.ts constants, byte for byte", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  for (const [name, re] of Object.entries({
    RE_PROC_FROM_COMMAND, RE_COMMENT_ONLY_LINE, RE_PIPELINE_FROM_INSERT, RE_PIPELINE_FROM_LOCAL,
  })) {
    assert.ok(src.includes(`'${re}'`), `${name} is not in the migration verbatim: ${re}`);
  }
});

test("FIX-1215: every clock comparison reads p_now — no now() in the body", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  // cc-153: the gate's OWN body. The defining migration can carry other
  // functions (20260920150000 redefines check_cron_job_health first, which
  // reads now() by design), so first-AS-to-last-$function$ is not the gate.
  const at = src.indexOf("AS $function$", src.indexOf("CREATE OR REPLACE FUNCTION public.prod_op_gate("));
  const body = src.slice(at, src.indexOf("$function$;", at + 13))
    .split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
  assert.doesNotMatch(body, /\bnow\(\)/);
  assert.doesNotMatch(body, /clock_timestamp\(\)/);
});

test("FIX-1194 cc-153: (d) scans cron.job_run_details ONCE, the probe's MATERIALIZED form", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  const fn = src.slice(src.indexOf("CREATE OR REPLACE FUNCTION public.prod_op_gate("));
  const d = fn.slice(fn.indexOf("-- ══ (d) watchdogs"), fn.indexOf("-- ══ (e) interlock"))
    .split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
  // Three statements cost 112-133 ms on prod (the ILIKE evaluated before the
  // start_time filter); one MATERIALIZED scan over the 1-day window, 23-26 ms.
  assert.equal((d.match(/cron\.job_run_details/g) ?? []).length, 1, "(d) reads the table once");
  assert.match(d, /WITH d AS MATERIALIZED/);
  assert.match(d.replace(/\s+/g, " "), /d\.start_time > p_now - interval '1 day' AND d\.start_time <= p_now/);
  // The predicate sits in the CTE's select list, byte for byte (rule 93).
  assert.ok(
    d.replace(/\s+/g, " ").includes("(d.status = 'failed' AND d.return_message ILIKE '%startup timeout%') AS startup_timeout"),
  );
});
