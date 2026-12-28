/**
 * Who sits on a city's council on a day, by the council's own office records
 * (FIX-1571, cc-508 decisions A to C, E; cc-514 A). Pure functions: no network, no database.
 *
 * A Legistar feed lists everyone its clerk ever named, most of them city staff.
 * Only an office record on the council, under a member's title, makes a member.
 */

import type { Metro } from "./metros";
import type { LegistarOfficeRecord } from "./types";

/** B: a council whose newest member began longer ago than this is a feed that has stopped. Terms are four years, half of them every two. */
export const ALIVE_MONTHS = 30;

/** Legistar's datetimes are the city's own days at midnight, with no zone. */
const dayOf = (at: string | null): string | null => at?.slice(0, 10) ?? null;

export function monthsBefore(day: string, months: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

/** E: no leading title, one mark for a doubled apostrophe, no stray blanks. */
export const cleanName = (name: string): string =>
  name.replace(/''/g, "'").replace(/\s+/g, " ").trim().replace(/^(Council Member|Mayor Pro Tem|Mayor) /, "");

/** E: "District 8" is a seat with nobody's name on it. */
const isNobody = (name: string): boolean => /\d/.test(name);

export interface Member {
  person: number;
  full_name: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  serves: boolean;
  /** As the page shows it, from the record in force, else the last. */
  title: string;
  /** Serving: since when. Left: the first of their records. Null for one known by another sitting alone: those dates are the clerk's entries, not a term. */
  start: string | null;
  /** Left: the last of their records. Null for whoever was on the council when a stopped feed's record ends: a later end is a day the clerk wrote ahead. */
  end: string | null;
  /** The stopped feed's last day, for whoever was on the council then. We do not know from the feed when they left, or whether. */
  record_ends: string | null;
  by: "council" | "sitting";
}

export interface Council {
  /** The newest start on the council that has come. */
  newest_start: string | null;
  alive: boolean;
  /** A feed that has stopped: its last day. Null while it is alive. */
  record_ends: string | null;
  members: Member[];
  /** Members whose first record has not begun. */
  not_yet: Array<{ person: number; full_name: string; start: string }>;
  /** Records on the council or a sitting under a title not in the city's table: no one's name, for a reader of the log. */
  unlisted: Array<{ title: string; person: number }>;
}

/**
 * The last day a feed tells of anything: the newest day its clerk changed one of
 * the city's records, on any body. Where no record carries one, the newest start
 * that has come.
 */
export function lastDayOf(records: readonly LegistarOfficeRecord[], day: string): string | null {
  const newest = (at: (r: LegistarOfficeRecord) => string | null) => records.flatMap((r) => dayOf(at(r)) || []).filter((d) => d <= day).sort().at(-1) ?? null;
  return newest((r) => r.OfficeRecordLastModifiedUtc) ?? newest((r) => r.OfficeRecordStartDate);
}

type Read = { r: LegistarOfficeRecord; start: string; end: string | null };

/** Later first; no end is the latest of all. */
const laterEnd = (a: Read, b: Read): number => (b.end ?? "9999").localeCompare(a.end ?? "9999") || b.start.localeCompare(a.start);

export function readCouncil(records: readonly LegistarOfficeRecord[], metro: Metro, day: string): Council {
  const titleOf = (r: LegistarOfficeRecord): string | undefined => metro.titles[(r.OfficeRecordTitle ?? "").trim()];
  const here = records.filter((r) => r.OfficeRecordBodyId === metro.councilBodyId || metro.sittings.includes(r.OfficeRecordBodyId));
  const people = new Map<number, LegistarOfficeRecord[]>();
  const council: Council = { newest_start: null, alive: false, record_ends: null, members: [], not_yet: [], unlisted: [] };
  for (const r of here) {
    if (titleOf(r) === undefined) council.unlisted.push({ title: (r.OfficeRecordTitle ?? "").trim() || "(none)", person: r.OfficeRecordPersonId });
    else if (!isNobody(r.OfficeRecordFullName)) people.set(r.OfficeRecordPersonId, [...(people.get(r.OfficeRecordPersonId) ?? []), r]);
  }

  const starts = here.filter((r) => r.OfficeRecordBodyId === metro.councilBodyId).map((r) => dayOf(r.OfficeRecordStartDate)).filter((d): d is string => d !== null && d <= day);
  council.newest_start = starts.sort().at(-1) ?? null;
  council.alive = council.newest_start !== null && council.newest_start >= monthsBefore(day, ALIVE_MONTHS);
  if (!council.alive) council.record_ends = lastDayOf(records, day);

  for (const [person, all] of people) {
    // The council's own records decide for whoever has one; another sitting's dates run on after a member has left.
    const own = all.filter((r) => r.OfficeRecordBodyId === metro.councilBodyId);
    const by = own.length > 0 ? "council" as const : "sitting" as const;
    const dated = (by === "council" ? own : all).flatMap((r): Read[] => { const start = dayOf(r.OfficeRecordStartDate); return start === null ? [] : [{ r, start, end: dayOf(r.OfficeRecordEndDate) }]; });
    const begun = dated.filter((d) => d.start <= day).sort(laterEnd);
    const last = begun[0];
    if (last === undefined) {
      const first = dated.map((d) => d.start).sort()[0];
      if (first !== undefined) council.not_yet.push({ person, full_name: cleanName(all[0]!.OfficeRecordFullName), start: first });
      continue;
    }
    // B: a record's last day is still served.
    const now = council.alive ? begun.filter((d) => d.end === null || d.end >= day).sort((a, b) => b.start.localeCompare(a.start))[0] : undefined;
    const { r } = now ?? last;
    // cc-514 A: a feed that has stopped ends nobody by a date later than its own last day.
    const atEnd = by === "council" && council.record_ends !== null && (last.end === null || last.end > council.record_ends);
    council.members.push({
      person, by, serves: now !== undefined, title: titleOf(r)!,
      full_name: cleanName(r.OfficeRecordFullName), first_name: cleanName(r.OfficeRecordFirstName ?? "") || null, last_name: cleanName(r.OfficeRecordLastName ?? "") || null,
      email: r.OfficeRecordEmail?.trim() || null,
      start: by === "sitting" ? null : now?.start ?? begun.map((d) => d.start).sort()[0]!,
      end: by === "sitting" || now || atEnd ? null : last.end,
      record_ends: atEnd ? council.record_ends : null,
    });
  }
  return council;
}
