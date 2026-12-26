/**
 * The clone cases of donor-party-full-rebuild.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { cloneDsn, openClone } from "./lib/clone-db";

const HEAVY = process.env["CIVITICS_DB_HEAVY_TESTS"] === "1";

// ---------------------------------------------------------------------------
// (i)-(iv) Behavioural — skipped without a DB, and without CIVITICS_DB_HEAVY_TESTS=1.
// ---------------------------------------------------------------------------

const BOUNDS = Array.from({ length: 16 }, (_, k) => `${k.toString(16)}0000000-0000-0000-0000-000000000000`);

type LogRow = {
  status: string;
  secs: number;
  metadata: Record<string, unknown>;
  error_message: string | null;
};

async function key(c: Client, k: string): Promise<Record<string, unknown> | null> {
  const r = await c.query<{ value: Record<string, unknown> }>(
    "SELECT value FROM public.pipeline_state WHERE key = $1", [k]);
  return r.rows[0]?.value ?? null;
}

async function putKey(c: Client, k: string, v: Record<string, unknown> | null): Promise<void> {
  if (v === null) {
    await c.query("DELETE FROM public.pipeline_state WHERE key = $1", [k]);
  } else {
    await c.query(
      `INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()`,
      [k, JSON.stringify(v)]);
  }
}

async function watermark(c: Client): Promise<string | null> {
  const v = await key(c, "donor_party_rollup_watermark");
  return (v?.["last_indexed_at"] as string | undefined) ?? null;
}

/**
 * FIX-1272 — a watermark the procedure reads as "a full rebuild is due", from
 * the procedure's OWN arithmetic over the same rows: its lag is
 * LEAST(max(financial_relationships.updated_at), fr_watermark_horizon()) minus
 * the watermark, and it picks `full` when that exceeds
 * donor_party_crawl.full_rebuild_lag_days (default 14, floor 1). The old
 * `now() - 60 days` was true on a fresh clone and false on a month-stale one:
 * FR max 2026-09-03, lag_days 30, run 10-04 → a 29-day lag → `crawl`, which is
 * the procedure being right and the fixture being wrong. `marginDays` puts the
 * lag that far past the threshold.
 */
async function setWatermarkForFullRebuild(c: Client, marginDays = 2): Promise<string> {
  const r = await c.query<{ w: string | null }>(`
    SELECT (LEAST((SELECT max(updated_at) FROM public.financial_relationships),
                  public.fr_watermark_horizon())
            - make_interval(days => GREATEST(COALESCE(
                (SELECT (value->>'full_rebuild_lag_days')::int
                   FROM public.pipeline_state WHERE key = 'donor_party_crawl'), 14), 1) + $1::int)
           )::text AS w`, [marginDays]);
  const w = r.rows[0]!.w;
  assert.ok(w !== null, "financial_relationships is empty — no full-rebuild target to sit behind");
  await putKey(c, "donor_party_rollup_watermark", { last_indexed_at: w });
  return w;
}

async function lastLog(c: Client): Promise<LogRow> {
  const r = await c.query<LogRow>(
    `SELECT status, round(extract(epoch FROM completed_at - started_at))::int AS secs,
            metadata, error_message
       FROM public.data_sync_log
      WHERE pipeline = 'donor_party_rollup_refresh'
      ORDER BY started_at DESC LIMIT 1`);
  return r.rows[0]!;
}

async function callProc(c: Client, notices?: string[]): Promise<number> {
  const onNotice = (m: { message?: string }) => notices?.push(m.message ?? "");
  c.on("notice", onNotice);
  const t0 = Date.now();
  try {
    await c.query("CALL public.refresh_donor_party_rollup_incremental()");
  } finally {
    c.off("notice", onNotice);
  }
  return Date.now() - t0;
}

async function windowCounts(c: Client): Promise<number[]> {
  const r = await c.query<{ i: number; n: string }>(`
    WITH b AS (
      SELECT i, $1::uuid[] AS bounds FROM generate_series(1, 16) i
    )
    SELECT b.i, (SELECT count(*) FROM public.donor_party_rollup_mv m
                  WHERE m.donor_id >= b.bounds[b.i]
                    AND (b.i = 16 OR m.donor_id < b.bounds[b.i + 1]))::text AS n
      FROM b ORDER BY b.i`, [BOUNDS]);
  return r.rows.map((x) => Number(x.n));
}

function num(v: unknown): number[] {
  return Array.isArray(v) ? v.map((x) => Number(x)) : [];
}

const SENTINEL_PARTY = "fix1212_sentinel";
const sentinel = (w: number) => `${(w - 1).toString(16)}1212f00-0000-4000-8000-000000001212`;

test("FIX-1212 (i)-(iv): windowed full rebuild — completes, resumes, survives a cancel, conserves to the cent",
  { timeout: 60 * 60 * 1000 },
  async (t) => {
    if (!HEAVY) {
      t.skip("CIVITICS_DB_HEAVY_TESTS=1 not set — four full rebuilds + one whole-table aggregate (minutes)");
      return;
    }
    const a = await openClone(t);
    if (!a) return;
    const b = new Client({ connectionString: cloneDsn() });
    await b.connect();

    const origWatermark = await key(a, "donor_party_rollup_watermark");
    const origCrawl = await key(a, "donor_party_crawl");
    const origCursor = await key(a, "donor_party_full_rebuild");
    assert.equal(origCursor, null, "a live cursor on the clone before the test would be resumed, not tested");

    try {
      // ── (i) a full rebuild, end to end ────────────────────────────────────
      const w0 = await setWatermarkForFullRebuild(a);
      const notices: string[] = [];
      const ms1 = await callProc(a, notices);
      const l1 = await lastLog(a);
      const md1 = l1.metadata;
      console.info(`[fix1212 (i)] ${l1.status} mode=${md1["mode"]} wall=${(ms1 / 1000).toFixed(1)} s ` +
        `rows=${md1["rollup_rows"]} windows_run=${JSON.stringify(md1["windows_run"])}`);
      console.info(`[fix1272 (i)] watermark set=${w0} cycle_target=${md1["cycle_target"]} ` +
        `lag=${((new Date(md1["cycle_target"] as string).getTime() - new Date(w0).getTime()) / 86_400_000).toFixed(2)} d`);
      console.info(`[fix1212 (i)] stage_seconds=${JSON.stringify(md1["stage_seconds"])}`);
      console.info(`[fix1212 (i)] apply_seconds=${JSON.stringify(md1["apply_seconds"])}`);
      assert.equal(md1["mode"], "full");
      assert.equal(l1.status, "complete");
      assert.equal(md1["caught_up"], true);
      assert.equal(md1["resumed"], false);
      assert.deepEqual(num(md1["windows_done"]), BOUNDS.map((_, k) => k + 1));
      assert.equal(num(md1["stage_seconds"]).length, 16);
      assert.equal(notices.filter((n) => /window \d+\/16 — stage/.test(n)).length, 16, "one NOTICE per window");
      assert.equal(await key(a, "donor_party_full_rebuild"), null, "the cursor is gone on completion");
      const w1 = await watermark(a);
      assert.ok(w1 !== null && new Date(w1) > new Date(w0), `watermark advanced: ${w0} -> ${w1}`);
      assert.equal(new Date(w1!).getTime(), new Date(md1["cycle_target"] as string).getTime(),
        "the watermark is the target fixed before window 1");

      // ── (iv) conservation: the windowed MV against one whole-table agg ─────
      const mv = await a.query<{ n: string; cents: string; tx: string }>(
        `SELECT count(*)::text AS n, sum(total_cents)::text AS cents, sum(tx_count)::text AS tx
           FROM public.donor_party_rollup_mv`);
      const t4 = Date.now();
      const whole = await a.query<{ n: string; cents: string; tx: string }>(`
        SELECT count(*)::text AS n, sum(total_cents)::text AS cents, sum(tx_count)::text AS tx FROM (
          SELECT fr.from_id, COALESCE(o.party::text, 'unknown'),
                 SUM(fr.amount_cents)::bigint AS total_cents, COUNT(*)::bigint AS tx_count
            FROM public.financial_relationships fr
            JOIN public.officials o ON o.id = fr.to_id AND fr.to_type = 'official'
           WHERE fr.relationship_type = 'donation' AND fr.from_type = 'financial_entity'
           GROUP BY 1, 2) g`);
      console.info(`[fix1212 (iv)] MV     rows=${mv.rows[0]!.n} cents=${mv.rows[0]!.cents} tx=${mv.rows[0]!.tx}`);
      console.info(`[fix1212 (iv)] whole  rows=${whole.rows[0]!.n} cents=${whole.rows[0]!.cents} tx=${whole.rows[0]!.tx} ` +
        `(one-shot agg ${((Date.now() - t4) / 1000).toFixed(1)} s)`);
      assert.equal(mv.rows[0]!.cents, whole.rows[0]!.cents, "SUM(total_cents) to the cent");
      assert.equal(mv.rows[0]!.tx, whole.rows[0]!.tx, "SUM(tx_count)");
      assert.equal(mv.rows[0]!.n, whole.rows[0]!.n, "one MV row per (donor, party) group");

      // ── (ii) the resume: cap after three windows, then finish ─────────────
      const w2 = await setWatermarkForFullRebuild(a);
      await putKey(a, "donor_party_crawl", { ...(origCrawl ?? {}), max_units: 3 });
      const ms2a = await callProc(a);
      const l2a = await lastLog(a);
      const cur2 = await key(a, "donor_party_full_rebuild");
      console.info(`[fix1212 (ii)] call 1: ${l2a.status} wall=${(ms2a / 1000).toFixed(1)} s ` +
        `windows_done=${JSON.stringify(l2a.metadata["windows_done"])} err=${l2a.error_message}`);
      assert.equal(l2a.status, "partial");
      assert.equal(l2a.metadata["unit_capped"], true);
      assert.deepEqual(num(l2a.metadata["windows_done"]), [1, 2, 3]);
      assert.deepEqual(num(cur2?.["windows_done"]), [1, 2, 3], "the cursor banked exactly the committed windows");
      assert.equal(await watermark(a), w2, "no watermark until all sixteen are in");

      await putKey(a, "donor_party_crawl", origCrawl);
      const ms2b = await callProc(a);
      const l2b = await lastLog(a);
      console.info(`[fix1212 (ii)] call 2: ${l2b.status} wall=${(ms2b / 1000).toFixed(1)} s resumed=${l2b.metadata["resumed"]} ` +
        `windows_run=${JSON.stringify(l2b.metadata["windows_run"])}`);
      assert.equal(l2b.metadata["resumed"], true);
      assert.deepEqual(num(l2b.metadata["windows_run"]), Array.from({ length: 13 }, (_, k) => k + 4));
      assert.equal(l2b.status, "complete");
      assert.equal(l2b.metadata["caught_up"], true);
      assert.equal(await key(a, "donor_party_full_rebuild"), null);
      assert.equal(new Date((await watermark(a))!).getTime(), new Date(cur2?.["target"] as string).getTime(),
        "the resumed cycle writes the target captured by the FIRST call, not a new one");

      // ── (iii) atomicity: cancel inside a window's apply ───────────────────
      await setWatermarkForFullRebuild(a);
      for (let w = 1; w <= 16; w++) {
        await a.query(
          `INSERT INTO public.donor_party_rollup_mv
             (donor_id, party_key, donor_name, entity_type, industry_tag, industry_label, total_cents, tx_count)
           VALUES ($1, $2, 'FIX-1212 sentinel', 'pac', NULL, NULL, 0, 0)`,
          [sentinel(w), SENTINEL_PARTY]);
      }
      const before = await windowCounts(a);
      const pidA = (await a.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;

      const running = callProc(a);
      // Wait for two windows to bank, then take a SHARE lock: the next window's
      // DELETE (ROW EXCLUSIVE) queues behind it, inside its EXCEPTION block —
      // so the cancel lands exactly where the design says it is safe.
      const deadline = Date.now() + 10 * 60 * 1000;
      for (;;) {
        const cur = await key(b, "donor_party_full_rebuild");
        if (num(cur?.["windows_done"]).length >= 2) break;
        assert.ok(Date.now() < deadline, "two windows never banked");
        await new Promise((r) => setTimeout(r, 200));
      }
      await b.query("BEGIN");
      await b.query("LOCK TABLE public.donor_party_rollup_mv IN SHARE MODE");
      for (;;) {
        const w = await b.query<{ wt: string | null }>(
          "SELECT wait_event_type AS wt FROM pg_stat_activity WHERE pid = $1", [pidA]);
        if (w.rows[0]?.wt === "Lock") break;
        assert.ok(Date.now() < deadline, "the CALL never queued on the lock");
        await new Promise((r) => setTimeout(r, 100));
      }
      await b.query("SELECT pg_cancel_backend($1)", [pidA]);
      await b.query("ROLLBACK");
      await running;

      const l3 = await lastLog(a);
      const cur3 = await key(a, "donor_party_full_rebuild");
      const done3 = num(cur3?.["windows_done"]);
      const m = /^window (\d+):/.exec(String(l3.metadata["cancel_detail"] ?? ""));
      const cancelled = m ? Number(m[1]) : NaN;
      const after = await windowCounts(a);
      const present = new Set(
        (await a.query<{ donor_id: string }>(
          "SELECT donor_id::text FROM public.donor_party_rollup_mv WHERE party_key = $1", [SENTINEL_PARTY]))
          .rows.map((r) => r.donor_id));
      console.info(`[fix1212 (iii)] ${l3.status} cancel_detail=${l3.metadata["cancel_detail"]} ` +
        `windows_done=${JSON.stringify(done3)} window ${cancelled} rows before=${before[cancelled - 1]} after=${after[cancelled - 1]}`);
      assert.equal(l3.status, "partial");
      assert.equal(l3.metadata["canceled"], true);
      assert.ok(Number.isInteger(cancelled), `cancel_detail names the window: ${l3.metadata["cancel_detail"]}`);
      assert.ok(!done3.includes(cancelled), "the cancelled window is not in the cursor");
      assert.ok(done3.length >= 2);
      assert.equal(after[cancelled - 1], before[cancelled - 1], "the cancelled window holds its PRIOR rows");
      for (let w = 1; w <= 16; w++) {
        assert.equal(present.has(sentinel(w)), !done3.includes(w),
          `window ${w}: sentinel present iff the window was NOT applied`);
      }

      // …and the next CALL resumes past it and clears every sentinel.
      const ms3b = await callProc(a);
      const l3b = await lastLog(a);
      const left = await a.query<{ n: string }>(
        "SELECT count(*)::text AS n FROM public.donor_party_rollup_mv WHERE party_key = $1", [SENTINEL_PARTY]);
      console.info(`[fix1212 (iii)] resume: ${l3b.status} wall=${(ms3b / 1000).toFixed(1)} s ` +
        `windows_run=${JSON.stringify(l3b.metadata["windows_run"])} sentinels left=${left.rows[0]!.n}`);
      assert.equal(l3b.status, "complete");
      assert.ok(num(l3b.metadata["windows_run"]).includes(cancelled), "the cancelled window is retried");
      assert.equal(left.rows[0]!.n, "0");
      assert.equal(await key(a, "donor_party_full_rebuild"), null);
    } finally {
      await a.query("DELETE FROM public.donor_party_rollup_mv WHERE party_key = $1", [SENTINEL_PARTY]).catch(() => {});
      await putKey(a, "donor_party_rollup_watermark", origWatermark).catch(() => {});
      await putKey(a, "donor_party_crawl", origCrawl).catch(() => {});
      await putKey(a, "donor_party_full_rebuild", origCursor).catch(() => {});
      await a.end();
      await b.end();
    }
  },
);
