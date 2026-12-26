/**
 * FIX-1497 — the canary's rollup-registry read: direct pg, one retry, and a
 * fallback that is a condition rather than a log line.
 *
 * THE DEFECT. `fetchRollupRegistry()` read `list_scheduled_rollup_pipelines()`
 * through PostgREST as `service_role`, which has no `rolconfig`, so the read ran
 * under `authenticator`'s `statement_timeout=8s`. On any error it logged one
 * `console.warn` and judged `FALLBACK_ROLLUP_PIPELINES` (one entry,
 * `donor_rollup_refresh`) instead of the 55 pipelines prod lists, and the run
 * read as clean on the other 54. cc-390 saw it on the 12-06 14:00Z and the
 * 12-10 05:00Z runs. cc-394 timed the function at about 1.0 s on prod, an eighth
 * of the 8 s, so a timeout is that minute's session or box, not the body.
 *
 * THE SHAPE (cc-401, F1–F5):
 *   - The read goes over direct pg (`withClient(buildDbUrl(), …)`, the FIX-1224
 *     path) under that helper's session `statement_timeout` of 30 s. The caller
 *     supplies it; this file never touches a database.
 *   - An error is retried once, after 5 s. A 0-pipeline answer is an answer,
 *     not an error, and is not retried.
 *   - After that the run still judges the literal (a canary that watches less
 *     beats one that hard-fails) and raises `rollup_registry_fallback`.
 *   - Its tier is `report` the first time and `escalate` when the run before it
 *     carried the same key. One repeat is the bar, not STILL_RED_AFTER_RUNS: a
 *     second night on one pipeline of 55 is a canary that has stopped watching.
 *     The tier is decided here from the previous run's conditions, so
 *     canary-transitions.ts's contract is unchanged. There, report → escalate on
 *     one key is `worsening`, which is what makes the second run's email an
 *     ESCALATE.
 *   - Every run stamps what it read on its meta row as `rollup_registry`.
 *   - FIX-1503: a fallback's stamp also counts the fallback runs in a row and
 *     names the first. At the third, `rollup_registry_unread` says so once: by
 *     then every verdict but the literal's is three runs old, carried from the
 *     last good read (canary-carry.ts).
 *
 * Pure over injected I/O: the read, the sleep and the clock are all parameters,
 * so canary-rollup-registry.test.ts runs with no database and no timer.
 */

import type { Condition, ConditionTier } from "./canary-transitions";

/** The condition a fallback raises. Registered in canary-keys.ts. */
export const KEY_REGISTRY_FALLBACK = "rollup_registry_fallback";

/** FIX-1503 — the condition a third fallback in a row raises. Registered in canary-keys.ts. */
export const KEY_REGISTRY_UNREAD = "rollup_registry_unread";
export const REGISTRY_UNREAD_AFTER_RUNS = 3;

/** One retry, this long after the first error. */
export const REGISTRY_RETRY_AFTER_MS = 5_000;
export const REGISTRY_ATTEMPTS = 2;

/** F4: what the meta row records about the read, on every run. */
export type RegistryStamp = {
  source: "registry" | "fallback_literal";
  /** The pipelines this run judged: the function's count, or the literal's length. */
  pipelines: number;
  /**
   * The SELECT's own milliseconds when the function answered (connect excluded,
   * so it reads beside cc-394's EXPLAIN); the failed attempt's wall time when
   * it did not.
   */
  read_ms: number;
  attempts: number;
  /** FIX-1503 — on a fallback only: the runs in a row that fell back, this one included. */
  fallback_runs?: number;
  /** FIX-1503 — on a fallback only: the start of the first of them. */
  fallback_since?: string;
};

/** One attempt that answered: the function's jsonb and the statement's milliseconds. */
export type RegistryAnswer = { answer: unknown; ms: number };

/** What the previous run's meta row says, as far as this read cares. */
export type PreviousRun = {
  conditions: Condition[] | null;
  rollupRegistry: RegistryStamp | null;
  /** FIX-1503 — when it started, for the hours a carried verdict goes unjudged. */
  startedAt?: string | null;
};

export type RegistryFallback = { tier: ConditionTier; severity: number; detail: string };

export type RegistryRead<R> = {
  /** The mapped answer, or the literal's registry on a fallback. */
  registry: R;
  stamp: RegistryStamp;
  /** DirectRead-style: the last error's text, "0 pipelines", or null when it answered. */
  error: string | null;
  /** The condition to push; null when the registry answered. */
  fallback: RegistryFallback | null;
  /** FIX-1503 — a second condition, from the third fallback in a row; else null. */
  unread: RegistryFallback | null;
};

export type RegistryReadDeps<R> = {
  /** One attempt. Throws on an error; the message becomes the condition's detail. */
  read: () => Promise<RegistryAnswer>;
  /** The function's answer → the registry. Called only when it lists ≥ 1 pipeline. */
  map: (answer: unknown) => R;
  /** The literal's registry. */
  fallback: () => R;
  /** How many pipelines the literal holds: what a fallen-back run judges. */
  literalLength: number;
  previous: PreviousRun | null;
  /** This run's start: what a first fallback stamps as `fallback_since`. */
  now?: Date;
  sleep?: (ms: number) => Promise<void>;
  clock?: () => number;
};

/** How many pipelines the function's answer lists. Anything but an array is 0. */
export function pipelinesIn(answer: unknown): number {
  const list = (answer as { pipelines?: unknown } | null | undefined)?.pipelines;
  return Array.isArray(list) ? list.length : 0;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Read the registry: one retry on an error, and the literal plus a condition if that fails too. */
export async function readRollupRegistry<R>(deps: RegistryReadDeps<R>): Promise<RegistryRead<R>> {
  const sleep = deps.sleep ?? realSleep;
  const clock = deps.clock ?? Date.now;
  let error: string | null = null;
  let answered: RegistryAnswer | null = null;
  let ms = 0;
  let attempts = 0;

  while (attempts < REGISTRY_ATTEMPTS && answered === null) {
    if (attempts > 0) await sleep(REGISTRY_RETRY_AFTER_MS);
    attempts++;
    const t0 = clock();
    try {
      answered = await deps.read();
      ms = answered.ms;
      error = null;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      ms = clock() - t0;
    }
  }

  const listed = answered ? pipelinesIn(answered.answer) : 0;
  if (answered && listed > 0) {
    return {
      registry: deps.map(answered.answer),
      stamp: { source: "registry", pipelines: listed, read_ms: Math.round(ms), attempts },
      error: null,
      fallback: null,
      unread: null,
    };
  }

  const why = error ?? "0 pipelines";
  // A fallback row from before FIX-1503 has no count: it was at least one run.
  const last = deps.previous?.rollupRegistry;
  const streak = last?.source === "fallback_literal" ? last : null;
  const runs = streak ? (streak.fallback_runs ?? 1) + 1 : 1;
  const since = streak?.fallback_since ?? (streak ? deps.previous?.startedAt : null) ?? (deps.now ?? new Date()).toISOString();
  return {
    registry: deps.fallback(),
    stamp: {
      source: "fallback_literal", pipelines: deps.literalLength, read_ms: Math.round(ms), attempts,
      fallback_runs: runs, fallback_since: since,
    },
    error: why,
    fallback: classifyRegistryFallback(why, attempts, deps.literalLength, deps.previous),
    unread: classifyRegistryUnread(runs, since, deps.literalLength),
  };
}

/**
 * FIX-1503 — the registry unread for three runs in a row. `escalate`: by now the
 * canary has not looked at most of what it watches for three days, and
 * `rollup_registry_fallback`, escalating since the second run, reads `unchanged`.
 * Its severity is the count, which never grows by WORSEN_FACTOR from here, so
 * it is said once.
 */
export function classifyRegistryUnread(runs: number, since: string, judged: number): RegistryFallback | null {
  if (runs < REGISTRY_UNREAD_AFTER_RUNS) return null;
  return {
    tier: "escalate",
    severity: runs,
    detail:
      `the rollup registry has not been read for ${runs} runs in a row, since ${since}: only ${judged} rollup ` +
      `pipeline(s) are judged, and every other rollup verdict is carried from the last good read (FIX-1503)`,
  };
}

/**
 * The condition for a fallen-back read.
 *
 * Severity is a constant 1. The tier carries the judgement: a first fallback
 * reports, a repeat escalates, and canary-transitions.ts reads that hardening as
 * `worsening`. A severity that moved with the error text or the count would only
 * add `worsening` noise to an unchanged repeat.
 */
export function classifyRegistryFallback(
  why: string,
  attempts: number,
  judged: number,
  previous: PreviousRun | null,
): RegistryFallback {
  const repeat = (previous?.conditions ?? []).some((c) => c.key === KEY_REGISTRY_FALLBACK);
  const prev = previous?.rollupRegistry ?? null;
  const lastGood = prev && prev.source === "registry" && prev.pipelines > 0 ? prev.pipelines : null;
  return {
    tier: repeat ? "escalate" : "report",
    severity: 1,
    detail:
      `rollup registry read fell back to the ${judged}-entry literal after ${attempts} attempt(s) ` +
      `(${why}): this run judged ${judged} rollup pipeline(s)` +
      (lastGood !== null ? `; the last good read listed ${lastGood}` : "") +
      (repeat ? "; the run before fell back too" : "") +
      " (FIX-1497)",
  };
}

/** The previous meta row's `rollup_registry`, if it holds a readable one. */
export function parseRegistryStamp(v: unknown): RegistryStamp | null {
  if (!v || typeof v !== "object") return null;
  const s = v as Partial<RegistryStamp>;
  if (s.source !== "registry" && s.source !== "fallback_literal") return null;
  if (typeof s.pipelines !== "number") return null;
  return {
    source: s.source,
    pipelines: s.pipelines,
    read_ms: typeof s.read_ms === "number" ? s.read_ms : 0,
    attempts: typeof s.attempts === "number" ? s.attempts : 1,
    ...(typeof s.fallback_runs === "number" ? { fallback_runs: s.fallback_runs } : {}),
    ...(typeof s.fallback_since === "string" ? { fallback_since: s.fallback_since } : {}),
  };
}
