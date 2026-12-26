/**
 * The clone cases of pre-vote-timing-merge.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { openClone } from "../../__tests__/lib/clone-db";

const HEAVY = process.env["CIVITICS_DB_HEAVY_TESTS"] === "1";

// ---------------------------------------------------------------------------
// (ii) Behavioural — skipped without a DB, and without CIVITICS_DB_HEAVY_TESTS=1.
// ---------------------------------------------------------------------------

const CAT_COUNT = `
  SELECT count(*)::bigint AS n FROM public.entity_tags
   WHERE entity_type='financial_entity' AND generated_by='rule' AND tag_category='internal'`;

async function scalar(c: Client, sql: string, params: unknown[] = []): Promise<bigint> {
  const r = await c.query<{ n: string }>(sql, params as never[]);
  return BigInt(r.rows[0]?.["n"] ?? "0");
}

test("FIX-1178 (a): the merge converges, strands nothing, and refuses a shrink", async (t) => {
  if (!HEAVY) {
    t.skip("CIVITICS_DB_HEAVY_TESTS=1 not set — this runs the FR x votes scan 3x (tens of seconds)");
    return;
  }
  const c = await openClone(t);
  if (!c) return;

  const t0 = Date.now();
  try {
    await c.query("BEGIN");

    // ── (b) the fixtures, planted BEFORE the first pass ───────────────────
    // A real entity that IS in the desired set, so it is a "stayer".
    const stayer = await c.query<{ entity_id: string; id: string }>(`
      SELECT entity_id, id FROM public.entity_tags
       WHERE entity_type='financial_entity' AND generated_by='rule'
         AND tag_category='internal' AND tag='pre_vote_timing'
       LIMIT 1`);
    const stayerEntity = stayer.rows[0]?.["entity_id"];
    const stayerRowId = stayer.rows[0]?.["id"];
    assert.ok(stayerEntity, "no existing pre_vote_timing row to use as the stayer fixture");

    // A FOREIGN category row for that same real entity: rule + industry. The
    // merge must not touch it — it belongs to tagFinancialEntities().
    await c.query(
      `INSERT INTO public.entity_tags
         (entity_type, entity_id, tag, tag_category, display_label, visibility, generated_by, confidence)
       VALUES ('financial_entity', $1, 'fix1178_probe_industry', 'industry', 'Probe', 'internal', 'rule', 1.0)`,
      [stayerEntity],
    );

    // An internal/rule row for an entity that CANNOT be in the desired set.
    const orphan = await c.query<{ id: string }>(
      `INSERT INTO public.entity_tags
         (entity_type, entity_id, tag, tag_category, display_label, visibility, generated_by, confidence)
       VALUES ('financial_entity', gen_random_uuid(), 'pre_vote_timing', 'internal', 'Pre-Vote Timing', 'internal', 'rule', 1.0)
       RETURNING id`,
      [],
    );
    const orphanId = orphan.rows[0]?.["id"];
    assert.ok(orphanId, "orphan fixture did not insert");

    // ── (a) the first pass ────────────────────────────────────────────────
    const n1 = await scalar(c, "SELECT public.rebuild_pre_vote_timing_tags_scan()::bigint AS n");
    const d1 = await scalar(c, "SELECT public.rebuild_pre_vote_timing_tags_delete()::bigint AS n");
    const i1 = await scalar(c, "SELECT public.rebuild_pre_vote_timing_tags_insert()::bigint AS n");
    assert.ok(n1 > 0n, "the desired set must not be empty on a clone with data");

    // The category is now EXACTLY the desired set. This is the strand-proof
    // as an assertion rather than an argument.
    const after = await scalar(c, CAT_COUNT);
    assert.equal(after, n1, `category should equal |desired| (${n1}) but is ${after}`);

    // The planted orphan had no partner in pvt_desired, so it is gone.
    assert.ok(d1 >= 1n, `the orphan alone should have been deleted; d1=${d1}`);
    const orphanLeft = await scalar(
      c,
      "SELECT count(*)::bigint AS n FROM public.entity_tags WHERE id = $1",
      [orphanId],
    );
    assert.equal(orphanLeft, 0n, "the orphan internal/rule row survived the DELETE");

    // The foreign-category row is untouched.
    const probeLeft = await scalar(
      c,
      `SELECT count(*)::bigint AS n FROM public.entity_tags
        WHERE entity_type='financial_entity' AND entity_id=$1 AND tag='fix1178_probe_industry'`,
      [stayerEntity],
    );
    assert.equal(probeLeft, 1n, "the merge deleted a row from a category it does not own");

    // The stayer kept its ORIGINAL row — it was spared, not deleted and
    // reinserted. This is the whole point: a new id would mean a new heap
    // tuple and a fresh index entry in every index.
    const stayerSame = await scalar(
      c,
      "SELECT count(*)::bigint AS n FROM public.entity_tags WHERE id = $1",
      [stayerRowId],
    );
    assert.equal(stayerSame, 1n, "the stayer's row id changed — it was rewritten, not merged");

    // ── (c) the second pass moves nothing ─────────────────────────────────
    await c.query("SELECT public.rebuild_pre_vote_timing_tags_scan()");
    const d2 = await scalar(c, "SELECT public.rebuild_pre_vote_timing_tags_delete()::bigint AS n");
    const i2 = await scalar(c, "SELECT public.rebuild_pre_vote_timing_tags_insert()::bigint AS n");
    assert.equal(d2, 0n, "a second pass deleted rows — the DELETE predicate is not idempotent");
    assert.equal(i2, 0n, "a second pass inserted rows — the anti-join is not idempotent");

    // ── (d) the shrink guard ──────────────────────────────────────────────
    // An emptied desired set is the wrong-but-green shape: today's rewrite
    // would DELETE the whole category and report success.
    await c.query("SAVEPOINT guard_probe");
    await c.query("DELETE FROM pg_temp.pvt_desired");
    await assert.rejects(
      () => c.query("SELECT public.rebuild_pre_vote_timing_tags_delete()"),
      /refusing a shrink past 50/,
      "an empty desired set must RAISE, not delete the category",
    );
    await c.query("ROLLBACK TO SAVEPOINT guard_probe");

    console.info(
      `[fix1178a] behavioural half: desired=${n1} d1=${d1} i1=${i1} d2=${d2} i2=${i2} ` +
        `wall=${((Date.now() - t0) / 1000).toFixed(1)}s`,
    );
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end().catch(() => {});
  }
});

test("FIX-1178 (a): _delete without a desired set errors loudly rather than returning 0", async (t) => {
  if (!HEAVY) {
    t.skip("CIVITICS_DB_HEAVY_TESTS=1 not set");
    return;
  }
  const c = await openClone(t);
  if (!c) return;
  try {
    // A fresh transaction, so pg_temp.pvt_desired does not exist. Calling the
    // halves out of order must be a 42P01, never a silent no-op that would
    // delete the whole category (v_des would read as 0).
    await c.query("BEGIN");
    await assert.rejects(
      () => c.query("SELECT public.rebuild_pre_vote_timing_tags_delete()"),
      /pvt_desired/,
      "out-of-order call must name the missing temp table",
    );
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end().catch(() => {});
  }
});
