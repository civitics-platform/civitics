/**
 * FIX-1487 (cc-375 T7) — a record's term, said one way everywhere: the
 * officials page's Term line and Years in office, the directory card, and the
 * person page's Records rows.
 *
 * WHY. Each of the three printed "→ present" whenever `term_end` was null, so a
 * departed member whose row held no end — Lindsey Graham's former Senate row
 * until the officials phase gave it the feed's end — read as serving today.
 *
 *   - an active record with no end prints "→ present", as before;
 *   - any record prints its end when it holds one;
 *   - an inactive record with no end prints "→ end date not on record";
 *   - an ended record with neither date prints "dates not on record", on the
 *     officials page only (cc-472 B, `headerTermLine`).
 *
 * Years in office count to the end for a record that has ended (inactive, or
 * an end on or before today), and to today otherwise; an ended record with no
 * end on record has no count (the page prints "—"), never one run to today.
 *
 * Dates print in UTC: `term_start` / `term_end` are date-only, and parsed as
 * UTC midnight a local-zone format prints the day before west of Greenwich
 * (the directory card is a client component).
 */

export interface TermFacts {
  termStart: string | null;
  termEnd: string | null;
  /** `officials.is_active`; null reads as active (the page's own default). */
  isActive: boolean | null;
}

export const PRESENT = "present";
export const NO_END_ON_RECORD = "end date not on record";
export const NO_DATES_ON_RECORD = "dates not on record";

const YEAR_MS = 365.25 * 24 * 60 * 60 * 1000;

/** A date-only value as the pages print it ("Jan 3, 2023"), in UTC. */
export function formatTermDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** The end side of a term. */
export function termEndWords(t: TermFacts): string {
  if (t.termEnd) return formatTermDate(t.termEnd);
  return t.isActive === false ? NO_END_ON_RECORD : PRESENT;
}

/**
 * "Jan 3, 2023 → present"; null when the record holds neither date.
 * `unknownStart` is what a missing start prints (the page "—", the card "?").
 */
export function termRange(t: TermFacts, unknownStart = "—"): string | null {
  if (!t.termStart && !t.termEnd) return null;
  return `${t.termStart ? formatTermDate(t.termStart) : unknownStart} → ${termEndWords(t)}`;
}

/** YYYY-MM-DD of an instant, UTC. */
function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Whether the record's service has ended: it is inactive, or it holds an end on or before today. */
export function termHasEnded(t: TermFacts, now: Date): boolean {
  return t.isActive === false || (t.termEnd !== null && t.termEnd.slice(0, 10) <= isoDay(now));
}

/**
 * cc-472 B: the officials page's Term line. `termRange`, and for an ended
 * record that holds neither date the words that say so: no line at all read
 * as if the office were held today. An active record with neither date, and a
 * candidacy, print no line, as before.
 */
export function headerTermLine(t: TermFacts, isCandidacy: boolean, now: Date): string | null {
  return termRange(t) ?? (termHasEnded(t, now) && !isCandidacy ? NO_DATES_ON_RECORD : null);
}

/** Whole years in office, to the end for a record that has ended and to today otherwise. */
export function yearsInOffice(t: TermFacts, now: Date): number | null {
  if (!t.termStart) return null;
  const start = Date.parse(t.termStart);
  if (Number.isNaN(start)) return null;
  let to = now.getTime();
  if (termHasEnded(t, now)) {
    if (!t.termEnd) return null;
    const end = Date.parse(t.termEnd);
    if (Number.isNaN(end)) return null;
    to = Math.min(end, to);
  }
  return Math.max(0, Math.floor((to - start) / YEAR_MS));
}
