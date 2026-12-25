/**
 * What a PLUM Book import writes, decided before anything is written (cc-475).
 * Pure functions over what the run read: each returns only what differs from
 * what is stored, so a second import of the same file writes nothing.
 */

import { isDeepStrictEqual } from "node:util";
import { edgeKey, plumRecord, type EdgeValues, type PlumRecord, type StoredEdge } from "../agency-leadership/plan";
import { nameKey, type PlumNameRow } from "./resolve";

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

/** A row to insert: the PLUM ids it stands for, and what the file has of them all, in its order. */
export interface NewRow { plumIds: string[]; records: PlumOccupancy[]; lead: PlumOccupancy }

/**
 * The rows the people new to us get (FIX-1549). PLUM gives a person an id a
 * post, so ids that share a name at one agency are one person on one row. The
 * same name at two agencies is not joined, nor is an id whose own posts are at
 * two: nothing is guessed across agencies.
 */
export function newRows(records: readonly PlumOccupancy[]): NewRow[] {
  const agencies = new Map<string, Set<string>>();
  for (const r of records) agencies.set(r.personId, (agencies.get(r.personId) ?? new Set()).add(r.agencyId));
  const rows = new Map<string, PlumOccupancy[]>();
  for (const r of records) {
    const key = agencies.get(r.personId)?.size === 1 ? `${r.agencyId}|${nameKey(r.personName)}` : r.personId;
    const own = rows.get(key);
    if (own) own.push(r); else rows.set(key, [r]);
  }
  return [...rows.values()].flatMap((own) => {
    const lead = leadRecord(own);
    return lead === null ? [] : [{ plumIds: [...new Set(own.map((r) => r.personId))], records: own, lead }];
  });
}

// ---------------------------------------------------------------------------
// The appointment edges
// ---------------------------------------------------------------------------

/** A PLUM record with the officials row it stands on: its id, or a stand-in until it is inserted. */
export interface PlacedOccupancy extends PlumOccupancy { official: string }
/** One official's appointment at one agency, as the import wants it stored. */
export interface WantedEdge { official: string; name: string; agency_id: string; agency: string; values: EdgeValues }

/**
 * The edge of each pair. A person can hold several posts at one agency: the
 * current one when there is one, else the most recent by start day.
 */
export function wantedEdges(records: readonly PlacedOccupancy[], sourceDate: string): Map<string, WantedEdge> {
  const chosen = new Map<string, PlacedOccupancy>();
  for (const r of records) {
    const key = edgeKey(r.official, r.agencyId), prior = chosen.get(key);
    if (!prior || (r.isCurrent !== prior.isCurrent ? r.isCurrent : (r.startDate ?? "") > (prior.startDate ?? ""))) chosen.set(key, r);
  }
  return new Map([...chosen].map(([key, r]) => [key, {
    official: r.official, name: r.personName, agency_id: r.agencyId, agency: r.agency,
    values: {
      evidence_source: "plum_book", strength: r.isCurrent ? 1 : 0.5, occurred_at: r.startDate, ended_at: r.endDate,
      metadata: {
        start_date: r.startDate, end_date: r.endDate, position_title: r.posTitle.slice(0, 300), position_property: "plum_book",
        appointment_type: r.appointmentType, is_current: r.isCurrent, source_date: sourceDate, plum_person_id: r.personId, plum_position_id: r.positionId,
      },
    },
  }]));
}

export interface EdgeWrite { official: string; name: string; agency_id: string; agency: string; before: EdgeValues | null; after: EdgeValues }
/** PLUM's record put beside a confirmation, under its edge's `metadata.plum_book`. */
export interface RecordWrite { id: string; name: string; agency: string; before: unknown; after: PlumRecord; metadata: Record<string, unknown> }
export interface EdgesPlan {
  insert: EdgeWrite[]; update: EdgeWrite[]; records: RecordWrite[];
  /** The pairs another source's edge holds, by that source: none of their columns is written. */
  leftAlone: Record<string, string[]>;
}

/** Whether any value differs but the day of PLUM's file, which moves without the person's record moving. */
const differsButForTheDay = (stored: object, want: object): boolean => {
  const has = stored as Record<string, unknown>;
  return Object.entries(want).some(([k, v]) => k !== "source_date" && !isDeepStrictEqual(has[k] ?? null, v ?? null));
};

/**
 * What to write of the wanted edges, given what each pair holds (FIX-1543). A
 * new day of the file alone is no difference (FIX-1549): what is written for
 * another reason takes it.
 *   - nothing stored: insert;
 *   - the import's own edge: update, when a value it sets differs;
 *   - a confirmation's: the edge stays the nominations pass's, and PLUM's record
 *     goes beside it, in the shape that pass keeps, when it differs;
 *   - any other source's, a Wikidata head's: nothing. That pass rebuilds its
 *     edge each run and would drop the record.
 */
export function decideEdges(wanted: ReadonlyMap<string, WantedEdge>, stored: ReadonlyMap<string, StoredEdge>): EdgesPlan {
  const plan: EdgesPlan = { insert: [], update: [], records: [], leftAlone: {} };
  for (const [key, { values, ...who }] of wanted) {
    const has = stored.get(key);
    if (has === undefined) { plan.insert.push({ ...who, before: null, after: values }); continue; }
    const { evidence_source, strength, occurred_at, ended_at, metadata } = has;
    if (evidence_source === "plum_book") {
      const differs = strength !== values.strength || occurred_at !== values.occurred_at || ended_at !== values.ended_at ||
        differsButForTheDay(metadata, values.metadata);
      if (differs) plan.update.push({ ...who, before: { evidence_source, strength, occurred_at, ended_at, metadata }, after: { ...values, metadata: { ...metadata, ...values.metadata } } });
      continue;
    }
    (plan.leftAlone[evidence_source] ??= []).push(`${who.agency} ${who.name}`);
    if (evidence_source !== "congress_nominations") continue;
    const record = plumRecord(values), before = metadata["plum_book"] ?? null;
    if (before === null || typeof before !== "object" || differsButForTheDay(before, record)) plan.records.push({ id: has.id, name: who.name, agency: who.agency, before, after: record, metadata: { ...metadata, plum_book: record } });
  }
  return plan;
}
