/**
 * The clone cases of dispatcher.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { openClone } from "./lib/clone-db";

async function connect(t: { skip: (m: string) => void }): Promise<Client | null> {
  const c = await openClone(t);
  if (!c) return null;
  const fn = await c.query(
    "SELECT 1 FROM pg_proc WHERE proname = 'in_blackout' AND pronamespace = 'public'::regnamespace",
  );
  if (fn.rowCount === 0) {
    await c.end();
    t.skip("FIX-1308 not applied on this DB");
    return null;
  }
  return c;
}

test("in_blackout on the clone: inside, outside, wrap-around, and fail-open (BEGIN … ROLLBACK)", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const key = "cc224_blackout_probe";
    const set = (v: unknown) =>
      c.query(
        "INSERT INTO public.pipeline_state (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
        [key, JSON.stringify(v)],
      );
    const at = async (iso: string) =>
      (await c.query("SELECT public.in_blackout($1, $2::timestamptz) AS b", [key, iso])).rows[0].b as boolean;

    await set({ blackout: [{ from: "06:45", to: "09:00" }] });
    assert.equal(await at("2026-10-15T07:00:00Z"), true, "inside");
    assert.equal(await at("2026-10-15T09:00:00Z"), false, "the end is exclusive");
    assert.equal(await at("2026-10-15T06:44:59Z"), false, "before");

    await set({ blackout: [{ from: "23:00", to: "01:00" }] });
    assert.equal(await at("2026-10-15T23:30:00Z"), true, "wrap-around, before midnight");
    assert.equal(await at("2026-10-16T00:30:00Z"), true, "wrap-around, after midnight");
    assert.equal(await at("2026-10-15T12:00:00Z"), false, "wrap-around, outside");

    await set({ blackout: "06:45-09:00" });
    assert.equal(await at("2026-10-15T07:00:00Z"), false, "non-array → open");
    await set({ blackout: [{ from: "nope", to: "09:00" }] });
    assert.equal(await at("2026-10-15T07:00:00Z"), false, "unparseable entry → ignored");
    assert.equal(
      (await c.query("SELECT public.in_blackout('cc224_no_such_key') AS b")).rows[0].b,
      false,
      "absent key → open",
    );
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
});
