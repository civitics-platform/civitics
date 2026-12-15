/**
 * FIX-1259 — upsertTags must hand bulkUpsert the provenance guard.
 *
 * entity_tags' conflict key is (entity_type, entity_id, tag, tag_category) and
 * carries no generated_by, so without a predicate the rule tagger's DO UPDATE
 * rewrote an ai row as 'rule' (cc-176 §5.7; prod 2,126 → 2,075 ai industry
 * rows across two tails, cc-180 read 4). The builder's own tests pin the SQL
 * shape; this pins that the ONE function all three rule taggers write through
 * actually asks for it. The behaviour against a real table is proven by
 * `pnpm --filter @civitics/data data:verify:tag-provenance` on the clone.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { upsertTags } from "./rules";

/**
 * Answers the upsert with `rowCount` and the FIX-1517 counts statement (the one
 * SELECT upsertTags issues after it) with `counts`.
 */
function captureClient(rowCount: number, counts = { kept: 0, own: 0, inserted: 0 }) {
  const sql: string[] = [];
  const client = {
    query: async (text: string) => {
      sql.push(text);
      if (/^\s*SELECT/.test(text)) return { rows: [counts], rowCount: 1 };
      return { rows: [], rowCount };
    },
  };
  return { client: client as unknown as Client, sql };
}

const tag = (entity_id: string, t: string) => ({
  entity_type: "financial_entity" as const,
  entity_id,
  tag: t,
  tag_category: "industry",
  display_label: t,
  display_icon: null,
  visibility: "primary" as const,
  generated_by: "rule" as const,
  confidence: 0.85,
  pipeline_version: "v1",
  metadata: { naics_code: "541512" },
});

const TWO = [tag("00000000-0000-4000-8000-000000000001", "tech"),
             tag("00000000-0000-4000-8000-000000000002", "defense")];

// FIX-1517 changed this case knowingly: the statement used to END at the
// provenance guard. It now carries the guard AND the skip of unchanged rows, in
// that order, and the skip covers exactly the seven columns it SETs.
test("upsertTags only overwrites rows whose generated_by matches, and only when a written column differs", async () => {
  const { client, sql } = captureClient(2);
  await upsertTags(client, TWO);
  assert.deepEqual(
    sql.map((s) => s.trim().split(/\s+/)[0]),
    ["INSERT", "DROP", "INSERT", "ANALYZE", "SELECT"],
    "the upsert, then (called alone) the FIX-1517 staging of its keys and the counts",
  );
  const differs = ["display_label", "display_icon", "visibility", "generated_by", "confidence", "pipeline_version", "metadata"]
    .map((c) => `"entity_tags"\\."${c}" IS DISTINCT FROM EXCLUDED\\."${c}"`)
    .join(" OR ");
  assert.match(
    sql[0]!,
    new RegExp(
      String.raw`ON CONFLICT \("entity_type", "entity_id", "tag", "tag_category"\) DO UPDATE SET .* ` +
        String.raw`WHERE \("entity_tags"\."generated_by" IS NOT DISTINCT FROM EXCLUDED\."generated_by"\) ` +
        `AND \\(${differs}\\)$`,
    ),
  );
  assert.match(sql[4]!, /^\s*SELECT /);
});

// FIX-1273 — the kept count leaves the function, so the rule tagger can stamp it
// into data_sync_log instead of only printing it to the GHA log. FIX-1517 changed
// these cases knowingly: kept is COUNTED from the table, because with unchanged
// rows skipped the server's shortfall is kept + unchanged.
test("upsertTags counts kept: 1 written, 1 kept as another writer's", async () => {
  const { client } = captureClient(1, { kept: 1, own: 1, inserted: 1 });
  assert.deepEqual(await upsertTags(client, TWO), {
    upserted: 2, kept: 1, written_inserted: 1, written_updated: 0, unchanged: 0,
  });
});

test("wrong-but-green twin: two unchanged rows are not kept, though the server wrote 0 of 2", async () => {
  // `upserted − changed` would read kept 2 here — the FIX-1273 derivation.
  const { client } = captureClient(0, { kept: 0, own: 2, inserted: 0 });
  assert.deepEqual(await upsertTags(client, TWO), {
    upserted: 2, kept: 0, written_inserted: 0, written_updated: 0, unchanged: 2,
  });
});

test("upsertTags reports kept 0 when the server wrote every row: one insert, one update", async () => {
  const { client } = captureClient(2, { kept: 0, own: 2, inserted: 1 });
  assert.deepEqual(await upsertTags(client, TWO), {
    upserted: 2, kept: 0, written_inserted: 1, written_updated: 1, unchanged: 0,
  });
});

test("upsertTags on an empty set writes nothing and keeps nothing", async () => {
  const { client, sql } = captureClient(0);
  assert.deepEqual(await upsertTags(client, []), {
    upserted: 0, kept: 0, written_inserted: 0, written_updated: 0, unchanged: 0,
  });
  assert.equal(sql.length, 0);
});
