#!/usr/bin/env node
// =============================================================================
// cc-453 H1 — swap in the daily backup's hour, over every banked ring file.
//
// Reads files only (the `ring-*.json` banks `data:box-health:series --hours 30
// --json` writes to ../Claude/civitics/ring/); opens no Postgres connection and
// no network. Nothing here is judged and no rule is written here: it prints.
//
// Banks are joined on the sample's `at`. A sample in two banks is read once; a
// pair that disagrees on swap_used_mb, mem_avail_mb or io_time_pct is counted
// and printed, and the earlier bank's copy is kept. (A bank's FIRST sample has
// no rates, nothing earlier to rate against: where one copy's io_time_pct is
// null and the other's is not, the rated copy is kept and the pair agrees.)
//
//   hours   one row a UTC day holding at least 25 samples in 11:10–12:10Z: the
//           hour's peak and its instant, MemAvailable at it, the two samples
//           either side, the median of 10:40–11:10Z the same day, the peak less
//           that median, the hour's samples at io_time_pct >= 90, and the uptime
//           in days at the peak when --restarts names the postmaster's starts.
//           Spans are half-open: 11:10:00 <= at < 12:10:00.
//   diffs   the differences' min, median and max; the peaks within 25 MB of 900.
//   runs    every run of consecutive samples at 850 or over, and at 900 or over,
//           at any hour: its first instant, length, max, MemAvailable's minimum,
//           and whether it starts inside 11:10–12:10Z. A gap over 6 minutes ends
//           a run (the receipts' own bound for a rate).
//   trail   each UTC day's highest 30-minute trailing minimum, two ways:
//           `open`, over the samples with at > t − 30 min (15 at the 2-minute
//           cadence; the swap audit's R1), and `closed`, over those with
//           at >= t − 30 min (16, to the second's jitter). A window counts only
//           when it holds at least 12 samples, so the first samples after a hole
//           do not read as a step. The two differ when one low sample stands just
//           before a high span (12-16 15:00Z: 703 open, under 630 closed).
//
//   --restarts <ISO>[,<ISO>...]   the postmaster's starts, any order
//   --json                        one JSON object instead of the tables
//
// An empty folder, or one with no ring-*.json, prints no rows and exits 0.
//
// Run line (from the repo root; the first instant is approximate, cc-453):
//   node scripts/ring-backup-hour.mjs ../Claude/civitics/ring --restarts 2026-11-23T02:00:00Z,2026-12-14T01:31:48Z
// =============================================================================

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MIN = 60_000;
const DAY = 86_400_000;
const HOUR_FROM = 11 * 60 + 10; // 11:10Z, minutes into the day
const HOUR_TO = 12 * 60 + 10;
const BASE_FROM = 10 * 60 + 40; // 10:40Z → 11:10Z
const MIN_SAMPLES = 25;
const RUN_GAP_MS = 6 * MIN;
const TRAIL_MS = 30 * MIN;
const TRAIL_MIN_SAMPLES = 12;
const JITTER_MS = 1_000; // the samples sit at hh:mm:22 to within a second
const BARS = [850, 900];
const BUSY_PCT = 90;

function usage(msg) {
  console.error(`[ring-backup-hour] ${msg}`);
  console.error("usage: node scripts/ring-backup-hour.mjs <bank folder> [--restarts <ISO>[,<ISO>...]] [--json]");
  process.exit(2);
}

let folder = null;
let json = false;
let restarts = [];
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") json = true;
  else if (a === "--restarts") {
    restarts = String(argv[++i] ?? "").split(",").map((s) => Date.parse(s));
    if (restarts.length === 0 || restarts.some((t) => !Number.isFinite(t))) usage("--restarts takes ISO instants, comma-separated");
    restarts.sort((x, y) => x - y);
  } else if (a.startsWith("--")) usage(`unknown flag ${a}`);
  else if (folder === null) folder = a;
  else usage(`one folder only, got also ${a}`);
}
if (folder === null) usage("a bank folder is required");

// ── the join ────────────────────────────────────────────────────────────────
const files = readdirSync(folder).filter((f) => /^ring-.*\.json$/.test(f)).sort();
const byAt = new Map();
const disagreements = [];
let shared = 0;
let noSwap = 0;
for (const f of files) {
  const bank = JSON.parse(readFileSync(join(folder, f), "utf8"));
  if (!Array.isArray(bank.rows)) usage(`${f} has no rows array`);
  for (const r of bank.rows) {
    if (typeof r.swap_used_mb !== "number") { noSwap++; continue; }
    const s = { at: r.at, t: Date.parse(r.at), swap: r.swap_used_mb, avail: r.mem_avail_mb ?? null, io: r.io_time_pct ?? null, bank: f };
    const o = byAt.get(r.at);
    if (!o) { byAt.set(r.at, s); continue; }
    shared++;
    const ioAgrees = o.io === null || s.io === null || o.io === s.io;
    if (o.swap !== s.swap || o.avail !== s.avail || !ioAgrees) {
      disagreements.push({ at: r.at, kept: { bank: o.bank, swap: o.swap, avail: o.avail, io: o.io }, other: { bank: f, swap: s.swap, avail: s.avail, io: s.io } });
    } else if (o.io === null && s.io !== null) {
      o.io = s.io;
    }
  }
}
const all = [...byAt.values()].sort((a, b) => a.t - b.t);

// ── helpers ─────────────────────────────────────────────────────────────────
const minuteOfDay = (s) => Math.floor((s.t % DAY) / MIN);
const dayOf = (s) => new Date(s.t).toISOString().slice(0, 10);
const hms = (s) => new Date(s.t).toISOString().slice(11, 19);
const inHour = (s) => minuteOfDay(s) >= HOUR_FROM && minuteOfDay(s) < HOUR_TO;
function median(xs) {
  if (xs.length === 0) return null;
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length / 2;
  return v.length % 2 ? v[Math.floor(m)] : (v[m - 1] + v[m]) / 2;
}
function uptimeDays(t) {
  const start = restarts.filter((r) => r <= t).at(-1);
  return start === undefined ? null : Math.round(((t - start) / DAY) * 100) / 100;
}
const brief = (s) => (s ? { at: s.at, swap: s.swap } : null);

const byDay = new Map();
all.forEach((s, i) => {
  s.i = i;
  const d = dayOf(s);
  if (!byDay.has(d)) byDay.set(d, []);
  byDay.get(d).push(s);
});

// ── the hour, one row a day ─────────────────────────────────────────────────
const hours = [];
for (const [day, rows] of byDay) {
  const h = rows.filter(inHour);
  if (h.length < MIN_SAMPLES) continue;
  const peak = h.reduce((a, b) => (b.swap > a.swap ? b : a));
  const base = median(rows.filter((s) => minuteOfDay(s) >= BASE_FROM && minuteOfDay(s) < HOUR_FROM).map((s) => s.swap));
  hours.push({
    day,
    samples: h.length,
    peak: peak.swap,
    peak_at: peak.at,
    avail_at_peak: peak.avail,
    before: [brief(all[peak.i - 2]), brief(all[peak.i - 1])],
    after: [brief(all[peak.i + 1]), brief(all[peak.i + 2])],
    base_median: base,
    diff: base === null ? null : peak.swap - base,
    io_busy_samples: h.filter((s) => s.io !== null && s.io >= BUSY_PCT).length,
    uptime_days: uptimeDays(peak.t),
  });
}
const diffs = hours.map((h) => h.diff).filter((d) => d !== null);
const diffSummary = diffs.length === 0 ? null : { n: diffs.length, min: Math.min(...diffs), median: median(diffs), max: Math.max(...diffs) };
const near900 = hours.filter((h) => Math.abs(h.peak - 900) <= 25).map((h) => ({ day: h.day, peak: h.peak, uptime_days: h.uptime_days }));

// ── runs at or over a bar, all hours ────────────────────────────────────────
function runsAt(bar) {
  const out = [];
  let cur = null;
  let prev = null;
  for (const s of all) {
    const broken = prev !== null && s.t - prev.t > RUN_GAP_MS;
    if (cur && (broken || s.swap < bar)) { out.push(cur); cur = null; }
    if (s.swap >= bar) {
      cur ??= { bar, first_at: s.at, samples: 0, max: -Infinity, avail_min: null, in_backup_hour: inHour(s), uptime_days: uptimeDays(s.t) };
      cur.samples++;
      cur.max = Math.max(cur.max, s.swap);
      if (s.avail !== null) cur.avail_min = cur.avail_min === null ? s.avail : Math.min(cur.avail_min, s.avail);
    }
    prev = s;
  }
  if (cur) out.push(cur);
  return out;
}
const runs = BARS.flatMap(runsAt);

// ── the highest 30-minute trailing minimum, a day ───────────────────────────
/** Each day's highest trailing minimum over the samples with t > now − span. */
function trailing(spanMs) {
  const best = new Map();
  let lo = 0;
  all.forEach((s, i) => {
    while (all[lo].t <= s.t - spanMs) lo++;
    if (i - lo + 1 < TRAIL_MIN_SAMPLES) return;
    let mn = Infinity;
    for (let k = lo; k <= i; k++) mn = Math.min(mn, all[k].swap);
    const d = dayOf(s);
    if (!best.has(d) || mn > best.get(d).min) best.set(d, { min: mn, at: s.at });
  });
  return best;
}
const open = trailing(TRAIL_MS);
const closed = trailing(TRAIL_MS + JITTER_MS);
const trail = [...byDay.keys()].map((day) => ({ day, open: open.get(day) ?? null, closed: closed.get(day) ?? null }));

const out = {
  folder,
  banks: files.length,
  samples: all.length,
  first_at: all[0]?.at ?? null,
  last_at: all.at(-1)?.at ?? null,
  shared,
  disagree: disagreements.length,
  disagreements,
  rows_without_swap: noSwap,
  hours,
  diffs: diffSummary,
  peaks_within_25_of_900: near900,
  runs,
  trailing_30min_min: trail,
};

if (json) {
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

console.log(`banks ${out.banks} · samples ${out.samples} · ${out.first_at ?? "—"} → ${out.last_at ?? "—"} · shared ${shared}, disagreeing ${out.disagree}${noSwap ? ` · ${noSwap} row(s) with no swap reading left out` : ""}`);
for (const d of disagreements) console.log(`  disagrees ${d.at}: ${JSON.stringify(d.kept)} / ${JSON.stringify(d.other)}`);
if (hours.length > 0) {
  console.log("\n| day | uptime d | n | peak (at) | MemAvailable | two before · two after | 10:40–11:10Z median | difference | samples ≥ 90 % io |");
  console.log("|---|---:|---:|---|---:|---|---:|---:|---:|");
  for (const h of hours) {
    const side = (xs) => xs.map((x) => (x ? x.swap : "—")).join(", ");
    console.log(`| ${h.day} | ${h.uptime_days ?? "—"} | ${h.samples} | ${h.peak} (${h.peak_at.slice(11, 19)}) | ${h.avail_at_peak ?? "—"} | ${side(h.before)} · ${side(h.after)} | ${h.base_median ?? "—"} | ${h.diff ?? "—"} | ${h.io_busy_samples} |`);
  }
  console.log(`\ndifferences: n ${diffSummary.n} · min ${diffSummary.min} · median ${diffSummary.median} · max ${diffSummary.max}`);
  console.log(`peaks within 25 MB of 900: ${near900.map((x) => `${x.peak} (${x.day}, day ${x.uptime_days ?? "—"})`).join(", ") || "none"}`);
}
if (runs.length > 0) {
  console.log("\n| bar | run from | samples | max | MemAvailable min | in 11:10–12:10Z | uptime d |");
  console.log("|---:|---|---:|---:|---:|---|---:|");
  for (const r of runs) console.log(`| ${r.bar} | ${r.first_at.slice(0, 19)}Z | ${r.samples} | ${r.max} | ${r.avail_min ?? "—"} | ${r.in_backup_hour ? "yes" : "no"} | ${r.uptime_days ?? "—"} |`);
}
if (trail.length > 0) {
  const cell = (w) => (w ? `${w.min} (${w.at.slice(11, 19)})` : "— (no window with 12 samples)");
  console.log("\n| day | highest 30-minute trailing minimum, open (at) | closed (at) |");
  console.log("|---|---|---|");
  for (const x of trail) console.log(`| ${x.day} | ${cell(x.open)} | ${cell(x.closed)} |`);
}
