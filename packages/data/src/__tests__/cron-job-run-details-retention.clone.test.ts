/**
 * The clone cases of cron-job-run-details-retention.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { openClone } from "./lib/clone-db";

type Element = { pipeline: string; jobname: string | null; cadence_hours: number | string; cadence_source: string; cadence_support: number; escalate_after_hours: number | string | null };

async function onClone(t: { skip: (m: string) => void }, body: (c: Client) => Promise<void>): Promise<void> {
  const c = await openClone(t);
  if (!c) return;
  try {
    const fn = await c.query("SELECT prosrc FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace");
    if (fn.rowCount === 0 || !String(fn.rows[0].prosrc).includes("cron_job_first_seen")) {
      t.skip("list_scheduled_rollup_pipelines() without FIX-1221 on this DB");
      return;
    }
    await c.query("BEGIN");
    await body(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
}

async function element(c: Client, pipeline: string): Promise<Element | undefined> {
  const r = await c.query<{ r: { pipelines: Element[] } }>("SELECT public.list_scheduled_rollup_pipelines() AS r");
  return r.rows[0]!.r.pipelines.find((p) => p.pipeline === pipeline);
}

let runid = 9_221_000_000;
async function firing(c: Client, jobid: number, startSql: string, minutes: number): Promise<void> {
  await c.query(
    `INSERT INTO cron.job_run_details
       (jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time)
     VALUES ($1, $2, 1, 'postgres', 'postgres', 'synthetic fix1221', 'succeeded', '1 row',
             ${startSql}, ${startSql} + make_interval(mins => $3))`,
    [jobid, runid++, minutes]);
}
async function closure(c: Client, pipeline: string, startSql: string, status = "complete"): Promise<void> {
  await c.query(
    `INSERT INTO public.data_sync_log (pipeline, started_at, completed_at, rows_inserted, rows_updated, status, metadata)
     VALUES ($1, ${startSql}, ${startSql} + interval '30 seconds', 1, 0, $2, '{"source":"pg_cron"}'::jsonb)`,
    [pipeline, status]);
}

test("FIX-1221: a driver's era boundary does not move when its runs older than 42 days are purged", async (t) => {
  await onClone(t, async (c) => {
    // A schedule cron_cadence_hours() does not parse, so the cadence is the
    // OBSERVED median over closures anchored at the era boundary — the case
    // where the boundary decides whether the pipeline can escalate at all.
    const s = await c.query<{ id: number }>(
      `SELECT cron.schedule('zz-fix1221-era', '*/15 * * * *', 'SELECT 1') AS id`);
    const jobid = Number(s.rows[0]!.id);
    const P = "zz_fix1221_era";
    await c.query(`INSERT INTO public.cron_job_first_seen (jobname, first_seen_at)
                   VALUES ('zz-fix1221-era', now() - interval '60 days')
                   ON CONFLICT (jobname) DO UPDATE SET first_seen_at = EXCLUDED.first_seen_at`);
    // The job's firings: every 10 days from its first sighting, 60 days ago.
    for (let d = 60; d >= 0; d -= 10) await firing(c, jobid, `now() - make_interval(days => ${d})`, 1);
    // Closures of the OLD driver, daily, before the job existed: excluded by
    // the era boundary, or the median would read 24 h.
    for (let d = 80; d >= 61; d--) await closure(c, P, `now() - make_interval(days => ${d})`);
    // The new driver's closures, 10 days apart from its first firing: 7
    // closures = 6 gaps. After a purge that moved the boundary to 42 days
    // ago, only 4 (-40 … -10) + today would count — and the old boundary
    // from min(start_time) would have done exactly that.
    for (let d = 60; d >= 0; d -= 10) await closure(c, P, `now() - make_interval(days => ${d}) + interval '1 minute'`);

    const before = await element(c, P);
    assert.ok(before, "the synthetic pipeline is listed");
    assert.equal(before.cadence_source, "observed_median");
    assert.equal(Number(before.cadence_hours), 240, "10-day cadence: the old driver's daily closures are outside the era");
    assert.equal(before.cadence_support, 6);
    assert.ok(before.escalate_after_hours !== null, "6 gaps >= the 4-gap support floor");

    // The purge, on this job's rows only.
    await c.query(`DELETE FROM cron.job_run_details WHERE jobid = $1 AND start_time < now() - interval '42 days'`, [jobid]);
    const after = await element(c, P);
    assert.ok(after);
    assert.equal(Number(after.cadence_hours), 240);
    assert.equal(after.cadence_support, 6, "the boundary is the ledger's, not the oldest retained firing");
    assert.deepEqual(after.escalate_after_hours, before.escalate_after_hours);
  });
});

test("FIX-1223: a run in an interior minute of a long firing correlates; one 2 minutes outside does not", async (t) => {
  await onClone(t, async (c) => {
    // A job whose name matches no pipeline, so the pipelines below can only
    // find it by TIME (by_time -> the two-sided support test).
    const s = await c.query<{ id: number }>(
      `SELECT cron.schedule('zz-fix1221-long-firings', '7 3 * * *', 'SELECT 1') AS id`);
    const jobid = Number(s.rows[0]!.id);
    const IN = "zz_fix1221_interior_runs";
    const OUT = "zz_fix1221_outside_runs";
    // 19:13 UTC: no fixed-hour job on this instance fires between 18:00 and
    // 23:59, so no real daily job's window can claim these runs by time. (The
    // */1, */2, */15 and */30 jobs fire thousands of times in the window, far
    // under the support test's 25% on their side.)
    for (let d = 20; d >= 1; d--) {
      const start = `date_trunc('day', now()) - make_interval(days => ${d}) + interval '19 hours 13 minutes'`;
      // A 30-minute firing: [start - 90 s, start + 30 min + 90 s].
      await firing(c, jobid, start, 30);
      // Its pipeline's run, 17 minutes in: an interior minute, neither the
      // firing's first nor its last.
      await closure(c, IN, `${start} + interval '17 minutes 20 seconds'`);
      // A run 2 minutes after the window closes.
      await closure(c, OUT, `${start} + interval '33 minutes 31 seconds'`);
    }
    const inside = await element(c, IN);
    assert.ok(inside);
    assert.equal(inside.jobname, "zz-fix1221-long-firings", "runs inside the firing's window are correlated to it");
    const outside = await element(c, OUT);
    assert.ok(outside);
    assert.equal(outside.jobname, null, "runs outside every firing's window are not");
  });
});
