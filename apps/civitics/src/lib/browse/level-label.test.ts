/** FIX-1558 — a territory's own row never prints "State" under LEVEL; its officials do. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { levelValue } from "./level-label";

const row = (kind: "jurisdiction" | "official" | "institution", secondary_label: string | null, level: string | null) =>
  ({ kind, secondary_label, facets: (level ? { jurisdiction_level: level } : {}) as Record<string, string> });

test("the District and a territory print their own type", () => {
  assert.equal(levelValue(row("jurisdiction", "federal_district", "state")), "federal_district");
  assert.equal(levelValue(row("jurisdiction", "unincorporated_territory", "state")), "unincorporated_territory");
  // an index not yet rebuilt gives them no level: the type prints all the same
  assert.equal(levelValue(row("jurisdiction", "unincorporated_territory", null)), "unincorporated_territory");
});

test("every other jurisdiction prints its level", () => {
  assert.equal(levelValue(row("jurisdiction", "state", "state")), "state");
  assert.equal(levelValue(row("jurisdiction", "county", "local")), "local");
  assert.equal(levelValue(row("jurisdiction", "country", "federal")), "federal");
  assert.equal(levelValue(row("jurisdiction", null, null)), null);
});

test("an official's and an institution's rows keep the level: neither carries the place's type", () => {
  assert.equal(levelValue(row("official", "Mayor", "state")), "state");
  assert.equal(levelValue(row("institution", "legislature_unicameral", "state")), "state");
  assert.equal(levelValue(row("official", "Governor", null)), null);
});
