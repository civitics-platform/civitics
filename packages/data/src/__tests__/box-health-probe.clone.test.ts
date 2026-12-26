/**
 * The clone cases of box-health-probe.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { WL_FILE, WL_MD5 } from "./lib/box-health-probe";
import { openClone } from "./lib/clone-db";

// ---------------------------------------------------------------------------
// Behavioural — the clone, rolled back.
// ---------------------------------------------------------------------------

type Sat = {
  saturated: boolean;
  reason: string;
  age_seconds: number | null;
  readings: { probe: Record<string, unknown> | null; memory: Record<string, unknown> | null };
};

/** record_box_health()'s payload: flat counters plus the three nested maps the assertions index into. */
type BoxHealth = Record<string, unknown> & {
  watchdog_max_wall_10m: Record<string, unknown>;
  watchdog_runs_10m: Record<string, unknown>;
  backends: Record<string, unknown>;
};

let runid = 9_194_000_000;

async function connect(t: { skip: (m: string) => void }): Promise<Client | null> {
  const c = await openClone(t);
  if (!c) return null;
  const fn = await c.query(
    "SELECT 1 FROM pg_proc WHERE proname = 'box_is_saturated' AND pronamespace = 'public'::regnamespace",
  );
  if (fn.rowCount === 0) {
    await c.end();
    t.skip("20260920130000 not migrated on this DB");
    return null;
  }
  return c;
}

async function inTx(c: Client, fn: () => Promise<void>): Promise<void> {
  await c.query("BEGIN");
  try {
    await fn();
  } finally {
    await c.query("ROLLBACK");
  }
}

const NOON = "2030-03-12 12:00:00+00";

async function stamp(c: Client, value: Record<string, unknown> | null, key = "box_health"): Promise<void> {
  await c.query("DELETE FROM public.pipeline_state WHERE key = $1", [key]);
  if (value !== null) {
    await c.query("INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb)", [key, JSON.stringify(value)]);
  }
}

async function saturated(c: Client, now = NOON): Promise<Sat> {
  const r = await c.query<{ s: Sat }>("SELECT public.box_is_saturated(180, 3, $1::timestamptz) AS s", [now]);
  return r.rows[0]!.s;
}

const healthy = (at: string) => ({
  at,
  startup_timeouts_10m: 0,
  startup_timeouts_60m: 0,
  watchdog_max_wall_10m: { budget: 0.016, unit: 0.004 },
  watchdog_runs_10m: { budget: 5, unit: 5 },
});

test("FIX-1194: box_is_saturated() — stale / absent / fork_failures / watchdog_wall / clear", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    const cases: Array<[string, Record<string, unknown> | null, string]> = [
      ["absent stamp is stale", null, "stale"],
      ["200 s old is stale", healthy("2030-03-12 11:56:40+00"), "stale"],
      ["179 s old is fresh and clear", healthy("2030-03-12 11:57:01+00"), "clear"],
      ["3 startup timeouts in 10 min", { ...healthy("2030-03-12 11:59:30+00"), startup_timeouts_10m: 3 }, "fork_failures"],
      ["2 startup timeouts is under the default", { ...healthy("2030-03-12 11:59:30+00"), startup_timeouts_10m: 2 }, "clear"],
      ["a 1.341 s watchdog wall (cc-147)",
        { ...healthy("2030-03-12 11:59:30+00"), watchdog_max_wall_10m: { budget: 1.341, unit: 0.004 } }, "watchdog_wall"],
      ["exactly 1.0 s is not over", { ...healthy("2030-03-12 11:59:30+00"), watchdog_max_wall_10m: { budget: 1.0, unit: 1.0 } }, "clear"],
      ["stale beats fork_failures", { ...healthy("2030-03-12 11:50:00+00"), startup_timeouts_10m: 9 }, "stale"],
    ];
    for (const [name, value, want] of cases) {
      await inTx(c, async () => {
        await stamp(c, value);
        const s = await saturated(c);
        assert.equal(s.reason, want, `${name}: ${JSON.stringify(s)}`);
        assert.equal(s.saturated, want !== "clear", name);
      });
    }
  } finally {
    await c.end();
  }
});

test("FIX-1194 P1-A: p_include_watchdog_wall := false ignores the wall — and ONLY the wall", async (t) => {
  const c = await connect(t);
  if (!c) return;
  const sat = async (walls: boolean | null): Promise<Sat & { readings: { thresholds: Record<string, unknown> } }> =>
    (await c.query("SELECT public.box_is_saturated(180, 3, $1::timestamptz, $2::boolean) AS s", [NOON, walls])).rows[0]!.s;
  try {
    // A 5.0 s wall, fresh stamp, no timeouts: the DEFAULT call reads watchdog_wall
    // (the wrong-but-green shape for a gate), the gates' call reads clear.
    await inTx(c, async () => {
      await stamp(c, { ...healthy("2030-03-12 11:59:30+00"), watchdog_max_wall_10m: { budget: 5.0, unit: 0.004 } });
      assert.equal((await saturated(c)).reason, "watchdog_wall", "the 3-arg call keeps the wall rule");
      assert.equal((await sat(true)).reason, "watchdog_wall");
      assert.equal((await sat(null)).reason, "watchdog_wall", "NULL is the default, not 'off'");
      const off = await sat(false);
      assert.equal(off.reason, "clear", JSON.stringify(off));
      assert.equal(off.saturated, false);
      assert.equal(off.readings.thresholds["watchdog_wall_considered"], false);
      assert.equal((await sat(true)).readings.thresholds["watchdog_wall_considered"], true);
    });
    // The switch never hides the two rules the gates exist for.
    await inTx(c, async () => {
      await stamp(c, { ...healthy("2030-03-12 11:50:00+00"), watchdog_max_wall_10m: { budget: 5.0, unit: 0.004 } });
      assert.equal((await sat(false)).reason, "stale");
    });
    await inTx(c, async () => {
      await stamp(c, { ...healthy("2030-03-12 11:59:30+00"), startup_timeouts_10m: 3 });
      assert.equal((await sat(false)).reason, "fork_failures");
    });
  } finally {
    await c.end();
  }
});

test("FIX-1194: the clone's ACL — service_role cannot execute record_box_health(), and can read box_is_saturated()", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    const r = await c.query<{ probe: boolean; reader: boolean; gate: boolean | null }>(
      `SELECT has_function_privilege('service_role', 'public.record_box_health(timestamptz)', 'EXECUTE') AS probe,
              (SELECT bool_and(has_function_privilege('service_role', p.oid, 'EXECUTE')) FROM pg_proc p
                WHERE p.proname = 'box_is_saturated' AND p.pronamespace = 'public'::regnamespace) AS reader,
              (SELECT has_function_privilege('service_role', p.oid, 'EXECUTE') FROM pg_proc p
                WHERE p.proname = 'box_backoff_gate' AND p.pronamespace = 'public'::regnamespace) AS gate`,
    );
    assert.equal(r.rows[0]!.probe, false, "record_box_health is postgres-only");
    assert.equal(r.rows[0]!.reader, true);
    assert.notEqual(r.rows[0]!.gate, false, "box_backoff_gate (when migrated) is service_role-callable");
  } finally {
    await c.end();
  }
});

// FIX-1354 (cc-251) ended REPORT-ONLY: swap at platform_dials.swap_ceiling_mb now
// saturates (dispatcher-r4.test.ts). MemAvailable alone still never does.
test("FIX-1194: MemAvailable alone never sets saturated; swap under the ceiling reads clear", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await inTx(c, async () => {
      await stamp(c, healthy("2030-03-12 11:59:30+00"));
      // 1 MB available of 904 MB: as low as memory gets, and still `clear`.
      await stamp(c, {
        at: "2030-03-12 11:58:00+00", mem_available_bytes: 1048576, mem_total_bytes: 948195328,
        swap_total_bytes: 1073737728, swap_free_bytes: 502247424, load1: 7.5,
      }, "box_health_mem");
      const s = await saturated(c);
      assert.equal(s.saturated, false, JSON.stringify(s));
      assert.equal(s.reason, "clear");
      assert.equal(s.readings.memory!["mem_available_mb"], 1);
      assert.equal(s.readings.memory!["mem_total_mb"], 904);
      assert.equal(s.readings.memory!["swap_used_mb"], 545);
      assert.equal(s.readings.memory!["age_seconds"], 120);
    });
  } finally {
    await c.end();
  }
});

test("FIX-1194: record_box_health() on the clone — the stamp appears, readings from synthetic rows", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    const ids = await c.query<{ jobname: string; jobid: number }>(
      "SELECT jobname, jobid FROM cron.job WHERE jobname IN ('cron-job-budget-watchdog', 'derived-mvs-unit-watchdog', 'donor-rollup-refresh')",
    );
    const id = new Map(ids.rows.map((r) => [r.jobname, r.jobid]));
    if (!id.has("cron-job-budget-watchdog") || !id.has("derived-mvs-unit-watchdog") || !id.has("donor-rollup-refresh")) {
      t.skip("the clone lacks a watchdog or donor-rollup-refresh job");
      return;
    }
    const row = async (job: number, start: string, end: string | null, status: string, msg = "") =>
      c.query(
        `INSERT INTO cron.job_run_details
           (jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time)
         VALUES ($1, $2, 1, 'postgres', 'postgres', 'synthetic fix1194', $3, $4, $5::timestamptz, $6::timestamptz)`,
        [job, runid++, status, msg, start, end],
      );
    await inTx(c, async () => {
      const b = id.get("cron-job-budget-watchdog")!;
      const u = id.get("derived-mvs-unit-watchdog")!;
      // Budget watchdog: 1.5 s, then two startup timeouts (one inside 10 min, one at 30 min).
      await row(b, "2030-03-12 11:58:00+00", "2030-03-12 11:58:01.5+00", "succeeded");
      await row(b, "2030-03-12 11:56:00+00", "2030-03-12 11:56:10+00", "failed", "job startup timeout");
      await row(b, "2030-03-12 11:30:00+00", "2030-03-12 11:30:10+00", "failed", "job startup timeout");
      await row(u, "2030-03-12 11:58:00+00", "2030-03-12 11:58:00.004+00", "succeeded");
      // A near miss that must NOT count: failed, but not a startup timeout.
      await row(u, "2030-03-12 11:54:00+00", "2030-03-12 11:54:01+00", "failed", "canceling statement due to statement timeout");
      // A budgeted job running 4 h. Over or under is read from its budget row,
      // not assumed: the clone's is 9,000 s today, prod's seed was 14,400.
      await row(id.get("donor-rollup-refresh")!, "2030-03-12 08:00:00+00", null, "running");
      const budget = (await c.query<{ b: number }>(
        "SELECT budget_seconds AS b FROM public.cron_job_budget WHERE jobname = 'donor-rollup-refresh'",
      )).rows[0]?.b;
      assert.ok(budget, "donor-rollup-refresh has a budget row");

      const r = await c.query<{ v: BoxHealth }>("SELECT public.record_box_health($1::timestamptz) AS v", [NOON]);
      const v = r.rows[0]!.v;
      console.info(`[fix1194] probe on the clone: probe_ms=${v["probe_ms"]} ${JSON.stringify(v)}`);
      assert.equal(v["startup_timeouts_10m"], 1);
      assert.equal(v["startup_timeouts_60m"], 2);
      // The 10-s startup-timeout row IS the budget watchdog's max wall — prod_op_gate reads it the same way.
      assert.equal(Number(v["watchdog_max_wall_10m"]["budget"]), 10);
      assert.equal(Number(v["watchdog_max_wall_10m"]["unit"]), 1);
      assert.equal(v["watchdog_runs_10m"]["budget"], 2);
      assert.equal(v["watchdog_runs_10m"]["unit"], 2);
      assert.equal(v["running_budgeted_jobs"], 1);
      assert.equal(v["running_over_budget"], 14400 > budget! ? 1 : 0);
      assert.equal(v["oldest_running_s"], 14400);
      assert.equal(typeof v["backends"]["client"], "number");
      assert.equal(typeof v["probe_ms"], "number");

      const s = await c.query<{ value: { at: string } }>("SELECT value FROM public.pipeline_state WHERE key = 'box_health'");
      assert.equal(Date.parse(s.rows[0]!.value["at"]), Date.parse("2030-03-12T12:00:00Z"), "the stamp's `at` is the firing's");
      // And the reader sees a fresh stamp with 1 failure and a 10 s wall.
      assert.equal((await saturated(c)).reason, "watchdog_wall");
    });
  } finally {
    await c.end();
  }
});

test("FIX-1125: record_box_health_mem() validates, drops unknown keys, stamps the DB clock", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    const call = (p: unknown) => c.query<{ r: Record<string, unknown> }>("SELECT public.record_box_health_mem($1::jsonb) AS r", [JSON.stringify(p)]);
    const good = { mem_available_bytes: 418258944, mem_total_bytes: 948195328, load1: 0.14, route_at: "2026-09-24T01:34:29.602Z" };

    await inTx(c, async () => {
      const r = (await call({ ...good, bogus: 1 })).rows[0]!.r;
      assert.deepEqual(r["ignored_keys"], ["bogus"]);
      const v = (await c.query<{ value: Record<string, unknown> }>("SELECT value FROM public.pipeline_state WHERE key = 'box_health_mem'")).rows[0]!.value;
      assert.equal(v["mem_available_bytes"], 418258944);
      assert.equal(v["route_at"], good.route_at);
      assert.ok(!("bogus" in v), "an unlisted key is not stored");
      assert.ok(typeof v["at"] === "string" && v["at"] !== good.route_at, "`at` is the DB clock, not the route's");
    });

    for (const [name, p] of [
      ["missing mem_total_bytes", { mem_available_bytes: 1 }],
      ["available > total", { mem_available_bytes: 2, mem_total_bytes: 1 }],
      ["a string where a number belongs", { ...good, load1: "0.14" }],
      ["a non-object", [1, 2]],
      ["an unparseable route_at", { ...good, route_at: "not a time" }],
    ] as const) {
      await inTx(c, async () => {
        await assert.rejects(call(p), (e: { code?: string }) => e.code === "22023" || e.code === "22007" || e.code === "22008", name);
      });
    }
  } finally {
    await c.end();
  }
});
const RUNG_MD5 = "de9ebee733077a59dfe2959981f8e0c3";
const READS_MD5 = "5cc93c2ade0f9f6008154e3ffbf5276c";

test("FIX-1375 clone: disk rates are stored, disk_device is ignored, a null rate RAISEs 22023", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    const live = (await c.query<{ m: string }>(
      "SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'record_box_health_mem' AND pronamespace = 'public'::regnamespace",
    )).rows[0]?.m;
    if (live !== WL_MD5 && live !== RUNG_MD5 && live !== READS_MD5) {
      t.skip(`the clone's record_box_health_mem is ${live}, not ${WL_FILE}'s — apply it first`);
      return;
    }
    const call = (p: unknown) => c.query<{ r: Record<string, unknown> }>("SELECT public.record_box_health_mem($1::jsonb) AS r", [JSON.stringify(p)]);
    const good = { mem_available_bytes: 418258944, mem_total_bytes: 948195328, load1: 0.14, route_at: "2026-09-24T01:34:29.602Z" };
    await inTx(c, async () => {
      const r = (await call({ ...good, io_time_pct: 97.9, disk_read_mbps: 27.71, disk_device: "nvme1n1" })).rows[0]!.r;
      assert.deepEqual(r["ignored_keys"], ["disk_device"]);
      const v = (await c.query<{ value: Record<string, unknown> }>("SELECT value FROM public.pipeline_state WHERE key = 'box_health_mem'")).rows[0]!.value;
      assert.equal(v["io_time_pct"], 97.9);
      assert.equal(v["disk_read_mbps"], 27.71);
      assert.ok(!("disk_device" in v), "a string key is not stored");
    });
    await inTx(c, async () => {
      await assert.rejects(call({ ...good, io_time_pct: null }), (e: { code?: string }) => e.code === "22023", "a null rate RAISEs by design");
    });
  } finally {
    await c.end();
  }
});
