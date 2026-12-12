/**
 * cc-407 (FIX-1508) — a user's districts are read one way
 * (src/lib/user-districts.ts): live constituent grants, else the saved pair,
 * else none; and "I moved" ends what the new address did not match.
 *
 * The jurisdiction rows below are the clone's (2026-12-12), ids included.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  congressionalDistrict,
  districtsFromGrants,
  districtsFromPreferences,
  reconcileConstituentGrants,
  resolveUserDistricts,
  userJurisdictionHref,
  type ConstituentGrantRow,
  type GrantJurisdictionRow,
} from "./user-districts";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const FUTURE = "2028-05-29T04:45:34.568Z";
const PAST = "2026-12-01T00:00:00Z";

// ── The clone's rows ────────────────────────────────────────────────────────

const WA: GrantJurisdictionRow = {
  id: "64bf2ad8-6990-4e9b-8cd0-12953b71c705", name: "Washington", short_name: "WA", type: "state", metadata: {},
};
const WA6: GrantJurisdictionRow = {
  id: "d5cad923-7ef7-4014-853d-0c0b189b9ebb", name: "Washington Congressional District 6", short_name: "WA-6",
  type: "district", metadata: { chamber: "congressional", state_abbr: "WA", district_id: "06" },
  parent_short_name: "WA",
};
const SD26: GrantJurisdictionRow = {
  id: "ccb47d51-9553-4900-9765-5371b96673ae", name: "Washington Legislative (Senate) District 26", short_name: "SD 026",
  type: "district", metadata: { chamber: "upper", state_abbr: "WA", district_id: "026" },
};
const HD26: GrantJurisdictionRow = {
  id: "7a4c2c85-8893-44cb-b7c4-cde1b6b7d14b", name: "Washington Legislative (House) District 26", short_name: "HD 026",
  type: "district", metadata: { chamber: "lower", state_abbr: "WA", district_id: "026" },
};
const KITSAP: GrantJurisdictionRow = {
  id: "3181556b-178e-4c41-b893-a170835ea2f6", name: "Kitsap County", short_name: "Kitsap", type: "county", metadata: {},
};
const CRAIG = [KITSAP, HD26, WA, SD26, WA6];

function grant(j: GrantJurisdictionRow, over: Partial<ConstituentGrantRow> = {}): ConstituentGrantRow {
  return { target_id: j.id, status: "active", expires_at: FUTURE, granted_at: "2026-05-29T04:45:34.568Z", ...over };
}

// ── D1: grants first ────────────────────────────────────────────────────────

test("Craig's five grants: WA, district 6, SD 26, HD 26, Kitsap, in display order", () => {
  const d = resolveUserDistricts(CRAIG.map((j) => grant(j)), CRAIG, null, NOW);
  assert.equal(d.source, "grants");
  assert.equal(d.state, "WA");
  assert.equal(d.congressional, 6);
  assert.equal(d.upperId, SD26.id);
  assert.deepEqual(d.lowerIds, [HD26.id]);
  assert.equal(d.countyId, KITSAP.id);
  assert.deepEqual(
    d.jurisdictions.map((j) => [j.name, j.chamber]),
    [
      ["Washington", null],
      ["Washington Congressional District 6", "congressional"],
      ["Washington Legislative (Senate) District 26", "upper"],
      ["Washington Legislative (House) District 26", "lower"],
      ["Kitsap County", null],
    ],
  );
});

test("the grants win over a saved pair that says otherwise", () => {
  const d = resolveUserDistricts(CRAIG.map((j) => grant(j)), CRAIG, { home_state: "TX", home_district: 7 }, NOW);
  assert.equal(d.source, "grants");
  assert.equal(d.state, "WA");
  assert.equal(d.congressional, 6);
});

test("a state grant alone gives the state and no district", () => {
  const d = resolveUserDistricts([grant(WA)], [WA], null, NOW);
  assert.equal(d.source, "grants");
  assert.equal(d.state, "WA");
  assert.equal(d.congressional, null);
  assert.equal(d.upperId, null);
  assert.deepEqual(d.lowerIds, []);
  assert.equal(d.countyId, null);
  assert.deepEqual(d.jurisdictions.map((j) => j.id), [WA.id]);
});

test("a congressional row with no state_abbr takes its parent's short_name", () => {
  const row = { ...WA6, metadata: { chamber: "congressional", district_id: "06" }, parent_short_name: "WA" };
  const d = districtsFromGrants([grant(row)], [row], NOW);
  assert.equal(d?.state, "WA");
  assert.equal(d?.congressional, 6);
});

test("an expired grant beside a saved pair: the pair is read", () => {
  const grants = CRAIG.map((j) => grant(j, { expires_at: PAST }));
  const d = resolveUserDistricts(grants, CRAIG, { home_state: "wa", home_district: 6 }, NOW);
  assert.equal(d.source, "preferences");
  assert.equal(d.state, "WA");
  assert.equal(d.congressional, 6);
  assert.equal(d.upperId, null);
  assert.deepEqual(d.lowerIds, []);
  assert.deepEqual(d.jurisdictions, []);
});

test("a grant whose status is expired is not read, nor a revoked one", () => {
  const grants = [grant(WA6, { status: "expired" }), grant(WA, { status: "revoked" })];
  assert.equal(districtsFromGrants(grants, [WA6, WA], NOW), null);
});

test("no grant and no pair is none; a pair with no state is none", () => {
  assert.equal(resolveUserDistricts([], [], null, NOW).source, "none");
  assert.equal(resolveUserDistricts([], [], { home_state: null, home_district: 4 }, NOW).source, "none");
  assert.equal(resolveUserDistricts([], [], { home_state: "  ", home_district: null }, NOW).source, "none");
});

test("grants on rows that give no state (a county alone) fall through to the pair", () => {
  const d = resolveUserDistricts([grant(KITSAP)], [KITSAP], { home_state: "WA", home_district: null }, NOW);
  assert.equal(d.source, "preferences");
  assert.equal(d.congressional, null);
});

test("an at-large state: district 00 reads at-large", () => {
  const AK: GrantJurisdictionRow = { id: "ak", name: "Alaska", short_name: "AK", type: "state", metadata: {} };
  const AKAL: GrantJurisdictionRow = {
    id: "ak-al", name: "Alaska At-Large Congressional District", short_name: "AK-AL", type: "district",
    metadata: { chamber: "congressional", state_abbr: "AK", district_id: "00" },
  };
  const d = resolveUserDistricts([grant(AK), grant(AKAL)], [AK, AKAL], null, NOW);
  assert.equal(d.state, "AK");
  assert.equal(d.congressional, "at-large");
});

test("congressionalDistrict: 06 is 6; 00, 98 and a missing id are at-large", () => {
  assert.equal(congressionalDistrict("06"), 6);
  assert.equal(congressionalDistrict("12"), 12);
  assert.equal(congressionalDistrict("00"), "at-large");
  assert.equal(congressionalDistrict("98"), "at-large");
  assert.equal(congressionalDistrict(undefined), "at-large");
  assert.equal(congressionalDistrict(""), "at-large");
});

test("DC: the federal_district row and delegate district 98", () => {
  const DC: GrantJurisdictionRow = { id: "dc", name: "District of Columbia", short_name: "DC", type: "federal_district", metadata: {} };
  const DC98: GrantJurisdictionRow = {
    id: "dc-98", name: "District of Columbia Delegate District (at Large)", short_name: "DC-98", type: "district",
    metadata: { chamber: "congressional", state_abbr: "DC", district_id: "98" },
  };
  const d = resolveUserDistricts([grant(DC), grant(DC98)], [DC, DC98], null, NOW);
  assert.equal(d.state, "DC");
  assert.equal(d.congressional, "at-large");
});

test("two lower districts (New Hampshire's floterial): both are read", () => {
  const NH: GrantJurisdictionRow = { id: "c81fdcb9", name: "New Hampshire", short_name: "NH", type: "state", metadata: {} };
  const NH1: GrantJurisdictionRow = {
    id: "d8511b3d", name: "New Hampshire Congressional District 1", short_name: "NH-1", type: "district",
    metadata: { chamber: "congressional", state_abbr: "NH", district_id: "01" },
  };
  const SD20: GrantJurisdictionRow = {
    id: "f312bf9b", name: "New Hampshire State Senate District 20", short_name: "SD 020", type: "district",
    metadata: { chamber: "upper", state_abbr: "NH" },
  };
  const H24: GrantJurisdictionRow = {
    id: "6f1efb43", name: "New Hampshire State House District Hillsborough 24", short_name: "HD 524", type: "district",
    metadata: { chamber: "lower", state_abbr: "NH" },
  };
  const H41: GrantJurisdictionRow = {
    id: "ae9d3068", name: "New Hampshire State House District Hillsborough 41", short_name: "HD 541", type: "district",
    metadata: { chamber: "lower", state_abbr: "NH" },
  };
  const HILLS: GrantJurisdictionRow = { id: "82d82143", name: "Hillsborough County", short_name: "Hillsborough", type: "county", metadata: {} };
  const rows = [NH, NH1, HILLS, SD20, H24, H41];
  const d = resolveUserDistricts(rows.map((j) => grant(j)), rows, null, NOW);
  assert.equal(d.state, "NH");
  assert.equal(d.congressional, 1);
  assert.equal(d.upperId, SD20.id);
  assert.deepEqual(d.lowerIds, [H24.id, H41.id]);
  assert.equal(d.countyId, HILLS.id);
});

test("two live congressional grants (a legacy move): the newest grant wins", () => {
  const WA9: GrantJurisdictionRow = {
    id: "wa9", name: "Washington Congressional District 9", short_name: "WA-9", type: "district",
    metadata: { chamber: "congressional", state_abbr: "WA", district_id: "09" },
  };
  const grants = [grant(WA6, { granted_at: "2026-01-01T00:00:00Z" }), grant(WA9, { granted_at: "2026-11-01T00:00:00Z" })];
  assert.equal(districtsFromGrants(grants, [WA6, WA9], NOW)?.congressional, 9);
});

test("a grant whose jurisdiction row was not found is skipped", () => {
  const d = districtsFromGrants([grant(WA6), { ...grant(WA), target_id: "missing" }], [WA6], NOW);
  assert.deepEqual(d?.jurisdictions.map((j) => j.id), [WA6.id]);
});

test("the saved pair: a district of 0 or none reads null", () => {
  assert.equal(districtsFromPreferences({ home_state: "VT", home_district: null })?.congressional, null);
  assert.equal(districtsFromPreferences({ home_state: "VT", home_district: 0 })?.congressional, null);
  assert.equal(districtsFromPreferences(null), null);
});

test("a district links to /districts, any other jurisdiction to /jurisdictions", () => {
  assert.equal(userJurisdictionHref({ id: WA6.id, type: "district" }), `/districts/${WA6.id}`);
  assert.equal(userJurisdictionHref({ id: WA.id, type: "state" }), `/jurisdictions/${WA.id}`);
  assert.equal(userJurisdictionHref({ id: KITSAP.id, type: "county" }), `/jurisdictions/${KITSAP.id}`);
});

// ── D6: "I moved" ───────────────────────────────────────────────────────────

const CRAIG_IDS = CRAIG.map((j) => j.id);

test("the same address again: nothing ends, nothing is added", () => {
  const r = reconcileConstituentGrants(CRAIG_IDS, [...CRAIG_IDS].reverse());
  assert.deepEqual(r.end, []);
  assert.deepEqual(r.add, []);
  assert.deepEqual(new Set(r.keep), new Set(CRAIG_IDS));
});

test("a move inside the state: the state stays, the other four change", () => {
  const seattle = [WA.id, "wa-cd-9", "wa-sd-37", "wa-hd-37", "king-county"];
  const r = reconcileConstituentGrants(CRAIG_IDS, seattle);
  assert.deepEqual(r.keep, [WA.id]);
  assert.deepEqual(new Set(r.end), new Set([WA6.id, SD26.id, HD26.id, KITSAP.id]));
  assert.deepEqual(r.add, ["wa-cd-9", "wa-sd-37", "wa-hd-37", "king-county"]);
});

test("a move to another state: all five end and the new ones are added", () => {
  const manchester = ["c81fdcb9", "d8511b3d", "82d82143", "f312bf9b", "6f1efb43", "ae9d3068"];
  const r = reconcileConstituentGrants(CRAIG_IDS, manchester);
  assert.deepEqual(r.keep, []);
  assert.deepEqual(new Set(r.end), new Set(CRAIG_IDS));
  assert.deepEqual(r.add, manchester);
});

test("an inconclusive result (no match): nothing ends", () => {
  const r = reconcileConstituentGrants(CRAIG_IDS, []);
  assert.deepEqual(r.end, []);
  assert.deepEqual(r.add, []);
  assert.deepEqual(r.keep, CRAIG_IDS);
});

test("a first verification: everything is added, nothing ends", () => {
  const r = reconcileConstituentGrants([], CRAIG_IDS);
  assert.deepEqual(r.end, []);
  assert.deepEqual(r.add, CRAIG_IDS);
});
