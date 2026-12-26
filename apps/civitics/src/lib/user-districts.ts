/**
 * apps/civitics/src/lib/user-districts.ts
 *
 * A user's districts, read one way (cc-407, FIX-1508).
 *
 * THE ORDER. A verified constituent's live constituent grants first; else the
 * `user_preferences` pair (`home_state`, `home_district`) the Desk's picker
 * saves; else none. Address verification writes one grant per jurisdiction
 * containing the geocoded point (the state, the congressional district, both
 * legislative districts, the county), and before this module nothing read
 * them back: `my-representatives` and the graph's YOU node read only the pair,
 * so a verified user had to pick by hand and saw no state legislator.
 *
 * Verification never writes the pair and never clears it. The grants win
 * while they are live; when they lapse, the pair (if any) is read again.
 *
 * A DISTRICT ROW'S KEYS (clone, 2026-12-12). A congressional row carries
 * `metadata.chamber = "congressional"`, `metadata.state_abbr` and
 * `metadata.district_id` (`"06"`; `"00"` for the six at-large states, `"98"`
 * for DC's delegate). A legislative row carries `chamber` `upper` or `lower`.
 * A point can sit in two lower districts (New Hampshire's floterials:
 * Manchester is in Hillsborough 24 and Hillsborough 41).
 *
 * WHO SITS IN A STATE LEGISLATIVE DISTRICT. Active officials whose
 * `metadata.district_jurisdiction_id` is the district's id, as
 * `/districts/[id]` reads them. On the clone every one of the 7,371 so linked
 * to an upper or lower row is an openstates legislator whose
 * `org_classification` is that chamber (8 carry the plain title
 * `Representative` or `Senator`, so no title filter is applied). The US House
 * member is NOT read by this key (360 of 443 carry it); cc-396's read by
 * state and district number stays.
 *
 * THE GOVERNOR (cc-491) is the state's, by `readGovernors`, whatever the
 * districts' source: a saved pair names a state too.
 *
 * This module creates no client: callers hand it theirs, and the unit suite
 * imports it under plain tsx. `official-state.ts` re-exports the state rule
 * from `@civitics/db` since cc-409, which loads under plain tsx too.
 */

import { isGrantActive } from "./active-grants";
import { readGovernors } from "./governor";
import {
  districtNumber,
  isStateJurisdictionType,
  pickRepresentatives,
  readSittingMembersOfState,
  type SittingMemberRow,
} from "./official-state";

// ── Types ───────────────────────────────────────────────────────────────────

export type UserDistrictSource = "grants" | "preferences" | "none";

export type UserJurisdiction = {
  id: string;
  name: string;
  type: string;
  /** `congressional` | `upper` | `lower` for a district row, else null. */
  chamber: string | null;
};

export type UserDistricts = {
  source: UserDistrictSource;
  /** Two-letter postal code, or null. */
  state: string | null;
  /** The House district number, `at-large` for a seat with none, or null when unknown. */
  congressional: number | "at-large" | null;
  upperId: string | null;
  lowerIds: string[];
  countyId: string | null;
  /** The granted jurisdictions, in display order. Empty unless `source` is `grants`. */
  jurisdictions: UserJurisdiction[];
};

/** One constituent grant as read from `entity_grants`. */
export type ConstituentGrantRow = {
  target_id: string | null;
  status: string;
  expires_at: string | null;
  granted_at: string | null;
};

/** One granted jurisdiction, with its parent's `short_name` when it was read. */
export type GrantJurisdictionRow = {
  id: string;
  name: string;
  short_name: string | null;
  type: string;
  metadata: Record<string, unknown> | null;
  parent_id?: string | null;
  parent_short_name?: string | null;
};

export type HomePreferences = {
  home_state: string | null;
  home_district: number | null;
} | null;

const NONE: UserDistricts = {
  source: "none",
  state: null,
  congressional: null,
  upperId: null,
  lowerIds: [],
  countyId: null,
  jurisdictions: [],
};

// ── Pure parts ──────────────────────────────────────────────────────────────

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function chamberOf(row: GrantJurisdictionRow): string | null {
  return row.type === "district" ? str(row.metadata?.["chamber"]) : null;
}

/**
 * A congressional row's `district_id` as the House district: `"06"` → 6;
 * `"00"` (an at-large state), `"98"` (DC's delegate) and a missing id read
 * `at-large`.
 */
export function congressionalDistrict(districtId: unknown): number | "at-large" {
  const id = str(districtId);
  if (!id || id === "98") return "at-large";
  return districtNumber(id) ?? "at-large";
}

/** Display order: the state, the congressional district, upper, lower, the county, the rest. */
function displayRank(j: UserJurisdiction): number {
  if (isStateJurisdictionType(j.type)) return 0;
  if (j.chamber === "congressional") return 1;
  if (j.chamber === "upper") return 2;
  if (j.chamber === "lower") return 3;
  if (j.type === "county") return 4;
  return 5;
}

/**
 * The districts the user's live constituent grants give, or null when they
 * give no state (no live grant, or none on a congressional or state row).
 * When two congressional grants are live (a legacy move, before
 * `reconcileConstituentGrants`), the newest grant wins.
 */
export function districtsFromGrants(
  grants: readonly ConstituentGrantRow[],
  jurisdictions: readonly GrantJurisdictionRow[],
  now: number = Date.now(),
): UserDistricts | null {
  const byId = new Map(jurisdictions.map((j) => [j.id, j]));
  const live = grants
    .filter((g) => g.target_id != null && isGrantActive(g, now) && byId.has(g.target_id))
    .sort((a, b) => (b.granted_at ?? "").localeCompare(a.granted_at ?? ""));
  if (live.length === 0) return null;

  const seen = new Set<string>();
  const rows: GrantJurisdictionRow[] = [];
  for (const g of live) {
    const id = g.target_id as string;
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push(byId.get(id) as GrantJurisdictionRow);
  }

  const congressionalRow = rows.find((r) => chamberOf(r) === "congressional");
  let state: string | null = null;
  let congressional: number | "at-large" | null = null;
  if (congressionalRow) {
    state = str(congressionalRow.metadata?.["state_abbr"]) ?? str(congressionalRow.parent_short_name);
    congressional = congressionalDistrict(congressionalRow.metadata?.["district_id"]);
  }
  if (!state) {
    const stateRow = rows.find((r) => isStateJurisdictionType(r.type) && str(r.short_name));
    if (stateRow) state = str(stateRow.short_name);
  }
  if (!state) return null;

  const list: UserJurisdiction[] = rows
    .map((r) => ({ id: r.id, name: r.name, type: r.type, chamber: chamberOf(r) }))
    .sort((a, b) => displayRank(a) - displayRank(b) || a.name.localeCompare(b.name));

  return {
    source: "grants",
    state: state.toUpperCase(),
    congressional,
    upperId: list.find((j) => j.chamber === "upper")?.id ?? null,
    lowerIds: list.filter((j) => j.chamber === "lower").map((j) => j.id),
    countyId: list.find((j) => j.type === "county")?.id ?? null,
    jurisdictions: list,
  };
}

/** The districts the saved pair gives, as `my-representatives` read it before cc-407. */
export function districtsFromPreferences(prefs: HomePreferences): UserDistricts | null {
  const state = str(prefs?.home_state);
  if (!state) return null;
  const d = prefs?.home_district;
  return {
    ...NONE,
    source: "preferences",
    state: state.toUpperCase(),
    congressional: typeof d === "number" && d > 0 ? d : null,
  };
}

/** The one order: grants, else the pair, else none. */
export function resolveUserDistricts(
  grants: readonly ConstituentGrantRow[],
  jurisdictions: readonly GrantJurisdictionRow[],
  prefs: HomePreferences,
  now: number = Date.now(),
): UserDistricts {
  return districtsFromGrants(grants, jurisdictions, now) ?? districtsFromPreferences(prefs) ?? NONE;
}

/**
 * "I moved" (cc-407 D6): what an approved verification keeps, adds and ends
 * among the user's live constituent grants. A live grant whose target the new
 * address did not match ends; a matched target with no live grant is added.
 * An inconclusive result (no match) ends nothing.
 */
export function reconcileConstituentGrants(
  liveTargetIds: readonly string[],
  matchedIds: readonly string[],
): { keep: string[]; add: string[]; end: string[] } {
  const live = [...new Set(liveTargetIds)];
  const matched = [...new Set(matchedIds)];
  if (matched.length === 0) return { keep: live, add: [], end: [] };
  const matchedSet = new Set(matched);
  const liveSet = new Set(live);
  return {
    keep: live.filter((id) => matchedSet.has(id)),
    add: matched.filter((id) => !liveSet.has(id)),
    end: live.filter((id) => !matchedSet.has(id)),
  };
}

/** Where a granted jurisdiction's page is: the one rule, `jurisdiction-href.ts` (cc-465). */
export { jurisdictionHref as userJurisdictionHref } from "./jurisdiction-href";

// ── Reads ───────────────────────────────────────────────────────────────────

/**
 * The granted jurisdictions, with the parent's `short_name` read only for a
 * congressional row that carries no `state_abbr`.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readGrantJurisdictions(db: any, ids: string[]): Promise<{ rows: GrantJurisdictionRow[]; error: string | null }> {
  if (ids.length === 0) return { rows: [], error: null };
  const { data, error } = await db
    .from("jurisdictions")
    .select("id, name, short_name, type, metadata, parent_id")
    .in("id", ids);
  if (error) return { rows: [], error: error.message ?? String(error) };
  const rows = (data ?? []) as GrantJurisdictionRow[];

  const parentIds = [
    ...new Set(
      rows
        .filter((r) => chamberOf(r) === "congressional" && !str(r.metadata?.["state_abbr"]) && r.parent_id)
        .map((r) => r.parent_id as string),
    ),
  ];
  if (parentIds.length > 0) {
    const { data: parents, error: parentErr } = await db
      .from("jurisdictions")
      .select("id, short_name")
      .in("id", parentIds);
    if (parentErr) return { rows: [], error: parentErr.message ?? String(parentErr) };
    const shortById = new Map(
      ((parents ?? []) as Array<{ id: string; short_name: string | null }>).map((p) => [p.id, p.short_name]),
    );
    for (const r of rows) if (r.parent_id) r.parent_short_name = shortById.get(r.parent_id) ?? null;
  }
  return { rows, error: null };
}

/**
 * One user's districts by the order above. `db` reads `entity_grants`,
 * `user_preferences` and `jurisdictions`: the admin client, or a server
 * client whose RLS lets the user read their own rows.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readUserDistricts(db: any, userId: string): Promise<{ districts: UserDistricts; error: string | null }> {
  const [grantsRes, prefsRes] = await Promise.all([
    db
      .from("entity_grants")
      .select("target_id, status, expires_at, granted_at")
      .eq("user_id", userId)
      .eq("role", "constituent")
      .eq("target_type", "jurisdiction")
      .eq("status", "active"),
    db
      .from("user_preferences")
      .select("home_state, home_district")
      .eq("user_id", userId)
      .maybeSingle(),
  ]);
  if (grantsRes.error) return { districts: NONE, error: grantsRes.error.message ?? String(grantsRes.error) };
  if (prefsRes.error) return { districts: NONE, error: prefsRes.error.message ?? String(prefsRes.error) };

  const now = Date.now();
  const grants = ((grantsRes.data ?? []) as ConstituentGrantRow[]).filter((g) => isGrantActive(g, now));
  const ids = [...new Set(grants.map((g) => g.target_id).filter((id): id is string => !!id))];
  const { rows, error } = await readGrantJurisdictions(db, ids);
  if (error) return { districts: NONE, error };

  return {
    districts: resolveUserDistricts(grants, rows, (prefsRes.data ?? null) as HomePreferences, now),
    error: null,
  };
}

// ── The user's representatives ──────────────────────────────────────────────

export type StateLegislatorRow = {
  id: string;
  full_name: string;
  role_title: string;
  party: string | null;
  photo_url: string | null;
  metadata: Record<string, unknown> | null;
};

/** What the callers print of a state official: the governor, or a legislator. */
export type StateRepresentativeRow = Omit<StateLegislatorRow, "metadata">;

export type UserRepresentatives = {
  /** The state's sitting Senators, then the House member (cc-396's read). */
  federal: SittingMemberRow[];
  /** The governor, then upper-district members, then lower; the legislators only when the districts come from grants. */
  state: StateRepresentativeRow[];
  error: string | null;
};

/** Under the Desk's 3 s for the whole read, so a slow governor read costs the user the governor and nobody else. */
const GOVERNOR_READ_MS = 2000;

/**
 * The user's representatives for a set of districts. Federal: the state's
 * sitting Senators and the House member by `pickRepresentatives` with the
 * district number (`at-large` and null both pass null, which takes the
 * state's only Representative when it has one). State: the governor; then, only
 * when `source` is `grants`, the active officials linked to the upper and lower
 * districts. A governor's read that fails is logged and leaves the others.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readUserRepresentatives(db: any, districts: UserDistricts): Promise<UserRepresentatives> {
  if (!districts.state) return { federal: [], state: [], error: null };

  const legislativeIds = districts.source === "grants"
    ? [...(districts.upperId ? [districts.upperId] : []), ...districts.lowerIds]
    : [];

  const [senatorsRes, houseRes, stateRes, { governors }] = await Promise.all([
    readSittingMembersOfState(db, districts.state, "Senator"),
    readSittingMembersOfState(db, districts.state, "Representative"),
    legislativeIds.length > 0
      ? db
          .from("officials")
          .select("id, full_name, role_title, party, photo_url, metadata")
          .eq("is_active", true)
          .in("metadata->>district_jurisdiction_id", legislativeIds)
          .order("full_name")
      : Promise.resolve({ data: [], error: null }),
    readGovernors(db, { state: districts.state }, { label: "user-representatives:governor", ms: GOVERNOR_READ_MS }),
  ]);
  const error = senatorsRes.error ?? houseRes.error ?? (stateRes.error ? (stateRes.error.message ?? String(stateRes.error)) : null);
  if (error) return { federal: [], state: [], error };

  const number = typeof districts.congressional === "number" ? districts.congressional : null;
  const federal = [...senatorsRes.rows, ...pickRepresentatives(houseRes.rows, number)];

  const rank = (r: StateLegislatorRow) =>
    r.metadata?.["district_jurisdiction_id"] === districts.upperId ? 0 : 1;
  const legislators = ((stateRes.data ?? []) as StateLegislatorRow[])
    .slice()
    .sort((a, b) => rank(a) - rank(b) || a.full_name.localeCompare(b.full_name));

  return { federal, state: [...governors, ...legislators], error: null };
}
