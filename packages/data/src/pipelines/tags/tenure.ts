/**
 * FIX-1490 (cc-382) — the official tenure tag (freshman / sophomore / veteran /
 * senior) reads the record page's own Years-in-office clock.
 *
 * THE CLOCK IS NOT THIS FILE'S. It is `apps/civitics/src/lib/term-line.ts`
 * (`termHasEnded`, `yearsInOffice`, FIX-1487), copied here because
 * `packages/data` does not import from the app. Change one, change the other:
 * `tenure.test.ts` carries the same table of cases as
 * `apps/civitics/src/lib/term-line.test.ts`, and the two are kept equal by
 * hand (OPERATIONS §Term dates).
 *
 *   - A record has ended when it is inactive, or holds an end on or before the
 *     run's day (UTC). `is_active` null reads as active, as the page reads it.
 *   - Tenure runs from `term_start` to the end for a record that has ended (to
 *     the run's instant, if a stale end on an inactive row lies ahead of it),
 *     and to the run's instant otherwise.
 *   - An ended record with no `term_end` has no count, so it gets NO tenure tag
 *     — never one run to today. A row with no `term_start` gets none, as before.
 *   - Whole years of 365.25 days, floored, never below 0; dates are date-only
 *     and read as UTC midnight.
 *
 * WHY (Craig's ruling 5a, 12-07): the tag counted every row from its start to
 * the tagger's `now`, so a former member read as still accruing years —
 * Kevin McCarthy (2007-01-04 → 2023-12-31) carried `senior` 19, the page 16.
 * Service across gaps (ruling 5b) is not taken: one row, one stretch.
 */

export interface TenureFacts {
  termStart: string | null;
  termEnd: string | null;
  /** `officials.is_active`; null reads as active (the page's own default). */
  isActive: boolean | null;
}

export type TenureTagName = "freshman" | "sophomore" | "veteran" | "senior";

export interface TenureTag {
  tag: TenureTagName;
  label: string;
  /** Whole years of 365.25 days — `metadata.years_in_office`. */
  years: number;
  /** The day counted to, YYYY-MM-DD (UTC) — `metadata.through`. */
  through: string;
}

const YEAR_MS = 365.25 * 24 * 60 * 60 * 1000;

/** YYYY-MM-DD of an instant, UTC. */
function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** term-line.ts `termHasEnded`: inactive, or an end on or before the run's day. */
export function tenureHasEnded(t: TenureFacts, now: Date): boolean {
  return t.isActive === false || (t.termEnd !== null && t.termEnd.slice(0, 10) <= isoDay(now.getTime()));
}

/** term-line.ts `yearsInOffice`, plus the day it counted to. Null: no count. */
export function tenureClock(t: TenureFacts, now: Date): { years: number; through: string } | null {
  if (!t.termStart) return null;
  const start = Date.parse(t.termStart);
  if (Number.isNaN(start)) return null;
  let to = now.getTime();
  if (tenureHasEnded(t, now)) {
    if (!t.termEnd) return null;
    const end = Date.parse(t.termEnd);
    if (Number.isNaN(end)) return null;
    to = Math.min(end, to);
  }
  return { years: Math.max(0, Math.floor((to - start) / YEAR_MS)), through: isoDay(to) };
}

/** The row's tenure tag on the run's instant, or null when the record has no count. */
export function tenureTag(t: TenureFacts, now: Date): TenureTag | null {
  const clock = tenureClock(t, now);
  if (!clock) return null;
  const { years, through } = clock;
  if (years < 2) return { tag: "freshman", label: "Freshman", years, through };
  if (years < 6) return { tag: "sophomore", label: "Sophomore", years, through };
  if (years < 12) return { tag: "veteran", label: "Veteran", years, through };
  return { tag: "senior", label: "Senior", years, through };
}
