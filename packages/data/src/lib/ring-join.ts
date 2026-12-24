/**
 * FIX-1540 (cc-468) — the ring folder's banks as one series, and what the join
 * can say about itself: how much two banks share, whether they agree, the
 * largest gap, and any span no bank holds.
 *
 * Banks are joined on the sample's `at`, as scripts/ring-backup-hour.mjs joins
 * them: a shared sample is kept once, from the earlier-named bank. Two copies
 * disagree when swap, MemAvailable or io_time_pct differ. A bank's first sample
 * was rated against nothing, so a null io_time_pct beside a number agrees and
 * the rated copy is kept.
 *
 * Pure. No network, no files.
 */

import { MAX_RATE_GAP_S, type SeriesJson, type SeriesRow } from "./box-health-series";

export type Bank = { name: string; rows: SeriesRow[] };

/** From the last sample before it to the first one after it. */
export type Span = { from: string; to: string; seconds: number };

export type RingJoin = {
  banks: number;
  rows: SeriesRow[];
  first_at: string | null;
  last_at: string | null;
  largest_gap: Span | null;
  /** Samples held by more than one bank, once per extra copy. */
  shared: number;
  disagreements: { at: string; kept: string; other: string }[];
  /**
   * Spans between one bank's newest sample and the next one's oldest, over
   * MAX_RATE_GAP_S: the ring had moved on before anybody read it. A gap INSIDE a
   * bank is the sampler's own silence and is not a hole.
   */
  holes: Span[];
};

/** A bank file's text, or null when it is not one. */
export function parseBank(name: string, text: string): Bank | null {
  try {
    const rows = (JSON.parse(text) as Partial<SeriesJson> | null)?.rows;
    if (!Array.isArray(rows) || rows.some((r) => !Number.isFinite(Date.parse(r?.at)))) return null;
    return { name, rows };
  } catch {
    return null;
  }
}

const ms = (r: SeriesRow): number => Date.parse(r.at);
const span = (a: SeriesRow, b: SeriesRow): Span => ({ from: a.at, to: b.at, seconds: (ms(b) - ms(a)) / 1000 });

export function joinBanks(banks: readonly Bank[]): RingJoin {
  const byAt = new Map<string, { row: SeriesRow; bank: string }>();
  const disagreements: RingJoin["disagreements"] = [];
  let shared = 0;
  for (const bank of [...banks].sort((a, b) => a.name.localeCompare(b.name))) {
    for (const row of bank.rows) {
      const kept = byAt.get(row.at);
      if (kept === undefined) {
        byAt.set(row.at, { row, bank: bank.name });
        continue;
      }
      shared++;
      const ioAgrees = kept.row.io_time_pct === null || row.io_time_pct === null || kept.row.io_time_pct === row.io_time_pct;
      if (kept.row.swap_used_mb !== row.swap_used_mb || kept.row.mem_avail_mb !== row.mem_avail_mb || !ioAgrees) {
        disagreements.push({ at: row.at, kept: kept.bank, other: bank.name });
      } else if (kept.row.io_time_pct === null && row.io_time_pct !== null) {
        byAt.set(row.at, { row, bank: bank.name });
      }
    }
  }
  const rows = [...byAt.values()].map((x) => x.row).sort((a, b) => ms(a) - ms(b));

  let largest: Span | null = null;
  for (let i = 1; i < rows.length; i++) {
    const s = span(rows[i - 1]!, rows[i]!);
    if (largest === null || s.seconds > largest.seconds) largest = s;
  }

  const holes: Span[] = [];
  let covered: SeriesRow | null = null;
  const ends = banks
    .filter((b) => b.rows.length > 0)
    .map((b) => {
      const sorted = [...b.rows].sort((x, y) => ms(x) - ms(y));
      return { first: sorted[0]!, last: sorted[sorted.length - 1]! };
    })
    .sort((a, b) => ms(a.first) - ms(b.first));
  for (const e of ends) {
    if (covered !== null && ms(e.first) - ms(covered) > MAX_RATE_GAP_S * 1000) holes.push(span(covered, e.first));
    if (covered === null || ms(e.last) > ms(covered)) covered = e.last;
  }

  return {
    banks: banks.length,
    rows,
    first_at: rows[0]?.at ?? null,
    last_at: rows[rows.length - 1]?.at ?? null,
    largest_gap: largest,
    shared,
    disagreements,
    holes,
  };
}

const length = (s: Span): string => (s.seconds < 3600 ? `${(s.seconds / 60).toFixed(1)} min` : `${(s.seconds / 3600).toFixed(2)} h`);

/** The join, as the lines `data:ring:pull` prints. */
export function joinLines(j: RingJoin): string[] {
  if (j.rows.length === 0) return [`${j.banks} bank(s), no samples`];
  const out = [
    `${j.banks} bank(s) joined: ${j.rows.length} samples, ${j.first_at} → ${j.last_at}`,
    j.largest_gap === null
      ? "largest gap: one sample, nothing to measure"
      : `largest gap: ${length(j.largest_gap)}, ${j.largest_gap.from} → ${j.largest_gap.to}`,
    `shared samples: ${j.shared}, disagreeing: ${j.disagreements.length}`,
  ];
  for (const d of j.disagreements) out.push(`  DISAGREES ${d.at}: ${d.kept} (kept) / ${d.other}`);
  if (j.holes.length === 0) out.push("holes: none");
  for (const h of j.holes) out.push(`HOLE: ${length(h)} in no bank, ${h.from} → ${h.to}`);
  return out;
}
