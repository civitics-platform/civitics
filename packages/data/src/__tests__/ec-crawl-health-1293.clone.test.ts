/**
 * The clone cases of ec-crawl-health-1293.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { OLD_MD5, md5, newBody } from "./lib/ec-crawl-health-1293";
import { openClone } from "./lib/clone-db";

// ---------------------------------------------------------------------------
// (7) local clone — behavioural, skipped when unreachable or unmigrated
// ---------------------------------------------------------------------------

async function connect(t: { skip: (m: string) => void }): Promise<Client | null> {
  const c = await openClone(t);
  if (!c) return null;
  const s = (await c.query<{ s: string }>(
    "SELECT prosrc AS s FROM pg_proc WHERE oid = 'public.get_ec_crawl_health()'::regprocedure")).rows[0]?.s ?? "";
  if (md5(s.replace(/\r\n/g, "\n")) === OLD_MD5) {
    await c.end();
    t.skip("local clone does not carry 20261022000000 yet");
    return null;
  }
  return c;
}

test("local (7): the live body is this file's; proconfig the search_path only", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    type Row = { s: string; cfg: string[] | null; def: boolean };
    const row = (await c.query<Row>(
      "SELECT prosrc AS s, proconfig AS cfg, prosecdef AS def FROM pg_proc WHERE oid = 'public.get_ec_crawl_health()'::regprocedure")).rows[0] as Row;
    // cc-267 (FIX-1293, 20261111005000) replaced this body; its pin is dispatcher-r16.test.ts.
    const live = row.s.replace(/\r\n/g, "\n");
    if (md5(live) !== "0365316a209dd5b5db80f81e9364b2b0") assert.equal(live, newBody());
    assert.deepEqual(row.cfg, ["search_path=public, cron, pg_temp"]);
    assert.equal(row.def, true);
  } finally {
    await c.end();
  }
});

test("local (7): dirty_set follows the cycle key both ways (rolled back)", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    await c.query(`UPDATE public.pipeline_state
                      SET value = value || jsonb_build_object('cycle', jsonb_build_object(
                            'since_at', '2026-10-18T21:53:00Z', 'target_at', '2026-10-18T22:31:59Z',
                            'staged_at', now(), 'dirty_donors', 16969))
                    WHERE key = 'entity_connections_donations'`);
    type DS = { ds: Record<string, unknown> };
    const staged = (await c.query<DS>("SELECT public.get_ec_crawl_health()->'dirty_set' AS ds")).rows[0]!.ds;
    assert.equal(staged["source"], "crawl_cycle");
    assert.equal(staged["donors"], 16969);
    assert.equal(staged["rows"], null);
    assert.equal(staged["capped"], false);
    assert.equal(staged["since_at"], "2026-10-18T21:53:00Z");
    assert.equal(staged["target_at"], "2026-10-18T22:31:59Z");
    assert.notEqual(staged["staged_at"], null);

    await c.query("UPDATE public.pipeline_state SET value = value - 'cycle' WHERE key = 'entity_connections_donations'");
    const caught = (await c.query<DS>("SELECT public.get_ec_crawl_health()->'dirty_set' AS ds")).rows[0]!.ds;
    assert.deepEqual(caught, {
      rows: null, donors: 0, capped: false, source: "caught_up", since_at: null, target_at: null, staged_at: null,
    });

    await c.query("UPDATE public.pipeline_state SET value = value || '{\"cycle\": null}'::jsonb WHERE key = 'entity_connections_donations'");
    const jsonNull = (await c.query<DS>("SELECT public.get_ec_crawl_health()->'dirty_set' AS ds")).rows[0]!.ds;
    assert.equal(jsonNull["source"], "caught_up");
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
