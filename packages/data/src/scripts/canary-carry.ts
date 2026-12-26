/**
 * FIX-1503 — a run that could not read the rollup registry carries the last
 * verdict on every rollup it could not judge.
 *
 * THE DEFECT (cc-401's finding 1). A fallen-back run judges the 1-entry literal
 * instead of the ~55 pipelines the registry lists (canary-rollup-registry.ts).
 * Every other `rollup:<pipeline>` condition of the run before was simply absent
 * from its row, so canary-transitions.ts read each as `recovered`; the next good
 * run found the still-stale ones absent from the row before it, read each as
 * `new`, and sent an ESCALATE email for conditions that had never changed.
 *
 * THE SHAPE. Absent is not recovered when nobody looked. On a fallback run:
 *   - every `rollup:` condition of the previous run whose pipeline this run has
 *     no verdict for, and every `orphan:` condition (the registry is their only
 *     source), is put back as it stood: key, tier, severity, detail and
 *     unchanged count, plus a `carried` mark. It is neither recovered nor new,
 *     and its unchanged count does not advance;
 *   - a rollup the literal does judge is judged as on any run;
 *   - the next good run compares with what was carried, so only a real change is
 *     a transition. Two fallback runs in a row carry the same verdict through.
 *
 * AGE. A rollup's severity is hours since it completed, so it climbs one an hour
 * by itself, and WORSEN_FACTOR is measured from run to run. Held still for a day,
 * 60 h then reads 108 h on the good run: 1.8x, `worsening`, a false ESCALATE by
 * another road. So the mark keeps the hours that passed unjudged and
 * classifyTransitions() adds them to the baseline: 60 + 24 against 108 is the
 * comparison the run would have made had nobody missed a night. The severity
 * itself stays the number somebody measured.
 *
 * THE RATE CHECK reads the registry too, for one thing: a held or retired
 * pipeline's regression is demoted to `report` (FIX-1315). A fallback run does
 * not know who is held, and `unknown is not held` would escalate it that night
 * alone. rateHoldsFrom() hands it the last run's answer.
 *
 * Pure: the previous row, the judged set and the clock are parameters.
 */

import type { Condition } from "./canary-transitions";
import type { RollupHoldLike } from "./canary-rate";

/** The condition families only the registry can judge. */
const ROLLUP = "rollup:";
const ORPHAN = "orphan:";
const RATE = "rate_regression:";

const HOUR_MS = 3_600_000;

/** Hours from the previous run to this one; 0 when the previous row's start is unreadable. */
function hoursBetween(from: string | null | undefined, to: Date): number {
  const at = from ? Date.parse(from) : NaN;
  return Number.isNaN(at) ? 0 : Math.max(0, (to.getTime() - at) / HOUR_MS);
}

/**
 * The previous run's conditions this fallback run has no answer for, as they
 * stood. `judged` is every pipeline the run DID get a freshness answer for: a
 * literal pipeline whose own read failed is unjudged too.
 */
export function carryUnjudged(input: {
  previous: Condition[] | null;
  previousStartedAt: string | null | undefined;
  judged: Iterable<string>;
  now: Date;
}): Condition[] {
  const judged = new Set(input.judged);
  const gap = hoursBetween(input.previousStartedAt, input.now);
  const out: Condition[] = [];
  for (const c of input.previous ?? []) {
    const rollup = c.key.startsWith(ROLLUP);
    if (!rollup && !c.key.startsWith(ORPHAN)) continue;
    if (rollup && judged.has(c.key.slice(ROLLUP.length))) continue;
    out.push({
      ...c,
      carried: {
        since: c.carried?.since ?? input.now.toISOString(),
        // An orphan's severity is a constant 1: it does not age.
        aged_hours: rollup ? Math.round(((c.carried?.aged_hours ?? 0) + gap) * 10) / 10 : 0,
      },
    });
  }
  return out;
}

/**
 * On a fallback run, the holds behind the previous run's demoted rate
 * regressions, for classifyRateRegressions(). A `report` tier on that key means
 * exactly "held or retired when last read"; an escalating one means neither.
 */
export function rateHoldsFrom(previous: Condition[] | null, judged: Iterable<string>): RollupHoldLike[] {
  const known = new Set(judged);
  return (previous ?? [])
    .filter((c) => c.tier === "report" && c.key.startsWith(RATE))
    .map((c) => c.key.slice(RATE.length))
    .filter((pipeline) => !known.has(pipeline))
    .map((pipeline) => ({
      pipeline,
      held: true,
      retired: false,
      holdReason: "as the last run that read the registry had it",
    }));
}
