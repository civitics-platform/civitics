/**
 * cc-507 I, cc-508 H, cc-517 F, cc-518 C, cc-520 E, cc-549 A — the switches of the
 * federal judges, the city councils, Illinois's campaign money, the cities' bills,
 * the state legislators and LittleSis's ids, each as two committed files:
 *   scripts/<pass>-switch-on.sql    the one INSERT
 *   scripts/<pass>-switch-off.sql   its rollback, the one DELETE
 *
 * Text (no DB, run in CI): each file holds one write, on the key the pass
 * reads. Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK with each
 * file's own BEGIN / COMMIT taken off: the four paths of each. The clone ends
 * as it began.
 *
 * And the prod keys, src/scripts/<pass>-prod.ts and courts-judges-prod.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { APPLY_SWITCH_KEY as JUDGES_KEY } from "../pipelines/federal-judges";
import { APPLY_SWITCH_KEY as CITY_BILLS_KEY } from "../pipelines/legistar/bills";
import { APPLY_SWITCH_KEY as COUNCILS_KEY } from "../pipelines/legistar/council-membership";
import { APPLY_SWITCH_KEY as LITTLESIS_KEY } from "../pipelines/littlesis";
import { APPLY_SWITCH_KEY as LEGISLATORS_KEY } from "../pipelines/openstates-bulk/membership";
import { APPLY_SWITCH_KEY as IL_MONEY_KEY } from "../pipelines/state-campaign";
import { read, stripComments } from "./lib/migration-text";
import { cloneDsn } from "./lib/clone-db";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
/** `others`: words of the passes whose files each was made from. */
const PASSES = [
  { pass: "federal-judges", key: JUDGES_KEY, others: /agency.leadership|governor|fix1551|plum/i },
  { pass: "council-membership", key: COUNCILS_KEY, others: /agency.leadership|governor|judge|fjc|plum/i },
  { pass: "state-campaign-il", key: IL_MONEY_KEY, others: /agency.leadership|governor|judge|fjc|plum|council/i },
  { pass: "legistar-bills", key: CITY_BILLS_KEY, others: /agency.leadership|governor|judge|fjc|plum|council|--undo/i },
  { pass: "state-legislators", key: LEGISLATORS_KEY, others: /agency.leadership|governor|judge|fjc|plum|council|weekly/i },
  { pass: "littlesis-ids", key: LITTLESIS_KEY, others: /agency.leadership|governor|judge|fjc|plum|council|illinois|campaign/i },
];
/** Each prod key, and the minutes its own claim says it needs. */
const PROD_KEYS = { "federal-judges": 5, "council-membership": 5, "courts-judges": 5, "state-campaign-il": 5, "legistar-bills": 15, "state-legislators": 5 };
const sqlOf = (pass: string, name: "on" | "off") => read(path.join(ROOT, "scripts", `${pass}-switch-${name}.sql`));
const LOCAL_DSN = cloneDsn();

/** Comments off, every string literal blanked: what the file executes, by shape. */
const code = (sql: string) => stripComments(sql).replace(/'(?:[^']|'')*'/g, "''").replace(/\bFOR UPDATE\b/g, "FOR_ROW_LOCK");

for (const { pass, key, others } of PASSES) {
test(`${pass}: each file: one write, on the key the pass reads; its own BEGIN / lock_timeout / COMMIT; the prod line and the gated one`, () => {
  for (const [name, verb] of [["on", "INSERT"], ["off", "DELETE"]] as const) {
    const sql = sqlOf(pass, name), bare = stripComments(sql);
    assert.deepEqual([...code(sql).matchAll(/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE|GRANT|REVOKE|MERGE|COPY|CALL|PERFORM)\b/gi)].map((m) => m[1]), [verb], name);
    assert.ok(bare.includes(`c_key CONSTANT text  := '${key}';`), name);
    assert.ok(bare.includes(`c_on  CONSTANT jsonb := '{"enabled": true}'::jsonb;`), name);
    for (const line of [/^BEGIN;$/gm, /^SET LOCAL lock_timeout = '5s';$/gm, /^DO \$\$$/gm, /^COMMIT;$/gm]) assert.equal(bare.match(line)?.length, 1, `${name}: ${line}`);
    const file = `${pass}-switch-${name}.sql`;
    assert.ok(sql.includes(`--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/${file}`), name);
    assert.ok(sql.includes(`--file ../../scripts/${file}"`), `${name}: the gated --then from packages/data`);
    assert.doesNotMatch(sql, others, `${name}: nothing left of the file it was made from`);
  }
});

test(`${pass}: clone: absent, on, another value, and the read-back, of each file`, { skip: process.env["CIVITICS_CLONE_TESTS"] !== "1" }, async () => {
  const db = new Client({ connectionString: LOCAL_DSN });
  await db.connect();
  const notices: string[] = [];
  db.on("notice", (n) => notices.push(n.message ?? ""));
  const value = async () => (await db.query("SELECT value FROM public.pipeline_state WHERE key = $1", [key])).rows.map((r) => r.value);
  const put = async (v: unknown) => {
    await db.query("DELETE FROM public.pipeline_state WHERE key = $1", [key]);
    if (v !== undefined) await db.query("INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb)", [key, JSON.stringify(v)]);
  };
  /** Runs a file; its first notice, or what it raised. */
  const run = async (name: "on" | "off", body = sqlOf(pass, name)) => {
    notices.length = 0;
    await db.query("SAVEPOINT f");
    try { await db.query(body.replace(/^(BEGIN|COMMIT);$/gm, "")); return notices[0] ?? ""; }
    catch (err) { await db.query("ROLLBACK TO SAVEPOINT f"); return `raised: ${(err as Error).message}`; }
  };
  try {
    await db.query("BEGIN");
    await put(undefined);
    assert.match(await run("on"), new RegExp(`${key} inserted`));
    assert.deepEqual(await value(), [{ enabled: true }]);
    assert.match(await run("on"), /already on .*: no write/);
    assert.match(await run("off"), new RegExp(`${key} off`));
    assert.deepEqual(await value(), []);
    assert.match(await run("off"), /already off \(absent\): no write/);
    for (const other of [{ enabled: false }, { enabled: true, by: "hand" }]) {
      await put(other);
      for (const name of ["on", "off"] as const) assert.match(await run(name), /^raised: .*refusing, nothing written/, name);
      assert.deepEqual(await value(), [other]);
    }
    await put(undefined);
    assert.match(await run("on", sqlOf(pass, "on").replace("VALUES (c_key, c_on)", "VALUES (c_key, 'false'::jsonb)")), /^raised: .*switch-on read-back/);
    await put({ enabled: true });
    assert.match(await run("off", sqlOf(pass, "off").replace("-- the read-back", "INSERT INTO public.pipeline_state (key, value) VALUES (c_key, c_on);")), /^raised: .*switch-off read-back/);
  } finally {
    await db.query("ROLLBACK");
    await db.end();
  }
});
}

// ── the hand run on prod: under a claim or not at all ───────────────────────

const keyFile = (name: string) => read(path.join(__dirname, "..", "scripts", `${name}-prod.ts`)).replace(/^\s*\/\/.*$/gm, "");

test("a run that may write goes through the gate's claim or takes its own; only one that can write nothing goes without", () => {
  for (const [name, minutes] of Object.entries(PROD_KEYS)) {
    const key = keyFile(name), calls = [...key.matchAll(/^.*\brun(?:\(\)|\b\);).*$/gm)].map((m) => m[0].trim());
    assert.deepEqual(calls, [
      // the judges' names have no dry run; Illinois's --fetch and --remove open no database (state-campaign.test.ts holds writesNothing to that)
      ...(name === "courts-judges" ? [] : [`if (${name === "state-campaign-il" ? "writesNothing(args)" : "args.dryRun"}) return run();`]), "return run();",
      `await runUnderProdSession({ script: "${name}-prod", expectedMinutes: ${minutes} }, run);`,
    ]);
    assert.match(key, /if \(underGatesClaim\(state, claimant\)\) \{\s*console\.info\(.*\);\s*return run\(\);\s*\}/);
  }
});

test("cc-474: it ends by draining, so a finished run is not read as failed on Windows", () => {
  for (const name of Object.keys(PROD_KEYS)) {
    const key = keyFile(name), tail = key.slice(key.indexOf("if (require.main === module)"));
    assert.match(tail, /main\(\)\.catch\([\s\S]*process\.exitCode = 1;/);
    assert.doesNotMatch(tail, /process\.exit\(/);
  }
});
