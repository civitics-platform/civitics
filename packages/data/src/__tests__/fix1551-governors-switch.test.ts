/**
 * FIX-1551 (cc-480 K) — the governors' switch, as two committed files:
 *   scripts/fix1551-governors-switch-on.sql    the one INSERT
 *   scripts/fix1551-governors-switch-off.sql   its rollback, the one DELETE
 *
 * Text (no DB, run in CI): each file holds one write, on the key the pass
 * reads. Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK with each
 * file's own BEGIN / COMMIT taken off: the four paths of each. The clone ends
 * as it began.
 *
 * And the prod key, src/scripts/governors-prod.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { APPLY_SWITCH_KEY } from "../pipelines/governors";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const sqlOf = (name: "on" | "off") => read(path.join(ROOT, "scripts", `fix1551-governors-switch-${name}.sql`));
const LOCAL_DSN = process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/** Comments off, every string literal blanked: what the file executes, by shape. */
const code = (sql: string) => stripComments(sql).replace(/'(?:[^']|'')*'/g, "''").replace(/\bFOR UPDATE\b/g, "FOR_ROW_LOCK");

test("each file: one write, on the key the pass reads; its own BEGIN / lock_timeout / COMMIT; the prod line and the gated one", () => {
  for (const [name, verb] of [["on", "INSERT"], ["off", "DELETE"]] as const) {
    const sql = sqlOf(name), bare = stripComments(sql);
    assert.deepEqual([...code(sql).matchAll(/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE|GRANT|REVOKE|MERGE|COPY|CALL|PERFORM)\b/gi)].map((m) => m[1]), [verb], name);
    assert.ok(bare.includes(`c_key CONSTANT text  := '${APPLY_SWITCH_KEY}';`), name);
    assert.ok(bare.includes(`c_on  CONSTANT jsonb := '{"enabled": true}'::jsonb;`), name);
    for (const line of [/^BEGIN;$/gm, /^SET LOCAL lock_timeout = '5s';$/gm, /^DO \$\$$/gm, /^COMMIT;$/gm]) assert.equal(bare.match(line)?.length, 1, `${name}: ${line}`);
    const file = `fix1551-governors-switch-${name}.sql`;
    assert.ok(sql.includes(`--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/${file}`), name);
    assert.ok(sql.includes(`--file ../../scripts/${file}"`), `${name}: the gated --then from packages/data`);
    assert.doesNotMatch(sql, /agency.leadership|fix1527|plum/i, `${name}: nothing left of the file it was made from`);
  }
});

test("clone: absent, on, another value, and the read-back, of each file", { skip: process.env["CIVITICS_CLONE_TESTS"] !== "1" }, async () => {
  const db = new Client({ connectionString: LOCAL_DSN });
  await db.connect();
  const notices: string[] = [];
  db.on("notice", (n) => notices.push(n.message ?? ""));
  const value = async () => (await db.query("SELECT value FROM public.pipeline_state WHERE key = $1", [APPLY_SWITCH_KEY])).rows.map((r) => r.value);
  const put = async (v: unknown) => {
    await db.query("DELETE FROM public.pipeline_state WHERE key = $1", [APPLY_SWITCH_KEY]);
    if (v !== undefined) await db.query("INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb)", [APPLY_SWITCH_KEY, JSON.stringify(v)]);
  };
  /** Runs a file; its first notice, or what it raised. */
  const run = async (name: "on" | "off", body = sqlOf(name)) => {
    notices.length = 0;
    await db.query("SAVEPOINT f");
    try { await db.query(body.replace(/^(BEGIN|COMMIT);$/gm, "")); return notices[0] ?? ""; }
    catch (err) { await db.query("ROLLBACK TO SAVEPOINT f"); return `raised: ${(err as Error).message}`; }
  };
  try {
    await db.query("BEGIN");
    await put(undefined);
    assert.match(await run("on"), /governors_apply inserted/);
    assert.deepEqual(await value(), [{ enabled: true }]);
    assert.match(await run("on"), /already on .*: no write/);
    assert.match(await run("off"), /governors_apply off/);
    assert.deepEqual(await value(), []);
    assert.match(await run("off"), /already off \(absent\): no write/);
    for (const other of [{ enabled: false }, { enabled: true, by: "hand" }]) {
      await put(other);
      for (const name of ["on", "off"] as const) assert.match(await run(name), /^raised: .*refusing, nothing written/, name);
      assert.deepEqual(await value(), [other]);
    }
    await put(undefined);
    assert.match(await run("on", sqlOf("on").replace("VALUES (c_key, c_on)", "VALUES (c_key, 'false'::jsonb)")), /^raised: .*switch-on read-back/);
    await put({ enabled: true });
    assert.match(await run("off", sqlOf("off").replace("-- the read-back", "INSERT INTO public.pipeline_state (key, value) VALUES (c_key, c_on);")), /^raised: .*switch-off read-back/);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});

// ── the hand run on prod: under a claim or not at all ───────────────────────

const key = read(path.join(__dirname, "..", "scripts", "governors-prod.ts")).replace(/^\s*\/\/.*$/gm, "");

test("a run that may write goes through the gate's claim or takes its own; only --dry-run and --as-of go without", () => {
  const calls = [...key.matchAll(/^.*\brun(?:\(\)|\b\);).*$/gm)].map((m) => m[0].trim());
  assert.deepEqual(calls, [
    "if (args.dryRun || args.asOf !== undefined) return run();", "return run();",
    `await runUnderProdSession({ script: "governors-prod", expectedMinutes: 5 }, run);`,
  ]);
  assert.match(key, /if \(underGatesClaim\(state, claimant\)\) \{\s*console\.info\(.*\);\s*return run\(\);\s*\}/);
});

test("cc-474: it ends by draining, so a finished run is not read as failed on Windows", () => {
  const tail = key.slice(key.indexOf("if (require.main === module)"));
  assert.match(tail, /main\(\)\.catch\([\s\S]*process\.exitCode = 1;/);
  assert.doesNotMatch(tail, /process\.exit\(/);
});
