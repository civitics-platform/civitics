/**
 * cc-396 — an official's state is read one way (src/lib/official-state.ts).
 *
 * The routes have no request harness in this app (every suite under src/ is a
 * pure unit test), so the rule, the district parse, the House pick and the
 * legacy filter string are exercised here directly. The PostgREST reads were
 * run on the clone and are in docs/cc/reports/cc-396.md.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  STATE_JURISDICTION_TYPES,
  OFFICIAL_STATE_EMBED,
  OFFICIAL_STATE_EMBED_INNER,
  officialState,
  districtNumber,
  pickRepresentatives,
  districtChoices,
  sittingMembers,
  officialChamber,
  onStateJurisdiction,
  legacyStateOrFilter,
} from "./official-state";

// ── officialState: the rule ───────────────────────────────────────────────────

test("a state jurisdiction beats a different metadata key", () => {
  assert.equal(
    officialState({ metadata: { state: "TX", state_abbr: "OK" }, jurisdictions: { short_name: "CA", type: "state" } }),
    "CA",
  );
});

test("each of the three types gives its short_name", () => {
  for (const type of STATE_JURISDICTION_TYPES) {
    assert.equal(officialState({ metadata: {}, jurisdictions: { short_name: "DC", type } }), "DC", type);
  }
});

test("a country jurisdiction falls to the key: state, then state_abbr", () => {
  const us = { short_name: "US", type: "country" };
  assert.equal(officialState({ metadata: { state: "WA" }, jurisdictions: us }), "WA");
  assert.equal(officialState({ metadata: { state_abbr: "OR" }, jurisdictions: us }), "OR");
  assert.equal(officialState({ metadata: { state: "WA", state_abbr: "OR" }, jurisdictions: us }), "WA");
});

test("a city or county jurisdiction is not a state, even with a two-letter short_name", () => {
  assert.equal(officialState({ metadata: {}, jurisdictions: { short_name: "SF", type: "city" } }), null);
  assert.equal(officialState({ metadata: { state: "CA" }, jurisdictions: { short_name: "LA", type: "county" } }), "CA");
});

test("neither a state jurisdiction nor a key gives null", () => {
  assert.equal(officialState({ metadata: {}, jurisdictions: { short_name: "US", type: "country" } }), null);
  assert.equal(officialState({ metadata: null, jurisdictions: null }), null);
  assert.equal(officialState({}), null);
  // blank values are absent values
  assert.equal(officialState({ metadata: { state: "  " }, jurisdictions: { short_name: "", type: "state" } }), null);
});

test("an embed returned as a one-element array reads the same", () => {
  assert.equal(officialState({ metadata: {}, jurisdictions: [{ short_name: "WY", type: "state" }] }), "WY");
});

test("the embeds name the FK hint get-official-person.ts uses", () => {
  assert.equal(OFFICIAL_STATE_EMBED, "jurisdictions!jurisdiction_id(short_name, type)");
  assert.equal(OFFICIAL_STATE_EMBED_INNER, "jurisdictions!jurisdiction_id!inner(short_name, type)");
});

// ── districtNumber ───────────────────────────────────────────────────────────

test("districtNumber reads the integer in a district_name", () => {
  assert.equal(districtNumber("District 8"), 8);
  assert.equal(districtNumber("04"), 4);
  assert.equal(districtNumber("District 52"), 52);
});

test("districtNumber is null for no name, At-Large, and the at-large code 0", () => {
  assert.equal(districtNumber(null), null);
  assert.equal(districtNumber(undefined), null);
  assert.equal(districtNumber(""), null);
  assert.equal(districtNumber("At-Large"), null);
  assert.equal(districtNumber("District 0"), null);
});

// ── pickRepresentatives: the House pick ──────────────────────────────────────

const rep = (name: string, district_name: string | null) => ({ name, district_name });
const WA = Array.from({ length: 10 }, (_, i) => rep(`WA-${i + 1}`, `District ${i + 1}`));

test("a district picks the Representative whose number it is", () => {
  assert.deepEqual(pickRepresentatives(WA, 8).map((r) => r.name), ["WA-8"]);
  assert.deepEqual(pickRepresentatives([rep("NY-4", "04"), rep("NY-3", "District 3")], 4).map((r) => r.name), ["NY-4"]);
});

test("a district no Representative carries picks none", () => {
  assert.deepEqual(pickRepresentatives(WA, 11), []);
});

test("no district and one Representative picks that one (at-large, delegate)", () => {
  assert.deepEqual(pickRepresentatives([rep("WY", null)], null).map((r) => r.name), ["WY"]);
  assert.deepEqual(pickRepresentatives([rep("WY", null)], undefined).map((r) => r.name), ["WY"]);
});

test("no district and ten Representatives picks none", () => {
  assert.deepEqual(pickRepresentatives(WA, null), []);
});

test("no Representatives picks none", () => {
  assert.deepEqual(pickRepresentatives([], null), []);
  assert.deepEqual(pickRepresentatives([], 3), []);
});

// ── districtChoices: the picker's list ───────────────────────────────────────

test("districtChoices is the sorted distinct numbers", () => {
  const shuffled = [
    rep("WA-10", "District 10"), rep("WA-1", "District 1"), rep("WA-5", "District 5"),
    rep("WA-1 again", "District 1"), rep("x", "04"),
  ];
  assert.deepEqual(districtChoices(shuffled), { districts: [1, 4, 5, 10], at_large: false });
});

test("a state whose Representatives carry no number is at-large", () => {
  assert.deepEqual(districtChoices([rep("WY", null)]), { districts: [], at_large: true });
});

test("a state with no Representatives is neither", () => {
  assert.deepEqual(districtChoices([]), { districts: [], at_large: false });
});

// ── the query builders ───────────────────────────────────────────────────────

type Call = [string, string, unknown, unknown?];
function recorder() {
  const calls: Call[] = [];
  const q = {
    eq(c: string, v: unknown) { calls.push(["eq", c, v]); return q; },
    in(c: string, v: readonly unknown[]) { calls.push(["in", c, [...v]]); return q; },
    not(c: string, op: string, v: unknown) { calls.push(["not", c, op, v]); return q; },
  };
  return { q, calls };
}

test("sittingMembers: exact title, active, a congress_gov key", () => {
  const a = recorder();
  sittingMembers(a.q, "Senator");
  assert.deepEqual(a.calls, [
    ["eq", "role_title", "Senator"],
    ["eq", "is_active", true],
    ["not", "source_ids->>congress_gov", "is", null],
  ]);
  const b = recorder();
  sittingMembers(b.q);
  assert.deepEqual(b.calls[0], ["in", "role_title", ["Senator", "Representative"]]);
});

// ── officialChamber: a sitting member by the title, else the key ────────────

const MEMBER_SRC = { congress_gov: "S000522", fec_candidate_id: "S0CA00199" };

test("a sitting Senator reads senate and a sitting Representative reads house", () => {
  assert.equal(officialChamber({ is_active: true, role_title: "Senator", source_ids: MEMBER_SRC, metadata: {} }), "senate");
  assert.equal(officialChamber({ is_active: true, role_title: "Representative", source_ids: MEMBER_SRC, metadata: null }), "house");
});

test("the title wins over a different metadata.chamber on a sitting member", () => {
  assert.equal(
    officialChamber({ is_active: true, role_title: "Representative", source_ids: MEMBER_SRC, metadata: { chamber: "senate" } }),
    "house",
  );
});

test("a state legislator with the exact title is not a member of Congress: it reads its key", () => {
  // The clone's 6 openstates `Representative` rows and 2 `Senator` rows (cc-404).
  const src = { openstates_id: "ocd-person/0000" };
  assert.equal(officialChamber({ is_active: true, role_title: "Representative", source_ids: src, metadata: {} }), null);
  assert.equal(officialChamber({ is_active: true, role_title: "Senator", source_ids: src, metadata: { chamber: "upper" } }), "upper");
  assert.equal(officialChamber({ is_active: true, role_title: "State Senator", source_ids: src, metadata: {} }), null);
});

test("a candidate reads its key, never the federal chamber", () => {
  const src = { fec_candidate_id: "S6TX00000" };
  assert.equal(officialChamber({ is_active: true, role_title: "Candidate for Senator", source_ids: src, metadata: {} }), null);
  assert.equal(officialChamber({ is_active: true, role_title: "Senator", source_ids: src, metadata: {} }), null);
});

test("a former member (inactive) reads its key; a blank key is null", () => {
  assert.equal(officialChamber({ is_active: false, role_title: "Senator", source_ids: MEMBER_SRC, metadata: {} }), null);
  assert.equal(officialChamber({ is_active: false, role_title: "Senator", source_ids: MEMBER_SRC, metadata: { chamber: " " } }), null);
  assert.equal(officialChamber({ role_title: "Senator", source_ids: MEMBER_SRC }), null);
});

test("onStateJurisdiction filters the referenced table on short_name and the three types", () => {
  const a = recorder();
  onStateJurisdiction(a.q, "WA");
  assert.deepEqual(a.calls, [
    ["eq", "jurisdictions.short_name", "WA"],
    ["in", "jurisdictions.type", ["state", "federal_district", "unincorporated_territory"]],
  ]);
});

// ── legacyStateOrFilter: widens, never narrows ───────────────────────────────

test("the legacy filter keeps both metadata arms and adds the jurisdiction arm", () => {
  assert.equal(
    legacyStateOrFilter("TX", ["a1", "b2"]),
    'jurisdiction_id.in.(a1,b2),metadata->>state.eq."TX",metadata->>state_abbr.eq."TX"',
  );
});

test("no state jurisdiction leaves the filter as it was", () => {
  assert.equal(legacyStateOrFilter("ZZ", []), 'metadata->>state.eq."ZZ",metadata->>state_abbr.eq."ZZ"');
});

test("quotes and backslashes are stripped so the logic tree stays well-formed", () => {
  assert.equal(legacyStateOrFilter('T"X\\', []), 'metadata->>state.eq."TX",metadata->>state_abbr.eq."TX"');
});
