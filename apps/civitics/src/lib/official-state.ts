/**
 * apps/civitics/src/lib/official-state.ts
 *
 * An official's state, read one way (cc-396).
 *
 * THE RULE and `officialState()` live in `@civitics/db`
 * (packages/db/src/official-state.ts) since cc-404, so the AI summary pipeline
 * in packages/data reads the same rule as these routes; they are re-exported
 * here unchanged, and this file keeps what only the app reads: the district
 * parse, the sitting-member read and pick, the chamber, and the legacy filters.
 *
 * WHY NOT A TITLE. `role_title ILIKE '%Senator%'` also takes in "Candidate for
 * Senator" (2,817 active rows on a state jurisdiction) and "State Senator"
 * (1,972), and the exact title "Representative" is carried by 6 openstates
 * state legislators. A sitting member is named one way: `sittingMembers()`.
 *
 * The routes hand every function here their own client.
 */

import {
  STATE_JURISDICTION_TYPES,
  OFFICIAL_STATE_EMBED_INNER,
  type OfficialStateJurisdiction,
} from "@civitics/db";

export {
  STATE_JURISDICTION_TYPES,
  OFFICIAL_STATE_EMBED,
  OFFICIAL_STATE_EMBED_INNER,
  isStateJurisdictionType,
  officialState,
} from "@civitics/db";
export type { StateJurisdictionType, OfficialStateRow } from "@civitics/db";

type JurisdictionEmbed = OfficialStateJurisdiction;

function nonEmpty(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

/**
 * The House district number in a `district_name`: `District 8` → 8, `04` → 4.
 * Null for no name, a name with no number (`At-Large`), or 0 (the census code
 * for an at-large seat). On the clone 424 of 437 sitting Representatives read
 * `District N`, 12 have no name (the at-large seats and the delegates) and one
 * reads `04`.
 */
export function districtNumber(districtName: string | null | undefined): number | null {
  if (!districtName) return null;
  const m = /\d+/.exec(districtName);
  if (!m) return null;
  const n = parseInt(m[0], 10);
  return n > 0 ? n : null;
}

// ── A sitting member ────────────────────────────────────────────────────────

export type SittingRole = "Senator" | "Representative";

/**
 * A sitting member of Congress: active, `role_title` exactly `Senator` or
 * `Representative`, and a `congress_gov` key in `source_ids` (cc-392's
 * `search-index-read-state-gap.sql` (i): clone 537 = 100 / 437, prod 539).
 * A candidate, a state legislator and a merge shell are never one.
 *
 * Generic over any chainable PostgREST filter builder, like
 * `currentGoverningBodyMembers`.
 */
export function sittingMembers<
  T extends {
    eq(column: string, value: unknown): T;
    in(column: string, values: readonly unknown[]): T;
    not(column: string, operator: string, value: unknown): T;
  },
>(query: T, role?: SittingRole): T {
  const titled = role
    ? query.eq("role_title", role)
    : query.in("role_title", ["Senator", "Representative"]);
  return titled.eq("is_active", true).not("source_ids->>congress_gov", "is", null);
}

// ── A sitting member's chamber ──────────────────────────────────────────────

export type OfficialChamberRow = {
  is_active?: boolean | null;
  role_title?: string | null;
  source_ids?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
};

/**
 * An official's chamber, in the graph's and the search index's vocabulary
 * (cc-404): a sitting member (`sittingMembers()`'s test, read off the row)
 * titled exactly `Senator` reads `senate`, exactly `Representative` reads
 * `house`; any other row reads `metadata.chamber`; else null.
 *
 * WHY THE TITLE HERE. No sitting member carries `metadata.chamber` (clone,
 * 2026-12-12: 0 of 537, and 0 rows in all of `officials`), so the two printers
 * that read only the key printed null for every member of Congress (cc-396).
 * The congress_gov key is part of the test because the exact titles alone
 * also name 8 active openstates legislators (6 `Representative`, 2 `Senator`
 * on the clone, 2026-12-12), whose chamber is not the federal one.
 */
export function officialChamber(row: OfficialChamberRow): string | null {
  const sitting = row.is_active === true && row.source_ids?.["congress_gov"] != null;
  if (sitting && row.role_title === "Senator") return "senate";
  if (sitting && row.role_title === "Representative") return "house";
  return nonEmpty(row.metadata?.["chamber"]);
}

/**
 * Narrow a read that selected `OFFICIAL_STATE_EMBED_INNER` to one state's
 * jurisdiction (FIX-550's shape: the filter sits on the referenced table).
 */
export function onStateJurisdiction<
  T extends {
    eq(column: string, value: unknown): T;
    in(column: string, values: readonly unknown[]): T;
  },
>(query: T, state: string): T {
  return query
    .eq("jurisdictions.short_name", state)
    .in("jurisdictions.type", STATE_JURISDICTION_TYPES);
}

export type SittingMemberRow = {
  id: string;
  full_name: string;
  role_title: string;
  party: string | null;
  photo_url: string | null;
  district_name: string | null;
  metadata: Record<string, unknown> | null;
  jurisdictions: JurisdictionEmbed | null;
};

const SITTING_MEMBER_SELECT =
  `id, full_name, role_title, party, photo_url, district_name, metadata, ${OFFICIAL_STATE_EMBED_INNER}`;

type ReadResult = { rows: SittingMemberRow[]; error: string | null };

/**
 * One state's sitting members in one chamber. At most 53 Representatives (CA
 * 52, and a transition row); Senators are not capped at 2, because a seat can
 * hold two active rows for a while (prod has 101 sitting Senators).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readSittingMembersOfState(db: any, state: string, role: SittingRole): Promise<ReadResult> {
  const query = onStateJurisdiction(
    sittingMembers(db.from("officials").select(SITTING_MEMBER_SELECT), role),
    state,
  ).order("full_name");
  const { data, error } = await query;
  if (error) return { rows: [], error: error.message ?? String(error) };
  return { rows: (data ?? []) as SittingMemberRow[], error: null };
}

/**
 * The user's Representative among their state's sitting Representatives.
 * With a district: every row whose `districtNumber` is it (one, except across
 * a transition). Without one: the state's only Representative when it has
 * exactly one (the at-large seats and the delegates), else none.
 */
export function pickRepresentatives<R extends { district_name: string | null }>(
  representatives: R[],
  homeDistrict: number | null | undefined,
): R[] {
  if (homeDistrict != null) {
    return representatives.filter((r) => districtNumber(r.district_name) === homeDistrict);
  }
  return representatives.length === 1 ? representatives : [];
}

/**
 * The district picker's list for one state: the sorted distinct district
 * numbers, and `at_large` when the state has Representatives and none carries
 * a number.
 */
export function districtChoices(
  representatives: Array<{ district_name: string | null }>,
): { districts: number[]; at_large: boolean } {
  const nums = new Set<number>();
  for (const r of representatives) {
    const n = districtNumber(r.district_name);
    if (n != null) nums.add(n);
  }
  const districts = [...nums].sort((a, b) => a - b);
  return { districts, at_large: representatives.length > 0 && districts.length === 0 };
}

// ── The legacy state filters (the graph's no-gb group and treemap paths) ─────

/** A state's jurisdiction ids: `short_name` = state, one of the three types. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readStateJurisdictionIds(db: any, state: string): Promise<{ ids: string[]; error: string | null }> {
  const { data, error } = await db
    .from("jurisdictions")
    .select("id")
    .eq("short_name", state)
    .in("type", STATE_JURISDICTION_TYPES);
  if (error) return { ids: [], error: error.message ?? String(error) };
  return { ids: ((data ?? []) as Array<{ id: string }>).map((r) => r.id), error: null };
}

/**
 * The legacy state filter as one top-level PostgREST `or`: the row sits on one
 * of the state's jurisdictions, OR `metadata.state` is the state, OR
 * `metadata.state_abbr` is. The last two are the filter as it was, so the
 * cohort only widens. Values are quoted so a stray comma or paren cannot break
 * the logic tree; embedded quotes are stripped (FIX-495's handling).
 */
export function legacyStateOrFilter(state: string, jurisdictionIds: readonly string[]): string {
  const safe = state.replace(/["\\]/g, "");
  const arms = [
    `metadata->>state.eq."${safe}"`,
    `metadata->>state_abbr.eq."${safe}"`,
  ];
  if (jurisdictionIds.length > 0) arms.unshift(`jurisdiction_id.in.(${jurisdictionIds.join(",")})`);
  return arms.join(",");
}
