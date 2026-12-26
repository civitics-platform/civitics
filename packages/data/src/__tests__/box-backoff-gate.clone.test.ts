/**
 * The clone cases of box-backoff-gate.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { openClone } from "./lib/clone-db";

// ---------------------------------------------------------------------------
// Behavioural — the clone, rolled back.
// ---------------------------------------------------------------------------

type Gate = {
  job: string;
  clear: boolean;
  reason: string;
  waited_s: number;
  wait_max_s: number;
  polls: number;
  readings: { thresholds: Record<string, unknown> };
};

async function connect(t: { skip: (m: string) => void }): Promise<Client | null> {
  const c = await openClone(t);
  if (!c) return null;
  const fn = await c.query(
    "SELECT 1 FROM pg_proc WHERE proname = 'box_backoff_gate' AND pronamespace = 'public'::regnamespace",
  );
  if (fn.rowCount === 0) {
    await c.end();
    t.skip("20261003030000 not migrated on this DB");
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

/** Seed box_health at the DB clock minus `ageS`, with overrides. */
async function stampAged(c: Client, ageS: number, extra: Record<string, unknown> = {}): Promise<void> {
  await c.query("DELETE FROM public.pipeline_state WHERE key = 'box_health'");
  await c.query(
    `INSERT INTO public.pipeline_state (key, value)
     VALUES ('box_health', jsonb_build_object('at', clock_timestamp() - make_interval(secs => $1::double precision)) || $2::jsonb)`,
    [ageS, JSON.stringify({
      startup_timeouts_10m: 0,
      startup_timeouts_60m: 0,
      watchdog_max_wall_10m: { budget: 0.016, unit: 0.004 },
      watchdog_runs_10m: { budget: 5, unit: 5 },
      ...extra,
    })],
  );
}

const gate = async (c: Client, wait = 0): Promise<Gate> =>
  (await c.query<{ g: Gate }>("SELECT public.box_backoff_gate('x', $1) AS g", [wait])).rows[0]!.g;

test("FIX-1194 P1-A: box_backoff_gate on the clone — stale / fork_failures / the wall ignored / clear", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await inTx(c, async () => {
      await stampAged(c, 600);
      const g = await gate(c);
      assert.equal(g.clear, false, JSON.stringify(g));
      assert.equal(g.reason, "stale");
      assert.equal(g.waited_s, 0, "a zero wait answers at once");
      assert.equal(g.polls, 1);
      assert.equal(g.job, "x");
    });
    await inTx(c, async () => {
      await stampAged(c, 10, { startup_timeouts_10m: 3 });
      const g = await gate(c);
      assert.equal(g.clear, false);
      assert.equal(g.reason, "fork_failures");
    });
    // The wrong-but-green shape: a 5.0 s wall the DEFAULT reader calls
    // saturation. The gate must NOT stop on it.
    await inTx(c, async () => {
      await stampAged(c, 10, { watchdog_max_wall_10m: { budget: 5.0, unit: 0.004 } });
      const def = (await c.query<{ s: { reason: string } }>("SELECT public.box_is_saturated() AS s")).rows[0]!.s;
      assert.equal(def.reason, "watchdog_wall", "the default call still reads the wall");
      const g = await gate(c);
      assert.equal(g.clear, true, JSON.stringify(g));
      assert.equal(g.reason, "clear");
      assert.equal(g.readings.thresholds["watchdog_wall_considered"], false);
    });
    await inTx(c, async () => {
      await stampAged(c, 10);
      const g = await gate(c, 600);
      assert.equal(g.clear, true);
      assert.equal(g.waited_s, 0, "a clear box never waits, whatever the max");
      assert.equal(g.polls, 1);
    });
  } finally {
    await c.end();
  }
});

test("FIX-1194 P1-A: civitics.box_gate_wait_max_s overrides the argument — a saturated box waits it out, then answers", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await inTx(c, async () => {
      await stampAged(c, 600);
      await c.query("SET LOCAL civitics.box_gate_wait_max_s = '1'");
      const t0 = Date.now();
      const g = await gate(c, 600);
      const ms = Date.now() - t0;
      assert.equal(g.clear, false);
      assert.equal(g.wait_max_s, 1, "the GUC, not the 600 s argument");
      assert.equal(g.waited_s, 1);
      assert.equal(g.polls, 2, "one poll, one sleep, one last poll");
      assert.ok(ms >= 950 && ms < 10_000, `waited ${ms} ms`);
    });
  } finally {
    await c.end();
  }
});
