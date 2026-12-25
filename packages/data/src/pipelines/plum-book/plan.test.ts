/** cc-475: what an import writes on a person's row. Each test names its decision. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { decideRow, leadRecord, type PlumOccupancy, type StoredPlumRow } from "./plan";

const occ = (posTitle: string, startDate: string | null, endDate: string | null = null, over: Partial<PlumOccupancy> = {}): PlumOccupancy => ({
  personId: "p1", personName: "PAT DOE", positionId: `pos-${posTitle}`, agencyId: "a", agency: "DOX",
  posTitle, isCurrent: endDate === null, startDate, endDate, appointmentType: null, ...over,
});
const row = (over: Partial<StoredPlumRow> = {}): StoredPlumRow => ({
  id: "o1", full_name: "PAT DOE", tier: "elected", role_title: "OLD POST", is_active: false, term_start: null, term_end: null,
  source_ids: { plum_id: "p1" }, metadata: { source: "plum_book" }, ...over,
});

test("A: an ended post listed before a current one gives the current one", () => {
  assert.equal(leadRecord([occ("OLD POST", "2021-02-01", "2024-01-01"), occ("NEW POST", "2025-02-01")])?.posTitle, "NEW POST");
  assert.equal(leadRecord([occ("NEW POST", "2020-02-01"), occ("OLD POST", "2021-02-01", "2026-01-01")])?.posTitle, "NEW POST", "whatever the days");
});

test("A: of two current posts, the newer start; one with no start is the older; a tie is the first in the file", () => {
  assert.equal(leadRecord([occ("FIRST", "2025-02-01"), occ("SECOND", "2025-10-06")])?.posTitle, "SECOND");
  assert.equal(leadRecord([occ("NO START", null), occ("DATED", "2021-01-21")])?.posTitle, "DATED");
  assert.equal(leadRecord([occ("ONE", "2025-02-07"), occ("TWO", "2025-02-07")])?.posTitle, "ONE");
});

test("A: with none current, the newest end, not the newest start", () => {
  assert.equal(leadRecord([occ("LEFT LAST", "2021-02-01", "2025-01-20"), occ("LEFT FIRST", "2022-02-01", "2023-01-01")])?.posTitle, "LEFT LAST");
  assert.equal(leadRecord([]), null);
});

test("B: a PLUM Book row under its old title, inactive, takes the lead's title, active and its day", () => {
  assert.deepEqual(decideRow(row(), occ("NEW POST", "2025-02-01")), {
    before: { role_title: "OLD POST", is_active: false, term_start: null },
    after: { role_title: "NEW POST", is_active: true, term_start: "2025-02-01" },
  });
});

test("B: an active row whose last post ended takes both days and goes inactive", () => {
  assert.deepEqual(decideRow(row({ role_title: "POST", is_active: true }), occ("POST", "2021-02-01", "2025-01-20"))?.after,
    { is_active: false, term_start: "2021-02-01", term_end: "2025-01-20" });
});

test("B: a row that reads its lead already is not written; a lead with no start leaves term_start null; a title is cut at 200", () => {
  assert.equal(decideRow(row({ role_title: "POST", is_active: true, term_start: "2025-02-01" }), occ("POST", "2025-02-01")), null);
  assert.deepEqual(decideRow(row(), occ("NEW POST", null))?.after, { role_title: "NEW POST", is_active: true });
  assert.equal(decideRow(row(), occ("X".repeat(250), null))?.after.role_title?.length, 200);
});

test("C: a nominee's row, a member's, a merged one and another source's are not written", () => {
  const lead = occ("NEW POST", "2025-02-01");
  assert.equal(decideRow(row({ source_ids: { plum_id: "p1", congress_nomination_id: "119-1-00" } }), lead), null);
  assert.equal(decideRow(row({ source_ids: { plum_id: "p1", congress_gov: "B1" } }), lead), null);
  assert.equal(decideRow(row({ metadata: { source: "plum_book", merged_into: "o9" } }), lead), null);
  assert.equal(decideRow(row({ metadata: { source: "fec_bulk_cn" } }), lead), null);
  assert.equal(decideRow(row({ metadata: null }), lead), null);
});
