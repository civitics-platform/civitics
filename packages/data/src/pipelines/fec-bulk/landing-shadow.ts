/**
 * FIX-1533, the landing's shadow (cc-471).
 */

import type { OnWritten, StreamedUpsertResult } from "./writer";

// ---------------------------------------------------------------------------
// One stage's count
// ---------------------------------------------------------------------------

/** Misses kept as samples, a stage. */
export const MAX_MISS_SAMPLES = 200;

export type MissClass = "recipient moved" | "unexplained";
export interface MissSample { donor: string; to_id: string | null; class: MissClass }

export interface StageCounts {
  /** Rows the whole landing sent, and rows it would have sent for changed donors alone. */
  sent: number;
  would_send: number;
  /** Rows the statements returned as written; `changed` is the server's own count of the same. */
  written: number;
  changed: number;
  /** Rows written whose donor is not in the changed set: what a changed-only landing would not have sent. */
  missed: { recipient_moved: number; unexplained: number };
  /** The counting failed part way, so `written` and `missed` stop short. */
  partial: boolean;
}

export interface StageWatch {
  onWritten: OnWritten;
  counts(result: StreamedUpsertResult, wouldSend: number): StageCounts;
  samples: MissSample[];
}

/** `movedIds`: our ids on either side of a recipient-map entry that moved or left. */
export function watchStage(changedDonors: ReadonlySet<string>, movedIds: ReadonlySet<string>): StageWatch {
  let written = 0;
  const missed = { recipient_moved: 0, unexplained: 0 };
  const samples: MissSample[] = [];
  return {
    samples,
    onWritten(rows) {
      written += rows.length;
      for (const { donorFingerprint, toId } of rows) {
        if (changedDonors.has(donorFingerprint)) continue;
        const moved = toId !== null && movedIds.has(toId);
        missed[moved ? "recipient_moved" : "unexplained"]++;
        if (samples.length < MAX_MISS_SAMPLES) {
          samples.push({ donor: donorFingerprint, to_id: toId, class: moved ? "recipient moved" : "unexplained" });
        }
      }
    },
    counts: (result, wouldSend) => ({
      sent: result.upserted + result.failed,
      would_send: wouldSend,
      written,
      changed: result.changed,
      missed,
      partial: result.hookFailed,
    }),
  };
}
