/**
 * cc-494 — the credit, the holds, the feeds and the three events, over fixtures.
 *
 * Runs via:  tsx --test src/scripts/receipts-standing.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveUnderRepoRoot } from "../lib/repo-root";
import { SESSION_HOLD_PREFIX } from "../lib/prod-session";
import { eventLines, feedLines, holdLines, moneyLines } from "./receipts-format";
import { EVENTS_SQL_FILE, eventsSql, feedsReceipt, fileDateMs, holdRows, moneyReceipt, standingEvents } from "./receipts-standing";

// ---------------------------------------------------------------------------
// R1 — the credit
// ---------------------------------------------------------------------------

/** Usage a day, 11-30 → 12-24, from docs/audits/2026-12-26-vercel-credit.md. Index N is day N - 1. */
const DECEMBER = [
  0.35, 0.27, 0.29, 0.24, 0.3, 0.25, 0.19, 0.9, 1.13, 0.85, 0.86, 0.86, 1.21, 1.29, 1.26, 0.95, 1.09, 0.7, 0.89, 1.02, 0.97,
  0.95, 1.03, 1.07, 1.19,
];

/** What get_platform_daily_cost_deltas returns: month to date, the plan's own line beside it, numerics as strings. */
function series(perDay: number[], lastIndexes = 14): { mtd_day: number; gross_usd: string; base_usd: string }[] {
  let used = 0;
  return perDay
    .map((usd, i) => {
      used += usd;
      const base = ((i + 1) * 20) / 31;
      return { mtd_day: i + 1, gross_usd: (used + base).toFixed(4), base_usd: base.toFixed(4) };
    })
    .slice(-lastIndexes);
}

const NOW = new Date("2026-12-26T05:01:00Z");

function vendor(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    basis: "vendor",
    billing_period_start: "2026-12-14T08:00:00.000Z",
    billing_period_end: "2027-01-14T08:00:00.000Z",
    days_in_cycle: 31,
    window_days: 11,
    included_credit_usd: 20,
    usage_mtd_usd: 11.11,
    credit_remaining_usd: 8.89,
    projected_usage_usd: 31.31,
    projectable: true,
    ...over,
  };
}

const CALENDAR = vendor({
  basis: "calendar",
  billing_period_start: "2026-12-01T00:00:00.000Z",
  billing_period_end: "2027-01-01T00:00:00.000Z",
  window_days: 25,
  usage_mtd_usd: 20.09,
  credit_remaining_usd: 0,
});

type MoneyIn = Parameters<typeof moneyReceipt>[0];

function money(over: Partial<MoneyIn> = {}, shadow: unknown = vendor()): ReturnType<typeof moneyReceipt> {
  return moneyReceipt({
    snapshot: { fetched_at: new Date("2026-12-26T05:00:46Z"), vercel_billing: CALENDAR, vercel_billing_shadow: shadow },
    snapshotError: null,
    days: series(DECEMBER),
    daysError: null,
    now: NOW,
    ...over,
  });
}

test("the credit: Vercel's own cycle, not the calendar month's; cc-487's figures and its day, January 2", () => {
  const m = money();
  assert.equal(m.cycle?.basis, "vendor");
  assert.equal(m.average?.usd_per_day, 1.0171);
  assert.deepEqual([m.average?.days, m.average?.from, m.average?.to], [7, "2026-12-18", "2026-12-24"]);
  assert.deepEqual(m.runs_out, { state: "before_cycle_end", date: "2027-01-02", days_before_end: 11 });
  const text = moneyLines(m).join("\n");
  assert.ok(text.includes("| billing cycle | 2026-12-14 → 2027-01-14, 11 of 31 days counted |"), text);
  assert.ok(text.includes("| credit | $11.11 used, $8.89 of $20.00 left |"), text);
  assert.ok(text.includes("| the credit runs out | **2027-01-02** at that average, 11 days before the cycle ends |"), text);
  assert.ok(text.includes("| the cycle ends at | $31.45 of usage at that average, $11.45 over the credit (the dashboard's projection, on the cycle's own average: $31.31) |"), text);
  assert.match(text, /latest day's spend \| 2026-12-24 consumption \$1\.1900 vs a 7-day median of \$0\.9700 \(1\.2x\)/);
  assert.ok(text.includes("| read from the snapshot of | 2026-12-26T05:00:46.000Z |"), text);
});

test("the credit: one that lasts the cycle is plain, with no day named", () => {
  const m = money({ days: series(DECEMBER.map(() => 0.3)) }, vendor({ usage_mtd_usd: 3.3, credit_remaining_usd: 16.7, projected_usage_usd: 9.3 }));
  assert.equal(m.runs_out.state, "after_cycle_end");
  const text = moneyLines(m).join("\n");
  assert.ok(text.includes("| the credit runs out | not in this cycle at that average |"), text);
  assert.ok(text.includes("| the cycle ends at | $9.30 of usage at that average (the dashboard's"), text);
  assert.ok(!text.includes("**"), text);
});

test("the credit: a spent one says by how much, bold", () => {
  const text = moneyLines(money({}, vendor({ usage_mtd_usd: 21.4, credit_remaining_usd: 0 }))).join("\n");
  assert.ok(text.includes("| the credit runs out | **spent**: $1.40 over so far |"), text);
});

test("the credit: a snapshot over 6 hours old says its age; at 6 hours it does not", () => {
  const at = (iso: string): string =>
    moneyLines(money({ snapshot: { fetched_at: iso, vercel_billing: CALENDAR, vercel_billing_shadow: vendor() } })).join("\n");
  assert.ok(at("2026-12-25T20:01:00Z").includes("2026-12-25T20:01:00.000Z, **9 h old**"));
  assert.ok(!at("2026-12-25T23:01:00Z").includes("h old"));
});

test("the credit: a cycle's first day counts none of its days; the average comes from the days before it", () => {
  const now = new Date("2027-01-14T20:00:00Z");
  const first = vendor({
    billing_period_start: "2027-01-14T08:00:00.000Z", billing_period_end: "2027-02-14T08:00:00.000Z",
    window_days: 0, usage_mtd_usd: 0, credit_remaining_usd: 20, projected_usage_usd: 0, projectable: false,
  });
  const m = money({ now, days: series(DECEMBER.map(() => 1).slice(0, 14)), snapshot: { fetched_at: now, vercel_billing: CALENDAR, vercel_billing_shadow: first } });
  assert.equal(m.average?.to, "2027-01-13");
  assert.deepEqual(m.runs_out, { state: "before_cycle_end", date: "2027-02-03", days_before_end: 11 });
  const text = moneyLines(m).join("\n");
  assert.ok(text.includes("0 of 31 days counted"), text);
  assert.ok(text.includes("| the cycle ends at | $31.00 of usage at that average, $11.00 over the credit |"), text);
});

test("the credit: with Vercel's cycle unread the calendar month stands in and says so", () => {
  const m = money({}, { basis: "vendor", error: "vendor billing.period unavailable: 403" });
  assert.equal(m.cycle?.basis, "calendar");
  assert.match(moneyLines(m).join("\n"), /the calendar month, not Vercel's cycle: vendor billing\.period unavailable: 403/);
});

test("the credit: each failed read is named and the other half still prints", () => {
  const noDays = moneyLines(money({ days: [], daysError: "canceling statement due to statement timeout" })).join("\n");
  assert.ok(noDays.includes("**Failed** — the daily spend: canceling statement due to statement timeout"), noDays);
  assert.ok(noDays.includes("$8.89 of $20.00 left"), noDays);
  assert.ok(!noDays.includes("latest day's spend"), noDays);

  const noSnapshot = moneyLines(money({ snapshot: null, snapshotError: "timeout" })).join("\n");
  assert.ok(noSnapshot.includes("**Failed** — the newest snapshot: timeout"), noSnapshot);
  assert.ok(noSnapshot.includes("| the credit | not known: the snapshot was not read |"), noSnapshot);
  assert.match(noSnapshot, /2026-12-24 consumption/);

  const partial = money({ snapshot: { fetched_at: NOW, vercel_billing: null, vercel_billing_shadow: null } });
  assert.match(moneyLines(partial).join("\n"), /not known: the newest snapshot carries no Vercel billing/);
  assert.deepEqual(moneyLines({ not_capturable: "x" }), ["**Failed** — x"]);
});

// ---------------------------------------------------------------------------
// R2 — the holds
// ---------------------------------------------------------------------------

test("holds: 77 days is bold and 3 is not; a session's own hold is left out; what schedules each is named", () => {
  const now = new Date("2026-12-26T20:00:00Z");
  const holds = holdRows(
    [
      { pipeline: "donor_rollup_refresh", held_since: new Date("2026-12-23T20:00:00Z"), hold_reason: "a repair", scheduled_by: ["registry donor-rollup-refresh (stale_after 12 hours)"] },
      { pipeline: "usaspending_bulk", held_since: "2026-10-10T20:32:56Z", hold_reason: "FIX-1291 — dispatch-only", scheduled_by: [] },
      { pipeline: "ec_crawl", held_since: "2026-12-26T19:00:00Z", hold_reason: SESSION_HOLD_PREFIX + "cc-1", scheduled_by: [] },
    ],
    now,
  );
  assert.deepEqual(holds.map((h) => [h.pipeline, h.days, h.long]), [["usaspending_bulk", 77, true], ["donor_rollup_refresh", 3, false]]);
  const text = holdLines({ holds }).join("\n");
  assert.ok(text.includes("| **usaspending_bulk** | **2026-10-10T20:32:56.000Z** | **77** | **no cron job, no registry row** | FIX-1291 — dispatch-only |"), text);
  assert.ok(text.includes("| donor_rollup_refresh | 2026-12-23T20:00:00.000Z | 3 | registry donor-rollup-refresh (stale_after 12 hours) | a repair |"), text);
  assert.match(text, /2 holds, \*\*1\*\* past 14 days\.$/);
  assert.deepEqual(holdLines({ holds: [] }), ["_No holds._"]);
  assert.deepEqual(holdLines({ not_capturable: "timeout" }), ["**Failed** — timeout"]);
});

// ---------------------------------------------------------------------------
// R3 — the feeds
// ---------------------------------------------------------------------------

const STATE = {
  fec_indiv_watermark: {
    "2024": { etag: "x", last_modified: "Sun, 08 Mar 2026 21:45:42 GMT" },
    "2026": { etag: "y", last_modified: "Sun, 20 Dec 2026 15:50:15 GMT" },
  },
  usaspending_bulk_state: { version: 1, contracts: { baseline: { lastArchiveDate: "20260906", lastRunAt: "2026-12-26T00:00:00Z" } } },
  plum_book_state: { last_change: "2026-10-12T11:00:35", export_date: "2026-12-26T00:14:14" },
  "irs990:index_watermark": { "2023": "Thu, 06 Mar 2025 17:03:27 GMT", "2026": { lastModified: "Tue, 15 Dec 2026 14:03:55 GMT", seedFingerprint: "z" } },
};

test("feeds: each date is the file's own, never the run's; one with no baseline is named and left out", () => {
  const f = feedsReceipt(STATE, null, new Date("2026-12-26T20:00:00Z"));
  assert.ok("feeds" in f);
  assert.deepEqual(f.feeds.map((r) => [r.feed, r.newest, r.age_days, r.late]), [
    ["FEC individual contributions, 2026", "2026-12-20", 6, false],
    ["FEC individual contributions, 2024", "2026-03-08", 292, false],
    ["USASpending contracts", "2026-09-06", 111, false],
    ["PLUM Book", "2026-10-12", 75, false],
    ["IRS 990 index, 2026", "2026-12-15", 11, false],
  ]);
  const text = feedLines(f).join("\n");
  assert.ok(!text.includes("**"), text);
  assert.match(text, /having no file date: OpenStates \(.*LittleSis \(.*USASpending assistance \(no date is stored yet\)\.$/);
});

test("feeds: bold only past twice a stated cadence", () => {
  const at = (now: string): string[] => {
    const f = feedsReceipt(STATE, { usaspending_bulk: 168 }, new Date(now));
    return "feeds" in f ? f.feeds.filter((r) => r.late).map((r) => r.feed) : [];
  };
  assert.deepEqual(at("2026-09-20T00:00:00Z"), []); // twice 168 h, not past it
  assert.deepEqual(at("2026-09-20T00:00:01Z"), ["USASpending contracts"]);
  const late = feedsReceipt(STATE, { usaspending_bulk: 168 }, new Date("2026-12-26T20:00:00Z"));
  assert.ok(feedLines(late).join("\n").includes("| **USASpending contracts** | **2026-09-06** | **111 days** | **168 h** |"));
});

test("feeds: an empty store leaves every feed out, and a failed read says so", () => {
  const f = feedsReceipt(null, null, NOW);
  assert.ok("feeds" in f && f.feeds.length === 0 && f.left_out.length === 8);
  assert.deepEqual(feedLines({ not_capturable: "timeout" }), ["**Failed** — timeout"]);
});

test("fileDateMs: the three shapes the stores hold; a zoneless instant is UTC; anything else is null", () => {
  assert.equal(fileDateMs("20260706"), Date.parse("2026-07-06T00:00:00Z"));
  assert.equal(fileDateMs("Sun, 16 Aug 2026 15:50:15 GMT"), Date.parse("2026-08-16T15:50:15Z"));
  assert.equal(fileDateMs("2026-10-12T11:00:35"), Date.parse("2026-10-12T11:00:35Z"));
  for (const v of [null, undefined, "", "soon", 20260706]) assert.equal(fileDateMs(v), null);
});

// ---------------------------------------------------------------------------
// R4 — the events
// ---------------------------------------------------------------------------

test("events: the receipts run the committed file's statement, its two instants as parameters and nothing else changed", () => {
  const file = readFileSync(resolveUnderRepoRoot(EVENTS_SQL_FILE), "utf8").replace(/\r\n/g, "\n");
  const sql = eventsSql(file);
  assert.ok(sql.startsWith("WITH w AS (SELECT $1::timestamptz AS lo, $2::timestamptz AS hi),"), sql.slice(0, 90));
  const literals = /'([^']+)'::timestamptz AS lo, '([^']+)'::timestamptz AS hi/.exec(file)!;
  assert.ok(file.endsWith(sql.replace("$1", "'" + literals[1] + "'").replace("$2", "'" + literals[2] + "'")));
  assert.throws(() => eventsSql("SELECT 1"), /names its window 0 times/);
});

const WINDOW = { from: "2026-12-25T21:00:00.000Z", to: "2026-12-26T21:00:00.000Z" };
const NONE = {
  fix1425: { job_rows: 0, window_rows: 0, same_call: [], near: [], deferred_sibling_cancel: [] },
  fix1392: { skips: { n: 0 }, event: [] },
  fix1421: { runid_floor: 1, reaps: [] },
};

test("events: none is one line for all three", () => {
  const lines = eventLines(standingEvents(NONE, WINDOW));
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^None, 2026-12-25T21:00:00\.000Z → .*FIX-1425.*FIX-1392.*FIX-1421\)\.$/);
});

test("events: each found is a count and its row; a pair is counted once, its deferred row not again", () => {
  const at = "2026-12-26T06:14:02+00:00";
  const e = standingEvents(
    {
      fix1425: {
        same_call: [{ acted_at: at, pid: 77, cancels_sent: 1, job_row: { jobname: "ec-crawl" }, window_row: { outcome: "deferred_sibling_cancel" } }],
        near: [],
        deferred_sibling_cancel: [
          { acted_at: at, backend_pid: 77, outcome: "deferred_sibling_cancel" },
          { acted_at: "2026-12-25T21:01:00+00:00", backend_pid: 12, outcome: "deferred_sibling_cancel" },
        ],
      },
      fix1392: { event: [{ ticked_at: at, reason: "box: io_throttled", mirror_age_s: 245, throttle_until: "2026-12-26T07:00:00+00:00" }] },
      fix1421: { reaps: [{ ticked_at: at, job: "ec-crawl", n_closed: 1, reason: "failed: x; closed 1 running row(s)" }] },
    },
    WINDOW,
  );
  assert.deepEqual([e.fix1425.length, e.fix1392.length, e.fix1421.length], [2, 1, 1]);
  const text = eventLines(e).join("\n");
  assert.match(text, /\(FIX-1425\) \*\*2\*\*; .*\(FIX-1392\) \*\*1\*\*; .*\(FIX-1421\) \*\*1\*\*\./);
  assert.ok(text.includes("- " + at + " ec-crawl, pid 77: both in one call, 1 cancel(s) sent, window row `deferred_sibling_cancel`"), text);
  assert.ok(text.includes("mirror 245 s old, held until 2026-12-26T07:00:00+00:00"), text);
  assert.ok(text.includes("- " + at + " ec-crawl: 1 row(s) closed — failed: x; closed 1 running row(s)"), text);
  assert.deepEqual(eventLines({ not_capturable: "timeout" }), ["**Failed** — timeout"]);
});
