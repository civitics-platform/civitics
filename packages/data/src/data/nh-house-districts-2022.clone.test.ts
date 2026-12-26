/**
 * The clone cases of nh-house-districts-2022.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { QueryResult } from "pg";
import { tigerDistrictId, districtName } from "./nh-house-districts";
import { districts, bases, floterials, label } from "../__tests__/lib/nh-house-districts-2022";
import { openClone } from "../__tests__/lib/clone-db";

interface CoreRow { from_official: string; from_jurisdiction: string }

// ── Against the live district rows ───────────────────────────────────────────

test("all 164 base districts resolve to a TIGER row, and no floterial id collides", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  try {
    const { rows } = await client.query<{ district_id: string; name: string }>(
      `SELECT metadata->>'district_id' AS district_id, name
         FROM public.jurisdictions
        WHERE type = 'district'
          AND metadata->>'state_abbr' = 'NH'
          AND metadata->>'chamber' = 'lower'
          AND metadata->>'source' = 'tiger'`,
    );
    const live = new Map(rows.map((r) => [r.district_id, r.name]));
    assert.equal(live.size, 164, "NH has 164 TIGER lower-house rows");

    for (const b of bases) {
      const id = tigerDistrictId(b.county, b.number);
      assert.ok(live.has(id), `base ${label(b)} -> ${id} has no TIGER row`);
      assert.equal(live.get(id), districtName(b.county, b.number),
        `base ${label(b)} -> ${id} name mismatch`);
    }
    assert.equal(bases.length, 164);

    // The floterials take ids in the same space; none may already be taken.
    for (const f of floterials) {
      const id = tigerDistrictId(f.county, f.number);
      assert.equal(live.has(id), false, `floterial ${label(f)} -> ${id} collides with a TIGER row`);
    }
  } finally {
    await client.end().catch(() => {});
  }
});

test("link_officials_to_districts() normalises both sides of a floterial name alike", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  try {
    // The tier-3 "exact core" normalisation, lifted verbatim from the body of
    // link_officials_to_districts() (FIX-913), with the input expression left
    // as a parameter. Asserting it here is what lets FIX-914 ship WITHOUT
    // touching that function: a derived row named in the TIGER pattern reduces
    // to the same core as the official's district_name.
    const core = (arg: string): string => String.raw`
      regexp_replace(
        regexp_replace(
          regexp_replace(
            regexp_replace(
              regexp_replace(
                regexp_replace(lower(${arg}::text), '^' || lower('New Hampshire') || '\s+', ''),
                '\m(state house district|state senate district|senatorial district|house district|senate district|district)\M', ' ', 'g'),
              '\s+and\s+', '-', 'g'),
            '[^a-z0-9]+', '-', 'g'),
          '^-+|-+$', '', 'g'),
        '-([0-9])$', '-0\1')`;

    const sql = `SELECT ${core("$1")} AS from_official, ${core("$2")} AS from_jurisdiction`;
    for (const f of floterials) {
      const args: string[] = [label(f), districtName(f.county, f.number)];
      const res: QueryResult<CoreRow> = await client.query(sql, args);
      assert.equal(res.rows[0]!.from_official, res.rows[0]!.from_jurisdiction,
        `${label(f)} does not normalise to the same core as its derived row name`);
    }

    // Spot the canonical case explicitly so a regression names itself.
    const spot = await client.query<{ c: string }>(
      `SELECT ${core("$1")} AS c`, ["Belknap 8"]);
    assert.equal(spot.rows[0]!.c, "belknap-08");
  } finally {
    await client.end().catch(() => {});
  }
});

test("no floterial seats fewer representatives than are sitting for it", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  try {
    // An independent tie between the statute and our own officials data: a
    // district cannot seat more representatives than it elects. `<=` rather
    // than `=` because a vacancy is normal and must not turn this red — but a
    // transcription that UNDERCOUNTS seats (the failure that would mis-size a
    // district) still fails here.
    const { rows } = await client.query<{ district_name: string; seated: string }>(
      `SELECT o.district_name, count(*)::text AS seated
         FROM public.officials o
         JOIN public.governing_bodies gb ON gb.id = o.governing_body_id
         JOIN public.jurisdictions p ON p.id = gb.jurisdiction_id AND p.type = 'state'
        WHERE p.fips_code = '33'
          AND gb.type = 'legislature_lower'
          AND o.is_active
          AND NOT COALESCE(o.is_synthetic, false)
          AND o.district_name IS NOT NULL
        GROUP BY 1`,
    );
    const seated = new Map(rows.map((r) => [r.district_name, Number(r.seated)]));
    for (const d of districts) {
      const n = seated.get(label(d)) ?? 0;
      assert.ok(n <= d.seats,
        `${label(d)}: ${n} representatives seated but the statute gives it ${d.seats}`);
    }
    const flotSeated = floterials.reduce((n, f) => n + (seated.get(label(f)) ?? 0), 0);
    assert.equal(flotSeated, 58, "the 58 unlinked representatives are exactly the floterial seats");
  } finally {
    await client.end().catch(() => {});
  }
});
