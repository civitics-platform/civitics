/**
 * FIX-739 — DB-backed run state for the USASpending bulk pipeline.
 *
 * Replaces the runner-local `packages/data/.usaspending-bulk-state.json`, which
 * was gitignored and died with each ephemeral GHA runner — so every CI dispatch
 * logged "No prior state — first run" and re-ran Full, and delta mode was dead
 * in CI (the exact trap FIX-754 called out for fec_bulk). State now lives in
 * `pipeline_state.usaspending_bulk_state` (JSONB, keyed by category); each DB
 * (local Docker vs Pro) holds its own, so the file's env-keying is unnecessary.
 *
 * Two things per category:
 *   - `baseline`:      the last FULLY-completed archive date. Delta decisions
 *                      read this; it advances only when an entire run finishes
 *                      (a partial run must never seed a delta baseline).
 *   - `runInProgress`: where an unfinished run stands (FIX-1298). It names the
 *                      archives the run reads, the ones it is done with, and a
 *                      cursor: a line number in the reduced file of the archive
 *                      in hand (./reduce.ts). The cursor is good only for a
 *                      reduction of the same archive, size and code version,
 *                      which its `stamp` says. A run whose list of archives
 *                      differs discards the record and starts again; what is
 *                      stored already is then compared and not sent.
 *
 * Until FIX-1298 the record listed the CSV parts already upserted. That kind
 * says nothing about an award's total, so startRun discards it and the log says
 * so, the pre-FIX-1274 `fullInProgress` key with it.
 *
 * Pure decision helpers up top (unit-tested in state.test.ts); thin best-effort
 * DB load/save wrappers + the one-time file→DB lift at the bottom.
 */

import * as fs   from "fs";
import * as path from "path";
import type { BulkCategory } from "./index";

export const USASPENDING_STATE_KEY     = "usaspending_bulk_state";
export const USASPENDING_STATE_VERSION = 1;

/** Last fully-completed archive per category — drives the delta decision. */
export interface CategoryBaseline {
  /** YYYYMMDD of the latest archive processed to completion. */
  lastArchiveDate: string;
  lastRunType:     "full" | "delta";
  lastRunAt:       string;
}

export interface RunCursor {
  archive: string;
  /** The reduction the line number belongs to: `<bytes>:<code version>`. */
  stamp:   string;
  /** Lines of the reduced file done. */
  row:     number;
}

/** Where an unfinished run stands. */
export interface RunProgress {
  kind:      "reduced";
  runType:   "full" | "delta";
  /** The archives of the plan, in order — the run's identity. */
  archives:  string[];
  /** The ones loaded to their end. */
  done:      string[];
  cursor:    RunCursor | null;
  startedAt: string;
  updatedAt: string;
}

export interface CategoryState {
  baseline?:      CategoryBaseline;
  runInProgress?: RunProgress;
}

/** The identity a run is started (or resumed) under. */
export interface RunIdentity {
  runType:  "full" | "delta";
  archives: string[];
}

export interface UsaSpendingBulkState {
  version:     number;
  contracts?:  CategoryState;
  assistance?: CategoryState;
}

export function createEmptyState(): UsaSpendingBulkState {
  return { version: USASPENDING_STATE_VERSION };
}

/**
 * Shape-validate a raw pipeline_state.value. Returns null on anything that
 * isn't a v1 state — including a future version bump, which must not be
 * half-understood by v1 code (falls back to a fresh Full, heavy but safe).
 */
export function parseState(value: unknown): UsaSpendingBulkState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v["version"] !== USASPENDING_STATE_VERSION) return null;
  return v as unknown as UsaSpendingBulkState;
}

/** The completed-baseline used for delta decisions. null → run Full. */
export function getBaseline(
  state:    UsaSpendingBulkState,
  category: BulkCategory,
): CategoryBaseline | null {
  return state[category]?.baseline ?? null;
}

function ensureCategory(
  state:    UsaSpendingBulkState,
  category: BulkCategory,
): CategoryState {
  let cat = state[category];
  if (!cat) { cat = {}; state[category] = cat; }
  return cat;
}

/** One line on a record a run is about to discard. */
function describeAbandoned(raw: Record<string, unknown>): string {
  if (raw["kind"] === "reduced") {
    const p = raw as unknown as RunProgress;
    return `a ${p.runType} run of ${p.archives.join(" + ")}, ${p.done.length} archive(s) done`;
  }
  const parts = Array.isArray(raw["completedParts"]) ? raw["completedParts"].length : 0;
  return (
    `a per-part record of ${String(raw["archiveName"] || raw["archiveDate"] || "an unnamed archive")} ` +
    `(${parts} CSV part(s)): the old kind, which stored payments and not totals`
  );
}

/**
 * Begin (or resume) a run. A record of the same archives resumes; anything else,
 * the old per-part kind included, is discarded and described, for the log.
 */
export function startRun(
  state:    UsaSpendingBulkState,
  category: BulkCategory,
  id:       RunIdentity,
  nowIso:   string = new Date().toISOString(),
): { resumed: boolean; abandoned: string | null } {
  const cat = ensureCategory(state, category) as CategoryState & { fullInProgress?: Record<string, unknown> };
  const prior = (cat.runInProgress ?? cat.fullInProgress) as unknown as Record<string, unknown> | undefined;
  delete cat.fullInProgress;

  if (
    prior && prior["kind"] === "reduced" && prior["runType"] === id.runType &&
    JSON.stringify(prior["archives"]) === JSON.stringify(id.archives)
  ) {
    const same = prior as unknown as RunProgress;
    same.updatedAt = nowIso;
    return { resumed: same.done.length > 0 || same.cursor !== null, abandoned: null };
  }

  cat.runInProgress = {
    kind: "reduced", runType: id.runType, archives: [...id.archives], done: [], cursor: null,
    startedAt: nowIso, updatedAt: nowIso,
  };
  return { resumed: false, abandoned: prior ? describeAbandoned(prior) : null };
}

export function isArchiveDone(state: UsaSpendingBulkState, category: BulkCategory, archive: string): boolean {
  return state[category]?.runInProgress?.done.includes(archive) ?? false;
}

/** The line to go on from in this archive's reduction. 0 for any other reduction. */
export function cursorFor(state: UsaSpendingBulkState, category: BulkCategory, archive: string, stamp: string): number {
  const c = state[category]?.runInProgress?.cursor;
  return c && c.archive === archive && c.stamp === stamp ? c.row : 0;
}

export function setCursor(
  state:    UsaSpendingBulkState,
  category: BulkCategory,
  cursor:   RunCursor,
  nowIso:   string = new Date().toISOString(),
): void {
  const run = state[category]?.runInProgress;
  if (!run) return;   // defensive — startRun must precede
  run.cursor = cursor;
  run.updatedAt = nowIso;
}

export function markArchiveDone(
  state:    UsaSpendingBulkState,
  category: BulkCategory,
  archive:  string,
  nowIso:   string = new Date().toISOString(),
): void {
  const run = state[category]?.runInProgress;
  if (!run) return;
  if (!run.done.includes(archive)) run.done.push(archive);
  run.cursor = null;
  run.updatedAt = nowIso;
}

/**
 * Every file of the plan is read: clear the run, and move the baseline to
 * `baselineAfter`. null leaves it where it is (--fy: one named year's Full is
 * not a link of the delta chain).
 */
export function completeRun(
  state:         UsaSpendingBulkState,
  category:      BulkCategory,
  runType:       "full" | "delta",
  baselineAfter: string | null,
  nowIso:        string = new Date().toISOString(),
): void {
  const cat = ensureCategory(state, category);
  if (baselineAfter) {
    cat.baseline = { lastArchiveDate: baselineAfter, lastRunType: runType, lastRunAt: nowIso };
  }
  delete cat.runInProgress;
}

/** One-line summary for the loud state log line. */
export function describeState(
  state:    UsaSpendingBulkState,
  category: BulkCategory,
): string {
  const cat = state[category];
  if (!cat || (!cat.baseline && !cat.runInProgress)) return `${category}=fresh`;
  const parts: string[] = [];
  if (cat.baseline) {
    parts.push(`baseline=${cat.baseline.lastArchiveDate}(${cat.baseline.lastRunType})`);
  }
  const run = cat.runInProgress;
  if (run) {
    parts.push(
      run.kind === "reduced"
        ? `run-in-progress=${run.runType} ${run.done.length}/${run.archives.length} archive(s) done` +
          (run.cursor ? `, line ${run.cursor.row} of ${run.cursor.archive}` : "")
        : "run-in-progress=an old per-part record",
    );
  }
  return `${category}: ${parts.join(" ")}`;
}

// ---------------------------------------------------------------------------
// Legacy file → DB one-time lift
//
// The old runner-local JSON keyed state under `envs.{supabase-url-host}.{category}`
// (FIX-166) so local and prod progressed independently in one file. Each DB now
// holds its own state, so on migration we lift ONLY the active env's slice into
// `baseline`. The file is read once and never written or deleted again.
// ---------------------------------------------------------------------------

const LEGACY_STATE_FILE = path.join(__dirname, "../../../.usaspending-bulk-state.json");

/** Stable env identifier derived from the active Supabase URL (host + port). No secret in it. */
export function envKey(): string {
  const url = process.env["NEXT_PUBLIC_SUPABASE_URL"];
  if (!url) return "unknown";
  try { return new URL(url).host; } catch { return "unknown"; }
}

/**
 * Read the legacy file's baselines for the active env (or the given host).
 * Falls back to the v1 root shape (`{contracts,assistance}` at the top) and the
 * v0 root shape (a single contracts CategoryState at the root). Returns null
 * when the file is absent or carries nothing for that env. Never writes.
 */
export function readLegacyBaselines(
  filePath: string = LEGACY_STATE_FILE,
  host:     string = envKey(),
): { contracts?: CategoryBaseline; assistance?: CategoryBaseline } | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let raw: any;
  try {
    if (!fs.existsSync(filePath)) return null;
    raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }

  const out: { contracts?: CategoryBaseline; assistance?: CategoryBaseline } = {};
  const toBaseline = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    src: any,
  ): CategoryBaseline | undefined =>
    src?.lastArchiveDate
      ? {
          lastArchiveDate: src.lastArchiveDate,
          lastRunType:     src.lastRunType ?? "full",
          lastRunAt:       src.lastRunAt   ?? new Date().toISOString(),
        }
      : undefined;

  for (const category of ["contracts", "assistance"] as const) {
    const b = toBaseline(raw?.envs?.[host]?.[category]) ?? toBaseline(raw?.[category]);
    if (b) out[category] = b;
  }
  // v0: single contracts state at the root.
  if (!out.contracts) {
    const v0 = toBaseline(raw);
    if (v0) out.contracts = v0;
  }

  return out.contracts || out.assistance ? out : null;
}

// ---------------------------------------------------------------------------
// Thin DB wrappers — best-effort by design. A save failure must never abort the
// pipeline (a stale cursor just reads a few lines again on resume);
// a load failure just means no resume this run.
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** `readOnly`: the legacy lift stays in memory. For a look at the plan before the claim (./work-dir.ts). */
export async function loadState(
  db:   Db,
  opts: { readOnly?: boolean; legacyFile?: string } = {},
): Promise<UsaSpendingBulkState> {
  try {
    const { data, error } = await db
      .from("pipeline_state")
      .select("value")
      .eq("key", USASPENDING_STATE_KEY)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const parsed = parseState(data?.value ?? null);
    if (parsed) return parsed;               // prefer the DB unconditionally
  } catch (err) {
    console.warn(
      `  [usaspending-state] load failed (treating as fresh): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return createEmptyState();
  }

  // DB key absent — one-time lift from the legacy file (active env only).
  const legacy = readLegacyBaselines(opts.legacyFile);
  const state  = createEmptyState();
  if (legacy) {
    if (legacy.contracts)  state.contracts  = { baseline: legacy.contracts };
    if (legacy.assistance) state.assistance = { baseline: legacy.assistance };
    if (opts.readOnly) return state;
    console.info(
      `  [usaspending-state] migrated legacy file state into pipeline_state for env "${envKey()}"`,
    );
    await saveState(db, state);
  }
  return state;
}

/**
 * The contracts stored at USASpending's own record, by key (./records.ts). A list
 * of its own: saveState writes the run's state every few seconds of a load.
 */
export const USASPENDING_RECORDS_KEY = "usaspending_award_records";

export async function loadRecordKeys(db: Db): Promise<Set<string>> {
  const { data, error } = await db.from("pipeline_state").select("value").eq("key", USASPENDING_RECORDS_KEY).maybeSingle();
  if (error) {
    console.warn(`  [usaspending-state] the list of award records was not read (${error.message}): stored ones are left as they are`);
    return new Set();
  }
  const keys = (data?.value as { keys?: unknown } | null)?.keys;
  return new Set(Array.isArray(keys) ? keys.filter((k): k is string => typeof k === "string") : []);
}

export async function saveRecordKeys(db: Db, keys: ReadonlySet<string>): Promise<void> {
  const { error } = await db.from("pipeline_state").upsert(
    { key: USASPENDING_RECORDS_KEY, value: { version: 1, keys: [...keys].sort() }, updated_at: new Date().toISOString() },
    { onConflict: "key" },
  );
  if (error) console.warn(`  [usaspending-state] the list of award records was not saved (continuing): ${error.message}`);
}

export async function saveState(db: Db, state: UsaSpendingBulkState): Promise<void> {
  try {
    const { error } = await db.from("pipeline_state").upsert(
      { key: USASPENDING_STATE_KEY, value: state, updated_at: new Date().toISOString() },
      { onConflict: "key" },
    );
    if (error) throw new Error(error.message);
  } catch (err) {
    console.warn(
      `  [usaspending-state] save failed (continuing): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
