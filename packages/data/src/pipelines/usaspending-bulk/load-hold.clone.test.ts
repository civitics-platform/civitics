/**
 * cc-503 D1 — scripts/usaspending-load-hold.sql: it refuses as committed, and a
 * filled copy writes the two fields of a manual hold and no other. What the
 * dispatcher does under a manual hold is in __tests__/dispatcher-r18.test.ts.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/usaspending-bulk/load-hold.clone.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openClone } from "../../__tests__/lib/clone-db";

const scripts = join(__dirname, "../../../../../scripts");
const HOLD = readFileSync(join(scripts, "usaspending-load-hold.sql"), "utf8").replace(/\r\n/g, "\n");
const MODEL = readFileSync(join(scripts, "fix1444-manual-hold-six-minutes.sql"), "utf8");
const code = (sql: string) => sql.replace(/^\s*--.*$/gm, "");
const until = (instant: string): string => {
  assert.ok(HOLD.includes("c_until CONSTANT text := NULL;"));
  return HOLD.replace("c_until CONSTANT text := NULL;", `c_until CONSTANT text := '${instant}';`);
};
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

test("it writes the model's two fields into the model's key, as one block", () => {
  const block = code(HOLD).trim();
  assert.match(block, /^DO \$\$\n[\s\S]*\nEND \$\$;$/);
  assert.doesNotMatch(block, /\b(UPDATE public|DELETE|platform_dials|COMMIT)\b/);
  for (const field of ["manual_until", "manual_set_by"]) for (const sql of [code(HOLD), code(MODEL)]) assert.ok(sql.includes(`'${field}', `), field);
  for (const sql of [code(HOLD), code(MODEL)]) assert.match(sql, /ON CONFLICT \(key\) DO UPDATE SET value = ps\.value \|\| EXCLUDED\.value, updated_at = now\(\)/);
});

test("clone: a standing landing hold keeps its own fields; the second instant replaces the first; what is not an instant ahead is refused", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const key = async () => (await c.query("SELECT value FROM public.pipeline_state WHERE key = 'dispatcher_hold'")).rows[0]?.value as Record<string, unknown> | undefined;
    const refuses = async (sql: string, why: RegExp) => {
      await c.query("SAVEPOINT s");
      await assert.rejects(c.query(sql), why);
      await c.query("ROLLBACK TO SAVEPOINT s");
    };
    await c.query("DELETE FROM public.pipeline_state WHERE key = 'dispatcher_hold'");
    await refuses(HOLD, /c_until is not filled in/);
    await refuses(until("2026-12-31 05:15"), /names no zone/);
    await refuses(until(inHours(-0.1)), /not within the next 12 hours/);
    await refuses(until(inHours(12.2)), /not within the next 12 hours/);
    assert.equal(await key(), undefined, "a refusal writes nothing");

    const landing = { landing_until: inHours(9), landing_set_by: "a landing", strikes: 2, stall_until: inHours(1), stall_set_by: "a stall" };
    await c.query("INSERT INTO public.pipeline_state (key, value) VALUES ('dispatcher_hold', $1)", [JSON.stringify(landing)]);
    const first = inHours(6), second = inHours(4);
    for (const instant of [first, second]) {
      await c.query(until(instant));
      const { manual_until, manual_set_by, ...rest } = (await key())!;
      assert.deepEqual(rest, landing);
      assert.equal(new Date(String(manual_until)).toISOString(), instant);
      assert.match(String(manual_set_by), /^the USASpending load/);
    }
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
