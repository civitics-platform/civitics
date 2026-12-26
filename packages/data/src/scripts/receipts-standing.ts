/**
 * cc-494 — four chores the nightly receipts took over from a hand read: the
 * Vercel credit and the day it runs out, every hold with its age, each bulk
 * feed's newest file, and the three events of
 * `scripts/fix1425-fix1392-fix1421-read-events.sql`.
 *
 * Pure: rows in, a receipt out. The reads are in receipts-daily.ts, the text in
 * receipts-format.ts. Printed only: no condition, page or email reads these.
 */

import { type BurnRateDay, type BurnRateVerdict, computeBurnRateDeltas, evaluateBurnRate } from "@civitics/db";
import { SESSION_HOLD_PREFIX } from "../lib/prod-session";
import { HOLD_LONG_DAYS } from "./receipts-format";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** A read that failed. It is never rendered as "none". */
export type NotCapturable = { not_capturable: string };

function obj(v: unknown): Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function text(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function finite(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function list(v: unknown): Record<string, unknown>[] {
  return Array.isArray(v) ? v.map(obj) : [];
}

function round(n: number, places: number): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

// ---------------------------------------------------------------------------
// R1 — the Vercel credit
// ---------------------------------------------------------------------------

/** The days `readBurnRateSeries` asks for in platform-snapshot.ts: the verdict's own series. */
export const DAILY_COST_DAYS = 12;
/** The average the run-out day is worked out from. */
export const CREDIT_AVERAGE_DAYS = 7;

export interface CreditCycle {
  /** `vendor` is Vercel's own billing period; `calendar` stands in when it was not read. */
  basis: "vendor" | "calendar";
  basis_note: string | null;
  start: string;
  end: string;
  days_in_cycle: number;
  /** Days whose spend is in `used_usd`: the first this many of the cycle. */
  days_counted: number;
  credit_usd: number;
  used_usd: number;
  left_usd: number;
  /** The dashboard's own projection of the cycle's usage, on the cycle's average. */
  dashboard_projected_usage_usd: number | null;
}

export interface MoneyReceipt {
  snapshot_at: string | null;
  snapshot_age_hours: number | null;
  cycle: CreditCycle | null;
  /** Why `cycle` is null. */
  cycle_missing: string | null;
  average: { usd_per_day: number; days: number; from: string; to: string } | null;
  runs_out: {
    state: "spent" | "before_cycle_end" | "after_cycle_end" | "never" | "unknown";
    /** The Pacific day the credit reaches zero at the average, `YYYY-MM-DD`. */
    date: string | null;
    /** Whole days from that day to the cycle's end. */
    days_before_end: number | null;
  };
  /** Usage at the cycle's end if every day left costs the average. */
  cycle_ends_at_usd: number | null;
  /** cc-484's verdict, by the day of the spend; null when the daily series was not read. */
  verdict: BurnRateVerdict | null;
  errors: string[];
}

function pacificDay(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/**
 * The payload's vendor billing block, wherever it rides: `vercel_billing` holds
 * the basis the alert rows read, `vercel_billing_shadow` the other (FIX-1099).
 * The credit is Vercel's per Vercel's own cycle, so the vendor block is the one
 * read; with neither, the calendar block stands in and says why.
 */
function pickCycle(payload: Record<string, unknown>): { cycle: CreditCycle | null; missing: string | null } {
  const main = obj(payload["vercel_billing"]);
  const shadow = obj(payload["vercel_billing_shadow"]);
  const vendor = [main, shadow].find((b) => b["basis"] === "vendor" && b["error"] === undefined);
  const block = vendor ?? main;
  const start = text(block["billing_period_start"]);
  const end = text(block["billing_period_end"]);
  const nums = {
    days_in_cycle: finite(block["days_in_cycle"]),
    days_counted: finite(block["window_days"]),
    credit_usd: finite(block["included_credit_usd"]),
    used_usd: finite(block["usage_mtd_usd"]),
    left_usd: finite(block["credit_remaining_usd"]),
  };
  if (start === null || end === null || Object.values(nums).some((n) => n === null)) {
    return { cycle: null, missing: "the newest snapshot carries no Vercel billing" };
  }
  return {
    missing: null,
    cycle: {
      basis: vendor ? "vendor" : "calendar",
      basis_note: vendor ? null : (text(shadow["error"]) ?? "the snapshot carries no vendor cycle"),
      start,
      end,
      ...(nums as { [K in keyof typeof nums]: number }),
      dashboard_projected_usage_usd: block["projectable"] === false ? null : finite(block["projected_usage_usd"]),
    },
  };
}

/**
 * The dollars are the payload's and the daily figures are `computeBurnRateDeltas`'
 * and `evaluateBurnRate`'s, the code the dashboard runs. Worked out here: the
 * mean, and how far what is left goes at it, counted from the end of the last
 * day already in `used_usd`.
 *
 * @param now the instant the series was read; it gives each reading its month.
 */
export function moneyReceipt(o: {
  snapshot: { fetched_at: unknown; vercel_billing: unknown; vercel_billing_shadow: unknown } | null;
  snapshotError: string | null;
  days: readonly { mtd_day: unknown; gross_usd: unknown; base_usd: unknown }[];
  daysError: string | null;
  now: Date;
}): MoneyReceipt {
  const errors: string[] = [];
  if (o.snapshotError !== null) errors.push("the newest snapshot: " + o.snapshotError);
  if (o.daysError !== null) errors.push("the daily spend: " + o.daysError);

  const at = o.snapshot === null ? null : new Date(o.snapshot.fetched_at as string | Date);
  const { cycle, missing } =
    o.snapshot === null
      ? { cycle: null, missing: o.snapshotError === null ? "no snapshot is stored" : "the snapshot was not read" }
      : pickCycle(o.snapshot as unknown as Record<string, unknown>);

  const series: BurnRateDay[] = o.days.flatMap((d) => {
    const [mtd_day, gross_usd, base_usd] = [finite(d.mtd_day), finite(d.gross_usd), finite(d.base_usd)];
    return mtd_day === null || gross_usd === null || base_usd === null ? [] : [{ mtd_day, gross_usd, base_usd }];
  });
  const last = computeBurnRateDeltas(series, o.now).slice(-CREDIT_AVERAGE_DAYS);
  const mean = last.length === 0 ? null : last.reduce((a, d) => a + d.usage_usd, 0) / last.length;

  let runsOut: MoneyReceipt["runs_out"] = { state: "unknown", date: null, days_before_end: null };
  let endsAt: number | null = null;
  if (cycle !== null) {
    if (mean !== null) endsAt = cycle.used_usd + mean * Math.max(0, cycle.days_in_cycle - cycle.days_counted);
    if (cycle.left_usd <= 0) {
      runsOut = { state: "spent", date: null, days_before_end: null };
    } else if (mean !== null && mean <= 0) {
      runsOut = { state: "never", date: null, days_before_end: null };
    } else if (mean !== null) {
      const zeroAt = Date.parse(cycle.start) + (cycle.days_counted + cycle.left_usd / mean) * DAY_MS;
      const toEnd = Date.parse(cycle.end) - zeroAt;
      runsOut = {
        state: toEnd > 0 ? "before_cycle_end" : "after_cycle_end",
        date: pacificDay(zeroAt),
        days_before_end: toEnd > 0 ? Math.floor(toEnd / DAY_MS) : null,
      };
    }
  }

  return {
    snapshot_at: at === null ? null : at.toISOString(),
    snapshot_age_hours: at === null ? null : round((o.now.getTime() - at.getTime()) / HOUR_MS, 1),
    cycle,
    cycle_missing: missing,
    average:
      mean === null
        ? null
        : { usd_per_day: round(mean, 4), days: last.length, from: last[0]!.date, to: last[last.length - 1]!.date },
    runs_out: runsOut,
    cycle_ends_at_usd: endsAt === null ? null : round(endsAt, 4),
    verdict: o.daysError === null ? evaluateBurnRate(series, o.now) : null,
    errors,
  };
}

// ---------------------------------------------------------------------------
// R2 — every hold, with its age
// ---------------------------------------------------------------------------

export interface HoldRow {
  pipeline: string;
  held_since: string;
  days: number;
  reason: string;
  /** The active pg_cron jobs and registry rows that still start the pipeline; empty is nothing. */
  scheduled_by: string[];
  long: boolean;
}

export type HoldsReceipt = { holds: HoldRow[] } | NotCapturable;

/** Oldest first. A supervised session's own holds (FIX-1177) are left out: they last as long as the session. */
export function holdRows(
  rows: readonly { pipeline: unknown; held_since: unknown; hold_reason: unknown; scheduled_by: unknown }[],
  now: Date,
): HoldRow[] {
  return rows
    .filter((r) => !String(r.hold_reason ?? "").startsWith(SESSION_HOLD_PREFIX))
    .map((r) => {
      const since = new Date(r.held_since as string | Date);
      const days = (now.getTime() - since.getTime()) / DAY_MS;
      return {
        pipeline: String(r.pipeline),
        held_since: since.toISOString(),
        days: round(days, 1),
        reason: String(r.hold_reason ?? "(none given)"),
        scheduled_by: Array.isArray(r.scheduled_by) ? r.scheduled_by.map(String) : [],
        long: days > HOLD_LONG_DAYS,
      };
    })
    .sort((a, b) => b.days - a.days || a.pipeline.localeCompare(b.pipeline));
}

// ---------------------------------------------------------------------------
// R3 — each bulk feed's newest file
// ---------------------------------------------------------------------------

/** The `pipeline_state` rows that hold a landed file's own date, and what reads each. */
export const FEED_STATE_KEYS = [
  "fec_indiv_watermark", // fec-bulk/index.ts: {cycle: {last_modified}}, written when the cycle completes
  "usaspending_bulk_state", // usaspending-bulk/state.ts: {category: {baseline: {lastArchiveDate}}}
  "plum_book_state", // plum-book/index.ts: {last_change}, the day OPM's data last changed
  "irs990:index_watermark", // irs990/util.ts: {year: {lastModified}}
];

/** The pipelines those feeds log under, for a cadence stated in `job_registry`. */
export const FEED_PIPELINES = ["fec_bulk", "usaspending_bulk", "usaspending_bulk_assistance", "plum_book", "irs990"];

/** Feeds that load an outside file and store no date for it. */
export const FEEDS_WITHOUT_A_DATE = [
  { feed: "OpenStates", why: "stores nothing about its files" },
  { feed: "LittleSis", why: "stores checksums and its own run's time" },
  { feed: "OPM staffing", why: "stores nothing about its file" },
];

export interface FeedRow {
  feed: string;
  /** The newest landed file's own date, `YYYY-MM-DD`. */
  newest: string;
  age_days: number;
  cadence_hours: number | null;
  /** Past twice its stated cadence. Never true for a feed with none. */
  late: boolean;
}

export type FeedsReceipt = { feeds: FeedRow[]; left_out: { feed: string; why: string }[] } | NotCapturable;

/** `20261206`, an HTTP date, or an ISO instant (zoneless is UTC: OpenSanctions'). Null for anything else. */
export function fileDateMs(v: unknown): number | null {
  const s = text(v);
  if (s === null) return null;
  const ymd = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  const zoneless = /^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(s);
  const ms = Date.parse(ymd ? ymd[1] + "-" + ymd[2] + "-" + ymd[3] + "T00:00:00Z" : zoneless ? s + "Z" : s);
  return Number.isNaN(ms) ? null : ms;
}

export function feedsReceipt(state: unknown, cadenceHours: unknown, now: Date): FeedsReceipt {
  const s = obj(state);
  const cadences = obj(cadenceHours);
  const feeds: FeedRow[] = [];
  const leftOut = [...FEEDS_WITHOUT_A_DATE];
  const add = (feed: string, pipeline: string, stored: unknown): void => {
    const ms = fileDateMs(stored);
    if (ms === null) {
      leftOut.push({ feed, why: "no date is stored yet" });
      return;
    }
    const cadence = finite(cadences[pipeline]);
    feeds.push({
      feed,
      newest: new Date(ms).toISOString().slice(0, 10),
      age_days: Math.floor((now.getTime() - ms) / DAY_MS),
      cadence_hours: cadence,
      late: cadence !== null && now.getTime() - ms > 2 * cadence * HOUR_MS,
    });
  };

  const fec = Object.entries(obj(s["fec_indiv_watermark"])).sort(([a], [b]) => b.localeCompare(a));
  if (fec.length === 0) add("FEC individual contributions", "fec_bulk", null);
  for (const [cycle, v] of fec) add("FEC individual contributions, " + cycle, "fec_bulk", obj(v)["last_modified"]);

  const usa = obj(s["usaspending_bulk_state"]);
  const archive = (category: string): unknown => obj(obj(usa[category])["baseline"])["lastArchiveDate"];
  add("USASpending contracts", "usaspending_bulk", archive("contracts"));
  add("USASpending assistance", "usaspending_bulk_assistance", archive("assistance"));

  add("PLUM Book", "plum_book", obj(s["plum_book_state"])["last_change"]);

  // A year's value was a bare date before the seed fingerprint joined it.
  const irs = Object.entries(obj(s["irs990:index_watermark"]))
    .map(([year, v]) => ({ year, stored: typeof v === "string" ? v : obj(v)["lastModified"] }))
    .sort((a, b) => (fileDateMs(b.stored) ?? 0) - (fileDateMs(a.stored) ?? 0))[0];
  add(irs === undefined ? "IRS 990 index" : "IRS 990 index, " + irs.year, "irs990", irs?.stored);

  return { feeds, left_out: leftOut };
}

// ---------------------------------------------------------------------------
// R4 — the three events
// ---------------------------------------------------------------------------

export const EVENTS_SQL_FILE = "scripts/fix1425-fix1392-fix1421-read-events.sql";

const EVENTS_WINDOW = /'[^']+'::timestamptz AS lo, '[^']+'::timestamptz AS hi/g;

/**
 * The committed file's statement with its two instants as `$1` and `$2`, so the
 * hand read and this one are one text. Its header comment is dropped. Throws
 * when the file no longer names the window in the one place.
 */
export function eventsSql(file: string): string {
  const found = file.match(EVENTS_WINDOW)?.length ?? 0;
  if (found !== 1) throw new Error(EVENTS_SQL_FILE + " names its window " + found + " times, expected once");
  return file
    .replace(/^(?:[ \t]*(?:--[^\n]*)?\r?\n)+/, "")
    .replace(EVENTS_WINDOW, "$$1::timestamptz AS lo, $$2::timestamptz AS hi");
}

export interface StandingEvents {
  from: string;
  to: string;
  /** Two budgets due on one backend: one string a pair. */
  fix1425: string[];
  /** An IO hold read from a memory mirror over 180 s old: one string a skipped tick. */
  fix1392: string[];
  /** A reap that closed a failed unit's running rows: one string a reap. */
  fix1421: string[];
}

export type EventsReceipt = StandingEvents | NotCapturable;

/** The statement's one jsonb → a line for each event, from the lists it returns. */
export function standingEvents(raw: unknown, window: { from: string; to: string }): StandingEvents {
  const r = obj(raw);
  const cancels = obj(r["fix1425"]);
  const same = list(cancels["same_call"]);
  const near = list(cancels["near"]);
  // A deferred row whose job cancel fell before the window is in neither list.
  const paired = new Set([
    ...same.map((e) => String(e["pid"]) + " " + String(e["acted_at"])),
    ...near.map((e) => String(e["pid"]) + " " + String(e["window_acted_at"])),
  ]);
  const alone = list(cancels["deferred_sibling_cancel"]).filter(
    (e) => !paired.has(String(e["backend_pid"]) + " " + String(e["acted_at"])),
  );
  return {
    ...window,
    fix1425: [
      ...same.map(
        (e) =>
          e["acted_at"] + " " + obj(e["job_row"])["jobname"] + ", pid " + e["pid"] + ": both in one call, " +
          e["cancels_sent"] + " cancel(s) sent, window row `" + obj(e["window_row"])["outcome"] + "`",
      ),
      ...near.map(
        (e) =>
          e["job_acted_at"] + " " + e["job_name"] + ", pid " + e["pid"] + ": " + e["seconds_apart"] +
          " s after its window row `" + e["window_outcome"] + "`",
      ),
      ...alone.map((e) => e["acted_at"] + " pid " + e["backend_pid"] + ": window row `deferred_sibling_cancel`, its job cancel before this window"),
    ],
    fix1392: list(obj(r["fix1392"])["event"]).map(
      (e) => e["ticked_at"] + " `" + e["reason"] + "`: mirror " + e["mirror_age_s"] + " s old, held until " + e["throttle_until"],
    ),
    fix1421: list(obj(r["fix1421"])["reaps"]).map(
      (e) => e["ticked_at"] + " " + e["job"] + ": " + e["n_closed"] + " row(s) closed — " + e["reason"],
    ),
  };
}
