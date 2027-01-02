/**
 * What a bill's state is called (cc-542): one table of our labels and colours
 * for the bill's page, its card, its share image and the lists that print one.
 *
 * A CITY'S BILL prints its clerk's own word, "Confirmed" or "Agenda Ready", as
 * the clerk wrote it: our states were made for Congress, and "Enacted" is untrue
 * of an appointment or of the minutes. The word says, the state colours: the
 * colour, the filters and the counts are always our status's.
 *
 * The search box and the explorer read our state from the search index, and
 * print that.
 */

export type StatusBadge = { label: string; color: string };

const NEUTRAL = "bg-ink/5 text-ink-soft border-rule";
const UNDER_WAY = "bg-civic-blue/10 text-civic-blue border-civic-blue/25";
const YES = "bg-green-ink/10 text-green-ink border-green-ink/25";
const NO = "bg-accent/10 text-accent border-accent/25";

/**
 * Every proposal_status. The gradient on the token palette: amber (open) →
 * civic-blue (in progress) → green-ink (enacted) → accent (failed) → neutral
 * (closed). passed_both_chambers uses an ink outline: no purple token by design.
 */
export const PROPOSAL_STATUS_BADGES: Readonly<Record<string, StatusBadge>> = {
  open_comment:         { label: "Open for Comment", color: "bg-amber/25 text-ink border-amber/60" },
  introduced:           { label: "Introduced",       color: UNDER_WAY },
  in_committee:         { label: "In Committee",     color: UNDER_WAY },
  passed_committee:     { label: "Passed Committee", color: UNDER_WAY },
  floor_vote:           { label: "Floor Vote",       color: UNDER_WAY },
  passed_chamber:       { label: "Passed Chamber",   color: UNDER_WAY },
  passed_both_chambers: { label: "Passed Both",      color: "border-ink/40 text-ink" },
  signed:               { label: "Signed",           color: YES },
  enacted:              { label: "Enacted",          color: YES },
  failed:               { label: "Failed",           color: NO },
  withdrawn:            { label: "Withdrawn",        color: NEUTRAL },
  comment_closed:       { label: "Comment Closed",   color: NEUTRAL },
  vetoed:               { label: "Vetoed",           color: NO },
  veto_overridden:      { label: "Veto Overridden",  color: YES },
  tabled:               { label: "Tabled",           color: NEUTRAL },
  final_rule:           { label: "Final Rule",       color: NEUTRAL },
};

/** Our own label; a state the table does not know yet reads as words, never as `its_key`. */
export function statusLabel(status: string): string {
  return PROPOSAL_STATUS_BADGES[status]?.label ?? status.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase());
}

/** The clerk's word for a city's bill, trimmed and nothing else; null for any other row, and for one without a word. */
export function clerksWord(metadata: unknown): string | null {
  const m = (metadata ?? {}) as Record<string, unknown>;
  const word = m["legistar_client"] ? m["legistar_status"] : null;
  return typeof word === "string" ? word.trim() || null : null;
}

/** How a list words our states where it has words of its own; a state it lacks reads as everywhere else. */
type OwnWords = Readonly<Record<string, StatusBadge>>;

/** What a proposal's state is called, and its colour. */
export function proposalStatusBadge(
  { status, metadata }: { status: string; metadata?: unknown },
  own: OwnWords = {},
): StatusBadge {
  const ours = own[status] ?? PROPOSAL_STATUS_BADGES[status] ?? { label: statusLabel(status), color: NEUTRAL };
  return { label: clerksWord(metadata) ?? ours.label, color: ours.color };
}
