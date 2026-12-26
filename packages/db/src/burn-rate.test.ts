/**
 * FIX-1044 D2 — the burn-rate rule.
 *
 * The load-bearing cases are the two NEGATIVES: a quiet-baseline artefact (huge
 * multiple, trivial dollars) and an expensive-but-typical day (real dollars,
 * ordinary multiple). Either one firing on its own would train the recipient to
 * ignore this alert, which is the only way a cost alarm actually fails.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  evaluateBurnRate,
  computeBurnRateDeltas,
  BURN_ABSOLUTE_FLOOR_USD,
  BURN_MULTIPLE,
  type BurnRateDay,
} from "./burn-rate";

/**
 * Build a cumulative MTD series from per-day CONSUMPTION amounts, adding the
 * $20/31 subscription accrual on top — exactly the shape the charges API
 * returns, so these tests exercise the base subtraction too.
 */
function series(dailyUsage: number[]): BurnRateDay[] {
  const BASE_PER_DAY = 20 / 31;
  let gross = 0;
  let base = 0;
  return dailyUsage.map((u, i) => {
    base += BASE_PER_DAY;
    gross += u + BASE_PER_DAY;
    return { mtd_day: i + 1, gross_usd: gross, base_usd: base };
  });
}

/** A mid-month instant: every index in these series is this month's. */
const MID_MONTH = new Date("2026-08-15T12:00:00Z");

const QUIET = [0.33, 0.31, 0.35, 0.3, 0.34, 0.32, 0.33];

describe("computeBurnRateDeltas", () => {
  test("differentiates the cumulative series into per-day consumption", () => {
    const d = computeBurnRateDeltas(series([0.5, 0.5, 0.5]), MID_MONTH);
    assert.equal(d.length, 3, "day 1 counts — the counter restarts with the month");
    for (const x of d) assert.ok(Math.abs(x.usage_usd - 0.5) < 1e-9);
  });

  test("the subscription accrual is removed, not differentiated into the deltas", () => {
    // A flat-zero-consumption month must read as $0.00/day, not $0.6452/day.
    const d = computeBurnRateDeltas(series([0, 0, 0, 0]), MID_MONTH);
    for (const x of d) assert.ok(Math.abs(x.usage_usd) < 1e-9, `got ${x.usage_usd}`);
  });

  test("drops a first reading that is not a day 1 rather than reporting the whole MTD total as one day's burn", () => {
    // After a retention prune the earliest retained row is mid-month and
    // cumulative. Treating it as a delta would report ~$5 of burn in a day.
    const d = computeBurnRateDeltas(
      [
        { mtd_day: 9, gross_usd: 9.0, base_usd: 5.8 },
        { mtd_day: 10, gross_usd: 9.4, base_usd: 6.45 },
      ],
      MID_MONTH,
    );
    assert.deepEqual(d.map((x) => x.mtd_day), [10]);
    assert.ok(d[0]!.usage_usd < 0.1);
  });

  test("skips a non-consecutive pair rather than attributing a multi-day gap to one day", () => {
    const d = computeBurnRateDeltas(
      [
        { mtd_day: 2, gross_usd: 2, base_usd: 1.29 },
        { mtd_day: 4, gross_usd: 8, base_usd: 2.6 },
        { mtd_day: 5, gross_usd: 8.5, base_usd: 3.23 },
      ],
      MID_MONTH,
    );
    assert.deepEqual(
      d.map((x) => x.mtd_day),
      [5],
    );
  });
});

describe("evaluateBurnRate", () => {
  test("stays quiet without enough history to trust a median", () => {
    const v = evaluateBurnRate(series([0.3, 0.3]), MID_MONTH);
    assert.equal(v.elevated, false);
    assert.match(v.reason, /history/);
  });

  test("stays quiet on a flat baseline", () => {
    const v = evaluateBurnRate(series(QUIET), MID_MONTH);
    assert.equal(v.elevated, false);
    assert.match(v.reason, /Normal/);
  });

  test("FIRES on the measured 2026-08-15 spike day", () => {
    // The audit's own numbers: $1.2137 of consumption against a $0.33 trailing
    // median = 3.7x. This is the case the whole layer exists for.
    const v = evaluateBurnRate(series([...QUIET, 1.2137]), MID_MONTH);
    assert.equal(v.elevated, true);
    assert.ok((v.multiple ?? 0) > 3.4 && (v.multiple ?? 0) < 4.0, `multiple ${v.multiple}`);
    assert.match(v.reason, /clears BOTH/);
  });

  test("FIRES harder on a full unmitigated crawl day", () => {
    // Projected day-16 excess from the audit: ~$13.40.
    const v = evaluateBurnRate(series([...QUIET, 13.4]), MID_MONTH);
    assert.equal(v.elevated, true);
    assert.ok((v.multiple ?? 0) > 30);
  });

  test("does NOT fire on a big multiple with trivial dollars", () => {
    // 9x the median, but $0.90 — under the floor. A quiet week dragging the
    // median down must not turn every ordinary day into a page.
    const v = evaluateBurnRate(series([0.1, 0.08, 0.12, 0.1, 0.09, 0.11, 0.1, 0.9]), MID_MONTH);
    assert.equal(v.elevated, false);
    assert.ok((v.multiple ?? 0) >= BURN_MULTIPLE, "the multiple condition was met");
    assert.match(v.reason, /under the .* floor/);
  });

  test("does NOT fire on real dollars at an ordinary multiple", () => {
    // $1.30 clears the floor but is only ~1.3x a $1.00 median — an expensive
    // platform whose expensive day is just Tuesday.
    const v = evaluateBurnRate(series([1.0, 1.1, 0.95, 1.05, 1.0, 0.9, 1.0, 1.3]), MID_MONTH);
    assert.equal(v.elevated, false);
    assert.ok(v.latest_delta_usd! >= BURN_ABSOLUTE_FLOOR_USD, "the floor condition was met");
    assert.match(v.reason, /under 3x/);
  });

  test("a zero median cannot divide by zero into a spurious page", () => {
    const v = evaluateBurnRate(series([0, 0, 0, 0, 0, 0, 0, 5]), MID_MONTH);
    assert.equal(v.multiple, null);
    assert.equal(v.elevated, false, "no median ⇒ no multiple ⇒ no alert");
  });

  test("the median ignores the day being judged", () => {
    // If the latest day leaked into its own median, a single huge day would
    // pull the denominator up and damp the very signal it should raise.
    const v = evaluateBurnRate(series([...QUIET, 13.4]), MID_MONTH);
    assert.ok(
      (v.trailing_median_usd ?? 0) < 0.4,
      `median ${v.trailing_median_usd} should reflect only the quiet days`,
    );
  });

  test("thresholds are overridable for a verify run", () => {
    const v = evaluateBurnRate(series([...QUIET, 0.5]), MID_MONTH, { floorUsd: 0.4, multiple: 1.2 });
    assert.equal(v.elevated, true);
  });

  test("projects the latest day to a 30-day run-rate", () => {
    const v = evaluateBurnRate(series([...QUIET, 1.0]), MID_MONTH);
    assert.ok(Math.abs((v.projected_monthly_usd ?? 0) - 30) < 0.001);
  });
});

// ── FIX-1494: the month each reading is in ────────────────────────────────────

type Row = [mtdDay: number, gross: number, base: number];

/** Rows as the function returns them: ordered by index, no month beside it. */
function asRpc(rows: Row[]): BurnRateDay[] {
  return rows
    .map(([mtd_day, gross_usd, base_usd]) => ({ mtd_day, gross_usd, base_usd }))
    .sort((a, b) => a.mtd_day - b.mtd_day);
}

/** Cumulative readings for days `from`..`to` of one month, `usage(day)` consumed each day. */
function month(from: number, to: number, usage: (day: number) => number): Row[] {
  const BASE_PER_DAY = 20 / 31;
  const rows: Row[] = [];
  let used = 0;
  for (let day = 1; day <= to; day += 1) {
    used += usage(day);
    if (day >= from) rows.push([day, used + day * BASE_PER_DAY, day * BASE_PER_DAY]);
  }
  return rows;
}

const near = (got: number | null, want: number, tol = 1e-9) =>
  assert.ok(got !== null && Math.abs(got - want) < tol, `got ${got}, want ${want}`);

/** Prod at 01:28:57Z 2026-12-09 (cc-376): December's 1–8 and November's 24–29. */
const ACROSS_NOVEMBER: Row[] = [
  [1, 1.0139, 0.6667],
  [2, 1.9526, 1.3333],
  [3, 2.9089, 2.0],
  [4, 3.8112, 2.6667],
  [5, 4.7752, 3.3333],
  [6, 5.6923, 4.0],
  [7, 6.5524, 4.6667],
  [8, 8.1157, 5.3333],
  [24, 25.1234, 15.6989],
  [25, 25.9872, 16.3656],
  [26, 26.8184, 17.0323],
  [27, 27.6729, 17.6989],
  [28, 28.5697, 18.3656],
  [29, 29.5686, 19.0323],
];

/** Prod at 02:32:16Z 2026-12-26 (cc-484): one month only. */
const MID_DECEMBER: Row[] = [
  [11, 12.955224988211995, 7.3333],
  [12, 14.483189709063739, 8],
  [13, 16.35631655072178, 8.6667],
  [14, 18.30854885491832, 9.3333],
  [15, 20.2107018517144, 9.9785],
  [16, 21.809141568959394, 10.6237],
  [17, 23.548014043185837, 11.2688],
  [18, 24.892629146256933, 11.914],
  [19, 26.42761464179138, 12.5591],
  [20, 28.08968018175389, 13.2043],
  [21, 29.70149044466464, 13.8495],
  [22, 31.293049569308305, 14.4946],
  [23, 32.96879086470665, 15.1398],
  [24, 34.68724394691945, 15.7849],
  [25, 36.52026534513533, 16.4301],
];

describe("the month each reading is in (FIX-1494)", () => {
  test("prod's 12-09 series reads December's day 8, not November's day 29", () => {
    const v = evaluateBurnRate(asRpc(ACROSS_NOVEMBER), new Date("2026-12-09T01:00:00Z"));
    assert.equal(v.latest_mtd_day, 8);
    assert.equal(v.latest_date, "2026-12-07");
    near(v.latest_delta_usd, 0.8966, 2e-4);
    // Days 1 to 7: the seven before it by date. Day 1 ($0.3472) is among them.
    near(v.trailing_median_usd, 0.2721, 2e-4);
    assert.equal(v.history_days, 13, "November 25–29 and December 1–8");
  });

  test("mid-month nothing moves: prod's 12-26 series gives the old rule's verdict", () => {
    // The right-hand sides are the base commit's own output for these rows.
    const v = evaluateBurnRate(asRpc(MID_DECEMBER), new Date("2026-12-26T02:32:16Z"));
    assert.equal(v.latest_mtd_day, 25);
    assert.equal(v.latest_delta_usd, 1.1878213982158776);
    assert.equal(v.trailing_median_usd, 0.9666102629107467);
    assert.equal(v.multiple, 1.2288524587345053);
    assert.equal(v.elevated, false);
    assert.equal(v.history_days, 14);
    assert.equal(v.latest_date, "2026-12-24");
    assert.match(v.reason, /^2026-12-24 consumption \$1\.1878 vs a 7-day median of \$0\.9666 \(1\.2x\) — /);
  });

  test("on January 1 before the step it reads December 30's spend; with January's day 1, December 31's", () => {
    const december = month(18, 31, () => 0.33);
    const before = evaluateBurnRate(asRpc(december), new Date("2027-01-01T10:00:00Z"));
    assert.equal(before.latest_date, "2026-12-30");

    const after = evaluateBurnRate(
      asRpc([...december, ...month(1, 1, () => 0.41)]),
      new Date("2027-01-02T12:00:00Z"),
    );
    assert.equal(after.latest_date, "2026-12-31");
    assert.equal(after.latest_mtd_day, 1);
    near(after.latest_delta_usd, 0.41);
    near(after.trailing_median_usd, 0.33);
  });

  test("index 1 is the last day of the month before: on January 1 it names 2026-12-31", () => {
    const v = evaluateBurnRate(
      asRpc([...month(18, 31, () => 0.33), ...month(1, 1, () => 0.41)]),
      new Date("2027-01-01T10:00:00Z"),
    );
    assert.equal(v.latest_mtd_day, 1);
    assert.equal(v.latest_date, "2026-12-31");
    assert.match(v.reason, /^2026-12-31 consumption \$0\.4100 /);
  });

  test("the verdict names the day of the spend, and no second day number", () => {
    const v = evaluateBurnRate(
      asRpc([...month(20, 30, () => 0.33), ...month(1, 2, () => 0.35)]),
      new Date("2027-01-02T12:00:00Z"),
    );
    assert.match(v.reason, /^2027-01-01 consumption /);
    assert.doesNotMatch(v.reason, /\bday \d/);
    assert.equal(v.latest_mtd_day, 2, "the counter's index is kept");
    assert.equal(evaluateBurnRate([], MID_MONTH).latest_date, null);
  });

  test("an index one ahead of the bucket is this month's", () => {
    // 06:30Z on the 27th is still the 26th's bucket.
    const v = evaluateBurnRate(
      asRpc(month(14, 27, (d) => (d === 27 ? 0.5 : 0.33))),
      new Date("2026-12-27T06:30:00Z"),
    );
    assert.equal(v.latest_date, "2026-12-26");
    near(v.latest_delta_usd, 0.5);
  });

  test("a day 1 that lands in the old month's last bucket is the new month's", () => {
    const v = evaluateBurnRate(
      asRpc([...month(18, 31, () => 0.33), ...month(1, 1, () => 0.41)]),
      new Date("2027-01-01T06:30:00Z"),
    );
    assert.equal(v.latest_mtd_day, 1);
    assert.equal(v.latest_date, "2026-12-31");
    near(v.latest_delta_usd, 0.41);
  });

  test("FIRES on a $1.21 day at January's index 3, spent on January 2, over a December of $0.33", () => {
    const v = evaluateBurnRate(
      asRpc([...month(20, 30, () => 0.33), ...month(1, 3, (d) => (d === 3 ? 1.21 : 0.33))]),
      new Date("2027-01-03T12:00:00Z"),
    );
    assert.equal(v.elevated, true);
    assert.equal(v.latest_date, "2027-01-02");
    near(v.latest_delta_usd, 1.21);
    near(v.trailing_median_usd, 0.33);
  });

  test("a missing index 31 does not stop January's index 1", () => {
    const v = evaluateBurnRate(
      asRpc([...month(19, 30, () => 0.33), ...month(1, 1, () => 1.21)]),
      new Date("2027-01-01T18:00:00Z"),
    );
    assert.equal(v.latest_date, "2026-12-31");
    near(v.latest_delta_usd, 1.21);
    near(v.trailing_median_usd, 0.33);
    assert.equal(v.elevated, true);
  });

  test("February to March, in a 28-day month", () => {
    const february = month(15, 28, () => 0.33);
    const still = evaluateBurnRate(asRpc(february), new Date("2027-03-01T10:00:00Z"));
    assert.equal(still.latest_date, "2027-02-27");

    const turned = evaluateBurnRate(
      asRpc([...february, ...month(1, 2, () => 0.4)]),
      new Date("2027-03-02T12:00:00Z"),
    );
    assert.equal(turned.latest_date, "2027-03-01");
    near(turned.latest_delta_usd, 0.4);
    assert.equal(turned.history_days, 15, "February 16–28 and March 1–2");
  });

  test("an index neither month has is left out, not rolled into the next month", () => {
    const d = computeBurnRateDeltas(
      asRpc([...month(1, 5, () => 0.33), ...month(29, 30, () => 0.33)]),
      new Date("2027-03-05T12:00:00Z"),
    );
    assert.deepEqual(
      d.map((x) => x.date),
      ["2027-02-28", "2027-03-01", "2027-03-02", "2027-03-03", "2027-03-04"],
    );
  });
});
