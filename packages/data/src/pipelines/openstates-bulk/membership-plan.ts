/**
 * Who has left their state's legislature, decided before anything is written
 * (cc-520 decisions A to D). Pure: each write is there because a value differs,
 * so a second run over the same lists plans nothing.
 *
 * The list decides, by the OpenStates id alone. A person the source gave a new
 * id is one row that left and one that came.
 */

import { LEGISLATURE_SHAPES } from "../../jurisdictions/legislature-shapes";
import { chamberKey, type PersonRow } from "./state-list";

/** B: a chamber whose list names fewer of its seats than this decides nothing. */
export const FLOOR = 0.9;

export interface LegislatorValues {
  is_active: boolean;
  tier: string;
  /** `metadata.left_list`: the day of the run that first found the row off its state's list; absent (null here) on every other row. */
  left_list: string | null;
}
export interface StoredLegislator extends LegislatorValues {
  id: string; openstates_id: string; full_name: string; district_name: string | null;
  state: string;
  /** `metadata.org_classification`: the weekly API run writes "legislature" where the nightly import writes "upper". */
  org_classification: string;
  source_ids: Record<string, unknown>;
}

export type Chamber = "upper" | "lower" | "only";
export interface LegislatorWrite {
  id: string; state: string; chamber: Chamber; name: string; district: string | null;
  why: "left" | "back";
  /** The changed values only. */
  before: Partial<LegislatorValues>;
  after: Partial<LegislatorValues>;
}
export interface ChamberCount {
  state: string; chamber: Chamber; seats: number | null;
  /** Names on the list. */
  listed: number;
  /** Our rows that read as serving before the run. */
  serving: number;
  left: number;
  back: number;
}
export interface LegislatorsPlan {
  chambers: ChamberCount[];
  /** B: chambers left as they are. */
  under_floor: ChamberCount[];
  /** D: rows another pass decides, off their list or not, left whole. */
  other_office: Array<{ id: string; name: string; state: string; keys: string[] }>;
  rows: LegislatorWrite[];
}

/** D: a member of Congress, a federal judge, a city's council member: the pass that owns the key says whether they serve. */
const otherOffice = (ids: Record<string, unknown>): string[] => Object.keys(ids).filter((k) => k === "congress_gov" || k === "fjc_nid" || k.startsWith("legistar:"));

const unicameral = (state: string): boolean => LEGISLATURE_SHAPES[state]?.shape === "unicameral";
export const chamberOf = (state: string, said: string): Chamber => (unicameral(state) ? "only" : chamberKey(said));

function diffOf(stored: LegislatorValues, want: LegislatorValues): Pick<LegislatorWrite, "before" | "after"> | null {
  const changed = (Object.keys(want) as Array<keyof LegislatorValues>).filter((k) => stored[k] !== want[k]);
  const pick = (from: LegislatorValues) => Object.fromEntries(changed.map((k) => [k, from[k]])) as Partial<LegislatorValues>;
  return changed.length === 0 ? null : { before: pick(stored), after: pick(want) };
}

/** `lists`: the states whose file was read whole. A row of any other state is in no part of the plan. */
export function planLegislators(input: {
  day: string;
  lists: ReadonlyMap<string, ReadonlyArray<Pick<PersonRow, "id" | "current_chamber">>>;
  stored: readonly StoredLegislator[];
}): LegislatorsPlan {
  const plan: LegislatorsPlan = { chambers: [], under_floor: [], other_office: [], rows: [] };
  for (const [state, people] of [...input.lists].sort(([a], [b]) => a.localeCompare(b))) {
    const named = new Set(people.map((p) => p.id)), ours = input.stored.filter((r) => r.state === state);
    for (const chamber of unicameral(state) ? (["only"] as const) : (["upper", "lower"] as const)) {
      const shape = LEGISLATURE_SHAPES[state]?.seats, seats = shape?.[chamber === "only" ? "unicameral" : chamber] ?? null;
      const rows = ours.filter((r) => chamberOf(state, r.org_classification) === chamber);
      const count: ChamberCount = {
        state, chamber, seats, listed: new Set(people.filter((p) => chamberOf(state, p.current_chamber) === chamber).map((p) => p.id)).size,
        serving: rows.filter((r) => r.is_active).length, left: 0, back: 0,
      };
      plan.chambers.push(count);
      if (seats === null || count.listed < seats * FLOOR) { plan.under_floor.push(count); continue; }

      for (const r of rows) {
        const listed = named.has(r.openstates_id);
        if (listed && r.left_list === null) continue; // the import has written it already
        const keys = otherOffice(r.source_ids);
        if (keys.length > 0) { plan.other_office.push({ id: r.id, name: r.full_name, state, keys }); continue; }
        const diff = diffOf(r, listed ? { is_active: true, tier: "elected", left_list: null } : { is_active: false, tier: "former", left_list: r.left_list ?? input.day });
        if (diff === null) continue;
        count[listed ? "back" : "left"]++;
        plan.rows.push({ id: r.id, state, chamber, name: r.full_name, district: r.district_name, why: listed ? "back" : "left", ...diff });
      }
    }
  }
  return plan;
}
