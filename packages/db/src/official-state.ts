/**
 * packages/db/src/official-state.ts
 *
 * An official's state, read one way (cc-396). Moved here from
 * apps/civitics/src/lib/official-state.ts by cc-404 so the AI summary pipeline
 * (packages/data) reads the same rule as the app; the app file re-exports it.
 *
 * THE RULE (Craig, 2026-12-10): the row's jurisdiction's `short_name` when the
 * jurisdiction's type is `state`, `federal_district` or
 * `unincorporated_territory`; else `metadata.state`; else `metadata.state_abbr`;
 * else null. The jurisdiction wins when the two differ.
 *
 * WHY NOT THE METADATA KEY. Federal officials' metadata is `{}` by design (the
 * FIX-318 trap, which FIX-550 fixed once in the graph's gb branch).
 * `metadata.state` is an FEC bulk key: 289 of the clone's 537 sitting members
 * carry it, and `metadata.state_abbr` is on 3 rows in all of `officials`
 * (0 sitting members, on prod too — cc-392). A route that filters on either
 * key misses the members who lack it; a route that prints it prints nothing.
 * Every sitting member sits on a jurisdiction of the three types with a
 * two-letter `short_name` (clone, 2026-12-11: 537 of 537). An FEC candidate on
 * the `country` row falls through to the key, so it never reads `US` from the
 * jurisdiction.
 *
 * Pure: no runtime imports, so any workspace (and a plain-tsx unit suite) can
 * read it. The caller selects `OFFICIAL_STATE_EMBED` with its own client.
 */

/** The jurisdiction types whose `short_name` is a state's postal code. */
export const STATE_JURISDICTION_TYPES = [
  "state",
  "federal_district",
  "unincorporated_territory",
] as const;

export type StateJurisdictionType = (typeof STATE_JURISDICTION_TYPES)[number];

/**
 * The PostgREST embed `officialState()` reads. The FK hint is the one
 * `get-official-person.ts` already uses.
 */
export const OFFICIAL_STATE_EMBED = "jurisdictions!jurisdiction_id(short_name, type)";

/** The same embed as an inner join, for a read filtered on the jurisdiction. */
export const OFFICIAL_STATE_EMBED_INNER =
  "jurisdictions!jurisdiction_id!inner(short_name, type)";

export type OfficialStateJurisdiction = { short_name: string | null; type: string | null };

export type OfficialStateRow = {
  metadata?: Record<string, unknown> | null;
  // A singular FK embed is an object; typed loosely so a select string the
  // postgrest-js parser reads as an array still fits.
  jurisdictions?: OfficialStateJurisdiction | OfficialStateJurisdiction[] | null;
};

export function isStateJurisdictionType(type: string | null | undefined): type is StateJurisdictionType {
  return (STATE_JURISDICTION_TYPES as readonly string[]).includes(type ?? "");
}

function nonEmpty(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/** An official's state by the rule above, or null. */
export function officialState(row: OfficialStateRow): string | null {
  const j = Array.isArray(row.jurisdictions) ? row.jurisdictions[0] : row.jurisdictions;
  if (j && isStateJurisdictionType(j.type)) {
    const short = nonEmpty(j.short_name);
    if (short) return short;
  }
  const meta = row.metadata ?? {};
  return nonEmpty(meta["state"]) ?? nonEmpty(meta["state_abbr"]);
}
