/**
 * cc-468 — the restart rule's two lines, on the shapes prod has shown. The rows
 * are built, one every 2 minutes at :22; the figures are 12-13's and 12-23's.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { SeriesRow } from "./box-health-series";
import { restartLines, type LineWindow } from "./restart-lines";

const DAY: LineWindow = { from: "2026-12-23T00:00:00.000Z", to: "2026-12-24T00:00:00.000Z" };
const T0 = Date.parse("2026-12-23T00:00:22.000Z");
const mins = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const iso = (min: number): string => new Date(T0 + min * 60_000).toISOString();

/** `level` everywhere, then each `[from, to, mb]` (both in) over it; `missing` minutes are not there. */
function rows(o: { level?: number; spans?: [string | number, string | number, number][]; missing?: string[]; from?: number; to?: number }): SeriesRow[] {
  const m = (x: string | number): number => (typeof x === "number" ? x : mins(x));
  const gone = new Set((o.missing ?? []).map(mins));
  const out: SeriesRow[] = [];
  for (let min = o.from ?? 0; min <= (o.to ?? 1438); min += 2) {
    if (gone.has(min)) continue;
    let swap = o.level ?? 450;
    for (const [a, b, mb] of o.spans ?? []) if (min >= m(a) && min <= m(b)) swap = mb;
    out.push({
      at: iso(min), mem_avail_mb: 315, avail_pct: 35, swap_used_mb: swap, load1: 0.2, swapin_per_s: 0, swapout_per_s: 0,
      read_mbps: 0, write_mbps: 0, io_time_pct: 0, all_mbps: 0, reads_ps: 0, counters: null, scrape_ms: 100,
    });
  }
  return out;
}
const span = (n: number, from: string): string[] =>
  Array.from({ length: n }, (_, i) => {
    const x = mins(from) + i * 2;
    return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
  });

test("12-23: one 1,024 in the backup hour, its neighbour missing, and 29 samples over 650 — neither line fires", () => {
  const r = restartLines(rows({ spans: [["10:04", "11:00", 687], ["11:34", "11:34", 1024]], missing: ["11:32"] }), DAY);
  assert.deepEqual(r.line_900, {
    fired: false,
    n: 1,
    samples: [{ at: iso(mins("11:34")), swap_mb: 1024, mem_avail_mb: 315, in_backup_hour: true, missing_neighbour: "before" }],
  });
  assert.equal(r.line_650.fired, false);
  assert.equal(r.line_650.floor_mb, 450, "58 minutes over the line is an ordinary hour, not a step");
  assert.deepEqual(r.backup_hour, {
    samples: 29, peak_mb: 1024, peak_at: iso(mins("11:34")), mem_avail_at_peak_mb: 315, base_median_mb: 687, difference_mb: 337,
  });
  assert.equal(r.level!.samples, 690, "the hour's 30 are left out");
  assert.equal(r.level!.over_650, 29);
  assert.deepEqual(r.level!.longest_run_650, { samples: 29, from: iso(mins("10:04")), to: iso(mins("11:00")) });
});

test("12-13: two samples at 900 or over outside the hour, and a step of 55 samples — both lines fire", () => {
  const r = restartLines(rows({ spans: [["02:32", "04:20", 663], ["05:14", "05:14", 947], ["05:32", "05:32", 933]] }), DAY);
  assert.equal(r.line_900.fired, true);
  assert.deepEqual(r.line_900.samples.map((s) => [s.at.slice(11, 16), s.swap_mb, s.in_backup_hour, s.missing_neighbour]), [
    ["05:14", 947, false, null],
    ["05:32", 933, false, null],
  ]);
  assert.deepEqual(r.line_650, { fired: true, floor_mb: 663, at: iso(mins("04:02")) }, "the first instant with 90 minutes behind it");
  assert.equal(r.level!.longest_run_650!.samples, 55);
});

test("the 900 line inside the hour: two running fire; two with one missing between them do not, and both say so", () => {
  const two = restartLines(rows({ spans: [["11:30", "11:32", 900]] }), DAY).line_900;
  assert.deepEqual([two.fired, two.n], [true, 2]);
  const apart = restartLines(rows({ spans: [["11:30", "11:34", 950]], missing: ["11:32"] }), DAY).line_900;
  assert.equal(apart.fired, false);
  assert.deepEqual(apart.samples.map((s) => s.missing_neighbour), ["after", "before"]);
  const alone = restartLines(rows({ spans: [["11:34", "11:34", 950]], missing: ["11:32", "11:36"] }), DAY).line_900;
  assert.equal(alone.samples[0]!.missing_neighbour, "both");
});

test("the lines are reached at 900 and at 650, and the hour is 11:10 to 12:10, its end out", () => {
  const at = (hhmm: string, mb: number) => restartLines(rows({ spans: [[hhmm, hhmm, mb]] }), DAY).line_900;
  assert.equal(at("05:00", 899).n, 0);
  assert.equal(at("05:00", 900).fired, true);
  assert.deepEqual([at("11:08", 900).fired, at("11:10", 900).fired, at("12:08", 900).fired, at("12:10", 900).fired], [true, false, false, true]);
  assert.equal(restartLines(rows({ level: 649 }), DAY).line_650.fired, false);
  assert.deepEqual(restartLines(rows({ level: 650 }), DAY).line_650, { fired: true, floor_mb: 650, at: iso(70) },
    "36 samples is the least a window may hold");
});

test("the 90 minutes are closed at both ends: a low sample exactly 90 minutes back still counts", () => {
  // 45 samples over the line span 88 minutes; the 46th, 90 minutes back, is low.
  assert.equal(restartLines(rows({ spans: [["02:00", "03:28", 800]] }), DAY).line_650.floor_mb, 450);
  assert.equal(restartLines(rows({ spans: [["02:00", "03:30", 800]] }), DAY).line_650.floor_mb, 800);
});

test("a hole: 35 samples in 90 minutes are not judged, 36 are, and samples either side of a long one are not a step", () => {
  const step: [string, string, number][] = [["02:00", "03:30", 800]];
  assert.equal(restartLines(rows({ spans: step, missing: span(11, "02:10") }), DAY).line_650.floor_mb, 450);
  assert.equal(restartLines(rows({ spans: step, missing: span(10, "02:10") }), DAY).line_650.floor_mb, 800);
  const quiet = restartLines(rows({ to: 60 }), DAY);
  assert.deepEqual(quiet.line_650, { fired: false, floor_mb: null, at: null }, "31 samples: nothing to judge");
  // A run does not reach over a hole.
  const run = restartLines(rows({ spans: [["02:00", "03:00", 700]], missing: span(5, "02:30") }), DAY).level!.longest_run_650!;
  assert.deepEqual([run.samples, run.from.slice(11, 16)], [15, "02:00"]);
});

test("the backup hour is null unless it and the half hour before it are there", () => {
  assert.equal(restartLines(rows({ missing: span(6, "11:20") }), DAY).backup_hour, null, "24 samples");
  assert.equal(restartLines(rows({ missing: span(5, "11:20") }), DAY).backup_hour!.samples, 25);
  assert.equal(restartLines(rows({ missing: span(15, "10:40") }), DAY).backup_hour, null, "nothing to measure it against");
  const cut = { from: DAY.from, to: "2026-12-23T11:40:00.000Z" };
  assert.equal(restartLines(rows({}), cut).backup_hour, null, "the window ends inside it");
});

test("only the window's instants are judged, and the 90 minutes before it are read", () => {
  const w = { from: "2026-12-22T21:00:00.000Z", to: "2026-12-23T21:00:00.000Z" };
  const before = -180; // 21:00 the evening before
  // A step from 19:40 to 21:20: its first whole 90 minutes end at 21:10, inside the window.
  const step = restartLines(rows({ from: -360, spans: [[before - 80, before + 20, 700]] }), w);
  assert.deepEqual(step.line_650, { fired: true, floor_mb: 700, at: iso(before + 10) });
  // The same step an hour earlier is over before the window opens: the day before's.
  const old = restartLines(rows({ from: -360, spans: [[before - 140, before - 40, 1000]] }), w);
  assert.equal(old.line_650.fired, false);
  assert.equal(old.line_900.n, 0);
  assert.equal(old.level!.samples, 690);
  assert.equal(restartLines(rows({ spans: [["21:00", "23:00", 1000]] }), w).line_900.n, 0, "and nothing after it");
});

test("the status ticks: each :00 sample against the one four minutes later, a missing one skipped", () => {
  const spans: [string, string, number][] = [["01:04", "01:04", 550], ["02:04", "02:04", 700], ["03:04", "03:04", 350], ["04:04", "04:04", 549]];
  const r = restartLines(rows({ spans, missing: ["05:04", "06:00"] }), DAY).status_ticks;
  assert.deepEqual(r, { n: 22, median_change_mb: 0, up_100: 2, down_100: 1 });
});

test("no rows, and rows with no swap reading, judge nothing", () => {
  const nothing = {
    line_900: { fired: false, n: 0, samples: [] },
    line_650: { fired: false, floor_mb: null, at: null },
    backup_hour: null,
    level: null,
    status_ticks: { n: 0, median_change_mb: null, up_100: 0, down_100: 0 },
  };
  assert.deepEqual(restartLines([], DAY), nothing);
  assert.deepEqual(restartLines(rows({}).map((r) => ({ ...r, swap_used_mb: null })), DAY), nothing);
});

test("a day over the line all day lists 90 samples and counts them all", () => {
  const r = restartLines(rows({ level: 950 }), DAY).line_900;
  assert.deepEqual([r.fired, r.n, r.samples.length], [true, 720, 90]);
});
