/**
 * cc-499 C — a load taken back, on the migrated clone, inside a transaction that
 * is rolled back: applyAwards writes with an undo file, undoLoad reads it.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/usaspending-bulk/undo.clone.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import * as fs   from "node:fs";
import * as os   from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { openClone } from "../../__tests__/lib/clone-db";
import { UndoFile } from "./undo";
import { applyAwards, FR_COLUMNS, type AwardInput } from "./writer";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lib = (): Promise<any> => import(pathToFileURL(path.join(__dirname, "../../../../../scripts/lib/usaspending-undo.mjs")).href);
const KEYS = Array.from({ length: 6 }, (_, i) => `CONT_AWD_CC499UNDO_${i}`);

test("two runs, one undo: the oldest version comes back, added rows go, and a row changed since is left and named", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  const { undoLoad } = await lib();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usasp-undo-db-"));
  try {
    await c.query("BEGIN");
    const agencyId = (await c.query<{ id: string }>("SELECT id FROM public.agencies ORDER BY id LIMIT 1")).rows[0]!.id;
    const award = (n: number, dollars: number, over: Partial<AwardInput> = {}): AwardInput => ({
      agencyId, recipientName: "Cc499 Undo Recipient Inc", relationshipType: "contract", amountCents: dollars * 100,
      amountBasis: "running_total", checked: true, asOf: "2026-06-01", usaspendingAwardId: KEYS[n]!, naicsCode: "336411", cfdaNumber: null, ...over,
    });
    const file = (run: string) => new UndoFile(dir, { host: "127.0.0.1:54321", category: "contracts", run, archives: ["x"], columns: FR_COLUMNS });
    const rows = async () => (await c.query(
      "SELECT to_jsonb(fr) - 'updated_at' AS r FROM public.financial_relationships fr WHERE usaspending_award_id = ANY($1::text[]) ORDER BY usaspending_award_id", [KEYS],
    )).rows.map((x) => JSON.stringify(x.r));
    const cents = async (n: number) => (await c.query("SELECT amount_cents::text AS v FROM public.financial_relationships WHERE usaspending_award_id = $1", [KEYS[n]])).rows[0]?.v;

    // Before: four rows as the old loader left them. The metadata is what Postgres prints, 1.50 included.
    await applyAwards(c, [0, 1, 2, 3].map((n) => award(n, 7)), { onlyStored: false });
    await c.query(`UPDATE public.financial_relationships SET metadata = '{"source":"usaspending","n":1.50,"b":{"z":1,"a":null}}' WHERE usaspending_award_id = ANY($1::text[])`, [KEYS]);
    const before = await rows();

    // Run one, stopped and resumed. Its last batch reached the file and its statement never went.
    const one = file("2026-12-29T00:00:00.000Z");
    await applyAwards(c, [award(0, 100), award(1, 100), award(2, 100), award(4, 100)], { onlyStored: false, undo: one });
    const lost = { query: async (sql: string, p: unknown[]) => { if (/^\s*INSERT/.test(sql)) throw new Error("killed"); return c.query(sql, p); } } as unknown as typeof c;
    const killed = await applyAwards(lost, [award(3, 100)], { onlyStored: false, undo: one });
    assert.equal(killed.failed, 1);
    one.close();
    const resumed = file("2026-12-29T00:00:00.000Z");
    assert.equal(resumed.path, one.path);
    await applyAwards(c, [award(3, 100), award(5, 100)], { onlyStored: false, undo: resumed });
    resumed.close();
    // Run two writes some of them again, one of them a row run one added.
    const two = file("2026-12-30T00:00:00.000Z");
    await applyAwards(c, [award(0, 200, { asOf: "2026-07-01" }), award(4, 200, { asOf: "2026-07-01" })], { onlyStored: false, undo: two });
    two.close();
    // Something else changes a row, and one the load added.
    await c.query("UPDATE public.financial_relationships SET source_url = 'https://example.org/' WHERE usaspending_award_id = ANY($1::text[])", [[KEYS[2], KEYS[5]]]);
    const loaded = await rows();
    assert.equal(loaded.length, 6);

    const files = [one.path, two.path];
    const dry = await undoLoad(c, files);
    assert.deepEqual(await rows(), loaded, "dry: nothing written");
    const counts = (r: Record<string, unknown>) => [r["put_back"], r["deleted"], r["already"], r["left"], r["left_keys"]];
    // Run two: 0 back to 100, 4 back to 100. Run one: 3; then, for the batch never sent, 3 again; 0 and 1 back, 4 out. 2 and 5 are left.
    assert.deepEqual(counts(dry), [5, 1, 1, 2, [KEYS[2], KEYS[5]]]);
    const done = await undoLoad(c, files, { apply: true });
    assert.deepEqual(counts(done), counts(dry), "the dry run says what the undo does");

    const after = await rows();
    assert.deepEqual([after[0], after[1], after[3]], [before[0], before[1], before[3]], "to the letter, 1.50 and the null included");
    assert.deepEqual([await cents(2), await cents(4), await cents(5)], ["10000", undefined, "10000"], "changed since: left. Added: gone");
    const again = await undoLoad(c, files, { apply: true });
    assert.deepEqual([again.put_back, again.deleted, again.left], [0, 0, 2], "a second time writes nothing");
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
