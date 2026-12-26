/**
 * The clone cases of rollup-industry-labels.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { cloneDsn, openClone } from "./lib/clone-db";

const HEAVY = process.env["CIVITICS_DB_HEAVY_TESTS"] === "1";

// ---------------------------------------------------------------------------
// (i)-(ii) behavioural, local clone
// ---------------------------------------------------------------------------

async function connect(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (!HEAVY) {
    t.skip("set CIVITICS_DB_HEAVY_TESTS=1 to run against the local clone");
    return null;
  }
  const c = await openClone(t);
  if (!c) return null;
  return c;
}

type Row = { tag: string | null; label: string | null; rank: number; total: string; tx: string };

async function rows(c: Client, donor: string): Promise<{ odr: Row[]; dpr: Row[] }> {
  const odr = await c.query<Row>(
    `SELECT industry_tag AS tag, industry_label AS label, rank, total_cents::text AS total, tx_count::text AS tx
       FROM public.official_donor_rollup_mv
      WHERE donor_id = $1 AND rank <= 200
      ORDER BY official_id, relationship_type, rank`,
    [donor],
  );
  const dpr = await c.query<Row>(
    `SELECT industry_tag AS tag, industry_label AS label, 0 AS rank, total_cents::text AS total, tx_count::text AS tx
       FROM public.donor_party_rollup_mv WHERE donor_id = $1 ORDER BY party_key`,
    [donor],
  );
  return { odr: odr.rows, dpr: dpr.rows };
}

async function pick(c: Client, donor: string): Promise<{ tag: string | null; label: string | null }> {
  const r = await c.query<{ tag: string; display_label: string }>(
    `SELECT tag, display_label FROM public.primary_industry_tag(ARRAY[$1::uuid])`,
    [donor],
  );
  return { tag: r.rows[0]?.tag ?? null, label: r.rows[0]?.display_label ?? null };
}

/** A one-tag donor with rows in BOTH tables, and an industry it does not have. */
async function fixtureDonor(c: Client): Promise<{ donor: string; other: { tag: string; label: string; icon: string | null } }> {
  const d = await c.query<{ donor_id: string; tag: string }>(
    `WITH o AS (SELECT DISTINCT donor_id FROM public.official_donor_rollup_mv
                 WHERE rank <= 200 AND donor_id IS NOT NULL)
     SELECT s.donor_id, et.tag
       FROM public.donor_industry_tag_state s
       JOIN o ON o.donor_id = s.donor_id
       JOIN public.entity_tags et ON et.entity_id = s.donor_id
            AND et.entity_type = 'financial_entity' AND et.tag_category = 'industry'
            AND et.generated_by <> 'curated'
      WHERE s.tag_count = 1
        AND EXISTS (SELECT 1 FROM public.donor_party_rollup_mv p WHERE p.donor_id = s.donor_id)
      ORDER BY s.donor_id
      LIMIT 1`,
  );
  assert.equal(d.rows.length, 1, "no fixture donor on the clone");
  const { donor_id, tag } = d.rows[0]!;
  const o = await c.query<{ tag: string; display_label: string; display_icon: string | null }>(
    `SELECT tag, display_label, display_icon FROM public.entity_tags
      WHERE entity_type = 'financial_entity' AND tag_category = 'industry' AND tag <> $1
      GROUP BY tag, display_label, display_icon ORDER BY count(*) DESC LIMIT 1`,
    [tag],
  );
  const x = o.rows[0]!;
  return { donor: donor_id, other: { tag: x.tag, label: x.display_label, icon: x.display_icon } };
}

function assertLabels(r: { odr: Row[]; dpr: Row[] }, want: { tag: string | null; label: string | null }, what: string) {
  for (const [name, set] of [["official_donor_rollup_mv", r.odr], ["donor_party_rollup_mv", r.dpr]] as const) {
    for (const row of set) {
      assert.equal(row.tag, want.tag, `${what}: ${name}.industry_tag`);
      assert.equal(row.label, want.label, `${what}: ${name}.industry_label`);
    }
  }
}

function assertMoneyUnchanged(before: { odr: Row[]; dpr: Row[] }, after: { odr: Row[]; dpr: Row[] }) {
  const strip = (x: Row[]) => x.map((r) => `${r.rank}|${r.total}|${r.tx}`);
  assert.deepEqual(strip(after.odr), strip(before.odr), "rank / total_cents / tx_count moved in official_donor_rollup_mv");
  assert.deepEqual(strip(after.dpr), strip(before.dpr), "total_cents / tx_count moved in donor_party_rollup_mv");
}

test("(i) the function relabels a donor in both tables, clears a de-tagged one, touches nothing else", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const { donor } = await fixtureDonor(c);
    const counts = async () =>
      (await c.query<{ o: string; d: string }>(
        `SELECT (SELECT count(*) FROM public.official_donor_rollup_mv)::text o,
                (SELECT count(*) FROM public.donor_party_rollup_mv)::text d`,
      )).rows[0]!;
    const n0 = await counts();
    const before = await rows(c, donor);
    console.info(`    fixture donor ${donor}: ${before.odr.length} odr rows, ${before.dpr.length} dpr rows`);

    // Stale both tables' labels, as a tag change the owners never saw would.
    await c.query(`UPDATE public.official_donor_rollup_mv SET industry_tag = 'zz_stale', industry_label = 'Stale'
                    WHERE donor_id = $1 AND rank <= 200`, [donor]);
    await c.query(`UPDATE public.donor_party_rollup_mv SET industry_tag = 'zz_stale', industry_label = 'Stale'
                    WHERE donor_id = $1`, [donor]);

    const r1 = await c.query<{ table_name: string; rows_updated: string }>(
      `SELECT table_name, rows_updated::text FROM public.sync_rollup_industry_labels(ARRAY[$1::uuid])`, [donor]);
    const got = Object.fromEntries(r1.rows.map((r) => [r.table_name, Number(r.rows_updated)]));
    assert.equal(got["official_donor_rollup_mv"], before.odr.length);
    assert.equal(got["donor_party_rollup_mv"], before.dpr.length);
    const after = await rows(c, donor);
    assertLabels(after, await pick(c, donor), "relabelled");
    assertMoneyUnchanged(before, after);

    // Idempotent: a second call updates nothing.
    const r2 = await c.query<{ rows_updated: string }>(
      `SELECT rows_updated::text FROM public.sync_rollup_industry_labels(ARRAY[$1::uuid])`, [donor]);
    assert.deepEqual(r2.rows.map((r) => Number(r.rows_updated)), [0, 0]);

    // A donor whose every industry tag is removed reads NULL labels.
    await c.query(`DELETE FROM public.entity_tags WHERE entity_type = 'financial_entity'
                    AND tag_category = 'industry' AND entity_id = $1`, [donor]);
    await c.query(`SELECT * FROM public.sync_rollup_industry_labels(ARRAY[$1::uuid])`, [donor]);
    assertLabels(await rows(c, donor), { tag: null, label: null }, "de-tagged");

    // rule 116: the hook never adds or removes a row.
    assert.deepEqual(await counts(), n0, "row counts moved");
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});

test("(ii) Path 3 of the real procedure carries a re-pick and a de-tag into both tables", async (t) => {
  const c = await connect(t);
  if (!c) return;

  const call = async (what: string) => {
    await c.query("CALL public.refresh_sector_affinity_from_tag_changes()");
    const s = await c.query<{ status: string; path: string; labels: Record<string, number> | null }>(
      `SELECT status, metadata->>'path' AS path, metadata->'rollup_labels_updated' AS labels
         FROM public.data_sync_log WHERE pipeline = 'sector_affinity_tag_refresh'
        ORDER BY started_at DESC LIMIT 1`,
    );
    const row = s.rows[0]!;
    console.info(`    ${what}: ${row.status} ${row.path} rollup_labels_updated=${JSON.stringify(row.labels)}`);
    return row;
  };

  const { donor, other } = await fixtureDonor(c);
  const saved = await c.query(
    `SELECT * FROM public.entity_tags WHERE entity_type = 'financial_entity'
      AND tag_category = 'industry' AND entity_id = $1`, [donor]);
  const original = await pick(c, donor);
  const before = await rows(c, donor);
  console.info(`    fixture donor ${donor}: ${original.tag} -> ${other.tag}`);
  let inserted: string | null = null;
  try {
    // A curated row outranks any rule or ai row: the pick moves to `other`.
    const ins = await c.query<{ id: string }>(
      `INSERT INTO public.entity_tags (entity_type, entity_id, tag, tag_category, display_label, display_icon,
                                       generated_by, confidence, pipeline_version)
       VALUES ('financial_entity', $1, $2, 'industry', $3, $4, 'curated', 1.0, 'fix1240-test')
       RETURNING id`,
      [donor, other.tag, other.label, other.icon],
    );
    inserted = ins.rows[0]!.id;

    const s1 = await call("re-pick");
    assert.equal(s1.status, "complete");
    assert.equal(s1.path, "targeted");
    // The wrong-but-green line: the pre-FIX-1240 body gets this far, complete.
    const repicked = await rows(c, donor);
    assertLabels(repicked, { tag: other.tag, label: other.label }, "after the re-pick");
    assertMoneyUnchanged(before, repicked);
    assert.ok(s1.labels, "the stamp must carry rollup_labels_updated");

    // De-tag: every industry row gone -> NULL labels in both tables.
    await c.query(`DELETE FROM public.entity_tags WHERE entity_type = 'financial_entity'
                    AND tag_category = 'industry' AND entity_id = $1`, [donor]);
    inserted = null;
    await call("de-tag");
    assertLabels(await rows(c, donor), { tag: null, label: null }, "after the de-tag");
  } finally {
    if (inserted) await c.query(`DELETE FROM public.entity_tags WHERE id = $1`, [inserted]);
    // Put the donor's own rows back exactly, ids and all.
    for (const r of saved.rows as Record<string, unknown>[]) {
      const cols = Object.keys(r);
      await c.query(
        `INSERT INTO public.entity_tags (${cols.join(", ")})
         VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})
         ON CONFLICT (id) DO NOTHING`,
        cols.map((k) => r[k]),
      );
    }
    await call("restore");
    await c.end();
  }
  // Read on a fresh connection: the restore CALL must have put the labels back.
  const c2 = new Client({ connectionString: cloneDsn() });
  await c2.connect();
  try {
    assertLabels(await rows(c2, donor), original, "after the restore");
  } finally {
    await c2.end();
  }
});
