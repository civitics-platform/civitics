/**
 * The witness: what we store beside what USASpending says (FIX-1298).
 *
 * A stored amount was wrong for years and no run could see it, because every run
 * compared its file with itself. So when a category completes, up to 200 of its
 * awards are read from USASpending's own award record, one a second: the 100
 * largest by stored amount, and 100 by a hash of the key. The reading is printed
 * and kept in the run's metadata. If over 5 % of them are off by over 5 %, the
 * run ends `partial` and says so.
 *
 * An award that could not be read is counted as unread, not as right.
 */

export const WITNESS_AWARDS = 200;
/** An award is off when it differs from theirs by more than this share. */
export const WITNESS_OFF_BY = 0.05;
/** The run is `partial` when more than this share of the awards read is off. */
export const WITNESS_MAX_OFF = 0.05;
const REQUEST_GAP_MS = 1_000;
const REQUEST_TIMEOUT_MS = 30_000;

/** FNV-1a, 32 bits: the same award is drawn on every machine. */
export function hashOf(key: string): number {
  let x = 2166136261;
  for (let i = 0; i < key.length; i++) x = Math.imul(x ^ key.charCodeAt(i), 16777619);
  return x >>> 0;
}

/**
 * Candidates from the reduced files, read once at the end. Four times as many as
 * are asked for: an award can be too large for our agencies list, or left alone.
 */
export class WitnessPicker {
  private largest: Array<{ key: string; rank: number }> = [];
  private drawn:   Array<{ key: string; rank: number }> = [];
  private readonly keep: number;

  constructor(awards: number) {
    this.keep = awards * 4;
  }

  add(key: string, cents: number): void {
    this.put("largest", key, -cents);
    this.put("drawn", key, hashOf(key));
  }

  private put(list: "largest" | "drawn", key: string, rank: number): void {
    const l = this[list];
    if (l.length >= this.keep && rank >= l[this.keep - 1]!.rank) return;
    l.push({ key, rank });
    if (l.length >= this.keep * 2 || l.length === this.keep) {
      l.sort((a, b) => a.rank - b.rank);
      l.length = Math.min(l.length, this.keep);
    }
  }

  keys(): string[] {
    const best = (l: Array<{ key: string; rank: number }>): string[] =>
      [...l].sort((a, b) => a.rank - b.rank).slice(0, this.keep).map((x) => x.key);
    return [...new Set([...best(this.largest), ...best(this.drawn)])];
  }
}

export interface StoredAmount {
  key:   string;
  cents: number;
}

/** Half the largest by stored amount, half by hash; an award is asked for once. */
export function chooseWitnesses(stored: StoredAmount[], awards: number): StoredAmount[] {
  const half = Math.ceil(awards / 2);
  const largest = [...stored].sort((a, b) => b.cents - a.cents || (a.key < b.key ? -1 : 1)).slice(0, half);
  const taken = new Set(largest.map((s) => s.key));
  const drawn = stored
    .filter((s) => !taken.has(s.key))
    .sort((a, b) => hashOf(a.key) - hashOf(b.key))
    .slice(0, awards - largest.length);
  return [...largest, ...drawn];
}

export interface WitnessMiss {
  key:    string;
  ours:   number;
  theirs: number;
}

export interface WitnessReading {
  asked:  number;
  read:   number;
  unread: number;
  /** Within 1 cent. */
  equal:  number;
  /** Within 1 %. */
  within_1_pct: number;
  off:    number;
  /** Over WITNESS_MAX_OFF of the awards read are off. */
  failed: boolean;
  /** The ones that are off, largest difference first, in dollars. */
  misses: WitnessMiss[];
}

export async function readWitness(
  chosen: StoredAmount[],
  deps: { total: (key: string) => Promise<number | null>; sleep: (ms: number) => Promise<void>; nowMs?: () => number },
): Promise<WitnessReading> {
  const now = deps.nowMs ?? Date.now;
  const out: WitnessReading = { asked: chosen.length, read: 0, unread: 0, equal: 0, within_1_pct: 0, off: 0, failed: false, misses: [] };
  for (const s of chosen) {
    const t0 = now();
    const theirs = await deps.total(s.key);
    if (theirs === null) out.unread++;
    else {
      out.read++;
      const apart = Math.abs(s.cents - theirs);
      if (apart <= 1) out.equal++;
      if (apart <= 0.01 * Math.abs(theirs) + 1) out.within_1_pct++;
      if (apart > WITNESS_OFF_BY * Math.abs(theirs) + 1) {
        out.off++;
        out.misses.push({ key: s.key, ours: s.cents / 100, theirs: theirs / 100 });
      }
    }
    await deps.sleep(Math.max(0, REQUEST_GAP_MS - (now() - t0)));
  }
  out.failed = out.read > 0 && out.off / out.read > WITNESS_MAX_OFF;
  out.misses.sort((a, b) => Math.abs(b.ours - b.theirs) - Math.abs(a.ours - a.theirs));
  return out;
}

/** USASpending's own total for one award, in cents. null when it gave none. */
export async function fetchAwardTotal(key: string): Promise<number | null> {
  try {
    const res = await fetch(`https://api.usaspending.gov/api/v2/awards/${encodeURIComponent(key)}/`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const total = ((await res.json()) as { total_obligation?: unknown }).total_obligation;
    return typeof total === "number" ? Math.round(total * 100) : null;
  } catch {
    return null;
  }
}
