/**
 * A row of nobody who sat on a council (FIX-1574, cc-508).
 *
 * A city's Legistar feed lists everyone its clerk ever named, and each was once
 * given a row titled Council Member. The councils' pass marks the ones who never
 * sat there `metadata.council_member: false`
 * (packages/data/src/pipelines/legistar/council-membership.ts). They are private
 * people, most of them city staff: their row answers as one that is not there.
 *
 * No mark is the usual case, a real council member's row among them.
 */

/** Beside the columns of an `officials` read; `->>` gives a JSON false as text. */
export const COUNCIL_MEMBER_COLUMN = "council_member:metadata->>council_member";

/** The row, or null as a missing one gives: a marked row is not shown. */
export function shownOfficial<T extends { council_member?: unknown }>(row: T | null | undefined): T | null {
  return !row || row.council_member === "false" ? null : row;
}
