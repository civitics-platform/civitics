/**
 * The clone cases of homepage-stats-mv.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { openClone } from "./lib/clone-db";

const HEAVY = process.env["CIVITICS_DB_HEAVY_TESTS"] === "1";

// ---------------------------------------------------------------------------
// (i) Behavioural — skipped without a DB, and without CIVITICS_DB_HEAVY_TESTS=1.
// ---------------------------------------------------------------------------

type RunRow = { status: string; metadata: Record<string, unknown> };

async function lastRun(c: Client): Promise<RunRow> {
  const r = await c.query<RunRow>(
    `SELECT status, metadata FROM public.data_sync_log
      WHERE pipeline = 'donor_rollup_refresh' ORDER BY started_at DESC LIMIT 1`);
  return r.rows[0]!;
}

async function mvRefreshedAt(c: Client): Promise<string> {
  const r = await c.query<{ t: string }>(
    "SELECT min(refreshed_at)::text AS t FROM public.official_homepage_stats_mv");
  return r.rows[0]!.t;
}

test("FIX-1145 (i): clone — both bodies agree per official; moved run refreshes + stamps; caught-up run does neither",
  { timeout: 30 * 60 * 1000 },
  async (t) => {
    if (!HEAVY) {
      t.skip("CIVITICS_DB_HEAVY_TESTS=1 not set — one whole-FR aggregate and two bulk CALLs (minutes)");
      return;
    }
    const c = await openClone(t);
    if (!c) return;
    try {
      const def = await c.query<{ d: string }>(
        "SELECT pg_get_viewdef('public.official_homepage_stats_mv'::regclass) AS d");
      if (/financial_relationships/.test(def.rows[0]!.d)) {
        t.skip("20261004190000 not applied locally (the MV still scans FR)");
        return;
      }
      const sweep = await c.query<{ v: Record<string, unknown> | null }>(
        "SELECT value AS v FROM public.pipeline_state WHERE key = 'donor_rollup_bulk_sweep'");
      const cursor = Number(sweep.rows[0]?.v?.["chunk_cursor"] ?? -1);
      assert.ok(cursor < 0, "an in-flight bulk sweep on the clone would be resumed, not tested");

      // ── Equality: the FR-scan body and the rollup body, one snapshot. ──────
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await c.query("SET LOCAL max_parallel_workers_per_gather = 0");
      const eq = await c.query<{ n: string; differing: string }>(`
        WITH fr AS (
          SELECT to_id AS official_id,
                 (COUNT(*) FILTER (WHERE relationship_type = 'donation'))::bigint AS donor_count,
                 (SUM(amount_cents) FILTER (WHERE relationship_type = 'donation' AND amount_cents IS NOT NULL))::bigint AS cents
          FROM public.financial_relationships WHERE to_type = 'official' GROUP BY to_id),
        vc AS (SELECT official_id, COUNT(*)::bigint AS n FROM public.votes GROUP BY official_id)
        SELECT count(*)::text AS n,
               count(*) FILTER (WHERE (COALESCE(vc.n, 0), COALESCE(fr.donor_count, 0), COALESCE(fr.cents, 0))
                                  IS DISTINCT FROM
                                  (COALESCE(vs.total_votes, 0), COALESCE(dt.donor_count, 0), COALESCE(dt.total_cents, 0)))::text AS differing
        FROM public.officials o
        LEFT JOIN vc ON vc.official_id = o.id
        LEFT JOIN fr ON fr.official_id = o.id
        LEFT JOIN public.official_vote_stats vs ON vs.official_id = o.id
        LEFT JOIN public.official_donor_totals dt ON dt.official_id = o.id`);
      await c.query("COMMIT");
      assert.equal(eq.rows[0]!.differing, "0", `${eq.rows[0]!.differing} of ${eq.rows[0]!.n} officials differ`);

      // ── Path A: a run that moves the watermark. ────────────────────────────
      const orig = await c.query<{ v: Record<string, unknown> }>(
        "SELECT value AS v FROM public.pipeline_state WHERE key = 'donor_rollup_watermark'");
      const origWatermark = orig.rows[0]!.v;
      try {
        await c.query(`
          UPDATE public.pipeline_state
             SET value = jsonb_build_object('last_indexed_at', (
               SELECT (max(updated_at) - interval '1 millisecond')::text
               FROM public.financial_relationships
               WHERE relationship_type IN ('donation', 'ie_support', 'ie_oppose')
                 AND from_type = 'financial_entity' AND to_type = 'official'
                 AND updated_at <= public.fr_watermark_horizon()))
           WHERE key = 'donor_rollup_watermark'`);
        await c.query("SET civitics.donor_rollup_ignore_start_window = 'true'");
        await c.query("SET civitics.box_gate_wait_max_s = '5'");
        const beforeA = await mvRefreshedAt(c);
        await c.query("CALL public.donor_rollup_rebuild_bulk()");
        const a = await lastRun(c);
        if (a.status === "skipped") {
          t.skip(`the run was refused before any work (${String(a.metadata["skip_reason"])}) — environment, not the hook`);
          return;
        }
        assert.equal(a.status, "complete");
        assert.ok(a.metadata["watermark_advanced_to"], "path A moved the watermark");
        assert.equal(a.metadata["homepage_mv_refreshed"], true, "path A stamps the receipt key");
        const afterA = await mvRefreshedAt(c);
        assert.ok(afterA > beforeA, `MV refreshed_at advanced (${beforeA} → ${afterA})`);

        // ── Path B: caught up — no refresh, no key. ──────────────────────────
        await c.query("CALL public.donor_rollup_rebuild_bulk()");
        const b = await lastRun(c);
        assert.equal(b.status, "complete");
        assert.match(String(b.metadata["skip_reason"]), /^caught up at the FIX-983 horizon/);
        assert.equal("homepage_mv_refreshed" in b.metadata, false, "the caught-up path carries no key");
        assert.equal(await mvRefreshedAt(c), afterA, "the caught-up path did not refresh");
      } finally {
        // Never leave the watermark behind where the test found it.
        await c.query(`
          UPDATE public.pipeline_state
             SET value = jsonb_build_object('last_indexed_at', GREATEST(
                   (value->>'last_indexed_at')::timestamptz, ($1::jsonb->>'last_indexed_at')::timestamptz)::text)
           WHERE key = 'donor_rollup_watermark'`, [JSON.stringify(origWatermark)]);
      }
    } finally {
      await c.end();
    }
  });
