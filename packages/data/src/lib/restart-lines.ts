/**
 * cc-468 — the restart rule's two lines and the day's swap, from ring rows.
 *
 * WHAT IS RULED (Craig, for the Micro; docs/OPERATIONS.md §The dispatcher's
 * memory dials, "When to restart"):
 *
 *   the 900 line   a sample of swap at 900 MB or over outside the daily backup's
 *                  hour (11:10–12:10Z), or two running inside it. One sample
 *                  inside the hour is listed and does not fire.
 *   the 650 line   a step: the lowest swap over 90 minutes, both ends in, at
 *                  650 MB or over.
 *
 * PRINTED ONLY. `fired` is the rule's own word for "the line was reached". No
 * page, canary condition or dial reads anything here.
 *
 * WHY 90 MINUTES. An hourly status run can leave 100 MB and more in swap until
 * the next one, so a window of an hour or less reads an ordinary hour as a step.
 * Over the banks of 11-19 → 12-24, 30 minutes reach 650 on four days and 60 on
 * three; 90 on two, 12-10 and 12-13, the days with a step.
 *
 * Every function takes rows oldest first and a window `[from, to)`. Only instants
 * inside the window are judged; the rows may reach past both ends, and do: the
 * first 90-minute windows and a sample's neighbours are read from there. Works
 * over the ring (`seriesRows`) and over the joined folder (`joinBanks().rows`).
 *
 * Pure. No network, no DB.
 */

import type { SeriesRow } from "./box-health-series";

const MIN = 60_000;
const DAY = 86_400_000;

export const SWAP_LINE_MB = 900;
export const STEP_LINE_MB = 650;
export const STEP_WINDOW_MIN = 90;
/** Of the 46 a whole 90-minute window holds at the 2-minute cadence. */
export const STEP_MIN_SAMPLES = 36;
/** The daily backup's hour, minutes into the UTC day: 11:10 <= at < 12:10. */
export const BACKUP_HOUR = { from: 11 * 60 + 10, to: 12 * 60 + 10 } as const;
/** What the hour is measured against: 10:40 <= at < 11:10. */
export const BACKUP_BASE = { from: 10 * 60 + 40, to: 11 * 60 + 10 } as const;
/** Of the hour's 30: fewer and its peak may be in the part nobody saw. */
export const BACKUP_MIN_SAMPLES = 25;
/** Longer than this between two samples and one is missing between them. */
export const NEIGHBOUR_GAP_MIN = 3;
/** Longer than this ends a run of samples (the receipts' own bound for a rate). */
const RUN_GAP_MS = 6 * MIN;
/** The samples sit at hh:mm:22 to within a second. */
const JITTER_MS = 1_000;
/** A `:00` tick is read again this long after. */
const TICK_AFTER_MIN = 4;
const TICK_MOVE_MB = 100;
/** The list the receipt carries; `n` counts them all. */
const LISTED_CAP = 90;

export type LineWindow = { from: string; to: string };
type Sample = { at: string; t: number; swap: number; avail: number };

export type OverSample = {
  at: string;
  swap_mb: number;
  mem_avail_mb: number;
  in_backup_hour: boolean;
  /** Inside the hour only: a neighbour that would decide the line and is not in the ring. */
  missing_neighbour: "before" | "after" | "both" | null;
};

export type RestartLines = {
  line_900: { fired: boolean; n: number; samples: OverSample[] };
  /** `floor_mb` null: no window held enough samples to judge. */
  line_650: { fired: boolean; floor_mb: number | null; at: string | null };
  /** Null when the hour, with the half hour before it, is not whole in the window. */
  backup_hour: {
    samples: number;
    peak_mb: number;
    peak_at: string;
    mem_avail_at_peak_mb: number;
    base_median_mb: number;
    difference_mb: number;
  } | null;
  /** The backup hour left out. Null when nothing else is there. */
  level: {
    samples: number;
    mean_mb: number;
    p50_mb: number;
    p90_mb: number;
    over_650: number;
    /** The longest run of consecutive samples at 650 or over; null when there is none. */
    longest_run_650: { samples: number; from: string; to: string } | null;
  } | null;
  /** Each `:00` sample against the one four minutes later. */
  status_ticks: { n: number; median_change_mb: number | null; up_100: number; down_100: number };
};

function toSamples(rows: readonly SeriesRow[]): Sample[] {
  return rows
    .flatMap((r) => (r.swap_used_mb === null ? [] : [{ at: r.at, t: Date.parse(r.at), swap: r.swap_used_mb, avail: r.mem_avail_mb }]))
    .sort((a, b) => a.t - b.t);
}

const minuteOfDay = (t: number): number => Math.floor((t % DAY) / MIN);
const inSpan = (s: Sample, span: { from: number; to: number }): boolean => minuteOfDay(s.t) >= span.from && minuteOfDay(s.t) < span.to;
const inHour = (s: Sample): boolean => inSpan(s, BACKUP_HOUR);

function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length / 2;
  return v.length % 2 === 1 ? v[Math.floor(m)]! : (v[m - 1]! + v[m]!) / 2;
}

function line900(all: readonly Sample[], judged: (s: Sample) => boolean): RestartLines["line_900"] {
  const gapped = (a: Sample | undefined, b: Sample | undefined): boolean =>
    a === undefined || b === undefined || b.t - a.t > NEIGHBOUR_GAP_MIN * MIN;
  const over: OverSample[] = [];
  let fired = false;
  all.forEach((s, i) => {
    if (s.swap < SWAP_LINE_MB || !judged(s)) return;
    const hour = inHour(s);
    const prev = all[i - 1];
    const before = gapped(prev, s);
    const after = gapped(s, all[i + 1]);
    if (!hour) fired = true;
    else if (!before && prev!.swap >= SWAP_LINE_MB && inHour(prev!)) fired = true;
    over.push({
      at: s.at,
      swap_mb: s.swap,
      mem_avail_mb: s.avail,
      in_backup_hour: hour,
      missing_neighbour: !hour ? null : before && after ? "both" : before ? "before" : after ? "after" : null,
    });
  });
  return { fired, n: over.length, samples: over.slice(0, LISTED_CAP) };
}

function line650(all: readonly Sample[], judged: (s: Sample) => boolean): RestartLines["line_650"] {
  let best: { floor: number; at: string } | null = null;
  let lo = 0;
  all.forEach((s, i) => {
    while (all[lo]!.t < s.t - STEP_WINDOW_MIN * MIN - JITTER_MS) lo++;
    if (!judged(s) || i - lo + 1 < STEP_MIN_SAMPLES) return;
    let floor = Infinity;
    for (let k = lo; k <= i; k++) floor = Math.min(floor, all[k]!.swap);
    if (best === null || floor > best.floor) best = { floor, at: s.at };
  });
  const found = best as { floor: number; at: string } | null;
  return found === null
    ? { fired: false, floor_mb: null, at: null }
    : { fired: found.floor >= STEP_LINE_MB, floor_mb: found.floor, at: found.at };
}

function backupHour(inWindow: readonly Sample[]): RestartLines["backup_hour"] {
  const hour = inWindow.filter(inHour);
  const base = median(inWindow.filter((s) => inSpan(s, BACKUP_BASE)).map((s) => s.swap));
  if (hour.length < BACKUP_MIN_SAMPLES || base === null) return null;
  const peak = hour.reduce((a, b) => (b.swap > a.swap ? b : a));
  return {
    samples: hour.length,
    peak_mb: peak.swap,
    peak_at: peak.at,
    mem_avail_at_peak_mb: peak.avail,
    base_median_mb: base,
    difference_mb: peak.swap - base,
  };
}

function level(inWindow: readonly Sample[]): RestartLines["level"] {
  const rest = inWindow.filter((s) => !inHour(s));
  if (rest.length === 0) return null;
  const sorted = rest.map((s) => s.swap).sort((a, b) => a - b);
  let longest: { samples: number; from: string; to: string } | null = null;
  let run: Sample[] = [];
  for (const s of rest) {
    const prev = run[run.length - 1];
    if (s.swap < STEP_LINE_MB) run = [];
    else run = prev !== undefined && s.t - prev.t <= RUN_GAP_MS ? [...run, s] : [s];
    if (run.length > (longest?.samples ?? 0)) longest = { samples: run.length, from: run[0]!.at, to: s.at };
  }
  return {
    samples: rest.length,
    mean_mb: Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
    p50_mb: median(sorted)!,
    p90_mb: sorted[Math.ceil(0.9 * sorted.length) - 1]!,
    over_650: sorted.filter((x) => x >= STEP_LINE_MB).length,
    longest_run_650: longest,
  };
}

function statusTicks(all: readonly Sample[], judged: (s: Sample) => boolean): RestartLines["status_ticks"] {
  const changes: number[] = [];
  all.forEach((s, i) => {
    if (minuteOfDay(s.t) % 60 !== 0 || !judged(s)) return;
    const due = s.t + TICK_AFTER_MIN * MIN;
    const later = all.slice(i + 1, i + 6).find((x) => Math.abs(x.t - due) < MIN);
    if (later !== undefined) changes.push(later.swap - s.swap);
  });
  return {
    n: changes.length,
    median_change_mb: median(changes),
    up_100: changes.filter((c) => c >= TICK_MOVE_MB).length,
    down_100: changes.filter((c) => c <= -TICK_MOVE_MB).length,
  };
}

/** The rule's two lines and the day around them, for the instants in `[from, to)`. */
export function restartLines(rows: readonly SeriesRow[], window: LineWindow): RestartLines {
  const all = toSamples(rows);
  const from = Date.parse(window.from);
  const to = Date.parse(window.to);
  const judged = (s: Sample): boolean => s.t >= from && s.t < to;
  const inWindow = all.filter(judged);
  return {
    line_900: line900(all, judged),
    line_650: line650(all, judged),
    backup_hour: backupHour(inWindow),
    level: level(inWindow),
    status_ticks: statusTicks(all, judged),
  };
}
