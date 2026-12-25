/**
 * What a PLUM Book import writes, decided before anything is written (cc-475).
 * Pure functions over what the run read: each returns only what differs from
 * what is stored, so a second import of the same file writes nothing.
 */

import type { PlumNameRow } from "./resolve";

/** One occupancy of PLUM's file that the run gave to one of our agencies. */
export interface PlumOccupancy {
  personId: string; personName: string; positionId: string;
  agencyId: string; agency: string;
  posTitle: string; isCurrent: boolean;
  startDate: string | null; endDate: string | null; appointmentType: string | null;
}

// ---------------------------------------------------------------------------
// The officials row
// ---------------------------------------------------------------------------

/** The columns a PLUM Book row reads from its person's lead record. */
export interface PlumRowValues { role_title: string; is_active: boolean; term_start: string | null; term_end: string | null }

/** An `officials` row as the import reads it. */
export interface StoredPlumRow extends PlumNameRow {
  full_name: string; role_title: string; term_start: string | null; term_end: string | null;
  metadata: { source?: string; merged_into?: string } | null;
}

/**
 * The record a person's row reads: the current one with the newest start, else
 * the one with the newest end. A tie goes to the first in the file, as the
 * edge's does. PLUM can hold one person under two ids, so the records are those
 * of everyone on the row, as its edges are.
 */
export function leadRecord(records: readonly PlumOccupancy[]): PlumOccupancy | null {
  const day = (r: PlumOccupancy): string => (r.isCurrent ? r.startDate : r.endDate) ?? "";
  let lead: PlumOccupancy | null = null;
  for (const r of records) {
    if (lead === null || (r.isCurrent !== lead.isCurrent ? r.isCurrent : day(r) > day(lead))) lead = r;
  }
  return lead;
}

export const rowValues = (lead: PlumOccupancy): PlumRowValues =>
  ({ role_title: lead.posTitle.slice(0, 200), is_active: lead.isCurrent, term_start: lead.startDate, term_end: lead.endDate });

/**
 * Whether the import keeps a row's title, dates and `is_active`: a PLUM Book
 * row's, unless the nominations pass keeps it (it carries a nomination id), the
 * congress pipelines do (a bioguide), or it was merged away.
 */
export const keepsRow = (row: StoredPlumRow): boolean =>
  row.metadata?.source === "plum_book" && row.metadata.merged_into == null &&
  row.source_ids?.["congress_nomination_id"] == null && row.source_ids?.["congress_gov"] == null;

export interface RowDiff { before: Partial<PlumRowValues>; after: Partial<PlumRowValues> }

/** The columns of a stored row that differ from its lead record; null when none does, or the row is not the import's to keep. */
export function decideRow(row: StoredPlumRow, lead: PlumOccupancy): RowDiff | null {
  if (!keepsRow(row)) return null;
  const want = rowValues(lead);
  const changed = (Object.keys(want) as Array<keyof PlumRowValues>).filter((k) => row[k] !== want[k]);
  if (changed.length === 0) return null;
  const pick = (from: Partial<PlumRowValues>) => Object.fromEntries(changed.map((k) => [k, from[k]])) as Partial<PlumRowValues>;
  return { before: pick(row as PlumRowValues), after: pick(want) };
}
