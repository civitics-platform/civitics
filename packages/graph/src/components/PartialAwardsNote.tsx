/**
 * What a page says beside a federal contract or grant amount (FIX-1560, cc-498).
 *
 * A stored award row holds one of the award's payments, not its total (FIX-1298;
 * docs/audits/2026-12-26-federal-spending.md), so an amount, and any sum of
 * them, can be far too low. Until the repaired load is done, each place that
 * prints one shows this note, and only where it prints one.
 *
 * "MOST awards", not "each": 1,925 contract rows of the clone's 3.28M came from
 * the old API loader in April 2026 and do hold the total of that day. They are
 * the largest ones, $2,176B of the $2,590B on record (cc-498).
 *
 * TO TURN IT OFF, the day that load is done: set AWARD_AMOUNTS_PARTIAL to false.
 * The note then renders nothing and the short form gives way to the cell's own
 * words, everywhere.
 *
 * No hook and no browser API: the server pages import it from
 * "@civitics/graph/partial-awards-note", which does not pull the graph in.
 */

export const AWARD_AMOUNTS_PARTIAL: boolean = true;

export const PARTIAL_AWARDS_LINE =
  "These amounts are incomplete. For most awards we hold one payment, not the total, " +
  "so a large award can read far too low. Last loaded October 2026.";

/** For a figure's own cell, where the line does not fit. */
export const PARTIAL_AWARDS_SHORT = "Partial: one payment for most awards.";

/** The note under one figure: the short form, or the cell's usual words once it is off. */
export function partialAwardsCellNote(usual?: string): string | undefined {
  return AWARD_AMOUNTS_PARTIAL ? PARTIAL_AWARDS_SHORT : usual;
}

export function PartialAwardsNote({ className = "" }: { className?: string }) {
  if (!AWARD_AMOUNTS_PARTIAL) return null;
  return (
    <p className={`text-xs leading-relaxed text-ink-soft ${className}`}>
      {PARTIAL_AWARDS_LINE}{" "}
      <a
        href="https://www.usaspending.gov/"
        target="_blank"
        rel="noopener noreferrer"
        className="font-medium text-accent hover:underline"
      >
        See award totals on USASpending.gov
      </a>
    </p>
  );
}
