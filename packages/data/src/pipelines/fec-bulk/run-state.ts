/**
 * FIX-754 — checkpoint/resume state for the fec_bulk indiv ingest.
 *
 * WHY: the nightly fec-phase job SIGTERMs at its GHA budget on heavy Sundays.
 * Attribution from GHA run 28755577316 (2026-07-05 forced-heavy): the three
 * direct-pg indiv writers alone consumed ~132 of the 150 minutes (donor
 * entities 52m, indiv→candidate 47m, indiv→committee killed 32m in), while
 * download+extract+stream was ~2.3 minutes. A killed run used to restart from
 * zero the next Sunday, so a heavy week's ingest could never complete. This
 * module lets the NEXT nightly resume instead:
 *
 *   - Per-sub-stage completion markers, using the FIX-700 scope.ts stage
 *     vocabulary, so completed upsert stages are skipped (their id maps are
 *     rebuilt via batched direct-pg reads — see writer.ts).
 *   - Intra-stage chunk cursors for the three big direct-pg writers, persisted
 *     after every committed chunk (GHA SIGTERM gives no reliable grace window,
 *     so persistence must be incremental, never a shutdown handler).
 *
 * All resume state lives in pipeline_state under FEC_RUN_STATE_KEY — never a
 * runner-local file. GHA runners are ephemeral; a local state file dies with
 * the runner (the exact FIX-739 USASpending trap).
 *
 * Run identity = (cycle, FEC indiv Last-Modified). Resume is valid only while
 * FEC's current HEAD Last-Modified for the cycle matches the stored state; a
 * new FEC drop discards the state — correctness over saved progress (the
 * weekly drop cadence makes mid-week staleness rare, and the weeknights
 * between drops are ample to finish).
 *
 * Scoped runs (FEC_INDIV_TX_TYPES / FEC_INDIV_STAGES / FEC_INDIV_RECIPIENT_CMTES)
 * never create or consume this state — cursors from a partial slice must not
 * resume into a different scope (mirrors the FIX-701 watermark bypass).
 *
 * Re-streaming on resume is deterministic (same file + same filters ⇒ same map
 * contents and insertion order), but the derived writer rows also depend on DB
 * lookups (officials match index, entity ids) that can churn between nights.
 * Defense: each cursored stage records its merged rows-array length; a rebuilt
 * array of a different length resets that stage's cursor to 0 — the upserts
 * are idempotent, so a reset is merely slower, never wrong.
 *
 * Pure decision helpers up top (unit-testable without a pipeline run, mirrors
 * scope.ts); thin best-effort DB load/save/clear wrappers at the bottom.
 */

import type { Client } from "pg";
import { parseLastModified, type LatestDateRule } from "./util";
import type { IndivStageName } from "./scope";

export const FEC_RUN_STATE_KEY = "fec_bulk_run_state";
export const FEC_RUN_STATE_VERSION = 1;

/** Per-cycle indiv sub-stages tracked in run state (scope.ts vocabulary).
 *  `totals` is deliberately absent — it is end-of-run, not per-cycle, and
 *  always runs on the completing run. */
export const TRACKED_STAGES = [
  "donor-entities",
  "indiv-to-candidate",
  "recipient-entities",
  "indiv-to-committee",
  "independent-expenditures",
] as const satisfies readonly IndivStageName[];
export type TrackedStage = (typeof TRACKED_STAGES)[number];

/** The four indiv writer sub-stages. When ALL are complete, a resumed run can
 *  skip download/extract/stream entirely — only the IE stage, totals, and the
 *  watermark persist remain. */
export const INDIV_WRITER_STAGES = [
  "donor-entities",
  "indiv-to-candidate",
  "recipient-entities",
  "indiv-to-committee",
] as const satisfies readonly TrackedStage[];

/** The three direct-pg writers big enough to need intra-stage cursors. */
export type CursoredStage = "donor-entities" | "indiv-to-candidate" | "indiv-to-committee";

export interface StageProgress {
  status: "in-progress" | "complete";
  /** Rows already processed — absolute offset into the writer's merged rows
   *  array. Cursored stages only. */
  cursor?: number;
  /** Merged rows-array length recorded when the stage first ran. The
   *  defensive check: a rebuilt array of a different length resets the cursor. */
  total_rows?: number;
  /** Which records those rows are, as a digest: a changed-only landing's alone (FIX-1533). */
  set?: string;
}

/** What a landing sends: every row, or the donors that changed since its base (FIX-1533). */
export type LandingMode = "changed-only" | "whole";

/** Rows one writer sent, and of those the rows in batches the database refused. */
export interface SentRows { sent: number; refused: number }

/**
 * What one landing did, summed over its nights (FIX-1533, cc-488). It is saved with
 * the cursor, so a killed night's sums stop exactly where its cursor does.
 */
export interface LandingTally {
  /** Processes that worked on it, the one running included. */
  nights: number;
  /** False when a night before cc-488 landed part of it: what that night lost is not known. */
  counted_from_start: boolean;
  rows: Partial<Record<CursoredStage, SentRows>>;
  /** Errors the run went on from, a stage at a time. */
  stage_errors: Array<{ stage: string; error: string; at: string }>;
  /** Digests of what the rows were made from: the merged files with the candidate ids, and the committee ids. */
  inputs: { file?: string; committees?: string };
  /** A later night's differed, so the rows stored are not all those of the aggregate kept. */
  inputs_moved: boolean;
}

/** Stored at pipeline_state.fec_bulk_run_state. snake_case keys to match the
 *  fec_indiv_watermark JSONB convention. */
export interface FecBulkRunState {
  version: number;
  cycle: string;
  /** RFC1123 Last-Modified of the FEC indiv file this run is ingesting. */
  fec_last_modified: string;
  fec_etag: string | null;
  started_at: string;
  updated_at: string;
  /** How this landing chooses a pair's latest-gift date (FIX-1535). A state
   *  written before the field existed has none, and was landed under `text`. */
  latest_date_rule?: LatestDateRule;
  /** Decided once a landing, before its first writer, and why (FIX-1533). Read it through `landingModeOf`. */
  landing_mode?: LandingMode;
  landing_mode_reason?: string;
  /** The stamp of the kept aggregate a changed-only landing is measured from; null for a whole one. */
  landing_base?: string | null;
  landing_tally?: LandingTally;
  stages: Partial<Record<TrackedStage, StageProgress>>;
}

export function newLandingTally(countedFromStart = true): LandingTally {
  return { nights: 1, counted_from_start: countedFromStart, rows: {}, stage_errors: [], inputs: {}, inputs_moved: false };
}

/** A state with neither field, or with one that names no base, is a whole landing's. */
export function landingModeOf(state: FecBulkRunState): LandingMode {
  return state.landing_mode === "changed-only" && typeof state.landing_base === "string" ? "changed-only" : "whole";
}

/** Another night of the landing `state` belongs to. Its tally is made here when the state is from before there was one. */
export function countNight(state: FecBulkRunState): LandingTally {
  if (state.landing_tally) state.landing_tally.nights++;
  else state.landing_tally = { ...newLandingTally(false), nights: 2 };
  return state.landing_tally;
}

export function createRunState(
  cycle: string,
  fecLastModified: string,
  fecEtag: string | null,
  latestDateRule: LatestDateRule,
  nowIso: string = new Date().toISOString(),
): FecBulkRunState {
  return {
    version: FEC_RUN_STATE_VERSION,
    cycle,
    fec_last_modified: fecLastModified,
    fec_etag: fecEtag,
    started_at: nowIso,
    updated_at: nowIso,
    latest_date_rule: latestDateRule,
    stages: {},
  };
}

/** Shape-validate a raw pipeline_state.value. Returns null on anything that
 *  doesn't look like a v1 run state — including a future version bump, which
 *  must not be half-understood by v1 code. */
export function parseRunState(value: unknown): FecBulkRunState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v["version"] !== FEC_RUN_STATE_VERSION) return null;
  if (typeof v["cycle"] !== "string" || !v["cycle"]) return null;
  if (typeof v["fec_last_modified"] !== "string" || !v["fec_last_modified"]) return null;
  if (!v["stages"] || typeof v["stages"] !== "object" || Array.isArray(v["stages"])) return null;
  return v as unknown as FecBulkRunState;
}

/** Compare two HTTP Last-Modified strings by parsed timestamp (format-tolerant).
 *  Either side unparseable/null ⇒ false. */
export function sameLastModified(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const pa = parseLastModified(a);
  const pb = parseLastModified(b);
  return !!pa && !!pb && pa.getTime() === pb.getTime();
}

export type CycleResumePlan =
  | "none"          // no state pending
  | "other-cycle"   // state pends for a different cycle — leave it alone
  | "resume"        // identity verified, writer work remaining
  | "skip-indiv"    // identity verified, every indiv writer stage complete
  | "stale"         // FEC published a new drop — discard the state
  | "unverifiable"; // FEC HEAD failed — can neither resume nor safely discard

/**
 * Decide what this cycle should do with the pending run state, given the FEC
 * HEAD probe's Last-Modified (null/undefined = HEAD failed). "unverifiable"
 * means: run the cycle fresh WITHOUT checkpointing, keeping the stored state
 * for a later run that can verify it — the markers could hide new data if the
 * file actually changed, but discarding on a transient HEAD failure would
 * throw away real progress.
 */
export function planCycleResume(
  state: FecBulkRunState | null,
  cycle: string,
  probeLastModified: string | null | undefined,
): CycleResumePlan {
  if (!state) return "none";
  if (state.cycle !== cycle) return "other-cycle";
  if (!parseLastModified(probeLastModified)) return "unverifiable";
  if (!sameLastModified(state.fec_last_modified, probeLastModified)) return "stale";
  return allIndivWriterStagesComplete(state) ? "skip-indiv" : "resume";
}

/**
 * The latest-gift date rule a cycle's individual stage runs by, and the log line
 * when a state decided it (FIX-1535). One landing, one rule: a resumed night
 * skips the rows its cursor has passed, so a rule that changed since the first
 * night would leave those on the old one until the next drop. While a state is
 * pending for the cycle its rule holds, and `envRule` waits for the next drop.
 *
 * Ask with the state as it stands when the stage starts: a stale one has been
 * discarded by then. One FEC's HEAD could not verify is still held, and still
 * decides, because a later night resumes it.
 */
export function landingDateRule(
  state: FecBulkRunState | null,
  cycle: string,
  envRule: LatestDateRule,
): { rule: LatestDateRule; log: string | null } {
  if (state?.cycle !== cycle) return { rule: envRule, log: null };
  const rule: LatestDateRule = state.latest_date_rule === "date" ? "date" : "text";
  const named = state.latest_date_rule === undefined ? ", which names none" : "";
  const waits = rule === envRule ? "" : `; FEC_LATEST_DATE_RULE says "${envRule}", which waits for the next drop`;
  return { rule, log: `    ⟳ latest-gift date by the "${rule}" rule, from the run state this landing began with${named}${waits} (FIX-1535)` };
}

export function stageIsComplete(state: FecBulkRunState, stage: TrackedStage): boolean {
  return state.stages[stage]?.status === "complete";
}

export function allIndivWriterStagesComplete(state: FecBulkRunState): boolean {
  return INDIV_WRITER_STAGES.every((s) => stageIsComplete(state, s));
}

export function markStageComplete(state: FecBulkRunState, stage: TrackedStage): void {
  const prev = state.stages[stage];
  state.stages[stage] = { ...(prev ?? {}), status: "complete" };
}

export function updateStageCursor(
  state: FecBulkRunState,
  stage: TrackedStage,
  cursor: number,
  totalRows: number,
  set?: string,
): void {
  state.stages[stage] = { status: "in-progress", cursor, total_rows: totalRows, ...(set !== undefined && { set }) };
}

/**
 * Where should a cursored writer start, given the stored stage progress and
 * the rows array it just rebuilt? The stored cursor is only trusted when the
 * rebuilt array length matches the recorded total (see the header comment on
 * determinism vs DB churn). A mismatch resets to 0 with `reset: true` so the
 * caller can log — idempotent upserts make a reset merely slower, never wrong.
 *
 * A changed-only landing's count can match while its records do not, so there the
 * digest of the set has to match as well (FIX-1533).
 */
export function resolveResumeCursor(
  progress: StageProgress | undefined,
  actualTotalRows: number,
  set?: string,
): { start: number; reset: boolean } {
  const cursor = progress?.cursor ?? 0;
  if (cursor <= 0) return { start: 0, reset: false };
  if (progress?.total_rows !== actualTotalRows || progress.set !== set) return { start: 0, reset: true };
  return { start: Math.min(cursor, actualTotalRows), reset: false };
}

// ---------------------------------------------------------------------------
// FIX-996 — checkpoint cadence + accounting
// ---------------------------------------------------------------------------

/**
 * Minimum gap between two SUCCESSFUL checkpoint persists inside a cursored
 * stage. Below this, a chunk's `onProgress` still fires (bulkUpsert's
 * every-chunk contract is load-bearing for FIX-754's cursor accounting) but the
 * write is skipped.
 *
 * WHY THROTTLE AT ALL: pre-FIX-996 the donor stage issued one synchronous
 * PostgREST upsert per 4,000-row chunk — 210 round-trips for that stage alone,
 * each on the congested path, at the exact moment the DB is saturated by the
 * writes being checkpointed. Measured on prod 2026-08-08, one of those saves
 * consumed the full ~100s gateway cap and then failed
 * (`[fec-resume] failed to persist run state (continuing): upstream request
 * timeout`).
 *
 * WHY 20s IS SAFE: re-done work on resume is bounded by whatever committed
 * inside the window, and every indiv upsert is idempotent on a stable arbiter —
 * the module header's "a reset is merely slower, never wrong" already covers
 * this. At the measured 52-68s per chunk the throttle is currently a no-op
 * (every chunk exceeds the window); it becomes load-bearing exactly when chunks
 * get fast, which is the direction this work is pushing them.
 */
export const CHECKPOINT_MIN_INTERVAL_MS = 20_000;

/** Per-stage checkpoint accounting, logged as one line at stage end (FIX-996).
 *  The 2026-08-03..08-08 investigation had to derive save cadence by hand from
 *  cursor arithmetic because nothing counted; this is that gap closed. */
export interface CheckpointStats {
  /** Persists attempted (i.e. not throttled away). */
  attempted: number;
  /** Persists that landed. */
  saved: number;
  /** Persists that threw and were swallowed by the best-effort contract. */
  failed: number;
  /** Chunks whose persist was skipped by the interval throttle. */
  throttled: number;
}

/** Mutable per-stage checkpoint state: the counters plus the last successful
 *  save time the throttle compares against. */
export interface CheckpointThrottle {
  stats: CheckpointStats;
  /** Epoch ms of the last SUCCESSFUL save. 0 = none yet, so the first call
   *  always persists (a failed save does not start the clock — otherwise a
   *  failure would suppress the retry that follows it). */
  lastSavedAtMs: number;
}

export function newCheckpointThrottle(): CheckpointThrottle {
  return { stats: { attempted: 0, saved: 0, failed: 0, throttled: 0 }, lastSavedAtMs: 0 };
}

/**
 * Should this chunk's cursor actually be written? `force` is stage completion —
 * the last cursor of a stage must always land, or a kill immediately after the
 * final chunk would resume mid-stage and re-do the tail.
 */
export function shouldPersistCheckpoint(
  t: CheckpointThrottle,
  nowMs: number,
  force: boolean,
): boolean {
  if (force) return true;
  return nowMs - t.lastSavedAtMs >= CHECKPOINT_MIN_INTERVAL_MS;
}

/** One-line stage-end summary, e.g. "checkpoint saves: 41 ok / 3 failed / 166 throttled". */
export function describeCheckpointStats(s: CheckpointStats): string {
  return `checkpoint saves: ${s.saved} ok / ${s.failed} failed / ${s.throttled} throttled`;
}

/** One-line summary for the loud RESUMING log lines (orchestrator + pipeline). */
export function describeRunState(state: FecBulkRunState): string {
  const parts = TRACKED_STAGES.map((s) => {
    const p = state.stages[s];
    if (!p) return `${s}=pending`;
    if (p.status === "complete") return `${s}=done`;
    return `${s}=${p.cursor ?? 0}/${p.total_rows ?? "?"}`;
  });
  const mode = landingModeOf(state) === "changed-only" ? ` changed-only from ${state.landing_base}` : "";
  return `cycle=${state.cycle} lm="${state.fec_last_modified}"${mode} ${parts.join(" ")}`;
}

// ---------------------------------------------------------------------------
// Thin DB wrappers — best-effort by design. A state-save failure must never
// abort the pipeline (a stale cursor just re-upserts a few chunks on resume);
// a state-load failure just means no resume this run.
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export async function loadRunState(db: Db): Promise<FecBulkRunState | null> {
  try {
    const { data, error } = await db
      .from("pipeline_state")
      .select("value")
      .eq("key", FEC_RUN_STATE_KEY)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return parseRunState(data?.value ?? null);
  } catch (err) {
    console.warn(
      `    [fec-resume] failed to load run state (treating as none): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }
}

/**
 * FIX-996 — persist the run state. Best-effort by contract: warns, continues,
 * NEVER throws. Returns whether the write landed, purely so the caller can
 * count (see CheckpointStats); ignoring the return value is the same behavior
 * as before.
 *
 * TRANSPORT: when `client` is supplied, the write goes over that live direct-pg
 * connection — the SAME one bulkUpsert is writing chunks on, inside
 * withDirectClient's scope, so no extra connection is opened (210 per-save
 * connections would be worse than the problem). That path carries the raised
 * 90-min SESSION statement_timeout and bypasses PostgREST entirely.
 *
 * FALLBACK: the save sites OUTSIDE the chunk loop — createRunState at stage
 * establishment, completeStage's marker write, and the orchestrator's load —
 * have no writer client in scope, so they pass none and go over PostgREST as
 * before. That path is subject to the service_role 8s statement_timeout and the
 * ~100s gateway cap; it is a handful of calls per run rather than hundreds, so
 * it is left alone deliberately. The fallback is explicit in the signature, not
 * an accident of a missing argument.
 */
export async function saveRunState(
  db: Db,
  state: FecBulkRunState,
  client?: Client | null,
): Promise<boolean> {
  state.updated_at = new Date().toISOString();
  try {
    if (client) {
      // `key` is the PRIMARY KEY of public.pipeline_state (migration 0012), so
      // the bare ON CONFLICT (key) arbiter matches PostgREST's onConflict:"key"
      // resolution exactly.
      await client.query(
        `INSERT INTO public.pipeline_state (key, value, updated_at)
         VALUES ($1, $2::jsonb, $3::timestamptz)
         ON CONFLICT (key) DO UPDATE
           SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
        [FEC_RUN_STATE_KEY, JSON.stringify(state), state.updated_at],
      );
    } else {
      const { error } = await db.from("pipeline_state").upsert(
        { key: FEC_RUN_STATE_KEY, value: state, updated_at: state.updated_at },
        { onConflict: "key" },
      );
      if (error) throw new Error(error.message);
    }
    return true;
  } catch (err) {
    console.warn(
      `    [fec-resume] failed to persist run state (continuing): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return false;
  }
}

// ---------------------------------------------------------------------------
// FIX-957 — per-cycle, per-stage "last pass that ran to COMPLETION" watermarks
// ---------------------------------------------------------------------------

/**
 * WHY A SEPARATE pipeline_state KEY, not `fec_bulk_run_state`.
 *
 * The FIX-957 bullet proposes extending `fec_bulk_run_state` in place, because
 * it already tracks per-cycle, per-stage progress. It cannot hold the
 * watermarks: that row is RESUME state and is deliberately destroyed at exactly
 * the moment a watermark becomes valuable. `clearRunState` DELETEs the whole row
 * when a cycle completes (index.ts, the `runStateCompletedCycle` block), and it
 * is also discarded whenever FEC publishes a new drop (planCycleResume →
 * "stale") or a version bump makes `parseRunState` return null. Storing
 * completion stamps there would erase them on every successful run.
 *
 * Rewriting `clearRunState` into a partial update is worse, not better: a
 * non-null `loadRunState` result is the pipeline's signal that a resume is
 * PENDING, and it drives the FIX-754 self-guard that narrows the indiv cycle
 * set. A residual row kept alive purely to carry watermarks would read as a
 * pending resume forever.
 *
 * So: `fec_bulk_cycle_watermarks`, a sibling durable key, in the same JSONB
 * per-cycle shape as `fec_indiv_watermark`. Append-only in practice — a stamp is
 * only ever advanced forward by a completing stage.
 *
 * WHAT "COMPLETION" MEANS HERE, precisely. The stamp is written at the same
 * call site that marks a stage complete in the run state, which is reached ONLY
 * after that stage's writer returns without throwing. A killed or partial stage
 * never gets there, so a stamp can never claim work that did not finish — which
 * is the entire point, since `max(updated_at)` was rejected for exactly the
 * opposite failure (it marked 1,622,392 of 1,734,219 cycle-2024 rows stale
 * because recent runs were not full passes).
 *
 * DELIBERATE UNDER-CLAIMING, in two places:
 *   1. Scoped runs (FEC_INDIV_TX_TYPES / _STAGES / _RECIPIENT_CMTES) never
 *      stamp — `cycleActiveState` is null by construction on those paths, and a
 *      partial slice must never be readable as "the cycle had a full pass".
 *   2. A run whose FEC HEAD probe failed ("unverifiable") also never stamps: it
 *      runs without checkpoint machinery, so `cycleActiveState` stays null. The
 *      cycle may genuinely have completed and still show no fresh stamp. Both
 *      directions of error are possible for a watermark; only one of them is
 *      safe, and this is it.
 *
 * A stage SKIPPED on resume (`stageIsComplete` short-circuit) is likewise not
 * re-stamped. That is correct rather than incidental: the rows were written by
 * the EARLIER run, under that run's match index, so the earlier run's timestamp
 * is the honest provenance of the binding those rows carry.
 */
export const FEC_CYCLE_WATERMARK_KEY = "fec_bulk_cycle_watermarks";

export interface CycleStageWatermark {
  /** ISO timestamp of the pass that ran this stage to completion. */
  completed_at: string;
  /** RFC1123 Last-Modified of the FEC indiv file that pass ingested — which
   *  DROP the pass covered, not just when it ran. */
  fec_last_modified: string | null;
}

/** `{ "2024": { "indiv-to-candidate": { completed_at, fec_last_modified } } }` */
export type FecCycleWatermarks = Record<string, Partial<Record<TrackedStage, CycleStageWatermark>>>;

/** Shape-validate a raw pipeline_state.value; unknown cycles/stages are dropped
 *  rather than trusted, and a malformed blob degrades to `{}` (no watermark) —
 *  never to a bogus one. */
export function parseCycleWatermarks(value: unknown): FecCycleWatermarks {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: FecCycleWatermarks = {};
  for (const [cycle, stages] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d{4}$/.test(cycle)) continue;
    if (!stages || typeof stages !== "object" || Array.isArray(stages)) continue;
    const kept: Partial<Record<TrackedStage, CycleStageWatermark>> = {};
    for (const stage of TRACKED_STAGES) {
      const raw = (stages as Record<string, unknown>)[stage];
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const r = raw as Record<string, unknown>;
      if (typeof r["completed_at"] !== "string" || !r["completed_at"]) continue;
      kept[stage] = {
        completed_at: r["completed_at"],
        fec_last_modified:
          typeof r["fec_last_modified"] === "string" ? r["fec_last_modified"] : null,
      };
    }
    if (Object.keys(kept).length > 0) out[cycle] = kept;
  }
  return out;
}

/**
 * Merge one stage completion into the watermark map. Pure, and MONOTONIC — an
 * older `completedAt` than the one already stored is refused, so an out-of-order
 * or replayed write can never walk a watermark backwards. Returns a new object;
 * the input is not mutated.
 */
export function stampCycleStage(
  current: FecCycleWatermarks,
  cycle: string,
  stage: TrackedStage,
  completedAt: string,
  fecLastModified: string | null,
): FecCycleWatermarks {
  const existing = current[cycle]?.[stage];
  if (existing && Date.parse(existing.completed_at) >= Date.parse(completedAt)) {
    return current;
  }
  return {
    ...current,
    [cycle]: {
      ...(current[cycle] ?? {}),
      [stage]: { completed_at: completedAt, fec_last_modified: fecLastModified },
    },
  };
}

/**
 * The scalar every audit actually wants: when did this cycle last have a pass
 * that completed EVERY indiv writer stage? MIN across `INDIV_WRITER_STAGES`,
 * because a cycle is only fully re-derived once the slowest of them finished;
 * null when any one of them has never completed.
 *
 * The IE stage is excluded on purpose — it writes `ie_support`/`ie_oppose`, not
 * `donation`, and it is explicitly allowed to fail without failing the cycle
 * ("Stage failure is tolerated"). Folding it in would let a flaky Schedule-E
 * download suppress the donation-side watermark.
 */
export function cycleFullPassAt(
  watermarks: FecCycleWatermarks,
  cycle: string,
): string | null {
  const stages = watermarks[cycle];
  if (!stages) return null;
  let oldest: number | null = null;
  let oldestIso: string | null = null;
  for (const s of INDIV_WRITER_STAGES) {
    const w = stages[s];
    if (!w) return null;
    const t = Date.parse(w.completed_at);
    if (Number.isNaN(t)) return null;
    if (oldest === null || t < oldest) { oldest = t; oldestIso = w.completed_at; }
  }
  return oldestIso;
}

export async function loadCycleWatermarks(db: Db): Promise<FecCycleWatermarks> {
  try {
    const { data, error } = await db
      .from("pipeline_state")
      .select("value")
      .eq("key", FEC_CYCLE_WATERMARK_KEY)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return parseCycleWatermarks(data?.value ?? null);
  } catch (err) {
    console.warn(
      `    [fec-watermark] failed to load cycle watermarks (treating as none): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return {};
  }
}

/**
 * Read-modify-write one stage stamp. Best-effort like `saveRunState` — a failed
 * watermark write must never abort a pipeline that has already done the work.
 * Returns the merged map so the caller can keep an in-memory copy without a
 * second read; on failure it returns the merged map anyway (the DB is behind,
 * not the process).
 *
 * Re-reads before merging rather than trusting a long-lived in-memory copy: the
 * fec phase can run for hours, and a concurrent run's stamp for a DIFFERENT
 * cycle must not be clobbered by this one's write-back.
 */
export async function saveCycleStageWatermark(
  db: Db,
  cycle: string,
  stage: TrackedStage,
  fecLastModified: string | null,
  nowIso: string = new Date().toISOString(),
): Promise<FecCycleWatermarks> {
  const current = await loadCycleWatermarks(db);
  const next = stampCycleStage(current, cycle, stage, nowIso, fecLastModified);
  if (next === current) return current; // monotonic refusal — nothing to write
  try {
    const { error } = await db.from("pipeline_state").upsert(
      { key: FEC_CYCLE_WATERMARK_KEY, value: next, updated_at: nowIso },
      { onConflict: "key" },
    );
    if (error) throw new Error(error.message);
  } catch (err) {
    console.warn(
      `    [fec-watermark] failed to persist ${cycle}/${stage} watermark (continuing): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  return next;
}

export async function clearRunState(db: Db): Promise<void> {
  try {
    const { error } = await db.from("pipeline_state").delete().eq("key", FEC_RUN_STATE_KEY);
    if (error) throw new Error(error.message);
  } catch (err) {
    console.warn(
      `    [fec-resume] failed to clear run state: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
