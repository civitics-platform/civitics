/**
 * FIX-1522 (cc-433 G4) — a governing body's Recent Votes print only rows of the
 * new shape, in the bill page's words: the source's result, never a verdict or
 * a mark of the page's own, and no number for a count the source does not hold.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { recentVoteLines, recentVoteRows, type RecentVote } from "./institution-recent-votes";

/** A row as get_institution_recent_votes returns it for the clone's House roll 314 (cc-433 Item 5). */
function row(over: Partial<RecentVote> = {}): RecentVote {
  return {
    roll_call_id: "2026-house-314",
    voted_at: "2026-09-16T23:05:00+00:00",
    vote_date: "2026-09-16",
    vote_question: "On Motion to Suspend the Rules and Pass",
    roll_title: "Retire through Ownership Act",
    result: "Passed",
    majority_requirement: "2/3 YEA-AND-NAY",
    yea: 401,
    nay: 14,
    present: 0,
    not_voting: 18,
    detail_source: "clerk_xml",
    proposal_id: "00000000-0000-0000-0000-000000000314",
    proposal_title: "Retire through Ownership Act",
    bill_number: "H.R. 1234",
    ...over,
  };
}

/** A pre-FIX-1522 entry, as gb_page_cache holds it today (2026-06-28 rows). */
const OLD_SHAPE = {
  proposal_id: "00000000-0000-0000-0000-000000000930",
  proposal_title: "A nomination",
  bill_number: "PN 930-3",
  vote_question: "On the Cloture Motion",
  voted_at: "2026-06-24T00:00:00+00:00",
  yes_count: 52,
  no_count: 45,
  abstain_count: 0,
  not_voting_count: 3,
  party_line: true,
  unanimous: false,
};

const printed = (l: ReturnType<typeof recentVoteLines>) => Object.values(l).filter(Boolean).join(" | ");

test("an old-shape entry is dropped; only entries with a roll_call_id are kept, in order", () => {
  assert.deepEqual(recentVoteRows([OLD_SHAPE, OLD_SHAPE]), [], "a store row of June's shape prints nothing");
  const a = row();
  const b = row({ roll_call_id: "2026-house-313" });
  assert.deepEqual(recentVoteRows([a, OLD_SHAPE, b, { ...OLD_SHAPE, roll_call_id: "  " }, null, 7]), [a, b]);
  assert.deepEqual(recentVoteRows(undefined), []);
  assert.deepEqual(recentVoteRows({ roll_call_id: "x" }), [], "not an array");
});

test("a new-shape row prints the source's result and official count, the question, titles and date — and no mark", () => {
  const l = recentVoteLines(row());
  assert.deepEqual(l, {
    billNumber: "H.R. 1234",
    question: "On Motion to Suspend the Rules and Pass",
    measureTitle: "Retire through Ownership Act",
    rollTitle: null, // the measure's own title again
    date: "September 16, 2026",
    result: "Result: Passed · two-thirds required",
    official: "Official count: 401 yea · 14 nay · 0 present · 18 not voting",
  });
  assert.doesNotMatch(printed(l), /Unanimous|Party-line|Bipartisan|Failed/);
});

test("the result is the source's, never derived from the counts", () => {
  // the source says Passed with nay > yea (a two-thirds rule aside, this is what
  // the old page would have printed as "Failed 10–20")
  const l = recentVoteLines(row({ result: "Passed", yea: 10, nay: 20, majority_requirement: "YEA-AND-NAY" }));
  assert.equal(l.result, "Result: Passed");
  // and with no result held, there is no result line at all
  const none = recentVoteLines(row({ result: null, majority_requirement: null }));
  assert.equal(none.result, null);
  assert.doesNotMatch(printed(none), /Passed|Failed|Result/);
});

test("a NULL count prints no number", () => {
  // a Senate session-list roll: yea / nay held, present / not voting NULL
  const list = recentVoteLines(
    row({
      roll_call_id: "senate-119-2-00241",
      voted_at: "2026-09-23T04:00:00+00:00",
      vote_date: "2026-09-23",
      vote_question: "On the Nomination",
      roll_title: "Confirmation: Angela Veronica Colmenero, of T.X., to be U.S. District Judge; PN 123",
      result: "Confirmed",
      majority_requirement: null,
      yea: 50,
      nay: 47,
      present: null,
      not_voting: null,
      detail_source: null,
      proposal_id: null,
      proposal_title: null,
      bill_number: null,
    }),
  );
  assert.equal(list.official, "Official count: 50 yea · 47 nay");
  assert.equal(list.result, "Result: Confirmed");
  assert.equal(list.date, "September 23, 2026", "the source's day, not the UTC day of the sort instant");
  assert.equal(list.rollTitle, "Confirmation: Angela Veronica Colmenero, of T.X., to be U.S. District Judge", "a list title is cut at '; '");
  // yea held, nay NULL: no count line, and no 0 anywhere
  const half = recentVoteLines(row({ nay: null, present: null, not_voting: null }));
  assert.equal(half.official, null);
  // a House roll whose clerk file is not read yet: nothing but the roll and its measure
  const bare = recentVoteLines(
    row({
      voted_at: null,
      vote_date: null,
      vote_question: null,
      roll_title: null,
      result: null,
      majority_requirement: null,
      yea: null,
      nay: null,
      present: null,
      not_voting: null,
      detail_source: null,
    }),
  );
  assert.deepEqual(
    { result: bare.result, official: bare.official, date: bare.date, question: bare.question },
    { result: null, official: null, date: null, question: "Recorded vote" },
  );
  assert.doesNotMatch(printed(bare).replace("H.R. 1234", ""), /\d/, "no number printed but the bill's");
});

test("an evening roll prints the source's date, not the next UTC day", () => {
  // House roll 307: 2026-09-16T02:32Z is the evening of 2026-09-15 in Washington
  const l = recentVoteLines(row({ voted_at: "2026-09-16T02:32:00+00:00", vote_date: "2026-09-15" }));
  assert.equal(l.date, "September 15, 2026");
});
