/**
 * Snapshot freshness thresholds + the dashboard's staleness cue — FIX-1094.
 *
 * WHY THIS IS A UI DERIVATION AND NOT A SELF-TEST
 *
 * "Is the status snapshot stale?" cannot be answered by a self-test, because the
 * self-tests are computed *inside* the snapshot. Any age a test could measure is
 * the age at write time, which is always ~0. The only place the question is
 * answerable is where the payload is read, so the cue lives on the render side
 * and derives purely from the payload's own timestamp — no new endpoint, no
 * extra read.
 *
 * WHY THIS FILE EXISTS SEPARATELY
 *
 * SNAPSHOT_STALE_MS lived in _lib/status-snapshot.ts, which imports
 * @civitics/db and the whole section-helper module — server-only code that must
 * not be pulled into the client bundle by DashboardClient. These are plain
 * numbers with no imports, so both sides can share them; status-snapshot.ts
 * re-exports STATUS_SNAPSHOT_STALE_MS from here for the two status routes.
 *
 * TWO PAIRS, ONE PER SNAPSHOT (FIX-1411)
 *
 * The two tables the platform-snapshot cron writes no longer share a cadence,
 * so they no longer share a threshold. status_snapshot is written hourly, at
 * :00, by the parent /api/cron/platform-snapshot. platform_usage_snapshot is
 * written every 30 minutes: by the parent at :00 and by
 * /api/cron/platform-snapshot/usage alone at :30. Each reader takes the pair
 * for the table it reads:
 *   - STATUS_*: /api/claude/status/core, /api/claude/status/quality, and the
 *     dashboard's age cue (classifySnapshotAge(…, "status")).
 *   - USAGE_*: /api/platform/usage (USAGE_SNAPSHOT_STALE_MS) and
 *     classifySnapshotAge(…, "usage").
 */

// Tuning history (moved here with the constant):
//   - FIX-297 set 30 min (three 10-min cron cycles).
//   - Prod observation 2026-05-22: GHA */10 cron drifts to 1h-3h35m gaps under
//     scheduler load — 30 min flipped most pageloads to a 30-s live recompute
//     path. Bumped to 4 h (covers 9 of last 10 observed gaps).
//   - FIX-1127 (2026-08-29): back down to 2 h. The 4 h value was never a
//     statement about how stale a snapshot may usefully be — it was pure
//     absorption of GHA's unreliability, and measurement showed GHA was worse
//     than "drift": eight scheduled firings in 51 hours, mean ~6.4 h, shortest
//     gap 3.2 h. That is wholesale skipping, and 4 h was clearing it by luck.
//     The tick now runs on a Vercel cron at */30, which honours its schedule, so
//     the threshold can go back to meaning what it should: ~3 missed ticks plus
//     margin. Re-tune this WITH the cron expression, never independently.
//   - FIX-1411 (2026-12-09, cc-381): the status half moved to hourly — the parent
//     cron at `0 * * * *` runs both halves, `/usage` alone at `30 * * * *` —
//     because its firing lights the :02/:32 swap-in samples (cc-281 read 5;
//     cc-381's bank: medians 555.7 / 582.2 pages/s, 30 of 30 each, 24.3 % of
//     all swap-in in 6.7 % of the samples). Re-tuned with the cron, as above,
//     and split by table: the status pair keeps the same meaning at the new
//     cadence (4 h = three missed hourly ticks plus margin; 150 min = two missed
//     hourly ticks plus half a cycle), the usage pair keeps 2 h / 75 min because
//     its cadence did not move. The revert is the parent back to `*/30`, the
//     `/usage` entry removed, and the status pair back to 2 h / 75 min.
//
// The STALE value is where a READER stops trusting the snapshot. For the usage
// snapshot that means a live recompute (/api/platform/usage, capped at 5 s); for
// the status snapshot it means the row is served flagged `served_stale` — since
// FIX-1120 only a missing row recomputes. Either way it is deliberately generous.
//
// The AGING value is the cue's amber point. Deliberately far below STALE: the
// numbers answer different questions. STALE is "stop trusting this"; AGING is
// "the cron has missed more than one tick and you should know that before you
// read the numbers below as current". Between them the dashboard is still
// serving the snapshot — it just stops implying the data is live. FIX-1127 set
// 75 min at */30 ("two missed 30-min ticks plus half a cycle", so a single late
// tick still renders clean); 45 min before that was "four missed 10-min ticks".

/** status_snapshot, written hourly at :00 (FIX-1411): three missed ticks plus margin. */
export const STATUS_SNAPSHOT_STALE_MS = 4 * 60 * 60 * 1000;
/** status_snapshot: two missed hourly ticks plus half a cycle. */
export const STATUS_SNAPSHOT_AGING_MS = 150 * 60 * 1000;

/** platform_usage_snapshot, written every 30 min (:00 and :30): ~3 missed ticks plus margin. */
export const USAGE_SNAPSHOT_STALE_MS = 2 * 60 * 60 * 1000;
/** platform_usage_snapshot: two missed 30-min ticks plus half a cycle. */
export const USAGE_SNAPSHOT_AGING_MS = 75 * 60 * 1000;

/** Which snapshot table a timestamp came from — each has its own cadence. */
export type SnapshotKind = "status" | "usage";

const PAIRS: Record<SnapshotKind, { agingMs: number; staleMs: number; refresh: string }> = {
  status: { agingMs: STATUS_SNAPSHOT_AGING_MS, staleMs: STATUS_SNAPSHOT_STALE_MS, refresh: "hourly" },
  usage: { agingMs: USAGE_SNAPSHOT_AGING_MS, staleMs: USAGE_SNAPSHOT_STALE_MS, refresh: "30-min" },
};

export type SnapshotFreshness = {
  level: "fresh" | "aging" | "stale";
  ageMs: number;
  /** Null when fresh — the cue renders nothing at all in that state. */
  label: string | null;
};

/** "1h 12m", "45m", "3d 2h" — coarse by design; this is a cue, not a clock. */
export function formatAge(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rem = minutes % 60;
    return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
}

/**
 * Classify a snapshot timestamp against `now`, on the thresholds of the table
 * it came from. `kind` is required: a caller that does not say which snapshot
 * it holds would silently get the other table's cadence.
 *
 * A missing or unparseable timestamp is treated as `stale`, not as `fresh`: the
 * failure mode to avoid is a broken clock reading as a healthy one. A timestamp
 * in the future clamps to age 0 rather than going negative (clock skew between
 * the snapshot writer and the reader is real and is not the user's problem).
 */
export function classifySnapshotAge(
  fetchedAt: string | null | undefined,
  nowMs: number,
  kind: SnapshotKind,
): SnapshotFreshness {
  const pair = PAIRS[kind];
  const parsed = fetchedAt ? new Date(fetchedAt).getTime() : NaN;
  if (!Number.isFinite(parsed)) {
    return { level: "stale", ageMs: 0, label: "snapshot age unknown" };
  }
  const ageMs = Math.max(0, nowMs - parsed);
  if (ageMs >= pair.staleMs) {
    return {
      level: "stale",
      ageMs,
      label: `snapshot ${formatAge(ageMs)} old — the ${pair.refresh} refresh has not landed`,
    };
  }
  if (ageMs >= pair.agingMs) {
    return { level: "aging", ageMs, label: `snapshot ${formatAge(ageMs)} old` };
  }
  return { level: "fresh", ageMs, label: null };
}
