/**
 * The clone cases of dispatcher-m1.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { openClone } from "./lib/clone-db";

// ---------------------------------------------------------------------------
// Behavioural — the clone, when migrated
// ---------------------------------------------------------------------------

test("clone: get_dispatcher_status() carries dials.rearm_cooldown_seconds and the wrapper exists", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    const col = await c.query(
      "SELECT 1 FROM information_schema.columns WHERE table_name = 'platform_dials' AND column_name = 'rearm_cooldown_seconds'",
    );
    if (col.rowCount === 0) {
      t.skip("FIX-1316 not applied on this DB");
      return;
    }
    const s = (await c.query("SELECT public.get_dispatcher_status() AS s")).rows[0].s;
    assert.equal(typeof s.dials.rearm_cooldown_seconds, "number");
    const p = await c.query(
      "SELECT prokind, proconfig, prosecdef FROM pg_proc WHERE proname = 'donor_rollup_rebuild_bulk_dispatched' AND pronamespace = 'public'::regnamespace",
    );
    assert.equal(p.rowCount, 1);
    assert.equal(p.rows[0].prokind, "p");
    assert.equal(p.rows[0].proconfig, null);
    assert.equal(p.rows[0].prosecdef, false);
  } finally {
    await c.end();
  }
});
