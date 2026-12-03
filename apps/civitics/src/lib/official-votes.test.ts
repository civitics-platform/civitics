/**
 * FIX-1449 (cc-325 D2–D4) — the officials page's vote words.
 *
 * Runs via:  tsx --test src/lib/official-votes.test.ts
 *
 * The load-bearing assertions: the caption never says "all" over the window the
 * body returns; a row from the body before FIX-1449 (no voted_at, no
 * roll_class) yields NO class line and NO class word rather than zeros; the
 * issue bars count only final rolls; a row without a title never prints
 * "Procedural vote".
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  breakdownCaption,
  breakdownClasses,
  castKind,
  castWord,
  congressOf,
  congressOptions,
  cursorOf,
  issueCaption,
  NO_FILTERS,
  officialVoteBreakdown,
  parseCursor,
  parseVotesQuery,
  passageVotes,
  showChamberControl,
  tabVote,
  tabVoteCursor,
  voteClass,
  voteDate,
  voteRowLine,
  votesQueryString,
  votesShownLine,
  type OfficialVoteRow,
} from "./official-votes";

/** A row as the FIX-1449 body returns it. */
const row = (over: Partial<OfficialVoteRow> = {}): OfficialVoteRow => ({
  vote: "yes",
  voted_at: "2026-07-03T00:00:00+00:00",
  roll_call_id: "2026-house-190",
  vote_question: "On Passage",
  chamber: "House",
  roll_class: "final",
  ...over,
});

/** A row as the body BEFORE FIX-1449 returned it: vote and proposal only. */
const oldRow = (vote = "yes"): OfficialVoteRow => ({ vote });

// ── D2: the caption ─────────────────────────────────────────────────────────

test("D2: the new body's 500 rows read 'Last 500 votes'", () => {
  const rows = Array.from({ length: 500 }, () => row());
  assert.equal(breakdownCaption(rows), "Last 500 votes");
});

test("D2: shape (b) never prints 'all' — not at 500, not when the window holds every vote, not at 1", () => {
  for (const len of [1, 2, 37, 499, 500]) {
    const rows = Array.from({ length: len }, () => row());
    const b = officialVoteBreakdown(rows);
    for (const words of [b.caption, b.classes, issueCaption(rows)]) {
      assert.doesNotMatch(words ?? "", /\ball\b/i, `${len}: ${words}`);
    }
  }
  assert.equal(breakdownCaption([row()]), "Last 1 vote");
  assert.equal(breakdownCaption(Array.from({ length: 37 }, () => row())), "Last 37 votes");
});

test("D2: the old body's unordered 500 is a sample, not the last 500", () => {
  const rows = Array.from({ length: 500 }, () => oldRow());
  assert.equal(breakdownCaption(rows), "A sample of 500 votes");
  assert.doesNotMatch(breakdownCaption(rows) ?? "", /last|all/i);
});

test("D2: no rows, no caption — a failed or empty read is not a claim", () => {
  assert.equal(breakdownCaption([]), null);
  assert.deepEqual(officialVoteBreakdown([]), { yes: 0, no: 0, abstain: 0, total: 0, caption: null, classes: null });
});

// ── D2/D3: the class line ───────────────────────────────────────────────────

test("D3: the class line counts each roll class; an unknown class is procedural", () => {
  const rows = [
    row({ roll_class: "final" }),
    row({ roll_class: "final" }),
    row({ roll_class: "advance" }),
    row({ roll_class: "other" }),
    row({ roll_class: "something-new" }),
  ];
  assert.equal(breakdownClasses(rows), "2 on passage · 1 to advance · 2 procedural");
  assert.equal(breakdownClasses(Array.from({ length: 1200 }, () => row())), "1,200 on passage · 0 to advance · 0 procedural");
});

test("D3: a key the old body lacks reads as absent, never as zero", () => {
  const b = officialVoteBreakdown([oldRow("yes"), oldRow("no"), oldRow("not_voting")]);
  assert.equal(b.classes, null, "no '0 on passage' over rows that carry no class");
  assert.equal(b.caption, "A sample of 3 votes");
  assert.deepEqual([b.yes, b.no, b.abstain, b.total], [1, 1, 1, 3]);
  assert.equal(issueCaption([oldRow()]), null);
  assert.deepEqual(passageVotes([oldRow(), oldRow()]), [], "no issue bars from unclassed rows");
});

test("the cast boxes keep their grouping: paired with its side, present and not voting with abstain", () => {
  const casts = ["yes", "paired_yes", "no", "paired_no", "abstain", "not_voting", "present"];
  const b = officialVoteBreakdown(casts.map((vote) => row({ vote })));
  assert.deepEqual([b.yes, b.no, b.abstain, b.total], [2, 2, 3, 7]);
});

// ── D3: the issue bars ──────────────────────────────────────────────────────

test("D3: the issue bars count only final rolls, and their caption says so", () => {
  const rows = [
    row({ roll_call_id: "f1", roll_class: "final" }),
    row({ roll_call_id: "a1", roll_class: "advance" }),
    row({ roll_call_id: "o1", roll_class: "other" }),
    row({ roll_call_id: "f2", roll_class: "final" }),
    row({ roll_call_id: "n1", roll_class: null }),
  ];
  assert.deepEqual(passageVotes(rows).map((r) => r.roll_call_id), ["f1", "f2"]);
  const five = rows.filter((r) => r.roll_class != null);
  assert.equal(issueCaption(five), "On passage votes among the last 4");
  assert.equal(issueCaption(Array.from({ length: 500 }, () => row())), "On passage votes among the last 500");
});

// ── D4: a vote row ──────────────────────────────────────────────────────────

test("D4: a final row prints its title, then question · chamber, and no class word", () => {
  assert.deepEqual(
    voteRowLine({ title: "Lower Energy Costs Act", vote_question: "On Passage", chamber: "House", roll_class: "final" }),
    { title: "Lower Energy Costs Act", detail: "On Passage · House", classWord: null },
  );
});

test("D4: an advance row carries 'to advance'", () => {
  assert.deepEqual(
    voteRowLine({ title: "A bill", vote_question: "On the Cloture Motion", chamber: "Senate", roll_class: "advance" }),
    { title: "A bill", detail: "On the Cloture Motion · Senate", classWord: "to advance" },
  );
});

test("D4: an other row carries 'procedural'", () => {
  assert.deepEqual(
    voteRowLine({ title: "A bill", vote_question: "On Motion to Recommit", chamber: "House", roll_class: "other" }),
    { title: "A bill", detail: "On Motion to Recommit · House", classWord: "procedural" },
  );
});

test("D4: a row with no title prints the question as its title — never 'Procedural vote'", () => {
  const line = voteRowLine({ title: "", vote_question: "On the Nomination", chamber: "Senate", roll_class: "final" });
  assert.deepEqual(line, { title: "On the Nomination", detail: "Senate", classWord: null });
  const bare = voteRowLine({ title: null, vote_question: null, chamber: null, roll_class: null });
  assert.equal(bare.title, "Recorded vote");
  for (const l of [line, bare]) assert.doesNotMatch(JSON.stringify(l), /Procedural vote/);
});

test("D4: an old-body row (no question, chamber or class) prints its title alone", () => {
  assert.deepEqual(voteRowLine({ title: "A bill" }), { title: "A bill", detail: null, classWord: null });
  assert.equal(voteClass(undefined), null);
  assert.equal(voteClass("final"), "final");
  assert.equal(voteClass("weird"), "other");
});

// ── FIX-1482 (cc-355): the whole record, paged and filtered ──────────────────

const ID = "a7f05426-24fd-492a-af2c-46ee19ea556d";
const CURSOR = `2026-07-21T00:00:00.000000Z_264_${ID}`;

test("V10: the badge says what was cast — never ABS; the stored value is not_voting", () => {
  assert.deepEqual(
    ["yes", "paired_yes", "no", "paired_no", "present", "not_voting", "abstain"].map(castWord),
    ["Yea", "Yea", "Nay", "Nay", "Present", "Not voting", "Not voting"],
  );
  assert.equal(castKind("not voting"), null, "the stored value has an underscore");
  assert.equal(castWord("not voting"), "not voting", "an unknown value prints as stored, not as a guess");
  for (const v of ["yes", "no", "present", "not_voting", "abstain"]) assert.notEqual(castWord(v), "ABS");
});

test("V2: the cursor is the function's own shape, and nothing else parses", () => {
  assert.equal(parseCursor(CURSOR), CURSOR);
  assert.equal(parseCursor(`2026-07-21T00:00:00.000Z_-1_${ID}`), `2026-07-21T00:00:00.000Z_-1_${ID}`);
  assert.equal(parseCursor(`2026-07-21T00:00:00Z_0_${ID}`), `2026-07-21T00:00:00Z_0_${ID}`);
  for (const bad of [
    "",
    "not-a-cursor",
    `2026-07-21T00:00:00.000000Z_264_${ID.toUpperCase()}`,
    `2026-07-21T00:00:00.000000_264_${ID}`, // no zone
    `2026-07-21T00:00:00.000000+02:00_264_${ID}`,
    `2026-02-30T00:00:00Z_264_${ID}`, // not a day
    `2026-07-21T25:00:00Z_264_${ID}`,
    `2026-07-21T00:00:00Z_0264_${ID}`, // the function never writes a leading zero
    `2026-07-21T00:00:00Z_-2_${ID}`,
    `2026-07-21T00:00:00Z_264_${ID}_x`,
    `2026-07-21T00:00:00Z_264_${ID.slice(1)}`,
    `2026-07-21T00:00:00Z;DROP_264_${ID}`,
  ]) {
    assert.equal(parseCursor(bad), null, bad);
  }
  assert.equal(parseCursor(null), null);
});

test("V2: the client builds the cursor of a row it holds as the function would", () => {
  const row = { id: ID, voted_at: "2026-07-21T00:00:00+00:00", roll_call_id: "2026-house-264" };
  assert.equal(cursorOf(row), `2026-07-21T00:00:00Z_264_${ID}`);
  assert.equal(cursorOf({ ...row, voted_at: "2026-07-21T00:00:00.123456+00:00" }), `2026-07-21T00:00:00.123456Z_264_${ID}`);
  assert.equal(cursorOf({ ...row, voted_at: "2026-07-20T17:00:00-07:00" }), `2026-07-21T00:00:00.000Z_264_${ID}`);
  assert.equal(cursorOf({ ...row, roll_call_id: "franklin-prop-hb03-passage" }), `2026-07-21T00:00:00Z_-1_${ID}`);
  assert.equal(cursorOf({ ...row, roll_call_id: "senate-119-1-007" }), `2026-07-21T00:00:00Z_7_${ID}`);
  assert.equal(cursorOf({ ...row, voted_at: null }), null);
  assert.equal(cursorOf({ ...row, id: "nope" }), null);
  const tv = tabVote({ ...row, vote: "yes", proposals: { id: "p1", title: "A bill" } });
  assert.equal(tabVoteCursor(tv), cursorOf(row));
  assert.deepEqual(tv, {
    id: ID, vote: "yes", title: "A bill", proposalId: "p1", date: row.voted_at, rollCallId: "2026-house-264",
    voteQuestion: null, chamber: null, rollClass: null,
  });
});

test("V7: every parameter is validated; anything else is refused before a database call", () => {
  const ok = (qs: string) => parseVotesQuery(ID, new URLSearchParams(qs));
  const r = ok(`after=${encodeURIComponent(CURSOR)}&congress=117&cast=not_voting&kind=final&chamber=Senate&span=1`);
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.query, {
      id: ID, after: CURSOR, congress: 117, cast: "not_voting", kind: "final", chamber: "Senate", span: true,
    });
    assert.equal(
      votesQueryString(r.query),
      `after=${encodeURIComponent(CURSOR)}&congress=117&cast=not_voting&kind=final&chamber=Senate&span=1`,
    );
  }
  const bare = ok("");
  assert.ok(bare.ok);
  if (bare.ok) {
    assert.deepEqual(bare.query, { id: ID, after: null, span: false, ...NO_FILTERS });
    assert.equal(votesQueryString(bare.query), "");
  }
  assert.equal(parseVotesQuery("not-a-uuid", new URLSearchParams("")).ok, false);
  assert.equal(parseVotesQuery(ID.toUpperCase(), new URLSearchParams("")).ok, false);
  for (const qs of [
    "after=x",
    "after=",
    "congress=0",
    "congress=1000",
    "congress=117.0",
    "congress=-1",
    "congress=",
    "cast=yes", // the filter's word, not the stored value
    "cast=not%20voting",
    "cast=",
    "kind=procedural",
    "chamber=senate",
    "chamber=Franklin%20General%20Assembly",
    "span=true",
    "span=",
    "limit=500",
    "cb=123", // a cache-buster mints no uncached variant
    "cast=yea&cast=nay",
  ]) {
    assert.equal(ok(qs).ok, false, qs);
  }
});

test("V9: one Congress option per Congress between the oldest and newest vote; none off federal rolls", () => {
  assert.equal(congressOf("2021-01-03T00:00:00+00:00"), 117);
  assert.equal(congressOf("2021-01-02T00:00:00+00:00"), 116);
  assert.equal(congressOf("2023-01-02T00:00:00+00:00"), 117);
  assert.equal(congressOf("2023-01-03T00:00:00+00:00"), 118);
  assert.equal(congressOf("2026-12-02T00:00:00+00:00"), 119);
  const span = {
    oldest: { voted_at: "2021-01-03T00:00:00+00:00", chamber: "House" },
    newest: { voted_at: "2026-12-02T00:00:00+00:00", chamber: "House" },
  };
  assert.deepEqual(congressOptions(span), [
    { value: 119, label: "119th Congress (2025–26)" },
    { value: 118, label: "118th Congress (2023–24)" },
    { value: 117, label: "117th Congress (2021–22)" },
  ]);
  assert.deepEqual(congressOptions({ ...span, newest: { ...span.newest, chamber: "Franklin General Assembly" } }), []);
  assert.deepEqual(congressOptions({ oldest: null, newest: null }), []);
  assert.deepEqual(congressOptions(null), []);
});

test("V9: the chamber control is drawn only when the oldest and newest vote sit in different chambers", () => {
  const at = (c: string) => ({ voted_at: "2023-01-03T00:00:00+00:00", chamber: c });
  assert.equal(showChamberControl({ oldest: at("House"), newest: at("Senate") }), true);
  assert.equal(showChamberControl({ oldest: at("House"), newest: at("House") }), false);
  assert.equal(showChamberControl({ oldest: at("Watauga City Council"), newest: at("Senate") }), false);
  assert.equal(showChamberControl({ oldest: null, newest: null }), false);
  assert.equal(showChamberControl(null), false);
});

test("V8: the line above the list, in each of its forms", () => {
  const f = { ...NO_FILTERS };
  assert.equal(votesShownLine({ shown: 25, total: 2583, filters: f, atEnd: false, through: "2026-11-20" }), "Showing 25 of 2,583 votes on record");
  assert.equal(
    votesShownLine({ shown: 2583, total: 2583, filters: f, atEnd: true, through: "2021-01-03T00:00:00+00:00" }),
    "Showing 2,583 of 2,583 votes on record · the oldest vote stored here is Jan 3, 2021",
  );
  assert.equal(votesShownLine({ shown: 1, total: 1, filters: f, atEnd: false, through: null }), "Showing 1 of 1 vote on record");
  const cast = { ...NO_FILTERS, cast: "not_voting" as const };
  assert.equal(
    votesShownLine({ shown: 37, total: 2583, filters: cast, atEnd: false, through: "2024-03-04" }),
    "37 matching, searched back to Mar 4, 2024",
  );
  assert.equal(
    votesShownLine({ shown: 0, total: 2583, filters: cast, atEnd: false, through: "2025-06-23" }),
    "0 matching, searched back to Jun 23, 2025",
  );
  assert.equal(
    votesShownLine({ shown: 41, total: 2583, filters: cast, atEnd: true, through: "2021-01-03" }),
    "41 matching · the oldest vote stored here is Jan 3, 2021",
  );
  const congress = { ...NO_FILTERS, congress: 117 };
  assert.equal(
    votesShownLine({ shown: 913, total: 2583, filters: congress, atEnd: true, through: "2021-01-03" }),
    "913 matching, searched all of the 117th Congress",
  );
});

test("V8: a vote's date reads in UTC, so a 00:00Z vote never shows the day before", () => {
  assert.equal(voteDate("2021-01-03"), "Jan 3, 2021");
  assert.equal(voteDate("2021-01-03T00:00:00+00:00"), "Jan 3, 2021");
  assert.equal(voteDate(null), null);
  assert.equal(voteDate("garbage"), null);
});
