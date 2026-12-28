/**
 * FIX-1533 (cc-488) — `landed.json`: what one landing did, kept beside its
 * aggregate once the watermark has moved to it.
 *
 * WHY: a landing that sends only the changed donors trusts that everything else
 * is stored as the kept aggregate says. The aggregate goes to R2 before the first
 * writer, so it proves nothing about the rows; and the watermark moves past a
 * batch the database refused. This says whether the rows landed: every stage
 * finished, nothing refused, no error gone on from, over every night it took.
 *
 * Written by every landing, whole or not. BEST EFFORT, like the keeper: a landing
 * with no record is complete, and the next one is whole.
 */

import * as fs   from "fs";
import * as path from "path";
import { uploadCacheObjectFromDisk } from "@civitics/db/server-storage";
import { aggregateKeyPrefix, aggregateStamp, databaseIsLocal, keepBeside, type AggregateUploader } from "./keep-aggregate";
import {
  TRACKED_STAGES,
  landingModeOf,
  newLandingTally,
  stageIsComplete,
  type CursoredStage,
  type FecBulkRunState,
  type LandingMode,
  type LandingTally,
  type SentRows,
  type TrackedStage,
} from "./run-state";

export const LANDED_FILE_NAME = "landed.json";
/** Bump when the record's shape changes: a landing reads its own version alone. */
export const LANDED_RECORD_VERSION = 1;

export interface LandedRecord extends Pick<LandingTally, "nights" | "counted_from_start" | "stage_errors" | "inputs_moved"> {
  record_version: number;
  cycle: string;
  /** The stamp the aggregate beside it is kept under. */
  drop: string | null;
  fec_last_modified: string;
  mode: LandingMode;
  mode_reason: string | null;
  /** The base's stamp; null for a whole landing. */
  base: string | null;
  started_at: string;
  finished_at: string;
  /** Null for a writer that never ran. */
  rows: Record<CursoredStage, SentRows | null>;
  /** Whether each stage ran to its end, on whichever night. */
  finished: Record<TrackedStage, boolean>;
  github_run_id: string | null;
}

export function landedRecord(state: FecBulkRunState, env: NodeJS.ProcessEnv, nowIso: string): LandedRecord {
  const tally = state.landing_tally ?? newLandingTally(false);
  const rows = (stage: CursoredStage): SentRows | null => tally.rows[stage] ?? null;
  return {
    record_version: LANDED_RECORD_VERSION,
    cycle: state.cycle,
    drop: aggregateStamp(state.fec_last_modified),
    fec_last_modified: state.fec_last_modified,
    mode: landingModeOf(state),
    mode_reason: state.landing_mode_reason ?? null,
    base: state.landing_base ?? null,
    started_at: state.started_at,
    finished_at: nowIso,
    nights: tally.nights,
    counted_from_start: tally.counted_from_start,
    rows: {
      "donor-entities": rows("donor-entities"),
      "indiv-to-candidate": rows("indiv-to-candidate"),
      "indiv-to-committee": rows("indiv-to-committee"),
    },
    finished: Object.fromEntries(TRACKED_STAGES.map((s) => [s, stageIsComplete(state, s)])) as Record<TrackedStage, boolean>,
    stage_errors: tally.stage_errors,
    inputs_moved: tally.inputs_moved,
    github_run_id: env["GITHUB_RUN_ID"] || null,
  };
}

export interface KeepLandedDeps {
  upload?: AggregateUploader;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Put the record beside the drop's aggregate, by way of a file in `dir`. Call it
 * once the watermark is saved. Never throws: a failure is one warning.
 */
export async function keepLanded(state: FecBulkRunState, dir: string, deps: KeepLandedDeps = {}): Promise<LandedRecord | null> {
  const env = deps.env ?? process.env;
  try {
    const record = landedRecord(state, env, new Date().toISOString());
    // The keeper keeps no aggregate in either case, and has said why.
    if (record.drop === null || databaseIsLocal(env)) return null;
    const file = path.join(dir, `${state.cycle}-${LANDED_FILE_NAME}`);
    await fs.promises.writeFile(file, `${JSON.stringify(record, null, 2)}\n`);
    const key = aggregateKeyPrefix(state.cycle, record.drop) + LANDED_FILE_NAME;
    if (!(await keepBeside(key, file, deps.upload ?? uploadCacheObjectFromDisk, deps.timeoutMs))) return null;
    const refused = Object.values(record.rows).reduce((sum, r) => sum + (r?.refused ?? 0), 0);
    const open = TRACKED_STAGES.filter((s) => !record.finished[s]);
    console.info(
      `  ⟳ ${key} kept — ${record.mode}, ${record.nights} night(s), ${refused.toLocaleString("en-US")} row(s) refused, ` +
        `${record.stage_errors.length} stage error(s), ${open.length === 0 ? "every stage finished" : `not finished: ${open.join(", ")}`} (FIX-1533)`,
    );
    return record;
  } catch (err) {
    console.warn(`  ! ${LANDED_FILE_NAME} was not kept: ${err instanceof Error ? err.message : String(err)} — the landing is complete (FIX-1533)`);
    return null;
  }
}
