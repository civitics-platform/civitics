/**
 * cc-383 — FIX-1493 M10: the readers of a boxed unit's several windows.
 *   scripts/fix1484-read-pass.sql   P2 / P3 print rows and windows apart
 *
 * Runs via:  tsx --test src/__tests__/fix1493-read-pass.test.ts
 *
 * Under ec_crawl.unit_box_seconds one entity_connections_rebuild row (one CALL)
 * can carry several window objects in metadata.units, as a NULL-mode run's
 * always could. P2's `units` counted rows and P3 printed each row's objects
 * whole; both now print the window objects apart (donations / stats), and a
 * row's unit_box_seconds and stats_hold (M3 'request' / M4 'wait').
 * Text: the two counts and the two keys are in the file. Clone
 * (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK: three planted rows (a
 * boxed donations unit with three windows, an M4 wait unit with none, a boxed
 * stats unit with two) read as three units and five windows, each row's own.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { read } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const STATS = "entity_connection_stats_windows";
const DON = "donations_incr_windows";

test("fix1484-read-pass.sql: P2 counts window objects apart from rows, with the boxed and held rows; P3 prints each row's windows, box and hold", () => {
  const src = read(path.join(ROOT, "scripts", "fix1484-read-pass.sql"));
  const p2 = src.slice(src.indexOf("-- P2 the cycles"), src.indexOf("-- P3 the units"));
  const p3 = src.slice(src.indexOf("-- P3 the units"), src.indexOf("-- P4 the ticks"));
  assert.ok(p2.includes("count(*) FILTER (WHERE e->>'unit' ~ '^donations_\\w+_windows window \\d+/16$') AS don_windows"));
  assert.ok(p2.includes("count(*) FILTER (WHERE e->>'unit' ~ '^entity_connection_stats_windows window \\d+/16$') AS stats_windows"));
  assert.match(p2, /'windows', jsonb_build_object\('donations', COALESCE\(ob\.don_windows, 0\), 'stats', COALESCE\(ob\.stats_windows, 0\)\)/);
  assert.match(p2, /'boxed_units', cz\.boxed_units, 'stats_holds', cz\.stats_holds/);
  assert.match(p3, /'windows', \(SELECT jsonb_build_object\(/);
  assert.match(p3, /'unit_box_seconds', v\.metadata->'unit_box_seconds', 'stats_hold', v\.metadata->'stats_hold'/);
});

async function inTx(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>): Promise<void> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  try {
    await c.query("BEGIN");
    try {
      await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

test("clone: fix1484-read-pass.sql P2 / P3 print a boxed pass's rows and its windows apart, and a row's box and stats hold", async (t) => {
  const src = read(path.join(ROOT, "scripts", "fix1484-read-pass.sql"));
  const part = (from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to));
  await inTx(t, async (c) => {
    const w = (await c.query("SELECT (now() - interval '1 hour')::text AS lo, (now() + interval '1 hour')::text AS hi")).rows[0];
    // cc-394: the file's own lo / hi literals, whatever the last read set them to (cc-389's d8c51a48
    // moved them off the 12-06 / 12-07 pair this case once named, and P2 then read no pass).
    const [, fileLo, fileHi] = /WITH w AS \(SELECT '([^']+)'::timestamptz AS lo, '([^']+)'::timestamptz AS hi\)/.exec(src)!;
    const lit = (s: string) => s.replaceAll(`'${fileLo}'`, `'${w.lo}'`).replaceAll(`'${fileHi}'`, `'${w.hi}'`);
    const ins = (mins: number, status: string, md: Record<string, unknown>) =>
      c.query(
        `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
         VALUES ('entity_connections_rebuild', $1, now() - make_interval(mins => $2::int), now() - make_interval(mins => $2::int) + interval '50 seconds', $3::jsonb)`,
        [status, mins, JSON.stringify(md)],
      );
    const win = (arm: string, i: number) => ({ unit: `${arm} window ${i}/16`, seconds: 10, rows: 0 });
    await c.query("DELETE FROM public.data_sync_log WHERE pipeline = 'entity_connections_rebuild' AND started_at >= now() - interval '1 hour' AND started_at < now() + interval '1 hour'");
    await ins(30, "partial", { cycle_started_at: "x", next_arm: "rebuild_entity_connections_gifts", unit_box_seconds: 60, units: [1, 2, 3].map((i) => win(DON, i)) });
    await ins(20, "partial", { cycle_started_at: "x", next_arm: `${STATS} (window 1/16)`, stats_hold: "wait", units: [] });
    await ins(10, "partial", { cycle_started_at: "x", next_arm: `${STATS} (window 3/16)`, unit_box_seconds: 60, units: [win(STATS, 1), win(STATS, 2)] });
    const p2 = JSON.parse((await c.query(lit(part("-- P2 the cycles", "-- P3 the units")))).rows[0].p2_passes);
    const pass = p2.passes[0];
    assert.equal(pass.units, 3, "three rows");
    assert.deepEqual(pass.windows, { donations: 3, stats: 2 });
    assert.equal(pass.boxed_units, 2);
    assert.equal(pass.stats_holds, 1);
    const p3 = JSON.parse((await c.query(lit(part("-- P3 the units", "-- P4 the ticks")))).rows[0].p3_units);
    assert.deepEqual(p3.units.map((u: { windows: unknown }) => u.windows), [{ donations: 3, stats: 0 }, { donations: 0, stats: 0 }, { donations: 0, stats: 2 }]);
    assert.deepEqual(p3.units.map((u: { stats_hold: unknown }) => u.stats_hold), [null, "wait", null]);
    assert.deepEqual(p3.units.map((u: { unit_box_seconds: unknown }) => u.unit_box_seconds), [60, null, 60]);
  });
});

