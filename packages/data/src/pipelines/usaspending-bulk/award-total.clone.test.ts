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

test("A1 (cc-499): a one-payment award that is right is left without a label; with two payments it is labelled", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const [agencyId, otherAgency] = (await c.query<{ id: string }>("SELECT id FROM public.agencies ORDER BY id LIMIT 2")).rows.map((r) => r.id) as [string, string];
    const award = (n: number, over: Partial<AwardInput> = {}): AwardInput => ({
      agencyId, recipientName: "Cc499 Test Recipient Inc", relationshipType: "contract", amountCents: 5_000,
      amountBasis: "running_total", checked: true, onlyBase: true, asOf: "2026-06-01", usaspendingAwardId: `${KEY}_A${n}`,
      naicsCode: "336411", cfdaNumber: null, ...over,
    });
    const run = (...batch: AwardInput[]) => applyAwards(c, batch, { onlyStored: false });
    const row = async (n: number) => (await c.query(
      "SELECT amount_cents::text AS cents, metadata->>'amount_basis' AS basis FROM public.financial_relationships WHERE usaspending_award_id = $1", [`${KEY}_A${n}`],
    )).rows[0];
    // Seven rows as the old loader left them: the right amount, and no label.
    await run(...[1, 2, 3, 4, 5, 6, 7].map((n) => award(n)));
    await c.query("UPDATE public.financial_relationships SET metadata = metadata - 'amount_basis' - 'as_of' WHERE usaspending_award_id = ANY($1::text[])", [[1, 2, 3, 4, 5, 6, 7].map((n) => `${KEY}_A${n}`)]);

    const r = await run(
      award(1),
      award(2, { onlyBase: false }),
      award(3, { amountCents: 6_000 }), award(4, { asOf: "2026-06-02" }), award(5, { agencyId: otherAgency }), award(6, { recipientName: "Cc499 Other Recipient Inc" }),
      award(7, { naicsCode: "541330" }),
    );
    assert.deepEqual([r.rightUnlabelled, r.sent, r.changed], [2, 5, 5]);
    assert.deepEqual(await row(1), { cents: "5000", basis: null }, "left alone");
    assert.deepEqual(await row(2), { cents: "5000", basis: "running_total" }, "two payments: labelled, though right");
    assert.deepEqual(await row(7), { cents: "5000", basis: null }, "the four facts decide, not the NAICS code");
    for (const n of [3, 4, 5, 6]) assert.equal((await row(n)).basis, "running_total", `A${n}: amount, date, agency, recipient`);

    // The labelled one, then the unlabelled one, met by an older year's file and by a newer delta.
    const older = { onlyBase: false, checked: false, amountCents: 100, asOf: "2025-05-05" };
    assert.equal((await run(award(2, older))).leftNewer, 1);
    const newer = { onlyBase: false, amountCents: 9_000, asOf: "2026-09-01" };
    assert.equal((await run(award(1, newer))).changed, 1);
    assert.deepEqual(await row(1), { cents: "9000", basis: "running_total" }, "a second payment labels it");
    assert.equal((await run(award(1, older))).leftNewer, 1, "and now an older file leaves it");
    // Why A1 goes no wider: an unlabelled row has nothing to say to an older file.
    assert.equal((await run(award(7, older))).changed, 1);
    assert.deepEqual(await row(7), { cents: "100", basis: "running_total" });
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
