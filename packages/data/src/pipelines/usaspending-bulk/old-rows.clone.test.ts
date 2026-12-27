/**
 * cc-499 D, cc-503 C — the old rows' read, delete and revert on the migrated clone,
 * on rows this test plants, inside a transaction that is rolled back. It takes the
 * clone as it is between loads: none of its real keyed rows has amount_basis, so
 * none of its real old rows may go. If one may, the test says so and stops.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/usaspending-bulk/old-rows.clone.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openClone } from "../../__tests__/lib/clone-db";
import { DELETE, READ, REVERT, rule } from "./old-rows-files";

test("the rule on planted rows, in two passes: what goes, what stays, every refusal, and the revert puts both passes back whole", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  const { parseRead, sortRows, fillDelete } = await rule();
  try {
    await c.query("BEGIN");
    const read = async () => {
      const lines = (await c.query<{ line: unknown }>(READ.split(";\n")[1]!)).rows.map((r) => JSON.stringify(r.line)).join("\n");
      return parseRead(lines) as Array<{ number: string; class: string; key: string }>;
    };
    const GO = ["twin", "twin, over 25 % apart", "renamed"];
    if ((await read()).some((r) => GO.includes(r.class))) return t.skip("the clone holds a load: its own old rows have twins");

    const [agency, other] = (await c.query<{ id: string }>("SELECT id FROM public.agencies ORDER BY id LIMIT 2")).rows.map((r) => r.id) as [string, string];
    const [a, b] = (await c.query<{ id: string }>("SELECT id FROM public.financial_entities ORDER BY id LIMIT 2")).rows.map((r) => r.id) as [string, string];
    const planted: string[] = [];
    const plant = async (key: string, to: string, dollars: number, labelled: boolean | null, from = agency) => planted.push(key) && c.query(
      `INSERT INTO public.financial_relationships (relationship_type, from_type, from_id, to_type, to_id, amount_cents, occurred_at, usaspending_award_id, metadata)
       VALUES ('contract', 'agency', $1, 'financial_entity', $2, $3, '2026-04-23', $4, $5)`,
      [from, to, dollars * 100, key, { source: "usaspending", ...(labelled ? { amount_basis: "sum", as_of: "2026-04-23" } : {}) }],
    );
    const keyed = (n: string, parent = "-NONE-", kind = "AWD") => `CONT_${kind}_CC503${n}_9700${kind === "AWD" ? `_${parent}_9700` : ""}`;
    await plant("CC503EVEN", a, 100, null);   await plant(keyed("EVEN"), a, 110, true, other);  // a twin, under another agency
    await plant("CC503IDV", a, 100, null);    await plant(keyed("IDV", "", "IDV"), a, 80, true); // 25 % exactly, on an ordering vehicle
    await plant("CC503FAR", a, 100, null);    await plant(keyed("FAR"), a, 300, true);          // far apart, and the record agrees
    await plant("CC503WAY", a, 900, null);    await plant(keyed("WAY"), a, 100, true);          // far apart, and it does not
    await plant("CC503NAME", a, 100, null);   await plant(keyed("NAME"), b, 199, true);         // a new name, under double
    await plant("CC503GREW", a, 100, null);   await plant(keyed("GREW"), b, 201, true);         // another company, over double
    await plant("CC503LATER", a, 100, null);  await plant(keyed("LATER"), a, 1, false);         // not reached yet
    await plant("CC503OTHERS", a, 100, null); await plant(keyed("OTHERS"), b, 100, true); await plant(keyed("OTHERS", "X"), b, 100, true);
    await plant("CC503MANY", a, 100, null);   await plant(keyed("MANY"), a, 100, true); await plant(keyed("MANY", "X"), a, 100, true);
    await plant("CC503NONE", a, 100, null);
    await plant(keyed("NONEX"), a, 100, true); // a longer number that begins the same
    const mine = async () => (await c.query<{ r: unknown }>("SELECT to_jsonb(fr) AS r FROM public.financial_relationships fr WHERE usaspending_award_id = ANY($1::text[]) ORDER BY usaspending_award_id", [planted])).rows.map((x) => JSON.stringify(x.r));
    const numbers = async () => (await c.query<{ k: string }>("SELECT usaspending_award_id AS k FROM public.financial_relationships WHERE usaspending_award_id = ANY($1::text[]) ORDER BY 1", [planted.filter((k) => k.startsWith("CC503"))])).rows.map((x) => x.k.slice(5));

    const classes = async () => Object.fromEntries((await read()).filter((r) => r.number.startsWith("CC503")).map((r) => [r.number.slice(5), r.class]));
    assert.deepEqual(await classes(), {
      EVEN: "twin", IDV: "twin", FAR: "twin, over 25 % apart", WAY: "twin, over 25 % apart", NAME: "renamed", GREW: "another company",
      LATER: "keyed row not reached", OTHERS: "several other awards", MANY: "several of the company", NONE: "no keyed row",
    });
    const before = await mine();
    const records = new Map([[keyed("FAR"), 31_000], [keyed("WAY"), 90_000], [keyed("NAME"), 19_900], [keyed("LATER"), 10_000]]);
    const copy = async (yes: string[]) => fillDelete(DELETE, sortRows(await read(), records, new Set(yes))) as string;

    const refuses = async (sql: string, why: RegExp) => {
      await c.query("SAVEPOINT s");
      await assert.rejects(c.query(sql), why);
      await c.query("ROLLBACK TO SAVEPOINT s");
    };
    const good = await copy(["CC503NAME"]);
    const change = (from: string, to: string) => { assert.ok(good.includes(from), from); return good.replace(from, to); };
    await refuses(DELETE, /c_expected is not filled in/);
    await refuses(change("ARRAY['CC503WAY']", "ARRAY[]"), /in no list: CC503WAY, twin, over 25 % apart \(\$900, keyed \$100\)/);
    await refuses(change("ARRAY['CC503WAY']", "ARRAY['CC503WAY', 'CC503EVEN']"), /no pair of that kind, or in two lists: CC503EVEN \(c_keep\)/);
    await refuses(change("ARRAY['CC503WAY']", "ARRAY['CC503WAY', 'CC503FAR']"), /in two lists: CC503FAR \(c_keep\), CC503FAR \(c_take\)/);
    await refuses(change('\'{"CC503NAME":19900}\'', '\'{"CC503NAME":19900,"CC503GREW":20100}\''), /no pair of that kind, or in two lists: CC503GREW \(c_renamed\)/);
    await refuses(change('"CC503FAR":31000', '"CC503FAR":32000'), /over 5 % from USASpending's record: CC503FAR \(keyed \$300, record \$320\)/);
    await refuses(change("integer := 4;", "integer := 5;"), /4 rows would go, 5 expected/);
    assert.deepEqual(await mine(), before);

    // The first pass.
    await c.query(good);
    assert.deepEqual(await numbers(), ["GREW", "LATER", "MANY", "NONE", "OTHERS", "WAY"]);
    assert.equal((await mine()).length, before.length - 4, "no keyed row went");
    const can = await c.query("SELECT has_table_privilege('anon', 'public.fix1298_old_rows', 'SELECT') AS anon, has_table_privilege('service_role', 'public.fix1298_old_rows', 'SELECT') AS service");
    assert.deepEqual(can.rows[0], { anon: false, service: false });
    await refuses(good, /no pair of that kind/);

    // The load goes on and reaches another; a second pass takes that one and leaves the first pass's copy alone.
    await c.query("UPDATE public.financial_relationships SET metadata = metadata || '{\"amount_basis\":\"sum\"}', amount_cents = 10000 WHERE usaspending_award_id = $1", [keyed("LATER")]);
    const second = await copy([]);
    assert.ok(second.includes("integer := 1;"));
    await c.query(second);
    assert.deepEqual(await numbers(), ["GREW", "MANY", "NONE", "OTHERS", "WAY"]);
    assert.equal((await c.query("SELECT count(*)::int AS n FROM public.fix1298_old_rows")).rows[0].n, 5);

    // Both passes back. Then the same rows do not go again over a copy that holds them.
    await c.query(REVERT);
    const after = await mine();
    const old = (l: string[]) => l.filter((r) => /"usaspending_award_id":"CC503/.test(r));
    assert.deepEqual(old(after), old(before), "every column, id and updated_at too");
    await refuses(REVERT, /5 of the rows are there already/);
    await refuses(await copy(["CC503NAME"]), /5 of the rows are in public\.fix1298_old_rows already: they were put back/);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
