/**
 * Who holds a mapped place: the read to make for one `jurisdictions` row
 * (cc-411, P9). `readHolders` (read-holders.ts) runs the plan; this decides it.
 *
 *   congressional district → the state's sitting Representative for that
 *       number (`readSittingMembersOfState` + `pickRepresentatives`); an
 *       at-large seat (`district_id` 00) or a delegate's (98) has no number,
 *       so it is the state's only Representative;
 *   upper / lower district → active officials whose
 *       `metadata->>district_jurisdiction_id` is the row's id;
 *   state → its sitting Senators; DC or a territory → its sitting
 *       Representative (the delegate);
 *   county, or anything else → nobody: no seat is a county's.
 *
 * Why the House member is read by state and number and not by
 * `district_jurisdiction_id`: on the clone 360 of 443 Representative titles
 * carry that key (cc-411's premise), so it would miss a sitting member.
 */

export type HolderKind =
  | "congressional"
  | "upper"
  | "lower"
  | "state"
  | "federal_district"
  | "territory"
  | "county"
  | "other";

export type HolderPlan =
  | { kind: HolderKind; read: "senators"; state: string }
  | { kind: HolderKind; read: "representative"; state: string; number: number | null }
  | { kind: HolderKind; read: "district_officials" }
  | { kind: HolderKind; read: "none" };

export interface HolderJurisdictionRow {
  id: string;
  type: string | null;
  short_name: string | null;
  census_geoid: string | null;
  metadata: Record<string, unknown> | null;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/**
 * The House district number of a congressional district row: `district_id`
 * ("06" → 6), else the GEOID's last two digits. 0 (at-large) and 98 (a
 * delegate's district) are no number.
 */
export function congressionalNumber(row: Pick<HolderJurisdictionRow, "census_geoid" | "metadata">): number | null {
  const raw = str(row.metadata?.["district_id"]) ?? (row.census_geoid && row.census_geoid.length === 4 ? row.census_geoid.slice(2) : null);
  if (!raw || !/^\d+$/.test(raw)) return null;
  const n = parseInt(raw, 10);
  return n > 0 && n < 98 ? n : null;
}

/** The plan for a row. `parentState` is the parent row's short_name, read only when the row carries no `state_abbr`. */
export function holderPlan(row: HolderJurisdictionRow, parentState: string | null = null): HolderPlan {
  const type = row.type ?? "";
  if (type === "state" && row.short_name) return { kind: "state", read: "senators", state: row.short_name };
  if (type === "federal_district" && row.short_name) {
    return { kind: "federal_district", read: "representative", state: row.short_name, number: null };
  }
  if (type === "unincorporated_territory" && row.short_name) {
    return { kind: "territory", read: "representative", state: row.short_name, number: null };
  }
  if (type === "county") return { kind: "county", read: "none" };
  if (type === "district") {
    const chamber = str(row.metadata?.["chamber"]);
    if (chamber === "congressional") {
      const state = str(row.metadata?.["state_abbr"]) ?? parentState;
      if (!state) return { kind: "congressional", read: "none" };
      return { kind: "congressional", read: "representative", state, number: congressionalNumber(row) };
    }
    if (chamber === "upper" || chamber === "lower") return { kind: chamber, read: "district_officials" };
  }
  return { kind: "other", read: "none" };
}

/** Whether the plan needs the parent's short_name (a congressional row with no `state_abbr`). */
export function needsParentState(row: HolderJurisdictionRow): boolean {
  return row.type === "district" && str(row.metadata?.["chamber"]) === "congressional" && !str(row.metadata?.["state_abbr"]);
}

export interface Holder {
  id: string;
  full_name: string;
  role_title: string | null;
  party: string | null;
}

export interface HoldersPayload {
  id: string;
  name: string | null;
  kind: HolderKind;
  holders: Holder[];
}
