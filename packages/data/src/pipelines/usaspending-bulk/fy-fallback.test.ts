/**
 * FIX-1268 — the fiscal-year rollover: resolveFullFiles() tries FY, then FY−1
 * ONCE, and reports which one it used.
 *
 * The stub answers as USASpending's `list_monthly_files` does (listing-stub.ts):
 * the asked year's Fulls and the FY(All) delta, so the name parsing runs.
 *
 * The wrong-but-green line (rule 105): before FIX-1268 the run asked for FY2027
 * only, got no Full, and failSync'd — the "rollover" case below is that
 * listing, and it must resolve to FY2026 rather than to nothing.
 *
 * Runs via:  tsx --test src/pipelines/usaspending-bulk/fy-fallback.test.ts
 */

import { test } from "node:test";
import assert   from "node:assert/strict";
import { resolveFullFiles } from "./index";
import { apiListing } from "./listing-stub";

const OCT_2026 = [
  "FY2025_All_Contracts_Full_20260906.zip",
  "FY2026_All_Contracts_Full_20260806.zip",
  "FY2026_All_Contracts_Full_20260906.zip",
  "FY2026_All_Assistance_Full_20260906.zip",
  "FY(All)_All_Contracts_Delta_20260924.zip",
  "FY(All)_All_Assistance_Delta_20260923.zip",
  "FY2026_012_Contracts_Full_20260906.zip", // a per-agency file: not an _All_ Full
];

const facts = (r: Awaited<ReturnType<typeof resolveFullFiles>>) =>
  ({ requested: r.fiscal_year_requested, used: r.fiscal_year_used, fallback: r.fiscal_year_fallback });

test("the requested FY has a Full archive → used as is, no fallback, one listing", async () => {
  const b = apiListing([...OCT_2026, "FY2027_All_Contracts_Full_20261006.zip"]);
  const r = await resolveFullFiles("contracts", 2027, b);
  assert.deepEqual(facts(r), { requested: 2027, used: 2027, fallback: false });
  assert.deepEqual(r.files.map((f) => f.name), ["FY2027_All_Contracts_Full_20261006.zip"]);
  assert.deepEqual(b.asked, [["contracts", 2027]], "no FY−1 listing when FY answers");
});

test("the rollover (10-01 shape): no FY2027 Full yet → FY2026's newest, fallback stamped", async () => {
  const b = apiListing(OCT_2026);
  const r = await resolveFullFiles("contracts", 2027, b);
  assert.deepEqual(facts(r), { requested: 2027, used: 2026, fallback: true });
  assert.deepEqual(
    r.files.map((f) => [f.name, f.date]), [["FY2026_All_Contracts_Full_20260906.zip", "20260906"]],
    "the newest _All_ Full; neither the older one nor the per-agency file",
  );
  assert.deepEqual(r.deltas.map((f) => f.date), ["20260924"], "the delta the same listing names");
  assert.deepEqual(b.asked, [["contracts", 2027], ["contracts", 2026]]);
});

test("the fallback is per category and goes back ONE year only", async () => {
  // Assistance has FY2026; contracts with only FY2025 must NOT reach back two years.
  const b = apiListing([
    "FY2025_All_Contracts_Full_20260906.zip", "FY(All)_All_Contracts_Delta_20260924.zip",
    "FY2026_All_Assistance_Full_20260906.zip", "FY(All)_All_Assistance_Delta_20260923.zip",
  ]);
  assert.deepEqual(facts(await resolveFullFiles("assistance", 2027, b)), { requested: 2027, used: 2026, fallback: true });
  const contracts = await resolveFullFiles("contracts", 2027, b);
  assert.equal(contracts.fiscal_year_used, null, "FY2025 is two years back — not a fallback");
  assert.deepEqual(contracts.files, []);
});

test("the double miss: neither FY nor FY−1 → empty, used null, so the run failSyncs", async () => {
  const b = apiListing(["FY(All)_All_Contracts_Delta_20260924.zip"]);
  const r = await resolveFullFiles("contracts", 2027, b);
  assert.equal(r.files.length, 0);
  assert.deepEqual(facts(r), { requested: 2027, used: null, fallback: false });
  assert.deepEqual(b.asked, [["contracts", 2027], ["contracts", 2026]], "exactly two listings, then stop");
});
