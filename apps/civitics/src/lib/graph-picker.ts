// FIX-1488 (cc-393, D6) — the graph picker's officials (app/api/graph/search),
// R6(a): no collapse, a node is a record with its own edges. Three rules:
//   - a merge shell leaves the officials read (`MERGE_SHELL_FILTERS`);
//   - a linked record's subtitle names the record (`pickerSubtitle`: the role,
//     and the cycle on a candidacy — recordName, the person page's own words);
//   - after the route's ranking, a person's rows sit together in G3's order
//     (`pickerPersons` → person-records.ts `groupPersonRows`).

import { MERGE_STUB_MARKER_KEYS } from "@civitics/db";
import { recordName, type OrderedFields } from "./person-records";

/**
 * FIX-939's merge-shell test as PostgREST filters: `source_ids-><key> IS NULL`
 * for each marker key. `->` (not `->>`) so a key present with a JSON null also
 * counts as present, as the index rebuild's `NOT (o.source_ids ?| ARRAY[…])`
 * does; `officials.source_ids` is NOT NULL, so the two agree row for row.
 */
export const MERGE_SHELL_FILTERS: ReadonlyArray<readonly [column: string, operator: "is", value: null]> =
  MERGE_STUB_MARKER_KEYS.map((k) => [`source_ids->${k}`, "is", null] as const);

/** One officials row as the picker reads it. */
export interface PickerOfficial {
  id: string;
  role_title: string | null;
  tier: string | null;
  is_active: boolean | null;
  term_start: string | null;
  /** `metadata->>cycle`: the FEC election cycle on a candidacy. */
  cycle: string | null;
}

/** A linked record's subtitle names the record; an unlinked row keeps its role_title. */
export function pickerSubtitle(o: PickerOfficial, linked: boolean): string | null {
  if (!linked) return o.role_title;
  return recordName({ roleTitle: o.role_title || "Official", tier: o.tier, isActive: o.is_active, cycle: o.cycle });
}

/** official id → its person and the fields G3 orders by, for each matched row that is linked. */
export function pickerPersons(
  officials: readonly PickerOfficial[],
  personOfOfficial: ReadonlyMap<string, string>,
): Map<string, { personId: string; record: OrderedFields }> {
  const out = new Map<string, { personId: string; record: OrderedFields }>();
  for (const o of officials) {
    const personId = personOfOfficial.get(o.id);
    if (!personId) continue;
    out.set(o.id, {
      personId,
      record: { officialId: o.id, tier: o.tier, isActive: o.is_active, termStart: o.term_start, cycle: o.cycle },
    });
  }
  return out;
}
