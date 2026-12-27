/**
 * What an award's row holds: the award's total to date (FIX-1298).
 *
 * Until December 2026 a row held the last positive transaction the loader read.
 * On the 50 largest awards sampled that was 2 to 3 cents on the dollar.
 *
 * GRANTS take the running total the file prints on the award's latest
 * transaction. It is USASpending's own sum for the award.
 *
 * CONTRACTS take the same column, but there it is what the contracting office
 * reported on that one transaction, and it is wrong in two known ways:
 *   - an award can be booked under several transaction numbers, and each series
 *     prints a running total of its own. A row then shows one series: $4.76B
 *     for an F-15 contract worth $31.74B;
 *   - an office can report it at about double.
 * So when the file holds the award's whole history, and the sum of its
 * transactions is more than 1 % away, the sum is the total.
 *
 * WHOLE HISTORY is: every transaction-number series the file shows has its
 * modification 0, and there are two transactions or more. Measured on the
 * December 2026 files (cc-497): of the delta's contracts that pass it, 0.2 % lack
 * FY2026 money the Full has. A modification 0 alone does not prove it: of the
 * delta's 25,681 awards with that single row and a different running total,
 * 7,400 do. On 60 awards where the two figures disagree, read from
 * USASpending's own record, the sum was the nearer for 46, and for 29 of the 30
 * largest gaps.
 *
 * Where the history is not whole nothing in the file can check the running
 * total. The largest of those, and those booked under two numbers or more, take
 * USASpending's own total from its award record, unless that is plainly short
 * (./records.ts, `award_record`).
 *
 * What stays wrong: for the rest the running total stands, doubled or not, and
 * the run counts the award as unchecked. And Defense's
 * actions are published 90 days late: an office's total can hold money that no
 * file shows yet, and there the sum is behind until the next delta.
 */

import type { BulkCategory } from "./index";
import type { AwardSum } from "./reduce";

/** `metadata.amount_basis` on the stored row. */
export type AmountBasis = "running_total" | "sum" | "award_record";

export interface AwardTotal {
  cents: number;
  basis: AmountBasis;
  /** contracts: the whole history was there to check the running total against. */
  checked: boolean;
}

/** How far the running total may lie from the sum before the sum is taken. */
export const RUNNING_TOTAL_TOLERANCE = 0.01;

const apart = (sum: number, running: number): boolean =>
  Math.abs(sum - running) > RUNNING_TOTAL_TOLERANCE * Math.abs(running);

/**
 * One base transaction that prints its own amount as the total. It agrees with
 * itself, and it is the award's first action, so no older year's file holds the
 * award: of 1,052,013 such awards of the FY2026 Full that the December delta
 * names too, none has an earlier transaction there (cc-499).
 */
export function onlyBase(a: AwardSum): boolean {
  return a.transactions === 1 && [...a.series.values()][0] === true
    && a.runningCents !== null && !apart(a.sumCents, a.runningCents);
}

export function historyIsWhole(a: AwardSum): boolean {
  return a.transactions >= 2 && a.series.size > 0 && [...a.series.values()].every((hasBase) => hasBase);
}

/** null when the file prints no total for the award and its sum proves nothing. */
export function awardTotal(category: BulkCategory, a: AwardSum): AwardTotal | null {
  if (category === "assistance") {
    return a.runningCents === null ? null : { cents: a.runningCents, basis: "running_total", checked: true };
  }
  const whole = historyIsWhole(a);
  if (a.runningCents === null) {
    return whole ? { cents: a.sumCents, basis: "sum", checked: true } : null;
  }
  if (whole && apart(a.sumCents, a.runningCents)) return { cents: a.sumCents, basis: "sum", checked: true };
  return { cents: a.runningCents, basis: "running_total", checked: whole || onlyBase(a) };
}
