/**
 * The clone cases of prod-session-claimant.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { cloneDsn, openClone } from "./lib/clone-db";

const HEAVY = process.env["CIVITICS_DB_HEAVY_TESTS"] === "1";
const GUC = "civitics.prod_session_claimant";

// ---------------------------------------------------------------------------
// Behavioural — skipped without a DB, and without CIVITICS_DB_HEAVY_TESTS=1.
// ---------------------------------------------------------------------------

type State = {
  held: boolean; defer: boolean; claimant: string | null; claimant_bypass: boolean; reason_text: string;
};

async function state(c: Client): Promise<State> {
  const r = await c.query<{ s: State }>("SELECT public.prod_session_state() AS s");
  return r.rows[0]!.s;
}

async function lastRow(c: Client, since: string) {
  const r = await c.query<{ status: string; skip_reason: string | null; mode: string | null; rows: number | null }>(
    `SELECT status, metadata->>'skip_reason' AS skip_reason, metadata->>'mode' AS mode,
            rows_inserted AS rows
       FROM public.data_sync_log
      WHERE pipeline = 'donor_party_rollup_refresh' AND started_at >= $1::timestamptz
      ORDER BY started_at DESC LIMIT 1`, [since]);
  return r.rows[0] ?? null;
}

test("FIX-1213 (i)-(iii): the claimant's own CALL runs; everyone else still defers",
  { timeout: 15 * 60 * 1000 },
  async (t) => {
    if (!HEAVY) {
      t.skip("CIVITICS_DB_HEAVY_TESTS=1 not set — CALLs a guarded procedure twice on the clone");
      return;
    }
    const a = await openClone(t);
    if (!a) return;
    const b = new Client({ connectionString: cloneDsn() });
    const c = new Client({ connectionString: cloneDsn() });
    await b.connect(); await c.connect();

    const orig = await a.query<{ value: unknown }>(
      "SELECT value FROM public.pipeline_state WHERE key = 'donor_party_rollup_watermark'");
    const origWatermark = orig.rows[0]?.value ?? null;
    const cursor = await a.query("SELECT 1 FROM public.pipeline_state WHERE key = 'donor_party_full_rebuild'");
    assert.equal(cursor.rowCount, 0, "a live full-rebuild cursor on the clone would be resumed, not tested");
    let locked = false;
    try {
      // A caught-up crawl, so the un-deferred CALL costs seconds.
      await a.query(`
        INSERT INTO public.pipeline_state (key, value)
        SELECT 'donor_party_rollup_watermark', jsonb_build_object('last_indexed_at', max(updated_at)::text)
          FROM public.financial_relationships
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()`);
      await b.query("SET max_parallel_workers_per_gather = 0"); // local /dev/shm is 64MB

      await a.query("SELECT pg_advisory_lock(hashtext('prod_supervised_session')::bigint)");
      locked = true;

      // (i) no GUC → the defect, reproduced.
      const t1 = (await b.query<{ t: string }>("SELECT clock_timestamp()::text AS t")).rows[0]!.t;
      await b.query("CALL public.refresh_donor_party_rollup_incremental()");
      const r1 = await lastRow(b, t1);
      console.info(`[fix1213 (i)] no GUC: status=${r1?.status} skip_reason=${r1?.skip_reason}`);
      assert.equal(r1?.status, "skipped");
      assert.match(r1?.skip_reason ?? "", /^prod session held:/);

      // (ii) the claimant opts in, as its own statement, in front of the CALL.
      await b.query(`SET ${GUC} = 'fix1213 heavy test'`);
      const sb = await state(b);
      const sc = await state(c);
      console.info(`[fix1213 (ii)] from B: ${JSON.stringify(sb)}`);
      console.info(`[fix1213 (ii)] from C: defer=${sc.defer} claimant=${sc.claimant}`);
      assert.equal(sb.held, true);
      assert.equal(sb.defer, false);
      assert.equal(sb.claimant, "fix1213 heavy test");
      assert.equal(sb.claimant_bypass, true);
      assert.equal(sb.reason_text, "prod session held by this claimant: fix1213 heavy test");
      assert.equal(sc.held, true);
      assert.equal(sc.defer, true, "a bystander must still defer");
      assert.equal(sc.claimant, null);
      assert.equal(sc.claimant_bypass, false);

      const t2 = (await b.query<{ t: string }>("SELECT clock_timestamp()::text AS t")).rows[0]!.t;
      await b.query("CALL public.refresh_donor_party_rollup_incremental()");
      const r2 = await lastRow(b, t2);
      console.info(`[fix1213 (ii)] with GUC: status=${r2?.status} mode=${r2?.mode} rows=${r2?.rows}`);
      assert.notEqual(r2?.status, "skipped", "the claimant's own CALL must run");
      assert.equal(r2?.status, "complete");
      assert.equal(r2?.mode, "crawl");

      // (iii) GUC set, no lock → nothing to bypass.
      await a.query("SELECT pg_advisory_unlock(hashtext('prod_supervised_session')::bigint)");
      locked = false;
      const s3 = await state(b);
      console.info(`[fix1213 (iii)] GUC, no lock: held=${s3.held} defer=${s3.defer} bypass=${s3.claimant_bypass}`);
      assert.equal(s3.held, false);
      assert.equal(s3.defer, false);
      assert.equal(s3.claimant_bypass, false);
      assert.equal(s3.reason_text, "clear");
    } finally {
      if (locked) await a.query("SELECT pg_advisory_unlock(hashtext('prod_supervised_session')::bigint)").catch(() => {});
      if (origWatermark === null) {
        await a.query("DELETE FROM public.pipeline_state WHERE key = 'donor_party_rollup_watermark'");
      } else {
        await a.query(
          `UPDATE public.pipeline_state SET value = $1::jsonb, updated_at = clock_timestamp()
            WHERE key = 'donor_party_rollup_watermark'`, [JSON.stringify(origWatermark)]);
      }
      await a.end(); await b.end(); await c.end();
    }
  });
