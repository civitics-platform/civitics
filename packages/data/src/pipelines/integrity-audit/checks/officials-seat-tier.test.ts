/**
 * FIX-1473 — the federal seat counts take the elected tier.
 *
 * `senator_count`, `senators_per_state`, `rep_count` and `missing_party` read
 * any active bioguide row whose role ILIKEs senator / representative, so a kept
 * FEC candidate row that carries a bioguide (cc-344's current-cycle adopt, F5)
 * counted as a seat. They now add `tier = 'elected'`, the predicate the
 * President and Vice President checks beside them already use.
 *
 * Pure: each of the four queries carries the predicate. Clone
 * (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK: an active
 * `Candidate for Senator` row and an active `Candidate for Representative` row,
 * each with a bioguide and no party, move none of the four.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/integrity-audit/checks/officials-seat-tier.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { officialsChecks } from "./officials";
import type { CheckContext, CheckResult } from "../types";
import { cloneDsn } from "../../../__tests__/lib/clone-db";

const SEAT_CATEGORIES = [
  "officials.senator_count",
  "officials.senators_per_state",
  "officials.rep_count",
  "officials.missing_party",
] as const;

test("FIX-1473 each of the four seat queries carries tier = 'elected'", async () => {
  const seen: string[] = [];
  const query = (async (sql: string) => {
    seen.push(sql);
    return /COUNT\(\*\)/.test(sql) && !/GROUP BY/.test(sql) ? [{ count: "0" }] : [];
  }) as CheckContext["query"];
  await officialsChecks({ query });
  const seat = seen.filter(
    (s) => /ILIKE '%senator%'|ILIKE '%representative%'/.test(s) && /congress_gov/.test(s),
  );
  assert.equal(seat.length, 4, "senator_count, senators_per_state, rep_count, missing_party");
  for (const s of seat) assert.match(s, /tier = 'elected'/);
});

const LOCAL_DSN = cloneDsn();

test("clone: an active candidate-tier row with a bioguide moves none of the four", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  const query = (async (sql: string, params?: unknown[]) =>
    (await c.query(sql, params as unknown[] | undefined)).rows) as CheckContext["query"];
  const seats = (rs: CheckResult[]) =>
    SEAT_CATEGORIES.map((k) => {
      const r = rs.find((x) => x.category === k);
      // senators_per_state is pushed only when a state is off; absent is "none off".
      return r ? { k, actual: r.actual, sample: JSON.stringify(r.sample) } : { k, actual: null, sample: "[]" };
    });
  try {
    await c.query("BEGIN");
    const before = seats(await officialsChecks({ query }));
    await c.query(
      `INSERT INTO public.officials (full_name, first_name, last_name, role_title, jurisdiction_id, tier, is_active, party, source_ids)
       SELECT v.full_name, 'Zztest', v.last_name, v.role_title, j.jid, 'candidate', true, NULL, jsonb_build_object('congress_gov', v.bioguide)
         FROM (VALUES ('Zztest Seatcandidate', 'Seatcandidate', 'Candidate for Senator', 'Z900001'),
                      ('Zztest Housecandidate', 'Housecandidate', 'Candidate for Representative', 'Z900002')) AS v(full_name, last_name, role_title, bioguide)
         CROSS JOIN (SELECT jurisdiction_id AS jid FROM public.officials
                      WHERE role_title = 'Senator' AND is_active AND tier = 'elected' AND source_ids ? 'congress_gov'
                      ORDER BY id LIMIT 1) j`,
    );
    const after = seats(await officialsChecks({ query }));
    assert.deepEqual(after, before);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
