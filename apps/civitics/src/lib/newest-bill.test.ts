/** cc-518 E: the line that says how new a city's bills are, from the rows the page holds. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cityBillsLine, newestCityBillDay, theseBillsLine } from "./newest-bill";

const NOW = new Date("2026-12-28T12:00:00Z");
const bill = (introduced_at: string | null, legistar_client: string | null = "seattle") => ({ introduced_at, metadata: legistar_client === null ? {} : { legistar_client } });

test("the newest bill's day, in words; a year and a day old, the month the record ends in", () => {
  assert.equal(cityBillsLine("Seattle", [bill("2026-04-15"), bill("2026-04-20"), bill(null)], NOW), "The newest of Seattle's bills on record was introduced April 20, 2026.");
  assert.equal(cityBillsLine("San Francisco", [bill("2020-09-17", "sfgov"), bill("2019-03-19", "sfgov")], NOW), "San Francisco's bills on record end in September 2020.");
  assert.equal(cityBillsLine("Austin", [bill("2025-12-28", "austintexas")], NOW), "The newest of Austin's bills on record was introduced December 28, 2025.");
  assert.equal(cityBillsLine("Austin", [bill("2025-12-27", "austintexas")], NOW), "Austin's bills on record end in December 2025.");
});

test("the first of a month is that day, whatever zone the reader's server is in", () => {
  assert.equal(cityBillsLine("Seattle", [bill("2026-12-01")], NOW), "The newest of Seattle's bills on record was introduced December 1, 2026.");
  assert.equal(cityBillsLine("Seattle", [bill("2024-03-01")], NOW), "Seattle's bills on record end in March 2024.");
});

test("no line where no row is a city's bill with a day: a state, the federal government, an empty list", () => {
  for (const rows of [[], [bill("2026-12-01", null)], [bill(null)], [{ introduced_at: "2026-12-01", metadata: null }], [{ introduced_at: "2026-12-01" }]]) {
    assert.deepEqual([newestCityBillDay(rows), cityBillsLine("Texas", rows, NOW)], [null, null]);
  }
  assert.equal(newestCityBillDay([bill("2026-12-01", null), bill("2026-04-20")]), "2026-04-20", "a row from elsewhere does not date the city's");
});

test("a body's list speaks of itself, and not of the city", () => {
  assert.equal(theseBillsLine([bill("2026-07-16", "austintexas"), bill("2026-07-23", "austintexas"), bill(null, "austintexas")]), "The newest of these was introduced July 23, 2026.");
  assert.equal(theseBillsLine([bill("2020-09-17", "sfgov")]), "The newest of these was introduced September 17, 2020.");
  assert.deepEqual([theseBillsLine([]), theseBillsLine([bill("2026-12-01", null)])], [null, null]);
});

const page = (rel: string) => readFileSync(join(__dirname, "..", "..", "app", rel), "utf8");

test("the city's page and the council's print it from the list each draws", () => {
  assert.match(page("jurisdictions/[id]/page.tsx"), /<Section title="Recent proposals" subtitle=\{cityBillsLine\(jurisdiction\.name, proposals\) \?\? undefined\}>/);
  assert.match(page("institutions/[id]/page.tsx"), /<SectionHeader title="Active Proposals" subtitle=\{theseBillsLine\(payload\?\.active_proposals \?\? \[\]\) \?\? undefined\} \/>/);
});
