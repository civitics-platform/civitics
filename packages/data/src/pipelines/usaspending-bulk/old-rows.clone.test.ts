/**
 * cc-499 D — the old rows' delete and its revert on the migrated clone, on rows
 * this test plants, inside a transaction that is rolled back. It takes the clone
 * as it is between loads: none of its real keyed rows has amount_basis, so none of
 * its real old rows is a twin. If one is, the test says so and stops.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/usaspending-bulk/old-rows.clone.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openClone } from "../../__tests__/lib/clone-db";
import { DELETE, READ, REVERT } from "./old-rows-files";

const filled = (expected: number, take: string[], keep: string[]): string => {
  const list = (l: string[]) => `'{${l.join(",")}}'`;
  return DELETE
    .replace("c_expected CONSTANT integer := NULL;", `c_expected CONSTANT integer := ${expected};`)
    .replace(/(c_take\s+CONSTANT text\[\]\s+:= )'\{\}';/, `$1${list(take)};`)
    .replace(/(c_keep\s+CONSTANT text\[\]\s+:= )'\{\}';/, `$1${list(keep)};`);
};

test("the twins go and nothing else; every pair over 25 % apart has to be listed; the revert puts them back whole", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const read = async () => (await c.query<{ line: Record<string, unknown> }>(READ.split(";\n")[1]!)).rows.map((r) => r.line);
    if ((await read()).some((l) => l["class"] === "twin")) return t.skip("the clone holds a load: its own old rows have twins");

    const [agency, other] = (await c.query<{ id: string }>("SELECT id FROM public.agencies ORDER BY id LIMIT 2")).rows.map((r) => r.id) as [string, string];
    const [a, b] = (await c.query<{ id: string }>("SELECT id FROM public.financial_entities ORDER BY id LIMIT 2")).rows.map((r) => r.id) as [string, string];
    const planted: string[] = [];
    const plant = async (key: string, to: string, dollars: number, labelled: boolean | null, from = agency) => planted.push(key) && c.query(
      `INSERT INTO public.financial_relationships (relationship_type, from_type, from_id, to_type, to_id, amount_cents, occurred_at, usaspending_award_id, metadata)
       VALUES ('contract', 'agency', $1, 'financial_entity', $2, $3, '2026-04-23', $4, $5)`,
      [from, to, dollars * 100, key, { source: "usaspending", ...(labelled ? { amount_basis: "sum", as_of: "2026-04-23" } : {}) }],
    );
    const keyed = (n: string, parent = "-NONE-") => `CONT_AWD_CC499${n}_9700_${parent}_9700`;
    await plant("CC499EVEN", a, 100, null);   await plant(keyed("EVEN"), a, 110, true, other); // a twin, under another agency
    await plant("CC499FAR", a, 100, null);    await plant(keyed("FAR"), a, 300, true);         // a twin, far apart
    await plant("CC499WAY", a, 900, null);    await plant(keyed("WAY"), a, 100, true);         // a twin, far apart
    await plant("CC499WAIT", a, 100, null);   await plant(keyed("WAIT"), a, 1, false);         // not reached by the load
    await plant("CC499OTHER", a, 100, null);  await plant(keyed("OTHER"), b, 100, true);       // the number is another recipient's
    await plant("CC499MANY", a, 100, null);   await plant(keyed("MANY"), a, 100, true); await plant(keyed("MANY", "X"), a, 100, true);
    await plant("CC499NONE", a, 100, null);
    const mine = async () => (await c.query<{ r: unknown }>("SELECT to_jsonb(fr) AS r FROM public.financial_relationships fr WHERE usaspending_award_id = ANY($1::text[]) ORDER BY usaspending_award_id", [planted])).rows.map((x) => JSON.stringify(x.r));
    const numbers = async () => (await c.query<{ k: string }>("SELECT usaspending_award_id AS k FROM public.financial_relationships WHERE usaspending_award_id = ANY($1::text[]) ORDER BY 1", [planted.filter((k) => k.startsWith("CC499"))])).rows.map((x) => x.k.slice(5));

    const said = await read();
    assert.equal(said.find((l) => l["class"] === "twin")?.["rows"], 3);
    assert.deepEqual(said.filter((l) => l["section"] === "differs").map((l) => l["number"]), ["CC499WAY", "CC499FAR"]);
    assert.ok(said.some((l) => l["section"] === "odd" && l["number"] === "CC499OTHER"));
    const before = await mine();

    const refuses = async (sql: string, why: RegExp) => {
      await c.query("SAVEPOINT s");
      await assert.rejects(c.query(sql), why);
      await c.query("ROLLBACK TO SAVEPOINT s");
    };
    await refuses(DELETE, /c_expected is not filled in/);
    await refuses(filled(3, ["CC499FAR"], []), /in neither list: CC499WAY \(\$900, keyed \$100\)/);
    await refuses(filled(2, ["CC499FAR", "CC499EVEN"], ["CC499WAY"]), /no twin over 25 % apart, or in both lists: CC499EVEN/);
    await refuses(filled(3, ["CC499FAR"], ["CC499WAY"]), /2 rows would go, 3 expected/);
    assert.deepEqual(await mine(), before);

    await c.query(filled(2, ["CC499FAR"], ["CC499WAY"]));
    assert.deepEqual(await numbers(), ["MANY", "NONE", "OTHER", "WAIT", "WAY"], "EVEN and FAR are gone");
    assert.equal((await mine()).length, before.length - 2, "no keyed row went");
    const anon = await c.query("SELECT has_table_privilege('anon', 'public.fix1298_old_rows', 'SELECT') AS can");
    assert.equal(anon.rows[0].can, false);
    await refuses(filled(2, ["CC499FAR"], ["CC499WAY"]), /this has run/);

    await c.query(REVERT);
    assert.deepEqual(await mine(), before, "every column, id and updated_at too");
    await refuses(REVERT, /2 of the rows are there already/);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
