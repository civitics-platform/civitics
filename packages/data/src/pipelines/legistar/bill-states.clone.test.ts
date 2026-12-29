/**
 * cc-521: the re-read's two statements on the clone, inside one transaction that
 * is rolled back. It writes its own rows and reads only those.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openClone } from "../../__tests__/lib/clone-db";
import { readStates, writeStates } from "./bill-states";

const SOURCE = "legistar:cc521-test:matter";

test("on the clone: a bill's state and word are written where either differs, its other keys stay, and another city's bill is not touched", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const { rows } = await c.query(
      `INSERT INTO public.proposals (type, status, title, jurisdiction_id, metadata)
       SELECT 'resolution', v.status::public.proposal_status, v.title, (SELECT id FROM public.jurisdictions LIMIT 1), v.metadata::jsonb
         FROM (VALUES ('introduced', 'a', '{"legistar_client":"cc521","kept":1}'), ('enacted', 'b', '{"legistar_client":"cc521","legistar_status":"Passed"}'),
                      ('vetoed', 'c', '{"legistar_client":"cc521"}'), ('introduced', 'd', '{"legistar_client":"another"}')) AS v(status, title, metadata)
       RETURNING id, title`);
    const id = Object.fromEntries((rows as Array<{ id: string; title: string }>).map((r) => [r.title, r.id])) as Record<"a" | "b" | "c" | "d", string>;
    for (const [i, title] of (["a", "b", "c", "d"] as const).entries()) await c.query("INSERT INTO public.external_source_refs (source, external_id, entity_type, entity_id) VALUES ($1, $2, 'proposal', $3)", [SOURCE, String(i + 1), id[title]]);

    const read = async () => (await readStates(c, SOURCE)).sort((x, y) => x.matter - y.matter).map((r) => [r.matter, r.id, r.client, r.status, r.word]);
    assert.deepEqual(await read(), [[1, id.a, "cc521", "introduced", null], [2, id.b, "cc521", "enacted", "Passed"], [3, id.c, "cc521", "vetoed", null], [4, id.d, "another", "introduced", null]]);

    const want = [{ id: id.a, status: "enacted", word: "Adopted" }, { id: id.b, status: "enacted", word: "Passed" }, { id: id.c, status: "failed", word: "Did Not Pass" }, { id: id.d, status: "enacted", word: "Adopted" }];
    assert.equal(await writeStates(c, "cc521", want), 2, "the one that stands, and the other city's, are left");
    assert.deepEqual((await read()).map((r) => r.slice(3)), [["enacted", "Adopted"], ["enacted", "Passed"], ["failed", "Did Not Pass"], ["introduced", null]]);
    assert.equal((await c.query("SELECT metadata->>'kept' AS kept FROM public.proposals WHERE id = $1", [id.a])).rows[0].kept, "1");
    assert.equal(await writeStates(c, "cc521", want), 0);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
});
