/**
 * Who colors a district on the graph's map (cc-505, FIX-1553).
 *
 * A HOUSE DISTRICT is its sitting member's, by state and number: the rule the
 * district pages use (read-holders.ts), so the map and the page never name
 * different people. Not by `metadata.district_jurisdiction_id`: nothing writes
 * that key for a House member any more, 83 of the clone's 437 have none, and a
 * member who left keeps theirs, so GA-13 and FL-20 were drawn for people who
 * no longer sit there.
 *
 * A STATE LEGISLATIVE DISTRICT is its active legislators', by that key, which
 * link_officials_to_districts() does write for them. By the OpenStates id and
 * never the title: eight sitting legislators are titled plainly
 * "Representative" or "Senator".
 *
 * Both throw when a read fails: the map says "no linked representative" of a
 * district with no official, and its answer is held for minutes.
 */

import { afterKey, selectAllKeyset, STATE_JURISDICTION_TYPES } from "@civitics/db";
import { OFFICIAL_STATE_EMBED_INNER, pickRepresentatives, sittingMembers } from "@/lib/official-state";
import { congressionalNumber } from "./holders";

export type MapOfficial = { id: string; party: string | null };
/** A `query_districts` row, as far as this reads it: the two are its `metadata.state_abbr` and `metadata.district_id`. */
export type MapDistrict = { id: string; state_abbr: string | null; district_id: string | null };
export type OfficialsByDistrict = Map<string, MapOfficial[]>;

type MemberRow = MapOfficial & { district_name: string | null; jurisdictions: { short_name: string | null } | null };
type LegislatorRow = MapOfficial & { district_jurisdiction_id: string };

/** Each House district's sitting member; two across a transition, none for a vacant seat. */
export function membersByDistrict(districts: readonly MapDistrict[], members: readonly MemberRow[]): OfficialsByDistrict {
  const ofState = new Map<string, MemberRow[]>();
  for (const m of members) {
    const state = m.jurisdictions?.short_name;
    if (state) ofState.set(state, [...(ofState.get(state) ?? []), m]);
  }
  const out: OfficialsByDistrict = new Map();
  for (const d of districts) {
    const number = congressionalNumber({ census_geoid: null, metadata: { district_id: d.district_id } });
    const holders = pickRepresentatives(ofState.get(d.state_abbr ?? "") ?? [], number);
    if (holders.length > 0) out.set(d.id, holders.map(({ id, party }) => ({ id, party })));
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readMembersByDistrict(db: any, districts: readonly MapDistrict[]): Promise<OfficialsByDistrict> {
  const members = await selectAllKeyset<MemberRow, string>(
    "voting-divergence: the sitting Representatives",
    (after, limit) => afterKey(
      sittingMembers(db.from("officials").select(`id, party, district_name, ${OFFICIAL_STATE_EMBED_INNER}`), "Representative")
        .in("jurisdictions.type", STATE_JURISDICTION_TYPES)
        .order("id").limit(limit),
      "id", after),
    { key: (m) => m.id },
  );
  return membersByDistrict(districts, members);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function readLegislatorsByDistrict(db: any, districts: readonly MapDistrict[]): Promise<OfficialsByDistrict> {
  const legislators = await selectAllKeyset<LegislatorRow, string>(
    "voting-divergence: the state legislators",
    (after, limit) => afterKey(
      db.from("officials").select("id, party, metadata->>district_jurisdiction_id")
        .eq("is_active", true)
        .not("source_ids->>openstates_id", "is", null)
        .not("metadata->>district_jurisdiction_id", "is", null)
        .order("id").limit(limit),
      "id", after),
    { key: (o) => o.id },
  );
  const drawn = new Set(districts.map((d) => d.id));
  const out: OfficialsByDistrict = new Map();
  for (const { id, party, district_jurisdiction_id: district } of legislators) {
    if (drawn.has(district)) out.set(district, [...(out.get(district) ?? []), { id, party }]);
  }
  return out;
}
