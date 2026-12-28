/**
 * What a councils' run writes, decided before anything is written (cc-508
 * decisions C to F). Pure: each write is there because a value differs, so a
 * second run over the same answers plans nothing.
 *
 * A row is a city's when an external ref ties it to a person of that city's feed.
 * The plan is committed to a public repo, so it holds no name, address or phone
 * of anyone who is not a council member: their row's id and the feed's number.
 */

import type { Council, Member } from "./council-rule";

export interface CouncilValues {
  full_name: string; first_name: string | null; last_name: string | null; role_title: string; tier: string; is_active: boolean;
  term_start: string | null; term_end: string | null; governing_body_id: string | null;
  /** `metadata.council_member`: false on a row of nobody who sat on the council, and absent (null here) on every other. */
  council_member: false | null;
  /** `metadata.record_ends`: the last day of a feed that has stopped, on the row of whoever was on the council then, and absent (null here) on every other (cc-514 B). */
  record_ends: string | null;
}
export interface StoredCouncilRow extends CouncilValues {
  id: string;
  /** The feed's numbers for the person. San Francisco has one row under two. */
  persons: number[];
  source_ids: Record<string, unknown>;
}

export interface CouncilWrite {
  /** null: the row is made. */
  id: string | null;
  person: number;
  /** A member's; null for everybody else. */
  name: string | null;
  why: "serves" | "left" | "on the council when the record ends" | "never a member" | "not a member yet";
  before: Partial<CouncilValues> | null;
  /** The changed columns only; every column on a made row. */
  after: Partial<CouncilValues>;
}

type Named = { name: string; title: string; start: string | null; end: string | null; by: Member["by"] };
export interface CityPlan {
  city: string;
  source: string;
  newest_start: string | null;
  alive: boolean;
  /** A feed that has stopped: its last day. */
  record_ends: string | null;
  rows_stored: number;
  serving: Named[];
  left: Named[];
  /** On the council when a stopped feed's record ends: neither serving, for us, nor known to have left. */
  at_record_end: Named[];
  /** Who starts and who stops reading as serving. One who never sat on the council is "row <id>". */
  starts: string[];
  stops: string[];
  not_yet: Council["not_yet"];
  unlisted: Council["unlisted"];
  /** Members who left and have no row: none is made. */
  left_without_row: string[];
  never_members: number;
  /** F: rows that carry another office's key, left whole. */
  other_office: Array<{ id: string; name: string | null; keys: string[] }>;
  rows: CouncilWrite[];
}

/** F: a FEC id was put on these rows by name, and is no office of theirs. */
const NOT_AN_OFFICE = new Set(["fec_id", "misattributed_fec_id"]);
const otherKeys = (ids: Record<string, unknown>): string[] => Object.keys(ids).filter((k) => !k.startsWith("legistar:") && !NOT_AN_OFFICE.has(k));

function diffOf(stored: CouncilValues, want: Partial<CouncilValues>): Pick<CouncilWrite, "before" | "after"> | null {
  const changed = (Object.keys(want) as Array<keyof CouncilValues>).filter((k) => stored[k] !== want[k]);
  const pick = (from: Partial<CouncilValues>) => Object.fromEntries(changed.map((k) => [k, from[k]])) as Partial<CouncilValues>;
  return changed.length === 0 ? null : { before: pick(stored), after: pick(want) };
}

/** C: what a member's row reads. The name is the row's own, cleaned; the feed gives it to a row that is made. */
const valuesOf = (m: Member, body: string): Omit<CouncilValues, "full_name" | "first_name" | "last_name"> => ({
  role_title: m.title, is_active: m.serves, tier: m.serves ? "elected" : "former", term_start: m.start, term_end: m.end, governing_body_id: body, council_member: null, record_ends: m.record_ends,
});

export function planCity(input: {
  city: string; source: string; council: Council;
  /** Our row of the council itself. */
  body: string;
  stored: readonly StoredCouncilRow[];
  clean: (name: string) => string;
}): CityPlan {
  const { council, body, stored, clean } = input;
  const named = (is: (m: Member) => boolean): Named[] => council.members.filter(is).map((m) => ({ name: m.full_name, title: m.title, start: m.start, end: m.end, by: m.by }));
  const plan: CityPlan = {
    city: input.city, source: input.source, newest_start: council.newest_start, alive: council.alive, record_ends: council.record_ends, rows_stored: stored.length,
    serving: named((m) => m.serves), left: named((m) => !m.serves && m.record_ends === null), at_record_end: named((m) => m.record_ends !== null),
    starts: [], stops: [], not_yet: council.not_yet, unlisted: council.unlisted, left_without_row: [], never_members: 0, other_office: [], rows: [],
  };
  const memberOf = new Map(council.members.map((m) => [m.person, m])), coming = new Set(council.not_yet.map((n) => n.person)), found = new Set<number>();

  for (const r of stored) {
    // One row under two of the feed's numbers is a member's when either is; the one who serves first.
    const m = r.persons.flatMap((p) => memberOf.get(p) ?? []).sort((a, b) => Number(b.serves) - Number(a.serves))[0];
    for (const p of r.persons) found.add(p);
    const keys = otherKeys(r.source_ids);
    if (keys.length > 0) { plan.other_office.push({ id: r.id, name: m?.full_name ?? null, keys }); continue; }
    if (m === undefined) plan.never_members++;
    if (r.is_active !== (m?.serves ?? false)) (r.is_active ? plan.stops : plan.starts).push(m?.full_name ?? `row ${r.id}`);
    const diff = diffOf(r, m
      ? { full_name: clean(r.full_name), first_name: r.first_name && clean(r.first_name), last_name: r.last_name && clean(r.last_name), ...valuesOf(m, body) }
      // D: tier `elected` and not active is a row no list and no sitemap holds.
      : { governing_body_id: null, is_active: false, tier: "elected", term_start: null, term_end: null, council_member: false, record_ends: null });
    if (diff) plan.rows.push({ id: r.id, person: m?.person ?? r.persons[0]!, name: m?.full_name ?? null, why: m ? (m.serves ? "serves" : m.record_ends === null ? "left" : "on the council when the record ends") : r.persons.some((p) => coming.has(p)) ? "not a member yet" : "never a member", ...diff });
  }

  for (const m of council.members) {
    if (found.has(m.person)) continue;
    if (!m.serves) { plan.left_without_row.push(m.full_name); continue; }
    plan.starts.push(m.full_name);
    plan.rows.push({ id: null, person: m.person, name: m.full_name, why: "serves", before: null, after: { full_name: m.full_name, first_name: m.first_name, last_name: m.last_name, ...valuesOf(m, body) } });
  }
  return plan;
}
