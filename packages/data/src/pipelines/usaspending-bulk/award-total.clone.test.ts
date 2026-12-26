/**
 * FIX-1298 — applyAwards against the migrated clone, inside a transaction that is
 * rolled back: the real statements, the unique index and the triggers.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/usaspending-bulk/award-total.clone.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import { openClone } from "../../__tests__/lib/clone-db";
import { applyAwards, type AwardInput } from "./writer";

const KEY = "CONT_AWD_CC497TEST";

test("one row an award: the total over the payment, the newer over the older, zero never added", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const agencyId = (await c.query<{ id: string }>("SELECT id FROM public.agencies ORDER BY id LIMIT 1")).rows[0]!.id;
    const award = (n: number, over: Partial<AwardInput> = {}): AwardInput => ({
      agencyId, recipientName: "Cc497 Test Recipient Inc", relationshipType: "contract", amountCents: 5_000,
      amountBasis: "running_total", checked: true, asOf: "2026-06-01", usaspendingAwardId: `${KEY}_${n}`,
      naicsCode: "336411", cfdaNumber: null, ...over,
    });
    const run = (batch: AwardInput[], onlyStored = false) => applyAwards(c, batch, { onlyStored });
    const row = async (n: number) => (await c.query(
      "SELECT amount_cents::text AS cents, occurred_at::text AS day, metadata FROM public.financial_relationships WHERE usaspending_award_id = $1",
      [`${KEY}_${n}`],
    )).rows[0];

    const first = await run([award(1), award(2, { amountCents: 0 }), award(3, { amountCents: -700 })]);
    assert.deepEqual([first.sent, first.added, first.changed, first.notAdded, first.failed], [1, 1, 1, 2, 0]);
    assert.deepEqual(await row(1), {
      cents: "5000", day: "2026-06-01",
      metadata: { source: "usaspending", naics_code: "336411", amount_basis: "running_total", as_of: "2026-06-01" },
    });
    assert.equal(await row(2), undefined);

    const again = await run([award(1)]);
    assert.deepEqual([again.sent, again.unchanged], [0, 1], "an equal row is not sent");

    const older = await run([award(1, { amountCents: 9_900, asOf: "2025-01-01" })]);
    assert.deepEqual([older.sent, older.leftNewer], [0, 1]);

    // A row from before the repair: one payment, no amount_basis, and a later date.
    await c.query(
      `UPDATE public.financial_relationships SET amount_cents = 7, occurred_at = '2027-01-01', metadata = '{"source":"usaspending"}'
        WHERE usaspending_award_id = $1`, [`${KEY}_1`]);
    const repaired = await run([award(1, { amountCents: 0, amountBasis: "sum" })]);
    assert.deepEqual([repaired.sent, repaired.added, repaired.changed], [1, 0, 1]);
    const fixed = await row(1);
    assert.deepEqual([fixed.cents, fixed.day, fixed.metadata.amount_basis], ["0", "2026-06-01", "sum"], "a stored row is updated to zero");

    const only = await run([award(1, { asOf: "2026-07-01" }), award(4)], true);
    assert.deepEqual([only.sent, only.added, only.notStored], [1, 0, 1]);
    assert.equal(await row(4), undefined, "--only-stored adds none");
    const made = await c.query("SELECT count(*)::int AS n FROM public.financial_entities WHERE display_name = 'Cc497 Test Recipient Inc'");
    assert.equal(made.rows[0].n, 1, "one recipient, however many batches name it");
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
