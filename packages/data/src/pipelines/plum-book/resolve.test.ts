/**
 * FIX-1468 (cc-342 G2) — plum-book's name match drops sitting members, links
 * one row or none, and a match writes the `plum_id` alone (cc-475 C).
 *
 * Runs via:  tsx --test src/pipelines/plum-book/resolve.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { isSittingMember, plumLinkUpdate, resolvePlumNameMatch, type PlumNameRow } from "./resolve";

const NOW = "2026-11-28T00:00:00.000Z";

const sitting   = (id: string): PlumNameRow => ({ id, tier: "elected",   is_active: true,  source_ids: { congress_gov: `B${id}` } });
const former    = (id: string): PlumNameRow => ({ id, tier: "former",    is_active: false, source_ids: { congress_gov: `B${id}` } });
const stub      = (id: string): PlumNameRow => ({ id, tier: "candidate", is_active: true,  source_ids: { fec_candidate_id: `H${id}` } });
const appointee = (id: string): PlumNameRow => ({ id, tier: "elected",   is_active: true,  source_ids: null });

test("G2: a sitting member is never linked", () => {
  assert.equal(isSittingMember(sitting("a")), true);
  assert.deepEqual(resolvePlumNameMatch([sitting("a")]), { kind: "none", sitting: ["a"] });
  // Beside one other row, the other row is the link — the member is dropped, not the name.
  assert.deepEqual(resolvePlumNameMatch([sitting("a"), stub("b")]), { kind: "link", row: stub("b") });
  // An inactive member with a bioguide is not sitting, so it stays a candidate.
  const inactive: PlumNameRow = { id: "c", tier: "elected", is_active: false, source_ids: { congress_gov: "Bc" } };
  assert.equal(isSittingMember(inactive), false);
  assert.deepEqual(resolvePlumNameMatch([inactive]), { kind: "link", row: inactive });
});

test("G2, C: a former member or a candidate alone is linked, and the write is the plum_id and nothing else", () => {
  assert.deepEqual(resolvePlumNameMatch([former("f")]), { kind: "link", row: former("f") });
  assert.deepEqual(resolvePlumNameMatch([appointee("p")]), { kind: "link", row: appointee("p") });
  assert.deepEqual(plumLinkUpdate(former("f").source_ids, "usplum-1", NOW), { source_ids: { congress_gov: "Bf", plum_id: "usplum-1" }, updated_at: NOW });
  assert.deepEqual(plumLinkUpdate(stub("s").source_ids, "usplum-3", NOW), { source_ids: { fec_candidate_id: "Hs", plum_id: "usplum-3" }, updated_at: NOW });
  assert.deepEqual(plumLinkUpdate(null, "usplum-2", NOW), { source_ids: { plum_id: "usplum-2" }, updated_at: NOW });
});

test("G2: two rows left after the members are dropped → none linked, both named", () => {
  assert.deepEqual(
    resolvePlumNameMatch([stub("y"), sitting("m"), former("x")]),
    { kind: "ambiguous", ids: ["x", "y"] },
  );
  assert.deepEqual(resolvePlumNameMatch([]), { kind: "none", sitting: [] });
  // The same row read twice is one row, not a collision.
  assert.deepEqual(resolvePlumNameMatch([stub("y"), stub("y")]), { kind: "link", row: stub("y") });
});

test("G2: the answer does not depend on the order the rows were read", () => {
  const sets: PlumNameRow[][] = [
    [sitting("a"), stub("b")],
    [stub("b"), former("c"), appointee("d")],
    [sitting("a"), sitting("e")],
    [former("c")],
  ];
  for (const rows of sets) {
    const forward = resolvePlumNameMatch(rows);
    assert.deepEqual(resolvePlumNameMatch([...rows].reverse()), forward);
    assert.deepEqual(resolvePlumNameMatch([...rows.slice(1), rows[0]!]), forward);
  }
});
