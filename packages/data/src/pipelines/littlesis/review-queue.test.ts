/**
 * FIX-1605 (cc-548) — LittleSis's review queue takes a person once.
 *
 * The queue's key is (source, source_entity_id, source_relationship_id), and the
 * last is NULL on a LittleSis row, so the conflict never fired and every weekly
 * run wrote every person again: 518,144 rows for 132,258 people on the clone.
 *
 * And since cc-549 it takes only a person an id points at.
 *
 * Clone (CIVITICS_CLONE_TESTS=1): over people this file makes up, inside one
 * BEGIN … ROLLBACK.
 *
 * Runs via:  tsx --test src/pipelines/littlesis/review-queue.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { openClone } from "../../__tests__/lib/clone-db";
import { QUEUED_REASONS, queueNewPeople, splitQueue } from "./writer";
import type { AmbiguousMatch } from "./expand";

/** No LittleSis id looks like this, so no stored row is one of these people's. */
const key = (n: number): string => `fix-queue-test-${n}`;
const person = (n: number, reason = "name_only"): AmbiguousMatch => ({
  source_entity_id: key(n), source_payload: { id: n, name: `Person ${n}`, primary_ext: "Person" },
  candidate_matches: [{ id: "00000000-0000-4000-8000-000000005480", type: "official", reason: "lone_surname" }], reason,
});

test("cc-549: the queue takes only what an id points at, and the other reasons are counted", () => {
  const source = readFileSync(join(__dirname, "matcher.ts"), "utf8");
  // The matcher queues on an id in one place, queue("…"): a reason added there has to be taken here.
  assert.deepEqual(new Set([...source.matchAll(/\bqueue\("([a-z_]+)"/g)].map((m) => m[1]!)), QUEUED_REASONS);
  const counted = ["lone_surname_first_mismatch", "multi_after_state_and_first_prefix", "multi_after_state_narrow", "multi_canonical_org", "multi_individual_donors", "name_only", "too_many_lastname_hits"];
  for (const reason of counted) assert.ok(source.includes(`"${reason}"`), `the matcher no longer says ${reason}`);

  const run = [...counted, "name_only", "id_two_rows", "name_only", "id_surname_disagrees"].map((reason, n) => person(n, reason));
  const split = splitQueue(run);
  assert.deepEqual(split.queue.map((r) => r.reason), ["id_two_rows", "id_surname_disagrees"]);
  assert.deepEqual(split.counted[0], ["name_only", 3]);
  assert.deepEqual(new Map(split.counted), new Map(counted.map((r) => [r, r === "name_only" ? 3 : 1])));
  assert.deepEqual(splitQueue([]), { queue: [], counted: [] });
});

test("a person is queued once: not by a second run, nor beside a row of another status", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  const stored = async () => (await c.query(
    `SELECT source_entity_id AS who, reason, status, source_relationship_id AS rel FROM public.external_relationships_review_queue
      WHERE source_entity_id LIKE 'fix-queue-test-%' ORDER BY source, source_entity_id, reason`)).rows;
  try {
    await c.query("BEGIN");
    // The rows the old writer left: a NULL key, one person twice, one settled. And EDGAR's own of the same key.
    for (const [source, n, status] of [["littlesis", 1, "pending"], ["littlesis", 1, "pending"], ["littlesis", 2, "rejected"], ["edgar", 3, "pending"]] as const) {
      await c.query(
        `INSERT INTO public.external_relationships_review_queue (source, source_entity_id, source_payload, candidate_matches, reason, status)
         VALUES ($1, $2, '{}', '[]', 'old', $3)`, [source, key(n), status]);
    }
    const before = (await stored()).length;
    assert.equal(before, 4);

    const run = [person(1), person(2), person(3), person(4), person(4)];
    assert.deepEqual(await queueNewPeople(c, run), { inserted: 2, held: 2, failed: 0 });
    const after = await stored();
    assert.equal(after.length, before + 2);
    assert.deepEqual(after.filter((r) => r.reason === "name_only"), [3, 4].map((n) => ({ who: key(n), reason: "name_only", status: "pending", rel: null })));

    assert.deepEqual(await queueNewPeople(c, run), { inserted: 0, held: 4, failed: 0 });
    // A new reason for the same person is not a new person.
    assert.deepEqual(await queueNewPeople(c, [person(4, "id_two_rows")]), { inserted: 0, held: 1, failed: 0 });
    assert.deepEqual(await stored(), after);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
