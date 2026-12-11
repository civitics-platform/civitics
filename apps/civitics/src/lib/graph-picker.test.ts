// FIX-1488 (cc-393, D6) — the graph picker's officials: the merge-shell filters
// the read applies, and a linked record's subtitle.

import { test } from "node:test";
import assert from "node:assert/strict";
import { MERGE_STUB_MARKER_KEYS } from "@civitics/db";
import { MERGE_SHELL_FILTERS, pickerPersons, pickerSubtitle, type PickerOfficial } from "./graph-picker";

/** What PostgREST makes of `source_ids-><key>=is.null`: the key absent (a JSON null is present). */
const passes = (sourceIds: Record<string, unknown>) =>
  MERGE_SHELL_FILTERS.every(([column, operator, value]) => {
    assert.equal(operator, "is");
    assert.equal(value, null);
    const key = column.replace(/^source_ids->/, "");
    return !(key in sourceIds);
  });

test("D6(a): the read filters on each of FIX-939's three marker keys, with -> (not ->>)", () => {
  assert.deepEqual(
    MERGE_SHELL_FILTERS.map(([c]) => c),
    MERGE_STUB_MARKER_KEYS.map((k) => `source_ids->${k}`),
  );
  assert.equal(MERGE_SHELL_FILTERS.length, 3);
});

test("D6(a): a shell is gone — any marker key, present with any value, fails the read", () => {
  assert.equal(passes({ fec: "H0CA27085" }), true, "a plain record stays");
  assert.equal(passes({}), true);
  assert.equal(passes({ merged_fec_candidate_id: "H0CA27085" }), false);
  assert.equal(passes({ merged_fec_candidate_ids: ["H0CA27085"] }), false);
  assert.equal(passes({ merged_into: "2b1c…" }), false);
  assert.equal(passes({ merged_into: null }), false, "present as JSON null is present, as ?| reads it");
});

const off = (over: Partial<PickerOfficial> & { id: string }): PickerOfficial => ({
  role_title: "Representative",
  tier: "elected",
  is_active: true,
  term_start: null,
  cycle: null,
  ...over,
});

test("D6(b): a linked record's subtitle names the record; an unlinked row keeps its role", () => {
  const cand = off({ id: "c", role_title: "Candidate for Senator", tier: "candidate", cycle: "2024" });
  assert.equal(pickerSubtitle(cand, true), "Candidate for Senator, 2024");
  assert.equal(pickerSubtitle(cand, false), "Candidate for Senator", "unlinked: as before");
  assert.equal(pickerSubtitle(off({ id: "s", role_title: "Senator" }), true), "Senator");
  assert.equal(pickerSubtitle(off({ id: "n", role_title: null }), false), null);
  assert.equal(pickerSubtitle(off({ id: "n", role_title: "" }), true), "Official");
});

test("D6(b): only a linked row gets a person, carrying G3's fields", () => {
  const rows = [off({ id: "a", term_start: "2025-01-03" }), off({ id: "b" })];
  const m = pickerPersons(rows, new Map([["a", "p1"]]));
  assert.deepEqual([...m.keys()], ["a"]);
  assert.deepEqual(m.get("a"), {
    personId: "p1",
    record: { officialId: "a", tier: "elected", isActive: true, termStart: "2025-01-03", cycle: null },
  });
});
