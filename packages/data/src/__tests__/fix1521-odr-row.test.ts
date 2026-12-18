/**
 * cc-431 — FIX-1521 file 2, HELD (not a migration yet; the next ops prompt
 * moves it after file 1 and pushes both class P):
 *   supabase/held/fix1521_2_odr_row_index_cleanup_on.sql   (G6)
 *   scripts/fix1521-revert-odr-row.sql                     (the first of the two reverts)
 *
 * Runs via:  tsx --test src/__tests__/fix1521-odr-row.test.ts
 *
 * Text (no DB, run in CI): one UPDATE of one job on its exact old text; the
 * new text is a no-op, a third RAISEs; the read-back runs the dispatcher's own
 * vac_rel expression; the revert is the inverse; the gated run lines and order.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK: the file moves the
 * one row and no other; a second apply is a no-op; the revert restores the old
 * text; a row reading a third text RAISEs (both files). And the new text run
 * through every reader of a unit_call the dispatcher has: vac_rel, the io cap.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const FILE = () => read(path.join(ROOT, "supabase", "held", "fix1521_2_odr_row_index_cleanup_on.sql"));
const REVERT = () => read(path.join(ROOT, "scripts", "fix1521-revert-odr-row.sql"));
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const JOB = "odr-mv-vacuum-analyze";
const OLD = "VACUUM (ANALYZE) public.official_donor_rollup_mv;";
const NEW = "VACUUM (ANALYZE, INDEX_CLEANUP ON) public.official_donor_rollup_mv;";
const VAC_REL = String.raw`to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))`;

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("file 2: one UPDATE of one job, matched on the job and the exact old text; new text a no-op; a third RAISEs; the read-back runs the dispatcher's vac_rel", () => {
  const sql = FILE();
  const code = stripComments(sql);
  assert.match(sql, /-- NOT A MIGRATION YET\. Written by cc-431/);
  assert.ok(!fs.readdirSync(path.join(ROOT, "supabase", "migrations")).some((f) => /fix1521/.test(f)), "held, not a migration");
  assert.equal([...code.matchAll(/\bUPDATE public\.job_registry\b/g)].length, 1, "one UPDATE");
  assert.doesNotMatch(code.replace(/'(?:[^']|'')*'/g, "''"), /\bINSERT\b|\bDELETE\b|\bDROP\b|\bTRUNCATE\b|\bALTER\b|CREATE OR REPLACE/i);
  assert.ok(code.includes(`c_job CONSTANT text := '${JOB}';`));
  assert.ok(code.includes(`c_old CONSTANT text := '${OLD}';`));
  assert.equal(code.split(`c_new CONSTANT text := '${NEW}';`).length - 1, 2, "the change and its read-back");
  assert.match(code, /UPDATE public\.job_registry\s+SET unit_call {2}= c_new,\s+updated_at = now\(\)\s+WHERE job = c_job\s+AND unit_call = c_old;/);
  assert.match(code, /IF v_cur = c_new THEN\s+RAISE NOTICE '\[fix1521-2\] % already reads % — a no-op', c_job, c_new;\s+RETURN;/);
  assert.match(code, /IF v_cur IS DISTINCT FROM c_old THEN\s+RAISE EXCEPTION/);
  assert.match(code, /IF v_n <> 1 THEN\s+RAISE EXCEPTION/);
  assert.ok(code.includes(VAC_REL), "the dispatcher's own vac_rel expression");
  assert.ok(prosrcVacRel().includes(VAC_REL), "…the one the dispatcher carries");
});

/** The vac_rel expression as the newest dispatch_one_unit migration carries it. */
function prosrcVacRel(): string {
  const dir = path.join(ROOT, "supabase", "migrations");
  const f = fs.readdirSync(dir).filter((x) => x.endsWith("_fix1484_1_dispatch_one_unit_vacuum_request_fix1367.sql"));
  assert.equal(f.length, 1);
  return read(path.join(dir, f[0]!));
}

test("the revert is file 2's inverse, the first of the two, and both carry the gated run lines in order", () => {
  const code = stripComments(REVERT());
  assert.match(code, /UPDATE public\.job_registry\s+SET unit_call {2}= c_old,\s+updated_at = now\(\)\s+WHERE job = c_job\s+AND unit_call = c_new;/);
  assert.match(code, /IF v_cur = c_old THEN\s+RAISE NOTICE '\[fix1521-revert-odr-row\] % already reads % — a no-op', c_job, c_old;\s+RETURN;/);
  assert.match(code, /IF v_cur IS DISTINCT FROM c_new THEN\s+RAISE EXCEPTION/);
  assert.ok(code.includes(VAC_REL));
  for (const s of [FILE(), REVERT()]) {
    const a = s.indexOf("1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-odr-row.sql");
    const b = s.indexOf("2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-dispatch-one-unit.sql");
    assert.ok(a > 0 && b > a, "row first, then the body");
  }
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

async function inTx(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>): Promise<void> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  try {
    await c.query("BEGIN");
    try {
      await c.query("LOCK TABLE public.job_registry IN SHARE ROW EXCLUSIVE MODE");
      await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}
/** Every registry row, less updated_at: the before / after a case compares. */
const rows = async (c: Client) =>
  (await c.query("SELECT to_jsonb(j) - 'updated_at' AS r FROM public.job_registry j ORDER BY job")).rows.map((x) => x.r as Record<string, unknown>);
const callOf = async (c: Client) =>
  (await c.query("SELECT unit_call FROM public.job_registry WHERE job = $1", [JOB])).rows[0]?.unit_call as string | undefined;
const notices = (c: Client) => {
  const out: string[] = [];
  c.on("notice", (n) => out.push(String(n.message)));
  return out;
};

test("clone: the file moves odr's row and no other; a second apply is a no-op; the revert restores the old text; a third text RAISEs in both", async (t) => {
  await inTx(t, async (c) => {
    const said = notices(c);
    // the clone's row reads the old text (or this file's, once the push lands): start from the old
    await c.query(REVERT());
    assert.equal(await callOf(c), OLD);
    const before = await rows(c);
    await c.query(FILE());
    const after = await rows(c);
    const moved = after.filter((r, i) => JSON.stringify(r) !== JSON.stringify(before[i]));
    assert.equal(moved.length, 1, "one row moved");
    assert.equal(moved[0]!["job"], JOB);
    assert.deepEqual({ ...moved[0]!, unit_call: OLD }, before.find((r) => r["job"] === JOB), "only its unit_call");
    assert.equal(await callOf(c), NEW);
    // the dispatcher's readers over the new text
    const rd = (await c.query(
      `SELECT ${VAC_REL}::text AS vac_rel, j.unit_call ~* '^\\s*VACUUM' AS io_cap,
              substring(j.unit_call FROM '^\\s*(?:CALL|SELECT)\\s+public\\.([a-zA-Z0-9_]+)\\s*\\(') AS routine
         FROM public.job_registry j WHERE j.job = $1`, [JOB],
    )).rows[0];
    assert.deepEqual(rd, { vac_rel: "official_donor_rollup_mv", io_cap: true, routine: null });
    // a second apply: a no-op, by its own NOTICE
    const n0 = said.length;
    await c.query(FILE());
    assert.ok(said.slice(n0).some((m) => m.includes("already reads") && m.includes("a no-op")), said.slice(n0).join(" | "));
    assert.deepEqual(await rows(c), after, "nothing moved");
    // the revert restores the old text, then is a no-op itself
    await c.query(REVERT());
    assert.equal(await callOf(c), OLD);
    assert.deepEqual(await rows(c), before, "every row as it was (updated_at aside)");
    const n1 = said.length;
    await c.query(REVERT());
    assert.ok(said.slice(n1).some((m) => m.includes("already reads") && m.includes("a no-op")));
    // a third text: both files RAISE, and nothing moves
    await c.query("UPDATE public.job_registry SET unit_call = 'VACUUM (FULL) public.official_donor_rollup_mv;' WHERE job = $1", [JOB]);
    for (const [name, sql] of [["file 2", FILE()], ["the revert", REVERT()]] as const) {
      await c.query("SAVEPOINT third");
      await assert.rejects(c.query(sql), /neither .* — refusing/, `${name} refuses a third text`);
      await c.query("ROLLBACK TO SAVEPOINT third");
    }
    assert.equal(await callOf(c), "VACUUM (FULL) public.official_donor_rollup_mv;");
  });
});
