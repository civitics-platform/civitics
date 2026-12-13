/**
 * FIX-1512 (cc-414, record-pages s5b) — the Bills tab's pure logic.
 *
 * Runs via:  tsx --test src/lib/official-bills.test.ts
 *
 * The load-bearing assertions: every malformed query is refused before a
 * database call; the sitting Congress turns over on January 3 of an odd year
 * and is never a literal; the cursor round-trips and its filter keeps the
 * list's order (no date last); a summary's counts are its rows, withdrawn
 * apart; the on-record sentence never says "of" a whole record.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  COSPONSORED_PAGE,
  EMPTY_SENTENCE,
  FIRST_CONGRESS_ON_RECORD,
  ON_RECORD_SENTENCE,
  SPONSORED_CAP,
  billsCursorOf,
  billsQueryString,
  buildBillsSummary,
  congressFilterOptions,
  congressGovMemberUrl,
  congressName,
  cosponsoredRow,
  currentCongress,
  cursorFilter,
  parseBillsCursor,
  parseBillsQuery,
  sectionCounts,
  shortDate,
  shownLine,
  sponsoredRow,
  statusWord,
  withdrawnNote,
  withdrewLabel,
} from "./official-bills";

const ID = "85a8abf0-211a-49be-87c2-40e2a9fa7631";
const ROW = "2432335f-f36f-4b87-9ddc-3c35500b72c8";
const NOW = new Date("2026-12-13T05:30:00Z"); // the 119th sits
const qs = (s: string) => new URLSearchParams(s);
const refuse = (id: string, s: string, now = NOW) => {
  const r = parseBillsQuery(id, qs(s), now);
  assert.equal(r.ok, false, `expected a refusal for ${id} ?${s}`);
  return r.ok ? "" : r.error;
};

// ── The Congress arithmetic ──────────────────────────────────────────────────

test("the sitting Congress turns over on January 3 of an odd year", () => {
  assert.equal(currentCongress(new Date("2027-01-02T23:59:59Z")), 119);
  assert.equal(currentCongress(new Date("2027-01-03T00:00:00Z")), 120);
  assert.equal(currentCongress(new Date("2025-01-02T12:00:00Z")), 118);
  assert.equal(currentCongress(new Date("2025-01-03T12:00:00Z")), 119);
  assert.equal(currentCongress(new Date("2021-01-03T00:00:00Z")), FIRST_CONGRESS_ON_RECORD);
  assert.equal(currentCongress(NOW), 119);
});

test("a Congress is named with its years", () => {
  assert.equal(congressName(117), "117th Congress (2021–22)");
  assert.equal(congressName(119), "119th Congress (2025–26)");
  assert.equal(congressName(120), "120th Congress (2027–28)");
  assert.equal(congressName(121), "121st Congress (2029–30)");
});

// ── The query parser: every refusal ─────────────────────────────────────────

test("the three views parse", () => {
  const s = parseBillsQuery(ID, qs("view=summary"), NOW);
  assert.deepEqual(s, { ok: true, query: { id: ID, view: "summary", congress: null, after: null } });
  const sp = parseBillsQuery(ID, qs("view=sponsored&congress=118"), NOW);
  assert.deepEqual(sp, { ok: true, query: { id: ID, view: "sponsored", congress: 118, after: null } });
  const co = parseBillsQuery(ID, qs(`view=cosponsored&congress=119&after=2025-06-20_${ROW}`), NOW);
  assert.deepEqual(co, {
    ok: true,
    query: { id: ID, view: "cosponsored", congress: 119, after: { dateAdded: "2025-06-20", id: ROW } },
  });
  const tail = parseBillsQuery(ID, qs(`view=cosponsored&after=none_${ROW}`), NOW);
  assert.ok(tail.ok && tail.query.after?.dateAdded === null && tail.query.after.id === ROW);
});

test("an id that is not a uuid is refused", () => {
  assert.match(refuse("abc", "view=summary"), /uuid/);
  assert.match(refuse(ID.toUpperCase(), "view=summary"), /uuid/);
  assert.match(refuse(`${ID}x`, "view=summary"), /uuid/);
});

test("a missing, unknown or repeated parameter is refused", () => {
  assert.match(refuse(ID, ""), /view is required/);
  assert.match(refuse(ID, "view=x"), /view must be one of/);
  assert.match(refuse(ID, "view=Summary"), /view must be one of/);
  assert.match(refuse(ID, "view=summary&page=2"), /unknown parameter: page/);
  assert.match(refuse(ID, "view=summary&_=123"), /unknown parameter: _/);
  assert.match(refuse(ID, "view=summary&view=summary"), /repeated parameter: view/);
  assert.match(refuse(ID, "view=sponsored&congress=118&congress=119"), /repeated parameter: congress/);
});

test("a congress that is not a Congress on record is refused", () => {
  assert.match(refuse(ID, "view=sponsored&congress=abc"), /congress must be a number from 117 to 119/);
  assert.match(refuse(ID, "view=sponsored&congress="), /congress must be/);
  assert.match(refuse(ID, "view=sponsored&congress=0119"), /congress must be/);
  assert.match(refuse(ID, "view=sponsored&congress=116"), /congress must be/);
  assert.match(refuse(ID, "view=sponsored&congress=120"), /from 117 to 119/);
  assert.match(refuse(ID, "view=sponsored&congress=1e2"), /congress must be/);
  // The 120th is a Congress on record from January 3, 2027.
  assert.ok(parseBillsQuery(ID, qs("view=sponsored&congress=120"), new Date("2027-01-03T00:00:00Z")).ok);
  assert.match(refuse(ID, "view=summary&congress=119"), /congress is for view=sponsored or view=cosponsored/);
});

test("a cursor is for the cosponsored list only, and must be one", () => {
  assert.match(refuse(ID, `view=sponsored&after=2025-06-20_${ROW}`), /after is for view=cosponsored/);
  assert.match(refuse(ID, `view=summary&after=2025-06-20_${ROW}`), /after is for view=cosponsored/);
  assert.match(refuse(ID, "view=cosponsored&after=x"), /after is not a cursor/);
  assert.match(refuse(ID, `view=cosponsored&after=2025-02-30_${ROW}`), /after is not a cursor/);
  assert.match(refuse(ID, `view=cosponsored&after=2025-6-20_${ROW}`), /after is not a cursor/);
  assert.match(refuse(ID, "view=cosponsored&after=2025-06-20_nope"), /after is not a cursor/);
  assert.match(refuse(ID, `view=cosponsored&after=null_${ROW}`), /after is not a cursor/);
});

test("the query string has one spelling per answer", () => {
  assert.equal(billsQueryString({ view: "summary" }), "view=summary");
  assert.equal(billsQueryString({ view: "sponsored", congress: null }), "view=sponsored");
  assert.equal(
    billsQueryString({ view: "cosponsored", congress: 119, after: `2025-06-20_${ROW}` }),
    `view=cosponsored&congress=119&after=2025-06-20_${ROW}`,
  );
  // What the tab writes, the route reads.
  const r = parseBillsQuery(ID, qs(billsQueryString({ view: "cosponsored", congress: 118, after: `none_${ROW}` })), NOW);
  assert.ok(r.ok && r.query.congress === 118 && r.query.after?.dateAdded === null);
});

// ── The cursor ───────────────────────────────────────────────────────────────

test("the cursor round-trips, a row with no date included", () => {
  const c = billsCursorOf({ id: ROW, date_added: "2025-06-20" });
  assert.equal(c, `2025-06-20_${ROW}`);
  assert.deepEqual(parseBillsCursor(c), { dateAdded: "2025-06-20", id: ROW });
  const n = billsCursorOf({ id: ROW, date_added: null });
  assert.equal(n, `none_${ROW}`);
  assert.deepEqual(parseBillsCursor(n), { dateAdded: null, id: ROW });
  assert.equal(billsCursorOf({ id: "not-a-uuid", date_added: "2025-06-20" }), null);
  assert.equal(parseBillsCursor(undefined), null);
});

test("the cursor's filter keeps newest-first, no date last, then id descending", () => {
  assert.equal(
    cursorFilter({ dateAdded: "2025-06-20", id: ROW }),
    `date_added.lt.2025-06-20,and(date_added.eq.2025-06-20,id.lt.${ROW}),date_added.is.null`,
  );
  assert.equal(cursorFilter({ dateAdded: null, id: ROW }), `and(date_added.is.null,id.lt.${ROW})`);

  // The filter, applied in JS to an ordered list, yields exactly the rows after the cursor.
  const rows = [
    { id: "f0000000-0000-4000-8000-000000000000", date_added: "2025-09-15" },
    { id: "c0000000-0000-4000-8000-000000000000", date_added: "2025-06-20" },
    { id: "a0000000-0000-4000-8000-000000000000", date_added: "2025-06-20" },
    { id: "b0000000-0000-4000-8000-000000000000", date_added: "2025-01-03" },
    { id: "e0000000-0000-4000-8000-000000000000", date_added: null },
    { id: "d0000000-0000-4000-8000-000000000000", date_added: null },
  ];
  const after = (c: { dateAdded: string | null; id: string }) =>
    rows.filter((r) =>
      c.dateAdded === null
        ? r.date_added === null && r.id < c.id
        : (r.date_added !== null && r.date_added < c.dateAdded) ||
          (r.date_added === c.dateAdded && r.id < c.id) ||
          r.date_added === null,
    );
  for (let i = 0; i < rows.length; i++) {
    const c = parseBillsCursor(billsCursorOf(rows[i]!))!;
    assert.deepEqual(after(c), rows.slice(i + 1), `after row ${i}`);
  }
});

// ── Rows ─────────────────────────────────────────────────────────────────────

test("a sponsored row keeps the stored title, number and Congress", () => {
  const r = sponsoredRow({
    proposal_id: ROW,
    bill_number: "HRES 1014",
    congress_number: 119,
    proposals: { id: ROW, title: "Providing for consideration of the bill (H.R. 7148)", introduced_at: "2026-01-22", status: "passed_chamber" },
  });
  assert.deepEqual(r, {
    proposal_id: ROW,
    bill_number: "HRES 1014",
    congress_number: 119,
    title: "Providing for consideration of the bill (H.R. 7148)",
    introduced_at: "2026-01-22",
    status: "passed_chamber",
  });
  // No title: the number stands in; neither: a plain word, never blank.
  assert.equal(sponsoredRow({ proposal_id: ROW, bill_number: "S 1", congress_number: 119, proposals: { id: ROW, title: "  ", introduced_at: null, status: null } }).title, "S 1");
  assert.equal(sponsoredRow({ proposal_id: ROW, bill_number: null, congress_number: null, proposals: null }).title, "Untitled measure");
});

test("a cosponsored row reads its number and Congress through the proposal", () => {
  const r = cosponsoredRow({
    id: "d4d71afc-876a-494d-b01f-82358b7d8734",
    proposal_id: ROW,
    is_original_cosponsor: true,
    date_added: "2025-09-15",
    date_withdrawn: "2026-02-25",
    proposals: { id: ROW, title: "Digital Asset Market Clarity Act", introduced_at: "2025-05-29", status: "passed_chamber", bill_details: { bill_number: "HR 3633", congress_number: 119 } },
  });
  assert.deepEqual(r, {
    proposal_id: ROW,
    bill_number: "HR 3633",
    congress_number: 119,
    title: "Digital Asset Market Clarity Act",
    introduced_at: "2025-05-29",
    status: "passed_chamber",
    is_original_cosponsor: true,
    date_added: "2025-09-15",
    date_withdrawn: "2026-02-25",
  });
  const bare = cosponsoredRow({ id: ROW, proposal_id: ROW, is_original_cosponsor: null, date_added: null, date_withdrawn: null, proposals: null });
  assert.equal(bare.is_original_cosponsor, false);
  assert.equal(bare.congress_number, null);
});

// ── The summary ──────────────────────────────────────────────────────────────

test("the summary counts its rows by Congress, withdrawn apart, every Congress on record listed", () => {
  const s = buildBillsSummary({
    sponsored: [{ congress_number: 119 }, { congress_number: 119 }, { congress_number: 117 }],
    cosponsored: [
      { congress_number: 119, withdrawn: false },
      { congress_number: 119, withdrawn: true },
      { congress_number: 118, withdrawn: false },
    ],
    current: 119,
    capped: false,
  });
  assert.deepEqual(s, {
    first_congress: 117,
    current_congress: 119,
    congresses: [
      { congress: 119, sponsored: 2, cosponsored: 1, withdrawn: 1 },
      { congress: 118, sponsored: 0, cosponsored: 1, withdrawn: 0 },
      { congress: 117, sponsored: 1, cosponsored: 0, withdrawn: 0 },
    ],
    sponsored: 3,
    cosponsored: 2,
    withdrawn: 1,
    capped: false,
  });
  // The 120th sits from 2027-01-03: listed, empty, first.
  const t = buildBillsSummary({ sponsored: [], cosponsored: [], current: 120, capped: false });
  assert.deepEqual(t.congresses.map((c) => c.congress), [120, 119, 118, 117]);
  assert.equal(t.sponsored + t.cosponsored + t.withdrawn, 0);
});

test("the Congress control lists only Congresses holding a row, with their counts", () => {
  const s = buildBillsSummary({
    sponsored: [{ congress_number: 119 }],
    cosponsored: [{ congress_number: 119, withdrawn: true }, { congress_number: 117, withdrawn: false }],
    current: 119,
    capped: false,
  });
  assert.deepEqual(congressFilterOptions(s), [
    { value: 119, count: 2, label: "119th Congress (2025–26) · 2" },
    { value: 117, count: 1, label: "117th Congress (2021–22) · 1" },
  ]);
  assert.deepEqual(congressFilterOptions(null), []);
  assert.deepEqual(sectionCounts(s, null), { sponsored: 1, cosponsored: 1, withdrawn: 1 });
  assert.deepEqual(sectionCounts(s, 119), { sponsored: 1, cosponsored: 0, withdrawn: 1 });
  assert.deepEqual(sectionCounts(s, 118), { sponsored: 0, cosponsored: 0, withdrawn: 0 });
});

// ── The words ────────────────────────────────────────────────────────────────

test("the on-record sentence says where the record begins and never claims a whole", () => {
  assert.match(ON_RECORD_SENTENCE, /recorded vote/);
  assert.match(ON_RECORD_SENTENCE, /117th Congress \(2021\)/);
  assert.match(ON_RECORD_SENTENCE, /recently updated/);
  assert.doesNotMatch(ON_RECORD_SENTENCE, /\b(all|every|of \d)\b/i);
  assert.doesNotMatch(ON_RECORD_SENTENCE, /119/);
  assert.equal(EMPTY_SENTENCE, "No sponsored or cosponsored measures on record here.");
});

test("the Congress.gov link is built only from a bioguide id", () => {
  assert.equal(congressGovMemberUrl("F000450"), "https://www.congress.gov/member/F000450");
  assert.equal(congressGovMemberUrl(" C001103 "), "https://www.congress.gov/member/C001103");
  assert.equal(congressGovMemberUrl(null), null);
  assert.equal(congressGovMemberUrl(""), null);
  assert.equal(congressGovMemberUrl("f000450"), null);
  assert.equal(congressGovMemberUrl("F000450/../x"), null);
});

test("the row labels", () => {
  assert.equal(withdrewLabel("2025-06-26"), "Withdrew June 26, 2025");
  assert.equal(withdrewLabel(null), "Withdrew");
  assert.equal(shortDate("2025-05-29"), "May 29, 2025");
  assert.equal(shortDate(null), null);
  assert.equal(shortDate("soon"), null);
  assert.equal(statusWord("passed_chamber"), "Passed Chamber");
  assert.equal(statusWord("passed_both_chambers"), "Passed Both");
  assert.equal(statusWord("veto_overridden"), "Veto Overridden");
  assert.equal(statusWord("some_new_state"), "Some new state");
  assert.equal(statusWord(null), null);
  assert.equal(withdrawnNote(0), null);
  assert.equal(withdrawnNote(1), "and 1 withdrawn, marked below");
  assert.equal(shownLine(50, 1240), "Showing 50 of 1,240");
  assert.equal(shownLine(20, 20), null);
  assert.equal(shownLine(0, 0), null);
});

test("the bounds are the ones the route states", () => {
  assert.equal(SPONSORED_CAP, 1000);
  assert.equal(COSPONSORED_PAGE, 50);
});
