/**
 * FIX-1533 (cc-488) — one landing of one cycle's individual donations: what it
 * sends, its run state, its cursors, and the sums that go into `landed.json`.
 *
 * `index.ts` opens it once the drop is sorted and compared, hands the three
 * cursored writers what it gives, and says when each stage is done. The
 * checkpoint half is FIX-754's, moved here from `index.ts` so that a test can kill
 * a landing and resume it.
 *
 * THE MODE IS DECIDED ONCE, before the first writer, and kept in the run state
 * with its reason and its base. A whole landing sends the streams as they are. A
 * changed-only one sends the donors that changed since the base, and on each
 * donation route also those with a record to a recipient whose id of ours moved,
 * is new or left (landing-mode.ts). A resumed night takes the state's mode; when
 * that is changed-only and tonight cannot compare with the same base, the landing
 * turns whole and every individual stage starts again.
 *
 * A landing that may not save its state (a scoped run, a drop FEC gave no
 * `Last-Modified` for, or a night another landing's state is pending) holds one
 * in memory alone: the writers then get no cursor, as before, and the record of
 * the landing is still whole.
 */

import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { downloadCacheObjectToDisk } from "@civitics/db/server-storage";
import type { IndivAggregation, IndivCommitteeAggregation, IndivDonorInput, IndivStreamResult } from "./indiv";
import { SMALL_OBJECT_TIMEOUT_MS, aggregateKeyPrefix, sha256OfFile, within } from "./keep-aggregate";
import {
  baseUnusable, countOf, donorsChanged, landedRefusal, movedRecipients, recordsOfDonors, switchRefusal,
  type LandingBase, type UsableBase,
} from "./landing-mode";
import { LANDED_FILE_NAME } from "./landing-record";
import type { AggregateDownloader, LandingShadow } from "./landing-shadow";
import {
  INDIV_WRITER_STAGES,
  countNight,
  createRunState,
  describeCheckpointStats,
  landingModeOf,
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
  type LandingMode,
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
  /** The nightly's run. One started by hand is whole. */
  nightly: boolean;
  /** `readLandingWhole()`, read once a run. */
  forceWhole: boolean;
  /**
   * This run threw away the state of an older drop that had landed in part. The
   * base knows nothing of the rows it wrote: a donor that changed in that drop and
   * changed back in this one compares as unchanged, and is stored as neither.
   */
  replacesPartLanded: boolean;
  /** The cycle's watermark as loaded at the run's start: the drop the base is. */
  landedLastModified: string | null | undefined;
  /** This drop's shadow, started: it has the base, and is told the mode. */
  shadow: Pick<LandingShadow, "base" | "decided">;
}

export interface LandingDeps {
  now?: () => number;
  download?: AggregateDownloader;
  timeoutMs?: number;
}

/** What one writer is handed. `total` is the cursor's, known before it starts. */
export interface Sending<T> { source: AsyncIterable<T>; total: number }

export interface Landing {
  /** The landing's state. The saved one when `saves`, else this process's alone. */
  readonly state: FecBulkRunState;
  readonly saves: boolean;
  readonly mode: LandingMode;
  donors(): Promise<Sending<IndivDonorInput>>;
  toCandidates(): Promise<Sending<IndivAggregation>>;
  /** After `committees`. */
  toCommittees(): Promise<Sending<IndivCommitteeAggregation>>;
  /** The committee map as its writer will be handed it, and the committees this drop names. Before `toCommittees`. */
  committees(map: ReadonlyMap<string, string>, named: Iterable<string>): void;
  /** The stage's cursor hook; undefined when nothing is saved. Call it once, after the stage's `Sending`. */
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

/** `landed.json` beside the base, asked for only once everything else would let the landing be changed-only. */
async function landedOf(base: LandingBase, cycle: string, work: string, deps: LandingDeps): Promise<string | null> {
  const dest = path.join(work, `base-${LANDED_FILE_NAME}`);
  const timeoutMs = deps.timeoutMs ?? SMALL_OBJECT_TIMEOUT_MS;
  const got = await within<boolean | null>(
    timeoutMs,
    (deps.download ?? downloadCacheObjectToDisk)(aggregateKeyPrefix(cycle, base.stamp) + LANDED_FILE_NAME, dest),
    () => null,
  );
  if (got === null) return `no answer from R2 on the base's ${LANDED_FILE_NAME} in ${timeoutMs / 1000} s`;
  if (!got) return `the base has no ${LANDED_FILE_NAME}, or R2 cannot be read`;
  return landedRefusal(JSON.parse(await fs.promises.readFile(dest, "utf8")), base.stamp);
}

interface Decision { reason: string; base: UsableBase | null }
const whole = (reason: string): Decision => ({ reason, base: null });

/** What a landing sends. A base in the answer means changed-only. Never throws: what cannot be told is whole. */
async function decide(result: IndivStreamResult, input: LandingInput, saves: boolean, deps: LandingDeps): Promise<Decision> {
  const { pending, shadow } = input;
  const resumed = pending !== null && landingModeOf(pending) === "changed-only";
  try {
    if (input.isScoped) return whole("a scoped run");
    if (pending && !resumed) return whole(pending.landing_mode_reason ?? "the run state is from before a landing had a mode");
    if (input.forceWhole) return whole("FEC_LANDING_WHOLE is set");
    if (!resumed) {
      const off = await switchRefusal(input.db);
      if (off) return whole(off);
      if (!input.nightly) return whole("the run was started by hand");
      if (input.replacesPartLanded) return whole("an older drop landed in part before this one replaced it");
      if (!saves) return whole("its run state cannot be saved: another landing's is pending, or FEC gave the file no Last-Modified");
    }
    const base = shadow.base();
    if ("none" in base) return whole(`no base to compare with: ${base.none}`);
    const unusable = baseUnusable(base, input.fecHead?.lastModified, input.landedLastModified);
    if (unusable) return whole(unusable);
    if (resumed) {
      // Its `landed.json` was read when the mode was decided, and that landing is over.
      if (base.stamp !== pending.landing_base) return whole(`tonight's base is ${base.stamp}, not ${pending.landing_base}`);
    } else {
      const refused = await landedOf(base, input.cycle, path.dirname(result.mergedFiles.agg.path), deps);
      if (refused) return whole(refused);
    }
    return { reason: resumed ? pending.landing_mode_reason! : `measured from ${base.stamp}`, base: base as UsableBase };
  } catch (err) {
    return whole(`it could not be decided: ${err instanceof Error ? err.message : String(err)}`);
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

  const { base, ...decided } = await decide(result, input, saves, deps);
  const mode: LandingMode = base ? "changed-only" : "whole";
  const turned = !base && landingModeOf(state) === "changed-only";
  const reason = turned ? `begun changed-only from ${state.landing_base}, and turned whole: ${decided.reason}` : decided.reason;
  state.landing_mode = mode;
  state.landing_mode_reason = reason;
  state.landing_base = base?.stamp ?? null;
  input.shadow.decided(mode, reason);
  if (!input.isScoped) console.info(`    [landing-mode] ${mode} — ${reason} (FIX-1533)`);

  let tally: LandingTally;
  if (pending) {
    tally = countNight(state);
    holdInput(tally, "file", file);
    if (turned) {
      // What the changed-only nights sent stands; the rest was never sent. Row 0.
      for (const stage of INDIV_WRITER_STAGES) delete state.stages[stage];
      await saveRunState(db, state);
      console.warn(`    ! [landing-mode] every individual stage of cycle ${cycle} starts again at row 0 (FIX-1533)`);
    }
  } else {
    tally = state.landing_tally = newLandingTally();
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

  // Which records a changed-only stage sends follows from the base, this drop's two
  // files and the ids: the digest its cursor is trusted by, beside the count.
  const sets = new Map<CursoredStage, string>();
  const setOf = (...parts: Array<string | null>): string =>
    crypto.createHash("sha256").update(parts.map((p) => p ?? crypto.randomUUID()).join("\n")).digest("hex");
  const sending = async <T>(stage: CursoredStage, what: string, open: () => AsyncIterable<T>, set: string): Promise<Sending<T>> => {
    const total = await countOf(open());
    sets.set(stage, set);
    console.info(`    [landing-mode] ${stage}: ${total.toLocaleString("en-US")} of ${what} go (FIX-1533)`);
    return { source: open(), total };
  };
  const n = (v: number): string => v.toLocaleString("en-US");
  const movedCandidates = base && movedRecipients(base.recipients.candidates, input.candidates);
  let movedCommittees: ReadonlySet<string> | null = null;
  let committeeIds: string | null = null;

  return {
    state,
    saves,
    mode,

    async donors() {
      const all = { source: result.readDonorInputs(), total: result.stats.donorRows };
      if (!base) return all;
      return sending("donor-entities", `${n(all.total)} donors`, () => donorsChanged(result.readDonorInputs(), base.diff.changedDonors), setOf(base.stamp, file));
    },

    async toCandidates() {
      const all = { source: result.readAggregations(), total: result.stats.candPairs };
      if (!base) return all;
      return sending(
        "indiv-to-candidate", `${n(all.total)} records`,
        () => recordsOfDonors(result.readAggregations(), base.diff.changedDonors, (r) => r.candId, movedCandidates!), setOf(base.stamp, file),
      );
    },

    async toCommittees() {
      const all = { source: result.readCommitteeAggregations(), total: result.stats.cmtePairs };
      if (!base) return all;
      const moved = movedCommittees;
      if (!moved) throw new Error("a changed-only landing was asked for its committee records before it was given their ids");
      return sending(
        "indiv-to-committee", `${n(all.total)} records`,
        () => recordsOfDonors(result.readCommitteeAggregations(), base.diff.changedDonors, (r) => r.cmteId, moved), setOf(base.stamp, file, committeeIds),
      );
    },

    committees(map, named) {
      committeeIds = idsDigest("", [...new Set(named)].map((id) => [id, map.get(id)] as const));
      holdInput(tally, "committees", committeeIds);
      if (base) movedCommittees = movedRecipients(base.recipients.committees, map);
    },

    resume(stage) {
      before.set(stage, tally.rows[stage] ?? { sent: 0, refused: 0 });
      if (!saves) return undefined;
      const throttle = newCheckpointThrottle();
      throttles.set(stage, throttle);
      const set = sets.get(stage);
      return {
        progress: state.stages[stage],
        set,
        onProgress: async (processedRows, totalRows, client, sums) => {
          // The cursor is updated on EVERY chunk — bulkUpsert's every-chunk
          // contract is load-bearing for FIX-754's accounting (decision: throttle
          // the WRITE, never the hook). Only the persist is rate-limited.
          updateStageCursor(state, stage, processedRows, totalRows, set);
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
      // FIX-1533: "a pass that wrote every row" is what its readers take it for, so
      // a changed-only landing leaves the stamp where the last whole one put it.
      if (mode === "whole") await saveCycleStageWatermark(db, cycle, stage, state.fec_last_modified);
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
