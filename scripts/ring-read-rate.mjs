#!/usr/bin/env node
// =============================================================================
// cc-430 Q1 — the off-box ring's /data read rate, from banked ring files.
//
// Reads files only (the `.json` banks `data:box-health:series --hours 30
// --json` writes to ../Claude/civitics/ring/); opens no Postgres connection and
// no network. Banks are joined on the sample's MINUTE (each sample is stamped
// hh:mm:22 every two minutes; two banks that hold the same minute carry the same
// raw counters). Where one bank's copy of a minute has no rates (a bank's first
// sample has none: nothing earlier to rate against) and another's has them,
// the rated copy is kept.
//
//   --span <ISO>..<ISO>   (repeatable) every sample whose minute is in the span,
//                         both ends inclusive by minute: n (samples with a
//                         read_mbps), read_mbps median, p25 and mean (median and
//                         p25 interpolate linearly between the two nearest
//                         samples, as percentile_cont does), the share of
//                         samples over --over, and the bytes read by
//                         counters.disk_read_bytes, last minus first. A counter
//                         that FALLS (a reboot, a device swap) splits the span:
//                         each segment's last minus first is summed, no rate is
//                         taken across the split, and the split count prints.
//                         GB is 10^9 bytes; GiB beside it.
//   --list <ISO>..<ISO>   (repeatable) each sample's instant, read_mbps,
//                         reads_ps and io_time_pct, oldest first.
//   --over <MB/s>         the share's bar (default 1.5).
//   --json                one JSON object instead of the tables.
//
// The device is whatever the probe's counters name (`counters.disk_device`,
// nvme1n1 = /data since 12-11); a span holding two devices prints both.
//
// Run line (from the repo root; the banks named are an example):
//   node scripts/ring-read-rate.mjs ../Claude/civitics/ring/ring-20261216T0527Z.json ../Claude/civitics/ring/ring-20261217T0354Z.json --span 2026-12-16T00:00Z..2026-12-16T05:00Z --list 2026-12-14T19:30Z..2026-12-14T20:30Z
// =============================================================================

import { readFileSync } from "node:fs";

function usage(msg) {
  if (msg) console.error(`[ring-read-rate] ${msg}`);
  console.error("usage: node scripts/ring-read-rate.mjs <bank.json>... [--span <ISO>..<ISO>]... [--list <ISO>..<ISO>]... [--over 1.5] [--json]");
  process.exit(2);
}

/** "2026-12-14T19:30Z" or a full ISO instant → ms, floored to the minute. */
function minuteOf(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) usage(`not an instant: ${iso}`);
  return Math.floor(t / 60000) * 60000;
}

function parseRange(arg) {
  const parts = String(arg ?? "").split("..");
  if (parts.length !== 2) usage(`a range is <ISO>..<ISO>, got: ${arg}`);
  const lo = minuteOf(parts[0]);
  const hi = minuteOf(parts[1]);
  if (hi < lo) usage(`range ends before it starts: ${arg}`);
  return { label: arg, lo, hi };
}

/** Linear interpolation between closest ranks (percentile_cont). */
export function percentileCont(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = (sorted.length - 1) * p;
  const a = Math.floor(idx);
  const b = Math.ceil(idx);
  return sorted[a] + (sorted[b] - sorted[a]) * (idx - a);
}

/** Join the banks' rows on the sample's minute. */
export function joinBanks(banks) {
  const byMin = new Map();
  for (const bank of banks) {
    for (const r of bank.rows ?? []) {
      const m = minuteOf(r.at);
      const have = byMin.get(m);
      if (!have || (have.read_mbps == null && r.read_mbps != null)) byMin.set(m, { ...r, minute: m });
    }
  }
  return [...byMin.values()].sort((x, y) => x.minute - y.minute);
}

/** One span's figures. */
export function spanStats(rows, lo, hi, over) {
  const inSpan = rows.filter((r) => r.minute >= lo && r.minute <= hi);
  const rated = inSpan.filter((r) => typeof r.read_mbps === "number");
  const vals = rated.map((r) => r.read_mbps).sort((a, b) => a - b);
  const mean = vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
  // Bytes by the counter: segments split where the counter falls or the device changes.
  let bytes = 0;
  let splits = 0;
  let segFirst = null;
  let prev = null;
  const devices = new Set();
  for (const r of inSpan) {
    const c = r.counters?.disk_read_bytes;
    const dev = r.counters?.disk_device ?? null;
    if (typeof c !== "number") continue;
    devices.add(dev);
    if (prev === null) {
      segFirst = c;
    } else if (c < prev.c || dev !== prev.dev) {
      bytes += prev.c - segFirst;
      splits += 1;
      segFirst = c;
    }
    prev = { c, dev };
  }
  if (prev !== null) bytes += prev.c - segFirst;
  return {
    n_samples: inSpan.length,
    n: vals.length,
    first_at: inSpan[0]?.at ?? null,
    last_at: inSpan[inSpan.length - 1]?.at ?? null,
    median: percentileCont(vals, 0.5),
    p25: percentileCont(vals, 0.25),
    mean,
    max: vals.length ? vals[vals.length - 1] : null,
    over,
    n_over: vals.filter((v) => v > over).length,
    share_over: vals.length ? vals.filter((v) => v > over).length / vals.length : null,
    read_gb: prev === null ? null : bytes / 1e9,
    read_gib: prev === null ? null : bytes / 2 ** 30,
    counter_splits: splits,
    devices: [...devices],
  };
}

function fmt(v, d = 2) {
  return v == null ? "—" : Number(v).toFixed(d);
}

function main(argv) {
  const files = [];
  const spans = [];
  const lists = [];
  let over = 1.5;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--span") spans.push(parseRange(argv[++i]));
    else if (a === "--list") lists.push(parseRange(argv[++i]));
    else if (a === "--over") {
      over = Number(argv[++i]);
      if (!Number.isFinite(over)) usage("--over needs a number");
    } else if (a === "--json") json = true;
    else if (a.startsWith("--")) usage(`unknown flag ${a}`);
    else files.push(a);
  }
  if (files.length === 0) usage("name at least one bank file");
  const banks = files.map((f) => {
    const j = JSON.parse(readFileSync(f, "utf8"));
    return { file: f, read_at: j.read_at, rows: j.rows ?? [] };
  });
  const rows = joinBanks(banks);
  // Holes: consecutive joined samples more than 6 minutes apart.
  const holes = [];
  for (let i = 1; i < rows.length; i++) {
    const g = (rows[i].minute - rows[i - 1].minute) / 60000;
    if (g > 6) holes.push({ from: rows[i - 1].at, to: rows[i].at, minutes: g });
  }
  const out = {
    banks: banks.map((b) => ({ file: b.file, read_at: b.read_at, n: b.rows.length, first_at: b.rows[0]?.at ?? null, last_at: b.rows[b.rows.length - 1]?.at ?? null })),
    joined: { n: rows.length, first_at: rows[0]?.at ?? null, last_at: rows[rows.length - 1]?.at ?? null, holes_over_6min: holes },
    spans: spans.map((s) => ({ span: s.label, ...spanStats(rows, s.lo, s.hi, over) })),
    lists: lists.map((l) => ({
      list: l.label,
      samples: rows.filter((r) => r.minute >= l.lo && r.minute <= l.hi)
        .map((r) => ({ at: r.at, read_mbps: r.read_mbps, reads_ps: r.reads_ps, io_time_pct: r.io_time_pct })),
    })),
  };
  if (json) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  console.log(`banks: ${out.banks.length}; joined ${out.joined.n} samples ${out.joined.first_at} → ${out.joined.last_at}; holes over 6 min: ${holes.length === 0 ? "none" : holes.map((h) => `${h.from} → ${h.to} (${h.minutes} min)`).join("; ")}`);
  for (const b of out.banks) console.log(`  ${b.file}  read_at ${b.read_at}  n ${b.n}  ${b.first_at} → ${b.last_at}`);
  if (out.spans.length) {
    console.log(`\nspan | n | median | p25 | mean | max | share > ${over} | GB (GiB) | splits | device`);
    for (const s of out.spans) {
      console.log(`${s.span} | ${s.n} | ${fmt(s.median)} | ${fmt(s.p25)} | ${fmt(s.mean)} | ${fmt(s.max)} | ${fmt(s.share_over)} (${s.n_over}) | ${fmt(s.read_gb, 1)} (${fmt(s.read_gib, 1)}) | ${s.counter_splits} | ${s.devices.join(",")}`);
    }
  }
  for (const l of out.lists) {
    console.log(`\nlist ${l.list} (${l.samples.length} samples)\nat | read_mbps | reads_ps | io_time_pct`);
    for (const r of l.samples) console.log(`${r.at} | ${r.read_mbps ?? "—"} | ${r.reads_ps ?? "—"} | ${r.io_time_pct ?? "—"}`);
  }
}

main(process.argv.slice(2));
