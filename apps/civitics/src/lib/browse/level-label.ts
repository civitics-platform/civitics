/**
 * FIX-1558 — what the LEVEL column prints for a row.
 *
 * The search index gives the District of Columbia and the five territories the
 * level "state", so that a State filter finds their mayor, governors and
 * councils. Printed on the place itself, that would call Puerto Rico a state.
 * A jurisdiction's row carries its own type (secondary_label), so there the
 * type is printed instead. An official's or an institution's row carries no
 * type of place: it keeps the level.
 */
import type { BrowseRow } from "./types";

const OWN_TYPE = new Set(["federal_district", "unincorporated_territory"]);

export function levelValue(row: Pick<BrowseRow, "kind" | "secondary_label" | "facets">): string | null {
  if (row.kind === "jurisdiction" && row.secondary_label && OWN_TYPE.has(row.secondary_label)) {
    return row.secondary_label;
  }
  return row.facets["jurisdiction_level"] ?? null;
}
