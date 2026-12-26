/**
 * The clone cases of dispatcher-b1.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { QueryResult } from "pg";
import { openClone } from "./lib/clone-db";

// ---------------------------------------------------------------------------
// Behavioural — the clone, when migrated
// ---------------------------------------------------------------------------

test("clone: the slot functions on fixed instants, and NULL for refused forms", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    const fn = await c.query("SELECT 1 FROM pg_proc WHERE proname = 'cron_prev_slot' AND pronamespace = 'public'::regnamespace");
    if (fn.rowCount === 0) {
      t.skip("FIX-1329 not applied on this DB");
      return;
    }
    // UTC wall time, so the session TimeZone cannot move the expected text.
    const cases: [string, string, string | null, string | null][] = [
      ["0 16 * * 2", "2026-10-19 00:00Z", "2026-10-20 16:00:00", "2026-10-13 16:00:00"],
      ["0 16 * * 2", "2026-10-20 16:00Z", "2026-10-20 16:00:00", "2026-10-20 16:00:00"],
      ["30 6 * * *", "2026-10-20 00:45Z", "2026-10-20 06:30:00", "2026-10-19 06:30:00"],
      ["5 3 15 * *", "2026-10-15 03:04Z", "2026-10-15 03:05:00", "2026-09-15 03:05:00"],
      ["0 0 1 * *", "2026-12-31 23:59Z", "2027-01-01 00:00:00", "2026-12-01 00:00:00"],
      ["0 9,12 * * *", "2026-10-19 00:00Z", null, null],
      ["*/15 * * * *", "2026-10-19 00:00Z", null, null],
      ["60 1 * * *", "2026-10-19 00:00Z", null, null],
    ];
    for (const [s, now, next, prev] of cases) {
      const r: QueryResult<{ n: string | null; p: string | null }> = await c.query(
        "SELECT to_char(public.cron_next_slot($1, $2::timestamptz) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS n, " +
          "to_char(public.cron_prev_slot($1, $2::timestamptz) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS p",
        [s, now],
      );
      const row = r.rows[0]!;
      assert.equal(row.n, next, `next ${s} @ ${now}`);
      assert.equal(row.p, prev, `prev ${s} @ ${now}`);
    }
  } finally {
    await c.end();
  }
});
