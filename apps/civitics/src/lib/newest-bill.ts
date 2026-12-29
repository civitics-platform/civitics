/**
 * How new a city's bills are, in one line above them (cc-518 E).
 *
 * Seattle's, San Francisco's and Austin's bills come from each city's own
 * Legistar feed. Nothing brought them in between April and December 2026, San
 * Francisco's feed has added none since 2020, and the pages listed them with no
 * word on it. The line is made from the rows the page already holds.
 */

import { recordMonth } from "./record-ends";

type Listed = { introduced_at?: string | null; metadata?: unknown };

const DAY = /^\d{4}-\d{2}-\d{2}/;

/** The day the newest of these was introduced, YYYY-MM-DD; null when none of them is a city's bill with a day. */
export function newestCityBillDay(rows: readonly Listed[]): string | null {
  const days = rows.flatMap((r) => (r.metadata as Record<string, unknown> | null | undefined)?.["legistar_client"] && DAY.test(r.introduced_at ?? "") ? r.introduced_at!.slice(0, 10) : []);
  return days.sort().at(-1) ?? null;
}

/** A stored day has no hour: it is read and printed in UTC. */
const dayInWords = (day: string): string => new Date(day).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

const overAYearOld = (day: string, now: Date): boolean => {
  const bound = new Date(now);
  bound.setUTCFullYear(bound.getUTCFullYear() - 1);
  return day < bound.toISOString().slice(0, 10);
};

/**
 * Above one body's list. It says nothing of the city: most of Seattle's bills
 * begin in a committee, and on 206 of the 252 days to 2026-12-27 the newest bill
 * on its council's page was not the city's newest (cc-518).
 */
export function theseBillsLine(rows: readonly Listed[]): string | null {
  const day = newestCityBillDay(rows);
  return day === null ? null : `The newest of these was introduced ${dayInWords(day)}.`;
}

/** Above the city's own list, whose rows are its newest bills. */
export function cityBillsLine(city: string, rows: readonly Listed[], now = new Date()): string | null {
  const day = newestCityBillDay(rows);
  if (day === null) return null;
  return overAYearOld(day, now) ? `${city}'s bills on record end in ${recordMonth(day)}.` : `The newest of ${city}'s bills on record was introduced ${dayInWords(day)}.`;
}
