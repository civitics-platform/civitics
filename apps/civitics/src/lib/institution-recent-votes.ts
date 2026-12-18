/**
 * FIX-1522 (cc-433 G4) — what a governing body's page prints for a recent vote.
 *
 * The rows come from gb_page_cache.payload.recent_votes, which
 * get_gb_page_live fills from get_institution_recent_votes(p_id, 10). From
 * FIX-1522 that function returns rows for the U.S. House and Senate only, one
 * a roll in public.vote_rolls with the source's own result and counts. Before
 * it, every chamber got Congress's rolls, with a yes / no counted from stored
 * rows (short of the roll, FIX-1448) and the page's own Passed / Failed and a
 * Unanimous / Party-line / Bipartisan mark.
 *
 * So a row is printed only when it is of the new shape — it carries a
 * roll_call_id. A store row written before the push holds old-shape rows, and
 * those are dropped: from the deploy a state chamber shows no Recent Votes,
 * and Congress's two pages show none until the push and a gb refresh put new
 * rows in the store.
 *
 * The words are the bill page's (proposal-detail/vote-rolls.ts), not a fork:
 * the source's result ("Result: Passed · two-thirds required"), the official
 * count only when yea and nay are both held, a NULL never printed as 0, the
 * roll's own title unless it is only the measure's name again. Nothing here
 * derives passed / failed from the counts, and there is no mark.
 */
import {
  officialCountLine,
  rollDate,
  rollResultLine,
  rollTitleLine,
  type OfficialRoll,
} from "./proposal-detail/vote-rolls";

/** One row of get_institution_recent_votes (FIX-1522), as to_jsonb prints it. */
export type RecentVote = {
  roll_call_id: string;
  /** The roll's time, or midnight Eastern of its date when the source dates it only. */
  voted_at: string | null;
  /** The roll's day as the source prints it ("2026-09-15"). */
  vote_date: string | null;
  vote_question: string | null;
  roll_title: string | null;
  result: string | null;
  majority_requirement: string | null;
  yea: number | null;
  nay: number | null;
  present: number | null;
  not_voting: number | null;
  detail_source: string | null;
  proposal_id: string | null;
  proposal_title: string | null;
  bill_number: string | null;
};

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : null;

/** G4: the entries of the new shape only — each carries a roll_call_id. Anything else is dropped. */
export function recentVoteRows(raw: unknown): RecentVote[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (r): r is RecentVote =>
      r !== null && typeof r === "object" && text((r as { roll_call_id?: unknown }).roll_call_id) !== null,
  );
}

export type RecentVoteLines = {
  billNumber: string | null;
  /** The roll's question, or the bill page's "Recorded vote". */
  question: string;
  measureTitle: string | null;
  /** The roll's own title, null when it is only the measure's title or number. */
  rollTitle: string | null;
  date: string | null;
  /** "Result: Passed · two-thirds required" — the source's; null when none is held. */
  result: string | null;
  /** "Official count: 401 yea · 14 nay · …" — only when yea and nay are both held. */
  official: string | null;
};

/** Everything one row prints, in the bill page's words. */
export function recentVoteLines(v: RecentVote): RecentVoteLines {
  const roll: Pick<
    OfficialRoll,
    "result" | "detail_source" | "majority_requirement" | "title" | "yea" | "nay" | "present" | "not_voting"
  > = {
    result: v.result,
    detail_source: v.detail_source,
    majority_requirement: v.majority_requirement,
    title: v.roll_title,
    yea: v.yea,
    nay: v.nay,
    present: v.present,
    not_voting: v.not_voting,
  };
  return {
    billNumber: text(v.bill_number),
    question: text(v.vote_question) ?? "Recorded vote",
    measureTitle: text(v.proposal_title),
    rollTitle: rollTitleLine(roll, { measureTitle: v.proposal_title, number: v.bill_number }),
    date: rollDate(v.vote_date ?? v.voted_at),
    result: rollResultLine({ vote_result: null }, roll),
    official: officialCountLine(roll),
  };
}
