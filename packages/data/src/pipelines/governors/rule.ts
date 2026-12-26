/**
 * Who is a state's governor on a day (FIX-1551, cc-480 decisions A to E and I).
 * Pure functions over what Wikidata says: no network, no database.
 *
 * Wikidata's office decides: every person's own statement of holding it, with
 * its start, end and rank. The state's page (its head of government) is read
 * beside it and decides nothing. cc-477 read both, and OpenStates, for the
 * fifty (docs/audits/2026-12-25-governors-evidence.md).
 */

import { parseDate, qidOf, type Binding } from "../agency-leadership/rule";

/** Wikidata's precision of a date: 9 a year, 10 a month, 11 a day. A year is stored as its 1 January. */
const DAY = 11, MONTH = 10;

/** One statement that a person holds an office, on the person's page or the state's. */
export interface Holder {
  qid: string;
  /** The English label, else the one Wikidata keeps for every language; null when it has neither. */
  name: string | null;
  rank: string | null;
  start: string | null; startPrecision: number | null;
  /** The end's day, or null: none stated, or stated as unknown. `ended` tells them apart. */
  end: string | null; endPrecision: number | null;
  ended: boolean;
}

const precision = (t: Binding[string]): number | null => (t === undefined ? null : Number(t.value));

export function holderOf(b: Binding): Holder {
  return {
    qid: qidOf(b["person"]),
    name: b["personLabel"]?.value ?? b["personMul"]?.value ?? null,
    rank: b["rank"]?.value.replace(/^.*#/, "").replace(/Rank$/, "").toLowerCase() ?? null,
    start: parseDate(b["start"]?.value), startPrecision: precision(b["startPrec"]),
    end: parseDate(b["end"]?.value), endPrecision: precision(b["endPrec"]),
    ended: b["end"] !== undefined,
  };
}

type Started = Holder & { start: string };

/** A: a statement Wikidata has withdrawn, and one with no start (a television governor's), are not read. */
export const readable = (hs: readonly Holder[]): Started[] =>
  hs.filter((h): h is Started => h.rank !== "deprecated" && h.start !== null);

const isDay = (p: number | null): boolean => p !== null && p >= DAY;

/** A date as far as Wikidata knows it: 2027, 2027-01 or 2027-01-04. */
const known = (date: string, p: number | null): string => (isDay(p) ? date : date.slice(0, p === MONTH ? 7 : 4));
export const since = (h: Started): string => known(h.start, h.startPrecision);

/** C: a start that is a year or a month is no day, and is stored as none. */
export const termStart = (h: Started): string | null => (isDay(h.startPrecision) ? h.start : null);

/** Newest start first; at one start, the more exact; then by Q id, so an answer never turns on the order read. */
const newestFirst = (a: Started, b: Started): number =>
  b.start.localeCompare(a.start) || (b.startPrecision ?? 0) - (a.startPrecision ?? 0) || a.qid.localeCompare(b.qid);

/**
 * B and C: begun on or before the day, and not ended by it. A year or a month
 * counts from its first day, a start and an end alike, and an end on the day
 * itself is over: the successor's start is that same day.
 */
const inForce = (h: Started, day: string): boolean => h.start <= day && (!h.ended || (h.end !== null && h.end > day));

export interface Answer {
  governor: Started | null;
  /** B: everyone else in force on the day, the later start having decided. */
  also: Started[];
}

/** B: the governor on a day: of those in force, the one who started last. */
export function governorOn(holders: readonly Holder[], day: string): Answer {
  const [governor = null, ...rest] = readable(holders).filter((h) => inForce(h, day)).sort(newestFirst);
  return { governor, also: onePerPerson(rest.filter((h) => h.qid !== governor?.qid)) };
}

const onePerPerson = (hs: Started[]): Started[] => hs.filter((h, i) => hs.findIndex((x) => x.qid === h.qid) === i);

/** E: who starts after the day, soonest first. A person Wikidata names twice (2027, and 2027-01-01) is one. */
export function comingAfter(holders: readonly Holder[], day: string): Started[] {
  const soonest = (a: Started, b: Started) => a.start.localeCompare(b.start) || newestFirst(a, b);
  return onePerPerson(readable(holders).filter((h) => h.start > day).sort(soonest));
}

/** What a run's log row keeps of a state: who was in force that day, and who was to come, each with the day. By Q id. A row from before cc-491 has no name of who was to come. */
export interface DayAnswer { in_force: string | null; coming: Array<{ qid: string; name?: string | null; on: string }> }

export const dayAnswer = (holders: readonly Holder[], day: string): DayAnswer => ({
  in_force: governorOn(holders, day).governor?.qid ?? null,
  coming: comingAfter(holders, day).map((h) => ({ qid: h.qid, name: h.name, on: h.start })),
});

/**
 * cc-482 F: whether an earlier day's answer already said who today's names (null:
 * nobody): in force that day, or to come by today. Anyone can edit the page and
 * the pass runs unattended, so one day's word does not change a state's governor.
 */
export const saidBefore = (qid: string | null, earlier: DayAnswer | undefined, today: string): boolean =>
  earlier !== undefined && (earlier.in_force === qid || earlier.coming.some((c) => c.qid === qid && c.on <= today));

/** Who takes an office next, as its row keeps it: `governing_bodies.metadata.next_holder`. The state's page prints it. */
export interface NextHolder { name: string; wikidata_id: string; starts: string }

/** cc-491 D: the first to come. None when Wikidata has no name for them, or only the year or month they start: the page prints a day. */
export function nextHolder(holders: readonly Holder[], day: string): NextHolder | null {
  const [next] = comingAfter(holders, day), starts = next === undefined ? null : termStart(next);
  return next === undefined || next.name === null || starts === null ? null : { name: next.name, wikidata_id: next.qid, starts };
}

/** cc-491 D: whether an earlier day's run had the same person, under the same name, coming on the same day. */
export const listedBefore = (next: NextHolder, earlier: DayAnswer | undefined): boolean =>
  earlier !== undefined && earlier.coming.some((c) => c.qid === next.wikidata_id && c.name === next.name && c.on === next.starts);

export interface PageCheck {
  office: { name: string | null; since: string };
  /** Null when the page has nobody in force. */
  page: { name: string | null; since: string } | null;
  differ: "person" | "day";
}

/** D: where the state's own page names another person, or another day. It decides nothing. */
export function checkPage(governor: Started, page: readonly Holder[], day: string): PageCheck | null {
  const said = governorOn(page, day).governor;
  const differ = said?.qid !== governor.qid ? "person" : since(said) !== since(governor) ? "day" : null;
  const line = (h: Started) => ({ name: h.name, since: since(h) });
  return differ === null ? null : { office: line(governor), page: said === null ? null : line(said), differ };
}

export interface TermEnd { on: string | null; from: "statement" | "successor" | "unknown" }

const dayBefore = (day: string): string => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);

/**
 * I: when a stored governor who is no longer the answer left. Their own
 * statement's end where it is a day that has come; else the day before the next
 * person's start; else unknown. The next person is the first to start after
 * them, so a governor two terms back does not end with today's. With no start
 * left to count from (the statement withdrawn, no day stored), it is whoever
 * is governor now.
 */
export function endOf(stored: { qid: string; term_start: string | null }, holders: readonly Holder[], day: string): TermEnd {
  const begun = readable(holders).filter((h) => h.start <= day);
  const own = begun.filter((h) => h.qid === stored.qid).sort(newestFirst)[0];
  if (own?.end != null && isDay(own.endPrecision) && own.end <= day) return { on: own.end, from: "statement" };
  const from = own?.start ?? stored.term_start;
  const others = begun.filter((h) => h.qid !== stored.qid).sort(newestFirst);
  const next = from === null ? governorOn(others, day).governor : others.filter((h) => h.start > from).at(-1);
  return next && isDay(next.startPrecision) ? { on: dayBefore(next.start), from: "successor" } : { on: null, from: "unknown" };
}
