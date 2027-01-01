/**
 * cc-517 F (FIX-1563) — the write of a plan, on the clone (CIVITICS_CLONE_TESTS=1),
 * in one transaction that is rolled back. It applies the migration first, so it
 * runs whether or not the clone holds the tables. Its rows are state ZZ's.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { openClone } from "../../__tests__/lib/clone-db";
import { read } from "../../__tests__/lib/migration-text";
import { applySwitch, APPLY_SWITCH_KEY } from "./index";
import type { DonorRow, TotalsRow } from "./plan";
import { countOf, readOfficials, readStored, writePlan } from "./store";

const FILE = read(join(__dirname, "..", "..", "..", "..", "..", "supabase", "migrations", "20270101001000_fix1563_state_campaign_money.sql"));

test("clone: a plan is written, a second time nothing is, a new one replaces it, another state's rows stay", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL lock_timeout = '10s'");
    await c.query(FILE);
    const [a, b] = (await c.query("SELECT id::text FROM public.officials ORDER BY id LIMIT 2")).rows.map((r) => r.id as string) as [string, string];
    const total = (official_id: string, state: string, over: Partial<TotalsRow> = {}): TotalsRow => ({
      official_id, state, cycle: 2026, committees: [{ id: 1, name: "Friends of \"Example\"\\", status: "A" }], state_total_cents: 17_477_329_800, contributions_cents: 1, transfers_in_cents: 2, loans_cents: 3,
      other_receipts_cents: 4, not_itemized_cents: 5, in_kind_cents: 6, in_kind_not_itemized_cents: 7, own_gifts_cents: 8, own_loans_cents: 9, named_donors: 2, reports_through: null,
      notices: 0, notices_cents: 0, notices_in_kind_cents: 0, itemized_agrees: true, file_date: "2026-12-28", ...over,
    });
    const donor = (official_id: string, state: string, rank: number, name: string): DonorRow => ({ official_id, state, cycle: 2026, rank, donor: name, kind: "person", amount_cents: 100, gifts: 1 });
    const zz = { totals: [total(a, "ZZ"), total(b, "ZZ")], donors: [donor(a, "ZZ", 1, "Exámple, Pat"), donor(a, "ZZ", 2, "O'Example, Sam"), donor(b, "ZZ", 1, "Example, Lou")] };
    await writePlan(c, "ZY", { totals: [total(a, "ZY")], donors: [donor(a, "ZY", 1, "Other, State")] });

    const none = { add: 0, change: 0, gone: 0 };
    assert.deepEqual(countOf(await writePlan(c, "ZZ", zz)), { totals: { ...none, add: 2 }, donors: { ...none, add: 3 } });
    const xmin = async () => (await c.query("SELECT string_agg(ctid::text, ' ' ORDER BY official_id, cycle, rank) AS s FROM public.state_campaign_donors WHERE state = 'ZZ'")).rows[0].s;
    const before = await xmin();
    assert.deepEqual(countOf(await writePlan(c, "ZZ", zz)), { totals: none, donors: none });
    assert.equal(await xmin(), before, "no row moved");

    const next = { totals: [total(a, "ZZ", { reports_through: "2026-12-31", itemized_agrees: false })], donors: [donor(a, "ZZ", 1, "Exámple, Pat"), donor(a, "ZZ", 2, "New, One"), donor(a, "ZZ", 3, "O'Example, Sam")] };
    assert.deepEqual(countOf(await writePlan(c, "ZZ", next)), { totals: { add: 0, change: 1, gone: 1 }, donors: { add: 1, change: 1, gone: 1 } });
    const now = (await readStored(c, "ZZ"))!;
    assert.deepEqual(now.totals, next.totals);
    assert.deepEqual(now.donors.sort((x, y) => x.rank - y.rank), next.donors);
    assert.equal((await readStored(c, "ZY"))!.donors.length, 1);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
});

test("clone: our Illinois officials all have an office; the switch is on at exactly {\"enabled\": true}", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    const officials = await readOfficials(c, "Illinois");
    assert.equal(officials.filter((o) => o.office === "Governor").length, 1);
    assert.ok(officials.length >= 160 && officials.every((o) => o.office === "Governor" || /^\d+$/.test(o.district)), `${officials.length} officials`);
    await c.query("BEGIN");
    for (const [value, on] of [[undefined, false], [{ enabled: true }, true], [{ enabled: false }, false], [{ enabled: true, by: "hand" }, false]] as const) {
      await c.query("DELETE FROM public.pipeline_state WHERE key = $1", [APPLY_SWITCH_KEY]);
      if (value) await c.query("INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb)", [APPLY_SWITCH_KEY, JSON.stringify(value)]);
      assert.equal((await applySwitch(c)).on, on, JSON.stringify(value));
    }
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
});
