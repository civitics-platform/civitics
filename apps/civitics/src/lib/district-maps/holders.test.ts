// cc-411 P9 — which read answers "who holds it" for a jurisdictions row.
// Rows mirror the clone's (2026-12-13): WA-6, WY at-large, DC's delegate
// district, LD 26 upper/lower, Washington, DC, Puerto Rico, Kitsap County.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { congressionalNumber, holderPlan, needsParentState, type HolderJurisdictionRow } from "./holders";

const row = (type: string, short_name: string | null, metadata: Record<string, unknown> | null = {}, census_geoid: string | null = null): HolderJurisdictionRow => ({
  id: "00000000-0000-4000-8000-000000000000", type, short_name, census_geoid, metadata,
});

const cd = (state: string, districtId: string) =>
  row("district", `${state}-x`, { chamber: "congressional", state_abbr: state, district_id: districtId });

describe("congressionalNumber", () => {
  it("reads district_id; at-large (00) and a delegate's (98) are no number", () => {
    assert.equal(congressionalNumber(cd("WA", "06")), 6);
    assert.equal(congressionalNumber(cd("WY", "00")), null);
    assert.equal(congressionalNumber(cd("DC", "98")), null);
  });

  it("falls back to the GEOID's last two digits", () => {
    assert.equal(congressionalNumber(row("district", null, { chamber: "congressional" }, "5306")), 6);
  });
});

describe("holderPlan", () => {
  it("a congressional district: the state's Representative for its number", () => {
    assert.deepEqual(holderPlan(cd("WA", "06")), { kind: "congressional", read: "representative", state: "WA", number: 6 });
    assert.deepEqual(holderPlan(cd("WY", "00")), { kind: "congressional", read: "representative", state: "WY", number: null });
    assert.deepEqual(holderPlan(cd("DC", "98")), { kind: "congressional", read: "representative", state: "DC", number: null });
  });

  it("a congressional district with no state_abbr takes its parent's", () => {
    const r = row("district", "WA-6", { chamber: "congressional", district_id: "06" });
    assert.equal(needsParentState(r), true);
    assert.deepEqual(holderPlan(r, "WA"), { kind: "congressional", read: "representative", state: "WA", number: 6 });
    assert.deepEqual(holderPlan(r), { kind: "congressional", read: "none" });
    assert.equal(needsParentState(cd("WA", "06")), false);
  });

  it("a legislative district: the officials linked to it", () => {
    assert.deepEqual(holderPlan(row("district", "SD 026", { chamber: "upper" })), { kind: "upper", read: "district_officials" });
    assert.deepEqual(holderPlan(row("district", "HD 026", { chamber: "lower" })), { kind: "lower", read: "district_officials" });
  });

  it("a state: its Senators; DC and a territory: the delegate", () => {
    assert.deepEqual(holderPlan(row("state", "WA")), { kind: "state", read: "senators", state: "WA" });
    assert.deepEqual(holderPlan(row("federal_district", "DC")), { kind: "federal_district", read: "representative", state: "DC", number: null });
    assert.deepEqual(holderPlan(row("unincorporated_territory", "PR")), { kind: "territory", read: "representative", state: "PR", number: null });
  });

  it("a county or anything else: nobody", () => {
    assert.deepEqual(holderPlan(row("county", "Kitsap")), { kind: "county", read: "none" });
    assert.deepEqual(holderPlan(row("city", "Seattle")), { kind: "other", read: "none" });
    assert.deepEqual(holderPlan(row("district", "X", { chamber: "school" })), { kind: "other", read: "none" });
  });
});
