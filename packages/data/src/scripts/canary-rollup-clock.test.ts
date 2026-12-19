/**
 * FIX-1516 (cc-440, C1) — the canary's rollup line names the clock.
 * Runs via:  tsx --test src/scripts/canary-rollup-clock.test.ts
 *
 * One case per clock_source, and one for an answer with neither key (the body
 * prod runs until the push), which must print exactly what canary-check.ts
 * printed before C1: `legacy()` below is that expression, verbatim.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { onWalkerClock, rollupClockLead, rollupFindingDetail, type RollupLineLike } from "./canary-rollup-clock";

/** canary-check.ts's rollup detail before C1, verbatim. */
function legacy(r: RollupLineLike): string {
  return `rollup ${r.pipeline} last complete ${r.lastCompleteAt ?? "NEVER"}` +
    (r.hoursSinceComplete !== null ? ` (${r.hoursSinceComplete}h ago` : " (") +
    `, cadence ${r.cadenceHours ?? "?"}h from ${r.cadenceSource ?? "?"}` +
    (r.escalates ? `, escalate past ${r.escalateAfterHours}h` : `, report past ${r.reportAfterHours}h`) +
    `)` + (r.sweepInProgress ? " [resumable sweep in flight]" : "");
}
/** canary-check.ts's email line lead before C1, verbatim. */
const legacyLead = (r: RollupLineLike) =>
  `last complete ${r.lastCompleteAt ?? "NEVER"}` + (r.hoursSinceComplete !== null ? ` (${r.hoursSinceComplete}h ago` : " (");

const base: RollupLineLike = {
  pipeline: "congress_vote_rolls",
  lastCompleteAt: "2026-12-17T08:00:00+00:00",
  hoursSinceComplete: 40.5,
  cadenceHours: 24,
  cadenceSource: "registry",
  escalates: false,
  escalateAfterHours: 60,
  reportAfterHours: 36,
  sweepInProgress: false,
};

test("an answer with neither key (the old body) prints exactly as before, in every shape", () => {
  const shapes: RollupLineLike[] = [
    base,
    { ...base, escalates: true },
    { ...base, hoursSinceComplete: null, lastCompleteAt: null },
    { ...base, sweepInProgress: true, cadenceHours: null, cadenceSource: null },
  ];
  for (const r of shapes) {
    assert.equal(onWalkerClock(r), false);
    assert.equal(rollupFindingDetail(r), legacy(r));
    assert.equal(rollupClockLead(r), legacyLead(r));
    assert.equal(rollupFindingDetail({ ...r, clockAt: null, clockSource: null }), legacy(r), "null keys, the mapped old answer");
  }
  assert.equal(rollupFindingDetail(base),
    "rollup congress_vote_rolls last complete 2026-12-17T08:00:00+00:00 (40.5h ago, cadence 24h from registry, report past 36h)");
});

test("clock_source complete: as before", () => {
  const r = { ...base, clockAt: base.lastCompleteAt, clockSource: "complete" };
  assert.equal(rollupFindingDetail(r), legacy(base));
});

test("clock_source held_skip: as before (FIX-1172's restart is not a walker's clock)", () => {
  const r = { ...base, clockAt: "2026-12-18T00:00:00+00:00", clockSource: "held_skip" };
  assert.equal(rollupFindingDetail(r), legacy(base));
});

test("clock_source walker_run: `due <clock_at> (<h>h past, cadence …)`", () => {
  const r = { ...base, clockAt: "2026-12-17T08:30:00+00:00", clockSource: "walker_run", hoursSinceComplete: 37.25 };
  assert.equal(onWalkerClock(r), true);
  assert.equal(rollupFindingDetail(r),
    "rollup congress_vote_rolls due 2026-12-17T08:30:00+00:00 (37.25h past, cadence 24h from registry, report past 36h)");
  assert.equal(rollupClockLead(r), "due 2026-12-17T08:30:00+00:00 (37.25h past");
});

test("clock_source next_due_at: `due <clock_at> (<h>h past, …)`, escalating", () => {
  const r = { ...base, pipeline: "congress_crs_summaries", clockAt: "2026-12-16T00:00:00+00:00", clockSource: "next_due_at",
              hoursSinceComplete: 61, escalates: true };
  assert.equal(rollupFindingDetail(r),
    "rollup congress_crs_summaries due 2026-12-16T00:00:00+00:00 (61h past, cadence 24h from registry, escalate past 60h)");
});

test("a walker's clock_source without a clock_at is read as the old line (tolerant)", () => {
  const r = { ...base, clockAt: null, clockSource: "next_due_at" };
  assert.equal(onWalkerClock(r), false);
  assert.equal(rollupFindingDetail(r), legacy(base));
});
