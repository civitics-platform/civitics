/**
 * FIX-1533 (cc-488) — one landing of one cycle's individual donations: its run
 * state, its cursors, and the sums that go into `landed.json`.
 *
 * `index.ts` opens it once the drop is sorted, hands the three cursored writers
 * what it gives, and says when each stage is done. The checkpoint half is
 * FIX-754's, moved here from `index.ts` so that a test can kill a landing and
 * resume it.
 *
 * A landing that may not save its state (a scoped run, a drop FEC gave no
 * `Last-Modified` for, or a night another landing's state is pending) holds one
 * in memory alone: the writers then get no cursor, as before, and the record of
 * the landing is still whole.
 */

import * as crypto from "crypto";
import type { IndivStreamResult } from "./indiv";
import { sha256OfFile } from "./keep-aggregate";
import {
  INDIV_WRITER_STAGES,
  countNight,
  createRunState,
  describeCheckpointStats,
  markStageComplete,
  newCheckpointThrottle,
  newLandingTally,
  saveCycleStageWatermark,
  saveRunState,
  shouldPersistCheckpoint,
  stageIsComplete,
  updateStageCursor,
  type CheckpointThrottle,
  type CursoredStage,
  type FecBulkRunState,
  type LandingTally,
  type SentRows,
  type TrackedStage,
} from "./run-state";
import type { FecHead, LatestDateRule } from "./util";
import type { StreamedUpsertResult, WriterResume } from "./writer";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export interface LandingInput {
  db: Db;
  cycle: string;
  /** FEC's HEAD for the zip that was streamed. */
  fecHead: FecHead | null;
  latestDateRule: LatestDateRule;
  isScoped: boolean;
  /** This cycle's own pending state, verified against FEC's file: a resumed night. Null: a new landing. */
  pending: FecBulkRunState | null;
  /** No state is pending for any cycle, so a new landing may save its own in the one slot. */
  slotFree: boolean;
  /** The candidate map as the writer will be handed it. */
  candidates: ReadonlyMap<string, string>;
}

export interface LandingDeps {
  now?: () => number;
}

export interface Landing {
  /** The landing's state. The saved one when `saves`, else this process's alone. */
  readonly state: FecBulkRunState;
  readonly saves: boolean;
  /** The committee map as its writer will be handed it, and the committees this drop names. Before that stage. */
  committees(map: ReadonlyMap<string, string>, named: Iterable<string>): void;
  /** The stage's cursor hook; undefined when nothing is saved. Call it once, as the stage starts. */
  resume(stage: CursoredStage): WriterResume | undefined;
  /** The writer returned: its rows go into the sums. */
  stageDone(stage: CursoredStage, result: StreamedUpsertResult): void;
  /** The stage ran to its end. */
  complete(stage: TrackedStage): Promise<void>;
  /** The individual stage threw, and the run goes on without the rest of it. */
  failed(message: string): Promise<void>;
}

/** Note an error the run goes on from. The caller saves the state, if it is a saved one. */
export function noteStageError(state: FecBulkRunState, stage: string, error: string): void {
  (state.landing_tally ??= newLandingTally(false)).stage_errors.push({ stage, error, at: new Date().toISOString() });
}

/** One digest over ids, whatever order they come in. */
function idsDigest(seed: string, ids: Iterable<readonly [string, string | undefined]>): string {
  const hash = crypto.createHash("sha256").update(seed);
  for (const line of [...ids].map(([fecId, id]) => `${fecId}\t${id ?? ""}\n`).sort()) hash.update(line);
  return hash.digest("hex");
}

/** Hold a night's digest against the landing's first. A digest that could not be made counts as moved. */
function holdInput(tally: LandingTally, which: keyof LandingTally["inputs"], digest: string | null): void {
  const first = (tally.inputs[which] ??= digest ?? undefined);
  if (digest !== null && digest === first) return;
  if (!tally.inputs_moved) {
    console.info(`    ⟳ this night's ${which === "file" ? "records or candidate" : "committee"} ids are not the first night's, so the next landing will be whole (FIX-1533)`);
  }
  tally.inputs_moved = true;
}

/** The two merged files and the candidate ids; null when a file cannot be read. */
async function fileDigest(result: IndivStreamResult, candidates: ReadonlyMap<string, string>): Promise<string | null> {
  try {
    const { agg, meta } = result.mergedFiles;
    return idsDigest(`${await sha256OfFile(agg.path)}\n${await sha256OfFile(meta.path)}\n`, candidates);
  } catch {
    return null;
  }
}

export async function openLanding(result: IndivStreamResult, input: LandingInput, deps: LandingDeps = {}): Promise<Landing> {
  const { db, cycle, pending, fecHead } = input;
  const now = deps.now ?? Date.now;
  const file = await fileDigest(result, input.candidates);

  // FIX-754: establish fresh checkpoint state (resume runs arrive with their own).
  // Requires a verifiable file identity — mirrors the watermark's non-null-LM rule.
  // `slotFree` keeps another cycle's pending state (and the "unverifiable" mode)
  // from being clobbered.
  const saves = !input.isScoped && (pending !== null || (input.slotFree && !!fecHead?.lastModified));
  const state = pending ?? createRunState(cycle, fecHead?.lastModified ?? "", fecHead?.etag ?? null, input.latestDateRule);
  let tally: LandingTally;
  if (pending) {
    tally = countNight(state);
    holdInput(tally, "file", file);
  } else {
    tally = state.landing_tally = newLandingTally();
    state.landing_mode = "whole";
    state.landing_mode_reason = "the changed-only landing is not built";
    state.landing_base = null;
    holdInput(tally, "file", file);
    if (saves) {
      await saveRunState(db, state);
      console.info(`    ⟳ checkpoint state established for cycle ${cycle} (lm="${state.fec_last_modified}") (FIX-754)`);
    }
  }

  // FIX-996: per-stage checkpoint cadence + accounting. The throttle is keyed by
  // stage so each cursored writer gets its own window and its own counters for
  // the stage-end summary.
  const throttles = new Map<CursoredStage, CheckpointThrottle>();
  const before = new Map<CursoredStage, SentRows>();
  const count = (stage: CursoredStage, rows: SentRows): void => {
    const was = before.get(stage) ?? { sent: 0, refused: 0 };
    tally.rows[stage] = { sent: was.sent + rows.sent, refused: was.refused + rows.refused };
  };

  return {
    state,
    saves,

    committees(map, named) {
      holdInput(tally, "committees", idsDigest("", [...new Set(named)].map((id) => [id, map.get(id)] as const)));
    },

    resume(stage) {
      before.set(stage, tally.rows[stage] ?? { sent: 0, refused: 0 });
      if (!saves) return undefined;
      const throttle = newCheckpointThrottle();
      throttles.set(stage, throttle);
      return {
        progress: state.stages[stage],
        onProgress: async (processedRows, totalRows, client, sums) => {
          // The cursor is updated on EVERY chunk — bulkUpsert's every-chunk
          // contract is load-bearing for FIX-754's accounting (decision: throttle
          // the WRITE, never the hook). Only the persist is rate-limited.
          updateStageCursor(state, stage, processedRows, totalRows);
          if (sums) count(stage, sums);
          const stageDone = processedRows >= totalRows;
          if (!shouldPersistCheckpoint(throttle, now(), stageDone)) {
            throttle.stats.throttled++;
            return;
          }
          throttle.stats.attempted++;
          // best-effort — warns, never throws. Rides `client` (the live direct-pg
          // connection) when the writer supplied one.
          const ok = await saveRunState(db, state, client);
          if (ok) {
            throttle.stats.saved++;
            throttle.lastSavedAtMs = now();
          } else {
            throttle.stats.failed++;
          }
        },
      };
    },

    stageDone(stage, r) {
      count(stage, { sent: r.upserted + r.failed, refused: r.failed });
    },

    async complete(stage) {
      markStageComplete(state, stage);
      if (!saves) return;
      await saveRunState(db, state);
      // FIX-957: the durable half. Reached only after the stage's writer returned
      // without throwing, so a killed or partial stage never advances its stamp.
      // See run-state.ts for why this lives under its own pipeline_state key
      // rather than in the (deliberately ephemeral) resume state.
      await saveCycleStageWatermark(db, cycle, stage, state.fec_last_modified);
      // FIX-996: one summary line per cursored stage. The 2026-08-03..08-08
      // investigation had to derive save cadence from cursor arithmetic because
      // nothing counted them.
      const throttle = throttles.get(stage as CursoredStage);
      if (throttle && throttle.stats.attempted > 0) {
        console.info(`    [${stage}] ${describeCheckpointStats(throttle.stats)}`);
      }
    },

    async failed(message) {
      noteStageError(state, INDIV_WRITER_STAGES.find((s) => !stageIsComplete(state, s)) ?? "small-dollar-brackets", message);
      if (saves) await saveRunState(db, state);
    },
  };
}
