/**
 * What a governors' run writes, decided before anything is written (FIX-1551,
 * cc-480 decisions F to J). Pure functions over what the run gathered: each
 * write is there because a value differs, so a second run over the same answers
 * plans nothing.
 *
 * The pass writes its own rows and no other's. A row is its own when
 * `metadata.source` says so, and is found by its Q id in its jurisdiction. A
 * row of another source that is the same person is listed, not taken.
 */

import { isDeepStrictEqual } from "node:util";
import { GOVERNORS_SOURCE } from "../../lib/governors-rows";
import { mapParty } from "../openstates-bulk/people";
import { fecIdsOf } from "./same-person";
import { checkPage, comingAfter, endOf, governorOn, listedBefore, nextHolder, saidBefore, since, termStart, type DayAnswer, type NextHolder, type PageCheck } from "./rule";
import type { Person, StateAnswer } from "./wikidata";

/** `officials.metadata.source` of this pass's rows. Every other pass leaves them alone by it. */
export const OWN_SOURCE = GOVERNORS_SOURCE;
/** The office of a governor not inserted yet goes by this and the state's abbreviation. */
export const PLANNED = "planned:";

export type Party = ReturnType<typeof mapParty>;

export interface Jurisdiction { id: string; short_name: string; name: string }
export interface StoredOffice { id: string; jurisdiction_id: string; metadata: Record<string, unknown> | null }

export interface RowValues {
  full_name: string; last_name: string | null; role_title: string; party: Party | null; tier: string;
  governing_body_id: string | null; is_active: boolean; term_start: string | null; term_end: string | null;
}
export interface StoredGovernor extends RowValues { id: string; jurisdiction_id: string; qid: string }

/** An officials row of another source, as the lists of J print it. */
export interface OtherRow {
  id: string; full_name: string; role_title: string; state: string | null; source: string | null; tier: string; is_active: boolean;
  source_ids: Record<string, unknown>;
}

export interface OfficeWrite { state: string; jurisdiction_id: string; name: string; next_holder: NextHolder | null }
/** cc-491 D: an office's `next_holder` written, or taken away (`after` null). `metadata` is the whole column as it will read, its other keys as they were. */
export interface NextWrite { state: string; office_id: string; before: unknown; after: NextHolder | null; metadata: Record<string, unknown> }
export interface RowWrite {
  state: string; jurisdiction_id: string; name: string; qid: string;
  /** null: the row is inserted. */
  id: string | null;
  before: Partial<RowValues> | null;
  /** The changed columns only; every column on an insert. */
  after: Partial<RowValues>;
  why: string;
}
type SameRow = Omit<OtherRow, "source_ids">;
export interface SamePerson { state: string; governor: string; by_id: Array<SameRow & { ids: string[] }>; by_name: SameRow[] }

export interface GovernorsPlan {
  governors: Array<{ state: string; name: string; qid: string; party: Party | null; since: string }>;
  /** B: read, and nobody is in force. */
  nobody: string[];
  /** Not decided this run, and its rows left as they are. */
  unread: Array<{ state: string; why: string }>;
  /** cc-482 F: a change of person no earlier day's run had said. Nothing of the state is written but its office's `next`; it is in none of the other lists below but `coming`. */
  held: Array<{ state: string; stored: string[]; now: { name: string; qid: string; since: string } | null; earlier: string }>;
  /** B: more than one in force. The first is the governor. */
  two_in_force: Array<{ state: string; holders: Array<{ name: string | null; since: string }> }>;
  /** Wikidata has them in two parties at once: none is stored. */
  two_parties: Array<{ state: string; name: string; parties: string[] }>;
  /** D */
  checks: Array<{ state: string } & PageCheck>;
  /** D: the state's page went unanswered. */
  unchecked: string[];
  /** E */
  coming: Array<{ state: string; name: string | null; starts: string }>;
  offices: OfficeWrite[];
  /** cc-491 D: the stored offices whose `next_holder` changes. A new office's goes in with it. */
  next: NextWrite[];
  rows: RowWrite[];
  /** I: rows this run ends without a day. */
  end_unknown: string[];
  /** J */
  same_person: SamePerson[];
  /** Rows and offices beyond the oldest of their key: left for a cleanup. */
  duplicates: { rows: string[]; offices: string[] };
}

// ---------------------------------------------------------------------------
// The values of a row
// ---------------------------------------------------------------------------

/** "the U.S. Virgin Islands", "the District of Columbia", and Ohio. */
const inProse = (j: Jurisdiction): string => (/^District\b|\bIslands$/.test(j.name) ? `the ${j.name}` : j.name);
const titleOf = (j: Jurisdiction): string => (j.short_name === "DC" ? "Mayor" : "Governor");
export const officeName = (j: Jurisdiction): string => `Office of the ${titleOf(j)} of ${inProse(j)}`;

/**
 * F: the party through the legislators' own mapper. Wikidata's preferred
 * statement when it marks one, else every one still in force. Two that map to
 * different parties are no answer, and are named.
 */
export function partyOf(p: Person, day: string): { party: Party | null; two: string[] } {
  const now = p.parties.filter((f) => !f.ended || (f.end !== null && f.end > day));
  const best = now.some((f) => f.rank === "preferred") ? now.filter((f) => f.rank === "preferred") : now;
  const parties = [...new Set(best.map((f) => mapParty(f.value)))];
  return parties.length > 1 ? { party: null, two: best.map((f) => f.value).sort() } : { party: parties[0] ?? null, two: [] };
}

const bare = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * F: the family name Wikidata gives, as the name itself spells it. It gives
 * some people several (a birth name, one half of a double one): the one the
 * name ends in is taken, and when it ends in none of them, none is.
 */
export function lastNameOf(name: string, families: readonly string[]): string | null {
  const own = name.replace(/,?\s+(?:Jr|Sr|II|III|IV)\.?$/i, "").trim().split(/\s+/);
  const tail = (n: number) => own.slice(-n).join(" ");
  const fits = families.map((f) => f.trim().split(/\s+/).length).filter((n, i) => n < own.length && bare(tail(n)) === bare(families[i]!.trim()));
  return fits.length === 0 ? null : tail(Math.max(...fits));
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

export interface PlanInput {
  today: string;
  jurisdictions: readonly Jurisdiction[];
  answers: ReadonlyMap<string, StateAnswer>;
  people: ReadonlyMap<string, Person>;
  /** Oldest first, as the read orders them: every executive body, and every row of this pass, in those jurisdictions. */
  offices: readonly StoredOffice[];
  stored: readonly StoredGovernor[];
  /** Rows of other sources that carry one of the governors' ids or names. */
  others: readonly OtherRow[];
  earlier: Earlier;
}

/** What the last completed run of an earlier day answered, by state. With no such run, or a row that kept no answers, `answers` is empty. */
export interface Earlier { day: string | null; why: string | null; answers: Readonly<Record<string, DayAnswer>> }

const earlierLine = (e: Earlier, state: string): string => {
  const said = e.answers[state];
  if (e.day === null) return e.why ?? "no earlier run";
  return said === undefined ? `the run of ${e.day} kept no answer for it` : `the run of ${e.day} had ${said.in_force ?? "nobody"}`;
};

/**
 * cc-491 D: who an office's row says takes it next. The one stored stays while
 * Wikidata still lists the same person, name and day; another is written on the
 * second day's word, and until then, or when nobody is listed, the key goes.
 */
function nextOf(stored: unknown, listed: NextHolder | null, earlier: DayAnswer | undefined): NextHolder | null {
  if (listed === null || isDeepStrictEqual(stored, listed)) return listed;
  return listedBefore(listed, earlier) ? listed : null;
}

const diffOf = (stored: StoredGovernor, want: Partial<RowValues>): Pick<RowWrite, "before" | "after"> | null => {
  const changed = (Object.keys(want) as Array<keyof RowValues>).filter((k) => stored[k] !== want[k]);
  const pick = (from: Partial<RowValues>) => Object.fromEntries(changed.map((k) => [k, from[k]])) as Partial<RowValues>;
  return changed.length === 0 ? null : { before: pick(stored), after: pick(want) };
};

export function decide(g: PlanInput): GovernorsPlan {
  const plan: GovernorsPlan = {
    governors: [], nobody: [], unread: [], held: [], two_in_force: [], two_parties: [], checks: [], unchecked: [], coming: [],
    offices: [], next: [], rows: [], end_unknown: [], same_person: [], duplicates: { rows: [], offices: [] },
  };
  for (const j of g.jurisdictions) {
    const state = j.short_name, answer = g.answers.get(state);
    if (!answer || answer.holders === null) { plan.unread.push({ state, why: answer?.why ?? "not asked" }); continue; }
    const { holders, page } = answer;
    const { governor, also } = governorOn(holders, g.today);
    for (const c of comingAfter(holders, g.today)) plan.coming.push({ state, name: c.name, starts: since(c) });

    const [office, ...extra] = g.offices.filter((o) => o.jurisdiction_id === j.id);
    const { next_holder: said = null, ...others } = office?.metadata ?? {};
    const next = nextOf(said, nextHolder(holders, g.today), g.earlier.answers[state]);
    if (office !== undefined && !isDeepStrictEqual(said, next)) {
      plan.next.push({ state, office_id: office.id, before: said, after: next, metadata: next === null ? others : { ...others, next_holder: next } });
    }

    const person = governor === null ? null : g.people.get(governor.qid);
    if (governor !== null && (governor.name === null || !person)) {
      plan.unread.push({ state, why: governor.name === null ? `${governor.qid} has no name` : `Wikidata did not answer about ${governor.name}` });
      continue;
    }

    const at = { state, jurisdiction_id: j.id };
    const mine = g.stored.filter((r) => r.jurisdiction_id === j.id);
    const oldest = mine.filter((r, i) => mine.findIndex((x) => x.qid === r.qid) === i);
    plan.duplicates.rows.push(...mine.filter((r) => !oldest.includes(r)).map((r) => r.id));

    // F: a stored governor is replaced, or ended, on the second day's word.
    const leaving = oldest.filter((r) => r.is_active && r.qid !== governor?.qid);
    if (leaving.length > 0 && !saidBefore(governor?.qid ?? null, g.earlier.answers[state], g.today)) {
      const now = governor === null || governor.name === null ? null : { name: governor.name, qid: governor.qid, since: since(governor) };
      plan.held.push({ state, stored: leaving.map((r) => r.full_name), now, earlier: earlierLine(g.earlier, state) });
      continue;
    }

    // I: whoever is stored and is not the answer has left.
    for (const r of oldest.filter((x) => x.qid !== governor?.qid)) {
      const end = endOf(r, holders, g.today);
      const diff = diffOf(r, { is_active: false, term_end: end.on });
      if (diff === null) continue;
      plan.rows.push({ ...at, name: r.full_name, qid: r.qid, id: r.id, ...diff, why: `ended: ${end.from}` });
      if (end.on === null) plan.end_unknown.push(`${state} ${r.full_name}`);
    }
    if (governor === null || governor.name === null || !person) { plan.nobody.push(state); continue; }

    if (also.length > 0) plan.two_in_force.push({ state, holders: [governor, ...also].map((h) => ({ name: h.name, since: since(h) })) });
    if (page === null) plan.unchecked.push(state);
    const check = page === null ? null : checkPage(governor, page, g.today);
    if (check !== null) plan.checks.push({ state, ...check });
    const { party, two } = partyOf(person, g.today);
    if (two.length > 0) plan.two_parties.push({ state, name: governor.name, parties: two });
    plan.governors.push({ state, name: governor.name, qid: governor.qid, party, since: since(governor) });

    plan.duplicates.offices.push(...extra.map((o) => o.id));
    if (office === undefined) plan.offices.push({ ...at, name: officeName(j), next_holder: next });

    const want: RowValues = {
      full_name: governor.name, last_name: lastNameOf(governor.name, person.families.map((f) => f.value)), role_title: titleOf(j), party, tier: "elected",
      governing_body_id: office?.id ?? `${PLANNED}${state}`, is_active: true, term_start: termStart(governor), term_end: null,
    };
    const row = oldest.find((r) => r.qid === governor.qid);
    const diff = row === undefined ? { before: null, after: want } : diffOf(row, want);
    if (diff !== null) plan.rows.push({ ...at, name: governor.name, qid: governor.qid, id: row?.id ?? null, ...diff, why: row === undefined ? "new" : "changed" });

    const same = samePerson(governor.qid, governor.name, person, g.others);
    if (same.by_id.length + same.by_name.length > 0) plan.same_person.push({ state, governor: governor.name, ...same });
  }
  return plan;
}

// ---------------------------------------------------------------------------
// J: the same person's other rows
// ---------------------------------------------------------------------------

/** The names a governor is looked for under: Wikidata's, and that without a middle initial ("Janet T. Mills"). */
export function namesOf(name: string): string[] {
  const words = name.trim().split(/\s+/);
  const plain = words.filter((w, i) => i === 0 || i === words.length - 1 || !/^[A-Z]\.?$/.test(w)).join(" ");
  return [...new Set([name.trim(), plain])];
}

function samePerson(qid: string, name: string, person: Person, others: readonly OtherRow[]): Pick<SamePerson, "by_id" | "by_name"> {
  const names = namesOf(name).map((n) => n.toLowerCase());
  const out: Pick<SamePerson, "by_id" | "by_name"> = { by_id: [], by_name: [] };
  for (const { source_ids, ...row } of others) {
    const bioguide = source_ids["congress_gov"];
    const ids = [
      ...person.bioguides.filter((b) => b === bioguide).map((b) => `bioguide ${b}`),
      ...person.fecs.filter((f) => fecIdsOf(source_ids).includes(f)).map((f) => `FEC ${f}`),
      ...(source_ids["wikidata_id"] === qid ? [`Wikidata ${qid}`] : []),
    ];
    if (ids.length > 0) out.by_id.push({ ...row, ids });
    else if (names.includes(row.full_name.trim().toLowerCase())) out.by_name.push(row);
  }
  return out;
}
