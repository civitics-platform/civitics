/**
 * FIX-1533 (cc-488) — the changed-only landing's switch, as two committed files:
 *   scripts/fix1533-switch-on.sql    the one INSERT
 *   scripts/fix1533-switch-off.sql   its rollback, the one DELETE
 *
 * Text (no DB, run in CI): each file holds one write, on the key and the value the
 * loader reads. Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK with each
 * file's own BEGIN / COMMIT taken off: the four paths of each.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { CHANGED_ONLY_SWITCH_KEY } from "../pipelines/fec-bulk/landing-mode";
import { read, stripComments } from "./lib/migration-text";
import { cloneDsn } from "./lib/clone-db";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const sqlOf = (name: "on" | "off") => read(path.join(ROOT, "scripts", `fix1533-switch-${name}.sql`));
const LOCAL_DSN = cloneDsn();

/** Comments off, every string literal blanked: what the file executes, by shape. */
const code = (sql: string) => stripComments(sql).replace(/'(?:[^']|'')*'/g, "''").replace(/\bFOR UPDATE\b/g, "FOR_ROW_LOCK");

test("each file: one write, on the key the loader reads; its own BEGIN / lock_timeout / COMMIT; the prod line and the gated one", () => {
  for (const [name, verb] of [["on", "INSERT"], ["off", "DELETE"]] as const) {
    const sql = sqlOf(name), bare = stripComments(sql);
    assert.deepEqual([...code(sql).matchAll(/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE|GRANT|REVOKE|MERGE|COPY|CALL|PERFORM)\b/gi)].map((m) => m[1]), [verb], name);
    assert.ok(bare.includes(`c_key CONSTANT text  := '${CHANGED_ONLY_SWITCH_KEY}';`), name);
    assert.ok(bare.includes(`c_on  CONSTANT jsonb := '{"on": true}'::jsonb;`), name);
    for (const line of [/^BEGIN;$/gm, /^SET LOCAL lock_timeout = '5s';$/gm, /^DO \$\$$/gm, /^COMMIT;$/gm]) assert.equal(bare.match(line)?.length, 1, `${name}: ${line}`);
    const file = `fix1533-switch-${name}.sql`;
    assert.ok(sql.includes(`--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/${file}`), name);
    assert.ok(sql.includes(`--file ../../scripts/${file}"`), `${name}: the gated --then from packages/data`);
    assert.doesNotMatch(sql, /agency_leadership|plum|fix1549/i, `${name}: nothing left of the file it was made from`);
  }
});

test("clone: absent, on, another value, and the read-back, of each file", { skip: process.env["CIVITICS_CLONE_TESTS"] !== "1" }, async () => {
  const db = new Client({ connectionString: LOCAL_DSN });
  await db.connect();
  const notices: string[] = [];
  db.on("notice", (n) => notices.push(n.message ?? ""));
  const value = async () => (await db.query("SELECT value FROM public.pipeline_state WHERE key = $1", [CHANGED_ONLY_SWITCH_KEY])).rows.map((r) => r.value);
  const put = async (v: unknown) => {
    await db.query("DELETE FROM public.pipeline_state WHERE key = $1", [CHANGED_ONLY_SWITCH_KEY]);
    if (v !== undefined) await db.query("INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb)", [CHANGED_ONLY_SWITCH_KEY, JSON.stringify(v)]);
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
    assert.match(await run("on"), /fec_landing_changed_only inserted/);
    assert.deepEqual(await value(), [{ on: true }]);
    assert.match(await run("on"), /already on .*: no write/);
    assert.match(await run("off"), /fec_landing_changed_only off/);
    assert.deepEqual(await value(), []);
    assert.match(await run("off"), /already off \(absent\): no write/);
    for (const other of [{ on: false }, { on: true, by: "hand" }]) {
      await put(other);
      for (const name of ["on", "off"] as const) assert.match(await run(name), /^raised: .*refusing, nothing written/, name);
      assert.deepEqual(await value(), [other]);
    }
    await put(undefined);
    assert.match(await run("on", sqlOf("on").replace("VALUES (c_key, c_on)", "VALUES (c_key, 'false'::jsonb)")), /^raised: .*switch-on read-back/);
    await put({ on: true });
    assert.match(await run("off", sqlOf("off").replace("-- the read-back", "INSERT INTO public.pipeline_state (key, value) VALUES (c_key, c_on);")), /^raised: .*switch-off read-back/);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
