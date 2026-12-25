// FIX-1487 (cc-375 T7) — the page never says "present" of a record that has
// ended, and Years in office stop at the end. Shapes from the clone and read 9.
// The tenure tag runs this clock too (FIX-1490): packages/data/src/pipelines/
// tags/tenure.ts, whose test carries this file's termHasEnded / yearsInOffice
// cases. A change to one clock is made to both, and both tables, by hand.

import { test } from "node:test";
import assert from "node:assert/strict";
import { formatTermDate, headerTermLine, NO_DATES_ON_RECORD, NO_END_ON_RECORD, termEndWords, termHasEnded, termRange, yearsInOffice } from "./term-line";

const NOW = new Date("2026-12-08T18:00:00Z");

test("an active record with no end reads → present, as before (Darline Graham, a sitting senator)", () => {
  assert.equal(termRange({ termStart: "2026-07-14", termEnd: null, isActive: true }), "Jul 14, 2026 → present");
  assert.equal(termRange({ termStart: "2026-07-14", termEnd: null, isActive: null }), "Jul 14, 2026 → present");
});

test("any record prints its end when it holds one (Hageman sitting, Vance's Senate record ended)", () => {
  assert.equal(termRange({ termStart: "2023-01-03", termEnd: "2027-01-03", isActive: true }), "Jan 3, 2023 → Jan 3, 2027");
  assert.equal(termRange({ termStart: "2023-01-03", termEnd: "2025-01-09", isActive: false }), "Jan 3, 2023 → Jan 9, 2025");
});

test("an inactive record with no end never reads present (Lindsey Graham before the nightly)", () => {
  assert.equal(termEndWords({ termStart: "2003-01-03", termEnd: null, isActive: false }), NO_END_ON_RECORD);
  assert.equal(termRange({ termStart: "2003-01-03", termEnd: null, isActive: false }), "Jan 3, 2003 → end date not on record");
});

test("a missing start prints the caller's mark; neither date prints nothing", () => {
  assert.equal(termRange({ termStart: null, termEnd: "2027-01-03", isActive: true }), "— → Jan 3, 2027");
  assert.equal(termRange({ termStart: null, termEnd: "2027-01-03", isActive: true }, "?"), "? → Jan 3, 2027");
  assert.equal(termRange({ termStart: null, termEnd: null, isActive: false }), null);
});

test("cc-472 B: the page's line for an ended record with neither date says the dates are not on record (Ajit Pai's row)", () => {
  const neither = { termStart: null, termEnd: null, isActive: false };
  assert.equal(headerTermLine(neither, false, NOW), NO_DATES_ON_RECORD);
  assert.equal(NO_DATES_ON_RECORD, "dates not on record");
  assert.equal(termRange(neither), null, "the card and the records section print what they printed");
});

test("cc-472 B: a record with a date prints today's words, ended or not", () => {
  // Charlotte Burrows's row: a start, inactive, no end.
  assert.equal(headerTermLine({ termStart: "2021-01-20", termEnd: null, isActive: false }, false, NOW), "Jan 20, 2021 → end date not on record");
  assert.equal(headerTermLine({ termStart: "2025-01-25", termEnd: "2026-03-24", isActive: false }, false, NOW), "Jan 25, 2025 → Mar 24, 2026");
  assert.equal(headerTermLine({ termStart: "2026-07-14", termEnd: null, isActive: true }, false, NOW), "Jul 14, 2026 → present");
});

test("cc-472 B: an active record with neither date, and a candidacy, print no line", () => {
  assert.equal(headerTermLine({ termStart: null, termEnd: null, isActive: true }, false, NOW), null);
  assert.equal(headerTermLine({ termStart: null, termEnd: null, isActive: null }, false, NOW), null);
  assert.equal(headerTermLine({ termStart: null, termEnd: null, isActive: true }, true, NOW), null);
  assert.equal(headerTermLine({ termStart: null, termEnd: null, isActive: false }, true, NOW), null);
});

test("dates print the stored day in UTC, whatever the zone", () => {
  assert.equal(formatTermDate("2025-01-03"), "Jan 3, 2025");
  assert.equal(formatTermDate("2026-07-11"), "Jul 11, 2026");
});

test("termHasEnded: inactive, or an end on or before today", () => {
  assert.equal(termHasEnded({ termStart: "2003-01-07", termEnd: "2026-07-11", isActive: false }, NOW), true);
  assert.equal(termHasEnded({ termStart: "2018-11-13", termEnd: "2026-11-30", isActive: true }, NOW), true);
  assert.equal(termHasEnded({ termStart: "2023-01-03", termEnd: "2027-01-03", isActive: true }, NOW), false);
  assert.equal(termHasEnded({ termStart: "2026-07-14", termEnd: null, isActive: true }, NOW), false);
  assert.equal(termHasEnded({ termStart: "2026-07-14", termEnd: "2026-12-08", isActive: true }, NOW), true);
});

test("Years in office count to the end for an ended record, to today otherwise", () => {
  // Lindsey Graham after the nightly: 2003-01-07 → 2026-07-11 is 23 years, and stays 23.
  assert.equal(yearsInOffice({ termStart: "2003-01-07", termEnd: "2026-07-11", isActive: false }, NOW), 23);
  assert.equal(yearsInOffice({ termStart: "2003-01-07", termEnd: "2026-07-11", isActive: false }, new Date("2040-01-01T00:00:00Z")), 23);
  // Kevin McCarthy: 2007-01-04 → 2023-12-31, 16 years (the old row read 2023 → 0 years).
  assert.equal(yearsInOffice({ termStart: "2007-01-04", termEnd: "2023-12-31", isActive: false }, NOW), 16);
  // A sitting Representative counts to today, not to the term's future end.
  assert.equal(yearsInOffice({ termStart: "2023-01-03", termEnd: "2027-01-03", isActive: true }, NOW), 3);
  // A stale future end on an inactive row counts no further than today.
  assert.equal(yearsInOffice({ termStart: "2003-01-03", termEnd: "2027-01-03", isActive: false }, NOW), 23);
});

test("Years in office: no start, or an ended record with no end on record, has no count", () => {
  assert.equal(yearsInOffice({ termStart: null, termEnd: "2027-01-03", isActive: true }, NOW), null);
  assert.equal(yearsInOffice({ termStart: "2003-01-03", termEnd: null, isActive: false }, NOW), null);
  assert.equal(yearsInOffice({ termStart: "2026-07-14", termEnd: null, isActive: true }, NOW), 0);
});
