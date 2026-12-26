/**
 * The clone cases of fix1291-reaper-heartbeat.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { migration, body } from "./lib/fix1291-reaper-heartbeat";
import { openClone } from "./lib/clone-db";

// ---------------------------------------------------------------------------
// Against the local DB
// ---------------------------------------------------------------------------

test("local: the live reaper is the file's body, and the hold rows exist", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    const r = await c.query<{ prosrc: string; proconfig: string[] | null }>(
      `SELECT prosrc, proconfig FROM pg_proc WHERE oid = 'public.reap_stale_sync_log(integer)'::regprocedure`,
    );
    assert.equal(r.rows[0]?.prosrc.replace(/\r\n/g, "\n"), body(migration()), "migration up --local not applied?");
    assert.equal(r.rows[0]?.proconfig, null);
    const h = await c.query<{ pipeline: string }>(
      `SELECT pipeline FROM public.rollup_watch_overrides
        WHERE pipeline LIKE 'usaspending%' AND held_since IS NOT NULL AND hold_reason LIKE 'FIX-1291%'
        ORDER BY 1`,
    );
    assert.deepEqual(h.rows.map((x) => x.pipeline), ["usaspending_bulk", "usaspending_bulk_assistance"]);
  } finally {
    await c.end();
  }
});

test("local: a 2-hour-old row with a fresh heartbeat survives reap(60); a stale heartbeat is reaped (rolled back)", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const ins = await c.query<{ id: string }>(
      `INSERT INTO public.data_sync_log (pipeline, status, started_at, metadata)
       VALUES ('fix1291_test', 'running', now() - interval '2 hours',
               jsonb_build_object('heartbeat_at', now() - interval '30 seconds')),
              ('fix1291_test', 'running', now() - interval '2 hours',
               jsonb_build_object('heartbeat_at', now() - interval '2 hours')),
              ('fix1291_test', 'running', now() - interval '2 hours', '{}'::jsonb),
              ('fix1291_test', 'running', now() - interval '2 hours',
               jsonb_build_object('heartbeat_at', 'not a timestamp'))
       RETURNING id`,
    );
    const [fresh, stale, never, junk] = ins.rows.map((r) => r.id);
    const reaped = await c.query<{ id: string }>(`SELECT id FROM public.reap_stale_sync_log(60)`);
    const ids = new Set(reaped.rows.map((r) => r.id));
    assert.equal(ids.has(fresh!), false, "a heartbeat 30 s old: alive, not reaped");
    assert.equal(ids.has(stale!), true, "a heartbeat 2 h old: reaped on the same 60-min rule");
    assert.equal(ids.has(never!), true, "no heartbeat: judged on started_at, as before");
    assert.equal(ids.has(junk!), true, "a malformed stamp falls back to started_at instead of throwing");
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
});
