/**
 * FIX-1516 (cc-440, C1) — the canary's rollup line names the clock.
 *
 * check_rollup_freshness() measures a pipeline from its newest `complete` row
 * (or a later `prod session held` skip). FIX-1516's file 1
 * (supabase/migrations/20261219003000_fix1516_1_canary_judges_on_what_starts_a_pipeline.sql,
 * moved and pushed by cc-442) judges a walker on its due instant instead, and
 * adds two keys to every answer:
 *   clock_at      the instant the verdict is measured from;
 *   clock_source  complete | held_skip | walker_run | next_due_at.
 * On a walker's clock (walker_run, next_due_at) "last complete … h ago" would
 * name the wrong instant, so the line reads `due <clock_at> (<h>h past, …)`.
 *
 * TOLERANT. Before that push, or after its revert, prod runs the old body,
 * whose answer carries neither key, and every line prints exactly as it did. complete / held_skip
 * print as today too. The condition's key, tier and severity do not change;
 * only the words.
 */

/** check_rollup_freshness's clock_source values that are a walker's clock. */
export const WALKER_CLOCKS: ReadonlySet<string> = new Set(["walker_run", "next_due_at"]);

export interface RollupClockLike {
  lastCompleteAt: string | null;
  hoursSinceComplete: number | null;
  /** FIX-1516 — null or absent on the old body. */
  clockAt?: string | null;
  clockSource?: string | null;
}

export interface RollupLineLike extends RollupClockLike {
  pipeline: string;
  cadenceHours: number | null;
  cadenceSource: string | null;
  escalates: boolean;
  escalateAfterHours: number | null;
  reportAfterHours: number | null;
  sweepInProgress: boolean;
}

/** True when the answer measured this pipeline on a walker's clock. */
export function onWalkerClock(r: RollupClockLike): boolean {
  return r.clockSource != null && WALKER_CLOCKS.has(r.clockSource) && r.clockAt != null;
}

/**
 * The lead of a rollup line, up to the open parenthesis's first clause:
 * `last complete <at> (<h>h ago` today; `due <clock_at> (<h>h past` on a
 * walker's clock.
 */
export function rollupClockLead(r: RollupClockLike): string {
  const h = r.hoursSinceComplete;
  if (onWalkerClock(r)) return `due ${r.clockAt}` + (h !== null ? ` (${h}h past` : " (");
  return `last complete ${r.lastCompleteAt ?? "NEVER"}` + (h !== null ? ` (${h}h ago` : " (");
}

/** The `rollup:<pipeline>` condition's detail. */
export function rollupFindingDetail(r: RollupLineLike): string {
  return (
    `rollup ${r.pipeline} ${rollupClockLead(r)}` +
    `, cadence ${r.cadenceHours ?? "?"}h from ${r.cadenceSource ?? "?"}` +
    (r.escalates ? `, escalate past ${r.escalateAfterHours}h` : `, report past ${r.reportAfterHours}h`) +
    `)` +
    (r.sweepInProgress ? " [resumable sweep in flight]" : "")
  );
}
