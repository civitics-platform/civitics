/**
 * Legistar API → shadow schema row converters.
 *
 * Each function takes a Legistar API object and produces a plain row object
 * ready to upsert into the corresponding table. A council member's row is
 * council-plan.ts's.
 */

import { zonedInstant } from "../../lib/zoned-instant";
import type { Metro } from "./metros";
import type {
  LegistarBody,
  LegistarMatter,
  LegistarEvent,
  LegistarEventItem,
  LegistarVote,
} from "./types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Convert Legistar 0/1 active flag to boolean. */
const isActive = (flag: 0 | 1 | null): boolean => flag === 1;

/** Trim to ISO date string (YYYY-MM-DD) from a Legistar datetime, or null. */
function isoDate(dt: string | null | undefined): string | null {
  if (!dt) return null;
  const d = new Date(dt);
  if (isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** Map Legistar MatterTypeName → public.proposal_type enum. */
export function matterTypeToProposalType(typeName: string | null): string {
  const t = (typeName ?? "").toLowerCase();
  if (t.includes("ordinance") || t.includes("council bill")) return "ordinance";
  if (t.includes("resolution"))                                return "resolution";
  if (t.includes("bill"))                                      return "bill";
  if (t.includes("budget") || t.includes("appropriation"))    return "budget";
  if (t.includes("appointment") || t.includes("confirmat"))   return "appointment";
  if (t.includes("amendment"))                                 return "amendment";
  if (t.includes("initiative") || t.includes("referendum"))   return "referendum";
  return "other";
}

/**
 * Map Legistar MatterStatusName → public.proposal_status enum. The clerk's no is
 * read before any yes, and a yes is a whole word: "Not Adopted" holds "adopted",
 * "Disapproved" holds "approved", and "For Immediate Adoption" is neither.
 * `vetoed` is a mayor's, and only for a word that says so; "Vetoed - Line Item"
 * is of a bill that stands. San Francisco's "Killed" is a no, whoever killed it
 * (cc-542, Craig's ruling).
 *
 * A word that does not say by itself what became of the bill ("Filed", "Retired",
 * Austin's "Agenda Ready") reads as it did before cc-521; the clerk's own word is
 * on the row, metadata.legistar_status. Every word the three clerks use is in
 * bill-states.test.ts with its answer.
 */
export function matterStatusToProposalStatus(statusName: string | null): string {
  const s = (statusName ?? "").toLowerCase();
  if (/\b(failed|killed|denied|rejected|disapproved|did not pass|not (passed|adopted|approved|confirmed|enacted))\b/.test(s)) return "failed";
  if (/\bvetoed\b(?!.*line item)/.test(s))                                         return "vetoed";
  if (/\bwithdrawn\b/.test(s))                                                    return "withdrawn";
  if (/\b(tabled|postponed indefinitely|indefinitely postponed)\b/.test(s))       return "tabled";
  if (/\b(passed|adopted|approved|confirmed|enacted)\b/.test(s))                  return "enacted";
  if (s.includes("signed"))                                                      return "signed";
  if (s.includes("in committee") || s.includes("referred") || s.includes("held")) return "in_committee";
  if (s.includes("floor") || s.includes("calendar"))                             return "floor_vote";
  return "introduced";
}

/**
 * Map Legistar VoteValueName → the votes.vote CHECK. Each clerk has its own
 * words (webapi.legistar.com/v1/<client>/VoteTypes): Seattle's are "In Favor"
 * and "Opposed", and its "(NV)" is an absence written on a vote (cc-518).
 */
export function legistarVoteValue(valueName: string): string | null {
  const v = valueName.toLowerCase().trim();
  if (v === "yes" || v === "yea" || v === "aye" || v === "in favor") return "yes";
  if (v === "no"  || v === "nay" || v === "naye" || v === "opposed") return "no";
  if (v === "abstain" || v === "abstaining" || v === "pass")       return "abstain";
  if (v === "present")                                             return "present";
  if (v === "excused" || v === "absent" || v === "not voting" || v === "nv") return "not_voting";
  if (v === "recused" || v === "disqualified" || v === "absent(nv)" || v === "late arv(nv)") return "not_voting";
  return null; // unknown: the caller leaves the vote out and counts the word
}

/** Map Legistar BodyTypeName → public.governing_body_type enum.
 *
 * FIX-471: BodyTypeName is the *type* label, and cities use it inconsistently —
 * the real council is often typed "Primary Legislative Body" (SF, Austin) while
 * agenda/procedural variants get typed "City Council Addendum Agenda", "Council
 * Discussion", etc. The old rule matched the latter as `municipal_council` and
 * missed the former. Now: (a) "primary legislative body" counts as a council;
 * (b) procedural/agenda variants are explicitly excluded so they never win the
 * council slot even when their type string contains "city council". */
export function bodyTypeToGoverningBodyType(typeName: string | null): string {
  const t = (typeName ?? "").toLowerCase();
  // Procedural / agenda variants — never a governing body proper.
  if (t.includes("addendum") || t.includes("agenda") ||
      t.includes("work session") || t.includes("special called") ||
      t.includes("discussion") || t.includes("briefing")) {
    return "other";
  }
  if (t.includes("primary legislative body") ||
      t.includes("city council") || t.includes("board of supervisors") ||
      t.includes("common council") || t.includes("city commission")) {
    return "municipal_council";
  }
  if (t.includes("school board"))    return "school_board";
  if (t.includes("mayor") || t.includes("executive")) return "executive";
  return "other";
}

// ---------------------------------------------------------------------------
// Governing body row
// ---------------------------------------------------------------------------

export interface GoverningBodyRow {
  type:            string;
  name:            string;
  short_name:      string | null;
  jurisdiction_id: string;
  is_active:       boolean;
  metadata:        object;
}

export function bodyToGoverningBodyRow(
  body: LegistarBody,
  jurisdictionId: string,
): GoverningBodyRow {
  return {
    type:            bodyTypeToGoverningBodyType(body.BodyTypeName),
    name:            body.BodyName,
    short_name:      body.BodyName.slice(0, 40) || null,
    jurisdiction_id: jurisdictionId,
    is_active:       isActive(body.BodyActiveFlag),
    metadata:        {
      legistar_body_id:   body.BodyId,
      legistar_body_type: body.BodyTypeName,
      member_count:       body.BodyNumberOfMembers ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Proposal row (shadow.proposals)
// ---------------------------------------------------------------------------

export interface ShadowProposalRow {
  type:             string;
  status:           string;
  jurisdiction_id:  string;
  governing_body_id: string | null;
  title:            string;
  short_title:      string | null;
  introduced_at:    string | null;
  last_action_at:   string | null;
  resolved_at:      string | null;
  external_url:     string | null;
  metadata:         object;
}

/** What a bill is called: its title, else its short name, else its number. */
const calledOf = (matter: Pick<LegistarMatter, "MatterTitle" | "MatterName" | "MatterFile">): string => (matter.MatterTitle ?? matter.MatterName ?? matter.MatterFile ?? "Untitled").trim();

/**
 * A matter that calls itself a test, by how its title begins. Nothing else in the
 * feed marks one: Austin's "Granicus test #3." is typed as minutes, and its
 * agenda day of 2050 is on a real bill too. Six matters of 69,094 (cc-521).
 */
export const isTestMatter = (matter: Pick<LegistarMatter, "MatterTitle" | "MatterName" | "MatterFile">): boolean => /^(this is (also )?a test item|test (item|file)|granicus test)\b/i.test(calledOf(matter));

export function matterToProposalRow(
  matter: LegistarMatter,
  jurisdictionId: string,
  governingBodyId: string | null,
  client: string,
): ShadowProposalRow {
  const title = calledOf(matter);
  const resolvedAt =
    matter.MatterEnactmentDate ?? matter.MatterPassedDate ?? null;

  return {
    type:             matterTypeToProposalType(matter.MatterTypeName),
    status:           matterStatusToProposalStatus(matter.MatterStatusName),
    jurisdiction_id:  jurisdictionId,
    governing_body_id: governingBodyId,
    title:            title.slice(0, 500),
    short_title:      (matter.MatterName ?? matter.MatterFile ?? null)?.slice(0, 80) ?? null,
    introduced_at:    isoDate(matter.MatterIntroDate),
    last_action_at:   isoDate(matter.MatterAgendaDate ?? matter.MatterIntroDate),
    resolved_at:      isoDate(resolvedAt),
    external_url:     matter.MatterReference ?? null,
    metadata:         {
      legistar_matter_id:   matter.MatterId,
      legistar_matter_type: matter.MatterTypeName,
      legistar_client:      client,
      /** The clerk's own word for where the bill stands, as the feed has it. */
      legistar_status:      matter.MatterStatusName ?? null,
      file_number:          matter.MatterFile ?? null,
      enactment_number:     matter.MatterEnactmentNumber ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Bill details row (shadow.bill_details)
// ---------------------------------------------------------------------------

export interface ShadowBillDetailsRow {
  bill_number:      string;
  chamber:          string;
  session:          string;
  jurisdiction_id:  string;
  legistar_matter_id: string;
}

export function matterToBillDetailsRow(
  matter: LegistarMatter,
  proposalId: string,
  jurisdictionId: string,
): ShadowBillDetailsRow & { proposal_id: string } {
  // Session = year of introduction (city councils use calendar years, not Congress terms)
  const year = matter.MatterIntroDate
    ? String(new Date(matter.MatterIntroDate).getFullYear())
    : String(new Date().getFullYear());

  return {
    proposal_id:      proposalId,
    bill_number:      (matter.MatterFile ?? `LEG-${matter.MatterId}`).slice(0, 80),
    chamber:          "council",
    session:          year,
    jurisdiction_id:  jurisdictionId,
    legistar_matter_id: String(matter.MatterId),
  };
}

// ---------------------------------------------------------------------------
// Meeting row (shadow.meetings)
// ---------------------------------------------------------------------------

export interface ShadowMeetingRow {
  governing_body_id: string;
  meeting_type:      string;
  title:             string | null;
  scheduled_at:      string;
  location:          string | null;
  status:            string;
  agenda_url:        string | null;
  minutes_url:       string | null;
  video_url:         string | null;
  metadata:          object;
}

/** When a meeting begins: the feed's day and "2:00 PM", on the city's own clock. No hour on file is midnight. */
export function eventInstant(event: Pick<LegistarEvent, "EventDate" | "EventTime">, timeZone: string): string {
  const at = /(\d+):(\d+)\s*([AP])M/i.exec(event.EventTime ?? "");
  const hour = at ? (Number(at[1]) % 12) + (at[3]!.toUpperCase() === "P" ? 12 : 0) : 0;
  return zonedInstant(event.EventDate.slice(0, 10), hour, at ? Number(at[2]) : 0, timeZone);
}

export function eventToMeetingRow(
  event: LegistarEvent,
  governingBodyId: string,
  metro: Pick<Metro, "client" | "timeZone">,
  now: Date,
): ShadowMeetingRow {
  const scheduled_at = eventInstant(event, metro.timeZone);

  const status = (() => {
    const s = event.EventAgendaStatusName?.toLowerCase() ?? "";
    if (s.includes("cancel")) return "cancelled";
    if (s.includes("in progress")) return "in_progress";
    return new Date(scheduled_at) < now ? "completed" : "scheduled";
  })();

  return {
    governing_body_id: governingBodyId,
    meeting_type:      "regular",       // Legistar doesn't reliably expose type; refine in post-process
    title:             event.EventComment?.slice(0, 200) ?? null,
    scheduled_at,
    location:          event.EventLocation?.slice(0, 200) ?? null,
    status,
    agenda_url:        event.EventAgendaFile ?? null,
    minutes_url:       event.EventMinutesFile ?? null,
    video_url:         event.EventVideoPath ?? null,
    metadata:          {
      legistar_event_id:    event.EventId,
      legistar_client:      metro.client,
      agenda_status:        event.EventAgendaStatusName ?? null,
      minutes_status:       event.EventMinutesStatusName ?? null,
    },
  };
}

// ---------------------------------------------------------------------------
// Agenda item row (shadow.agenda_items)
// ---------------------------------------------------------------------------

export interface ShadowAgendaItemRow {
  meeting_id:  string;
  proposal_id: string | null;
  sequence:    number;
  title:       string;
  item_type:   string | null;
  description: string | null;
  outcome:     string | null;
  metadata:    object;
}

/**
 * The votes are on the items the clerk marked passed or failed. The roll-call
 * flag is the attendance call, which names no matter and has no votes (cc-518).
 */
export const tookAVote = (item: Pick<LegistarEventItem, "EventItemPassedFlag">): boolean => item.EventItemPassedFlag !== null;

export function eventItemToAgendaItemRow(
  item: LegistarEventItem,
  meetingId: string,
  proposalId: string | null,
  client: string,
): ShadowAgendaItemRow {
  const outcome = item.EventItemActionName?.toLowerCase() ?? null;
  // The clerk's own pass or fail, where the item was voted on; else the word for what was done.
  const mappedOutcome = item.EventItemPassedFlag === 1 ? "passed"
    : item.EventItemPassedFlag === 0 ? "failed"
    : !outcome ? null
    : outcome.includes("pass") || outcome.includes("approv") || outcome.includes("adopt") ? "passed"
    : outcome.includes("fail") || outcome.includes("reject") || outcome.includes("denied") ? "failed"
    : outcome.includes("table") ? "tabled"
    : outcome.includes("continu") ? "continued"
    : outcome.includes("withdr") ? "withdrawn"
    : null;

  const itemType = tookAVote(item) ? "vote"
    : item.EventItemTitle?.toLowerCase().includes("public comment") ? "public_comment"
    : "discussion";

  const sequence = item.EventItemAgendaSequence ?? item.EventItemMinutesSequence ?? 0;

  return {
    meeting_id:  meetingId,
    proposal_id: proposalId,
    sequence,
    title:       (item.EventItemTitle ?? item.EventItemMatterName ?? item.EventItemAgendaNumber ?? "Item").slice(0, 500),
    item_type:   itemType,
    description: item.EventItemAgendaNote?.slice(0, 1000) ?? null,
    outcome:     mappedOutcome,
    metadata:    {
      legistar_event_item_id: item.EventItemId,
      legistar_client:        client,
      action_name:            item.EventItemActionName ?? null,
      passed_flag:            item.EventItemPassedFlag ?? null,
      roll_call_flag:         item.EventItemRollCallFlag,
    },
  };
}

// ---------------------------------------------------------------------------
// Vote row (shadow.votes)
// ---------------------------------------------------------------------------

export interface ShadowVoteRow {
  bill_proposal_id: string;
  official_id:      string;
  vote:             string;
  voted_at:         string;
  roll_call_id:     string;
  vote_question:    string | null;
  chamber:          string;
  agenda_item_id:   string | null;
  source_url:       string | null;
  metadata:         object;
}

export function legistarVoteToRow(
  legiVote: LegistarVote,
  billProposalId: string,
  officialId: string,
  /** The meeting's day: the feed dates no vote, and every other collector stores a day. */
  day: string,
  agendaItemId: string | null,
  client: string,
): ShadowVoteRow | null {
  const voteValue = legistarVoteValue(legiVote.VoteValueName);
  if (!voteValue) return null;

  return {
    bill_proposal_id: billProposalId,
    official_id:      officialId,
    vote:             voteValue,
    voted_at:         `${day}T00:00:00.000Z`,
    // With the city: an item's number is the city's own, and two cities can share one.
    roll_call_id:     `legistar-${client}-${legiVote.VoteEventItemId}`,
    vote_question:    null,
    chamber:          "council",
    agenda_item_id:   agendaItemId,
    source_url:       null,
    metadata:         {
      legistar_vote_id:      legiVote.VoteId,
      legistar_client:       client,
      legistar_vote_value:   legiVote.VoteValueName,
      legistar_person_id:    legiVote.VotePersonId,
    },
  };
}
