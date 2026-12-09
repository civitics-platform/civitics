// FIX-1490 (cc-382) — the tenure tag counts on the record page's clock.
//
// The first block is apps/civitics/src/lib/term-line.test.ts's table of
// termHasEnded / yearsInOffice cases, case for case, on the same NOW: the clock
// lives in two packages, and the two tables are kept equal by hand. A change to
// one that is not made to the other shows here or there. The rest are the tag's
// own shapes (the 12-08 nightly's named rows and the bucket boundaries).

import { test } from "node:test";
import assert from "node:assert/strict";
import { tenureClock, tenureHasEnded, tenureTag, type TenureFacts } from "./tenure";

const NOW = new Date("2026-12-08T18:00:00Z");
const years = (t: TenureFacts, now: Date) => tenureClock(t, now)?.years ?? null;

// ── term-line.test.ts's table ───────────────────────────────────────────────

test("tenureHasEnded = termHasEnded: inactive, or an end on or before today", () => {
  assert.equal(tenureHasEnded({ termStart: "2003-01-07", termEnd: "2026-07-11", isActive: false }, NOW), true);
  assert.equal(tenureHasEnded({ termStart: "2018-11-13", termEnd: "2026-11-30", isActive: true }, NOW), true);
  assert.equal(tenureHasEnded({ termStart: "2023-01-03", termEnd: "2027-01-03", isActive: true }, NOW), false);
  assert.equal(tenureHasEnded({ termStart: "2026-07-14", termEnd: null, isActive: true }, NOW), false);
  assert.equal(tenureHasEnded({ termStart: "2026-07-14", termEnd: "2026-12-08", isActive: true }, NOW), true);
});

test("years = yearsInOffice: to the end for an ended record, to today otherwise", () => {
  // Lindsey Graham after the nightly: 2003-01-07 → 2026-07-11 is 23 years, and stays 23.
  assert.equal(years({ termStart: "2003-01-07", termEnd: "2026-07-11", isActive: false }, NOW), 23);
  assert.equal(years({ termStart: "2003-01-07", termEnd: "2026-07-11", isActive: false }, new Date("2040-01-01T00:00:00Z")), 23);
  // Kevin McCarthy: 2007-01-04 → 2023-12-31, 16 years (the old row read 2023 → 0 years).
  assert.equal(years({ termStart: "2007-01-04", termEnd: "2023-12-31", isActive: false }, NOW), 16);
  // A sitting Representative counts to today, not to the term's future end.
  assert.equal(years({ termStart: "2023-01-03", termEnd: "2027-01-03", isActive: true }, NOW), 3);
  // A stale future end on an inactive row counts no further than today.
  assert.equal(years({ termStart: "2003-01-03", termEnd: "2027-01-03", isActive: false }, NOW), 23);
});

test("years = yearsInOffice: no start, or an ended record with no end on record, has no count", () => {
  assert.equal(years({ termStart: null, termEnd: "2027-01-03", isActive: true }, NOW), null);
  assert.equal(years({ termStart: "2003-01-03", termEnd: null, isActive: false }, NOW), null);
  assert.equal(years({ termStart: "2026-07-14", termEnd: null, isActive: true }, NOW), 0);
});

// ── the tag ─────────────────────────────────────────────────────────────────

const RUN_1208 = new Date("2026-12-08T21:05:00Z"); // the 12-08 nightly's dispatch
const RUN_1209 = new Date("2026-12-09T21:05:00Z"); // the first nightly on this rule

test("Suozzi (seated 2024-02-13, sitting, end ahead) reads sophomore, counted to the run's day", () => {
  const suozzi: TenureFacts = { termStart: "2024-02-13", termEnd: "2027-01-03", isActive: true };
  assert.deepEqual(tenureTag(suozzi, RUN_1209), { tag: "sophomore", label: "Sophomore", years: 2, through: "2026-12-09" });
});

test("a member seated 2024-12-09 is freshman at 21:05Z 12-08 and sophomore at 21:05Z 12-09 (Kim, Schiff)", () => {
  const kim: TenureFacts = { termStart: "2024-12-09", termEnd: null, isActive: true };
  assert.deepEqual(tenureTag(kim, RUN_1208), { tag: "freshman", label: "Freshman", years: 1, through: "2026-12-08" });
  assert.deepEqual(tenureTag(kim, RUN_1209), { tag: "sophomore", label: "Sophomore", years: 2, through: "2026-12-09" });
  // Two years of 365.25 days from 2024-12-09T00:00Z is 2026-12-09T12:00Z, on either rule.
  assert.equal(tenureTag(kim, new Date("2026-12-09T11:59:59.999Z"))?.tag, "freshman");
  assert.equal(tenureTag(kim, new Date("2026-12-09T12:00:00Z"))?.tag, "sophomore");
});

test("a former member counts to their end: McCarthy senior 16, through 2023-12-31, on any later run", () => {
  const mccarthy: TenureFacts = { termStart: "2007-01-04", termEnd: "2023-12-31", isActive: false };
  const want = { tag: "senior", label: "Senior", years: 16, through: "2023-12-31" };
  assert.deepEqual(tenureTag(mccarthy, RUN_1209), want);
  assert.deepEqual(tenureTag(mccarthy, new Date("2040-01-01T00:00:00Z")), want);
  // Lindsey Graham's former Senate row: 2003-01-07 → 2026-07-11, 23.
  assert.deepEqual(tenureTag({ termStart: "2003-01-07", termEnd: "2026-07-11", isActive: false }, RUN_1209),
    { tag: "senior", label: "Senior", years: 23, through: "2026-07-11" });
});

test("an inactive record with no end on record gets no tenure tag (Gomez on prod: inactive, end held back)", () => {
  assert.equal(tenureTag({ termStart: "2017-07-11", termEnd: null, isActive: false }, RUN_1209), null);
});

test("no start, or a start that does not parse, gets no tenure tag, as before", () => {
  assert.equal(tenureTag({ termStart: null, termEnd: null, isActive: true }, RUN_1209), null);
  assert.equal(tenureTag({ termStart: "not a date", termEnd: null, isActive: true }, RUN_1209), null);
  assert.equal(tenureTag({ termStart: "2017-07-11", termEnd: "not a date", isActive: false }, RUN_1209), null);
});

test("an active row whose end is today has ended: it counts to the end, not to the run's instant", () => {
  // Kim's start with an end of 2026-12-09: 730 days to the end is 1 year; to 21:05Z it would be 2.
  assert.deepEqual(tenureTag({ termStart: "2024-12-09", termEnd: "2026-12-09", isActive: true }, RUN_1209),
    { tag: "freshman", label: "Freshman", years: 1, through: "2026-12-09" });
  // Kevin Hern's House row on the clone: active, 2018-11-13 → 2026-11-30, 8 years on either run.
  const hern: TenureFacts = { termStart: "2018-11-13", termEnd: "2026-11-30", isActive: true };
  assert.deepEqual(tenureTag(hern, RUN_1208), { tag: "veteran", label: "Veteran", years: 8, through: "2026-11-30" });
  assert.deepEqual(tenureTag(hern, RUN_1209), { tag: "veteran", label: "Veteran", years: 8, through: "2026-11-30" });
});

test("an active senator with no end counts to the run's instant (Darline Graham); null is_active reads active", () => {
  const darline: TenureFacts = { termStart: "2026-07-14", termEnd: null, isActive: true };
  assert.deepEqual(tenureTag(darline, RUN_1209), { tag: "freshman", label: "Freshman", years: 0, through: "2026-12-09" });
  assert.deepEqual(tenureTag({ ...darline, isActive: null }, RUN_1209), tenureTag(darline, RUN_1209));
});

test("a start after the run's day is 0 years, freshman (never negative)", () => {
  assert.deepEqual(tenureTag({ termStart: "2027-01-03", termEnd: "2029-01-03", isActive: true }, RUN_1209),
    { tag: "freshman", label: "Freshman", years: 0, through: "2026-12-09" });
});

test("the buckets turn at exactly 2, 6 and 12 years of 365.25 days", () => {
  const start = "2010-01-01";
  const at = (n: number, deltaMs = 0) => new Date(Date.parse(start) + n * 365.25 * 864e5 + deltaMs);
  const row: TenureFacts = { termStart: start, termEnd: null, isActive: true };
  const cases: Array<[number, string, number, string]> = [
    [2, "freshman", 1, "sophomore"],
    [6, "sophomore", 5, "veteran"],
    [12, "veteran", 11, "senior"],
  ];
  for (const [n, below, belowYears, onOrAbove] of cases) {
    const before = tenureTag(row, at(n, -1));
    const exactly = tenureTag(row, at(n));
    assert.equal(before?.tag, below, `${n} years less 1 ms`);
    assert.equal(before?.years, belowYears);
    assert.equal(exactly?.tag, onOrAbove, `exactly ${n} years`);
    assert.equal(exactly?.years, n);
  }
});
