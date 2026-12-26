/**
 * FIX-1468 (cc-342 G2) — plum-book's name match, as a stated rule.
 *
 * An appointee whose `plum_id` no `officials` row carries is looked up by
 * lower-cased `full_name` (index.ts phase 2). Before this file the read had no
 * ORDER BY and no tier or `is_active` in its select, and the FIRST row returned
 * won: `if (!has(key)) set(key, row)`. Phase 3b then wrote `plum_id` AND
 * `is_active: isCurrent` onto that row, so a sitting member who shares a name
 * with an appointee could be stamped inactive by an unordered read.
 *
 * The rule, rows in / one answer out, independent of row order:
 *   - drop every SITTING member of Congress (a bioguide in
 *     `source_ids.congress_gov`, `is_active`, tier `elected`): a sitting member
 *     holds no PLUM position;
 *   - one row left, a `plum_book` or a `congress_nominations` one → link it: both
 *     hold federal appointees, so the name is the second fact, not the only one;
 *   - one row left, of any other source → link it only if it is already appointed
 *     at one of the person's agencies, else refuse it (`refused`) and print it
 *     (cc-482 A, B, C). A name alone is not a person: on prod on 2026-12-25 it had
 *     put appointees on 46 rows of candidates, state legislators and judges;
 *   - two or more left → the one already appointed at the position's agency
 *     (FIX-1549, cc-476): a `congress_nominations` row first, then a `plum_book`
 *     row, then any other, the oldest within a kind, as the nominations pass
 *     orders them. A Wikidata head's row is not taken here;
 *   - none of them appointed there → link none (`ambiguous`; the run counts it as
 *     `name_ambiguous`);
 *   - none left → link none.
 * Whoever is not linked gets a row of their own. A row already tied by its
 * `plum_id` is found by that id and never comes here.
 *
 * And a name match writes the `plum_id` and nothing else (FIX-1548, cc-475):
 * whose row it is keeps its `is_active`, title and dates. What a PLUM Book row
 * reads is decided from its records (./plan.ts).
 * Pinned by ./resolve.test.ts.
 */

import { resolveByKey, type LookupRow } from "../../lib/lookup-outcome";
import { OWN_SOURCE } from "../agency-leadership/plan";

/** A name as it is compared: any case, one space between words (FIX-325). */
export const nameKey = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");

/** An `officials` row as the name match reads it. */
export interface PlumNameRow extends LookupRow {
  tier:       string | null;
  is_active:  boolean | null;
  source_ids: Record<string, string> | null;
  metadata:   { source?: string } | null;
}

export type PlumNameMatch<R extends PlumNameRow = PlumNameRow> =
  /** The only row once sitting members are dropped, or one already appointed at the agency. */
  | { kind: "link"; row: R; by: "name" | "appointment" }
  /** The only row once sitting members are dropped, of another source and not appointed at the agency — not linked. */
  | { kind: "refused"; row: R }
  /** Two or more rows once sitting members are dropped, none appointed at the agency — none is linked. Sorted. */
  | { kind: "ambiguous"; ids: string[] }
  /** No row, or sitting members only (their ids, sorted). */
  | { kind: "none"; sitting: string[] };

/** A sitting member of Congress: a bioguide, active, tier `elected`. */
export function isSittingMember(row: PlumNameRow): boolean {
  return !!row.source_ids?.["congress_gov"] && row.is_active === true && row.tier === "elected";
}

const sourceOf = (r: PlumNameRow): string | null => r.metadata?.source ?? null;
/** A: a row a name alone reaches: the import's own, or a confirmation's. */
export const nameIsEnough = (r: PlumNameRow): boolean => ["plum_book", "congress_nominations"].includes(sourceOf(r) ?? "");
/** Which kind of row is taken first. */
const kindOf = (r: PlumNameRow): number => (sourceOf(r) === "congress_nominations" ? 0 : sourceOf(r) === "plum_book" ? 1 : 2);

/**
 * The rule above, for the rows one name key returned. `agencies` are the
 * person's in the file's order, asked one at a time; `appointed` says whether a
 * row holds an appointment edge to one, open or ended, from any source.
 */
export function resolvePlumNameMatch<R extends PlumNameRow>(
  rows: readonly R[],
  agencies: readonly string[],
  appointed: (rowId: string, agencyId: string) => boolean,
): PlumNameMatch<R> {
  const byId = new Map<string, R>();
  for (const r of rows) if (!byId.has(r.id)) byId.set(r.id, r);
  const sitting: string[] = [];
  const left: R[] = [];
  for (const r of byId.values()) {
    if (isSittingMember(r)) sitting.push(r.id);
    else left.push(r);
  }
  if (left.length === 1) {
    const row = left[0]!;
    if (nameIsEnough(row)) return { kind: "link", row, by: "name" };
    return agencies.some((a) => appointed(row.id, a)) ? { kind: "link", row, by: "appointment" } : { kind: "refused", row };
  }
  if (left.length === 0) return { kind: "none", sitting: sitting.sort() };
  const mayTake = left.filter((r) => sourceOf(r) !== OWN_SOURCE);
  for (const agency of agencies) {
    const here = mayTake.filter((r) => appointed(r.id, agency));
    const first = Math.min(...here.map(kindOf));
    const oldest = resolveByKey({ data: here.filter((r) => kindOf(r) === first), error: null });
    if (oldest.kind === "found") return { kind: "link", row: oldest.row, by: "appointment" };
  }
  return { kind: "ambiguous", ids: left.map((r) => r.id).sort() };
}

/** The write for a name-linked row: the `plum_id`, and no other value of it. */
export function plumLinkUpdate(
  existingSourceIds: Record<string, string> | null,
  plumId: string,
  now: string,
): { source_ids: Record<string, string>; updated_at: string } {
  return { source_ids: { ...(existingSourceIds ?? {}), plum_id: plumId }, updated_at: now };
}
