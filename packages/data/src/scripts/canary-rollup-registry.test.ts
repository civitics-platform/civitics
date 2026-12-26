/**
 * FIX-1497 — the canary's rollup-registry read (cc-401, F5). No database: the
 * read, the sleep and the clock are injected.
 *
 * The cases: an answer → the registry and no condition; an error then an answer
 * → the registry after 2 attempts and no condition; two errors → the literal and
 * the condition with the error in its detail; 0 pipelines → the literal and the
 * condition, not retried; the tier on a first and on a repeated fallback, and
 * that the repeat reaches canary-transitions.ts as `worsening` with its contract
 * unchanged.
 *
 * Runs via:  tsx --test src/scripts/canary-rollup-registry.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  KEY_REGISTRY_FALLBACK,
  KEY_REGISTRY_UNREAD,
  REGISTRY_RETRY_AFTER_MS,
  type PreviousRun,
  type RegistryAnswer,
  type RegistryReadDeps,
  parseRegistryStamp,
  pipelinesIn,
  readRollupRegistry,
} from "./canary-rollup-registry";
import { classifyTransitions, decideAlert, type Condition } from "./canary-transitions";

/** What the function answers, cut to the field the read counts. */
const answerOf = (n: number) => ({ available: true, pipelines: Array.from({ length: n }, (_, i) => ({ pipeline: `p${i}` })), orphans: [] });

type Reg = { from: "map" | "literal"; n: number };
const LITERAL: Reg = { from: "literal", n: 1 };
const NOW = new Date("2026-12-26T11:50:00Z");
/** FIX-1503 — what a first fallback adds to its stamp. */
const FIRST = { fallback_runs: 1, fallback_since: NOW.toISOString() };

/** A scripted read: each step answers or throws, in order. Records the sleeps. */
function harness(steps: Array<RegistryAnswer | Error>, previous: PreviousRun | null = null) {
  const sleeps: number[] = [];
  let calls = 0;
  let t = 0;
  const deps: RegistryReadDeps<Reg> = {
    read: async () => {
      const step = steps[calls++];
      t += 30_000; // a failed attempt's wall time, as the clock sees it
      if (step === undefined) throw new Error("harness: read called more times than scripted");
      if (step instanceof Error) throw step;
      return step;
    },
    map: (answer) => ({ from: "map", n: pipelinesIn(answer) }),
    fallback: () => LITERAL,
    literalLength: 1,
    previous,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    clock: () => t,
    now: NOW,
  };
  return { deps, sleeps, calls: () => calls };
}

const TIMEOUT = new Error("canceling statement due to statement timeout");

test("an answer: the registry, attempts 1, the statement's ms, no condition", async () => {
  const h = harness([{ answer: answerOf(55), ms: 1022 }]);
  const r = await readRollupRegistry(h.deps);
  assert.deepEqual(r.registry, { from: "map", n: 55 });
  assert.deepEqual(r.stamp, { source: "registry", pipelines: 55, read_ms: 1022, attempts: 1 });
  assert.equal(r.error, null);
  assert.equal(r.fallback, null);
  assert.deepEqual(h.sleeps, []);
});

test("an error then an answer: the registry after one 5 s wait, attempts 2, no condition", async () => {
  const h = harness([TIMEOUT, { answer: answerOf(55), ms: 980 }]);
  const r = await readRollupRegistry(h.deps);
  assert.deepEqual(r.registry, { from: "map", n: 55 });
  assert.deepEqual(r.stamp, { source: "registry", pipelines: 55, read_ms: 980, attempts: 2 });
  assert.equal(r.fallback, null);
  assert.deepEqual(h.sleeps, [REGISTRY_RETRY_AFTER_MS]);
  assert.equal(REGISTRY_RETRY_AFTER_MS, 5_000);
});

test("two errors: the literal, and the condition with the last error's text in its detail", async () => {
  const h = harness([new Error("first"), TIMEOUT]);
  const r = await readRollupRegistry(h.deps);
  assert.equal(r.registry, LITERAL);
  assert.equal(h.calls(), 2, "one retry, not more");
  assert.deepEqual(r.stamp, { source: "fallback_literal", pipelines: 1, read_ms: 30_000, attempts: 2, ...FIRST });
  assert.equal(r.error, TIMEOUT.message);
  assert.ok(r.fallback);
  assert.equal(r.fallback.tier, "report", "a first fallback reports");
  assert.match(r.fallback.detail, /canceling statement due to statement timeout/);
  assert.match(r.fallback.detail, /judged 1 rollup pipeline\(s\)/);
  assert.match(r.fallback.detail, /after 2 attempt\(s\)/);
  assert.doesNotMatch(r.fallback.detail, /last good/, "no previous row, so no last good count");
});

test("0 pipelines: the literal and the condition, and an answer is not retried", async () => {
  const h = harness([{ answer: answerOf(0), ms: 900 }]);
  const r = await readRollupRegistry(h.deps);
  assert.equal(r.registry, LITERAL);
  assert.equal(h.calls(), 1);
  assert.deepEqual(h.sleeps, []);
  assert.deepEqual(r.stamp, { source: "fallback_literal", pipelines: 1, read_ms: 900, attempts: 1, ...FIRST });
  assert.equal(r.error, "0 pipelines");
  assert.match(r.fallback!.detail, /\(0 pipelines\)/);
});

test("an answer that is not the function's shape counts as 0 pipelines", async () => {
  for (const answer of [null, {}, { pipelines: "x" }, []]) {
    const r = await readRollupRegistry(harness([{ answer, ms: 1 }]).deps);
    assert.equal(r.stamp.source, "fallback_literal", JSON.stringify(answer));
  }
});

test("the tier: report on a first fallback, escalate when the run before carried the key", async () => {
  const other: Condition = { key: "rollup:donor_rollup_refresh", tier: "report", severity: 30, detail: "x" };
  const before: Condition = { key: KEY_REGISTRY_FALLBACK, tier: "report", severity: 1, detail: "y" };

  const first = await readRollupRegistry(harness([TIMEOUT, TIMEOUT], { conditions: [other], rollupRegistry: null }).deps);
  assert.equal(first.fallback!.tier, "report");

  const unread = await readRollupRegistry(harness([TIMEOUT, TIMEOUT], null).deps);
  assert.equal(unread.fallback!.tier, "report", "no readable previous row reads as a first");

  const repeat = await readRollupRegistry(
    harness([TIMEOUT, TIMEOUT], { conditions: [other, before], rollupRegistry: null }).deps,
  );
  assert.equal(repeat.fallback!.tier, "escalate", "one repeat is the bar");
  assert.match(repeat.fallback!.detail, /the run before fell back too/);
});

test("the detail names the last good count when the previous run's meta row holds one", async () => {
  const good = { source: "registry" as const, pipelines: 55, read_ms: 1022, attempts: 1 };
  const r = await readRollupRegistry(harness([TIMEOUT, TIMEOUT], { conditions: [], rollupRegistry: good }).deps);
  assert.match(r.fallback!.detail, /the last good read listed 55/);

  const fellBack = { source: "fallback_literal" as const, pipelines: 1, read_ms: 30_000, attempts: 2 };
  const r2 = await readRollupRegistry(harness([TIMEOUT, TIMEOUT], { conditions: [], rollupRegistry: fellBack }).deps);
  assert.doesNotMatch(r2.fallback!.detail, /last good/, "a fallen-back row holds no good count");
});

test("the repeat reaches canary-transitions.ts as `worsening` → ESCALATE, its contract unchanged", async () => {
  const one = await readRollupRegistry(harness([TIMEOUT, TIMEOUT], { conditions: [], rollupRegistry: null }).deps);
  const run1: Condition[] = [{ key: KEY_REGISTRY_FALLBACK, ...one.fallback! }];
  const t1 = classifyTransitions(run1, []);
  assert.equal(t1[0]!.kind, "new");
  assert.equal(decideAlert(run1, t1, false).tier, "REPORT");

  const two = await readRollupRegistry(harness([TIMEOUT, TIMEOUT], { conditions: run1, rollupRegistry: null }).deps);
  const run2: Condition[] = [{ key: KEY_REGISTRY_FALLBACK, ...two.fallback! }];
  const t2 = classifyTransitions(run2, run1);
  assert.equal(t2[0]!.kind, "worsening", "report → escalate on one key hardens the tier");
  assert.equal(decideAlert(run2, t2, false).tier, "ESCALATE");

  // A third fallback stays escalating and rides as `unchanged`: no nightly page.
  const three = await readRollupRegistry(harness([TIMEOUT, TIMEOUT], { conditions: run2, rollupRegistry: null }).deps);
  const run3: Condition[] = [{ key: KEY_REGISTRY_FALLBACK, ...three.fallback! }];
  const t3 = classifyTransitions(run3, run2);
  assert.equal(t3[0]!.kind, "unchanged");
  assert.equal(t3[0]!.tier, "escalate");
});

test("FIX-1503: the stamp counts the fallbacks in a row and names the first; a good read ends the count", async () => {
  const after = async (rollupRegistry: PreviousRun["rollupRegistry"], startedAt: string | null = null) =>
    readRollupRegistry(harness([TIMEOUT, TIMEOUT], { conditions: [], rollupRegistry, startedAt }).deps);
  const fell = (more: object) => ({ source: "fallback_literal" as const, pipelines: 1, read_ms: 1, attempts: 2, ...more });
  const since = "2026-12-24T11:50:00.000Z";

  const second = await after(fell({ fallback_runs: 1, fallback_since: since }));
  assert.deepEqual([second.stamp.fallback_runs, second.stamp.fallback_since, second.unread], [2, since, null]);
  const third = await after(fell({ fallback_runs: 2, fallback_since: since }));
  assert.equal(third.stamp.fallback_runs, 3);
  assert.equal(third.unread!.tier, "escalate");
  assert.match(third.unread!.detail, new RegExp(`for 3 runs in a row, since ${since}: only 1 rollup`));

  // A row from before the count: one run at least, since it started.
  const old = await after(fell({}), since);
  assert.deepEqual([old.stamp.fallback_runs, old.stamp.fallback_since], [2, since]);
  const good = await after({ source: "registry", pipelines: 55, read_ms: 1, attempts: 1 });
  assert.deepEqual([good.stamp.fallback_runs, good.stamp.fallback_since], [1, NOW.toISOString()]);

  assert.deepEqual(parseRegistryStamp(third.stamp), third.stamp, "it reads back whole");
});

test("parseRegistryStamp reads a meta row's stamp and refuses anything else", () => {
  assert.deepEqual(parseRegistryStamp({ source: "registry", pipelines: 55, read_ms: 1022, attempts: 1 }), {
    source: "registry", pipelines: 55, read_ms: 1022, attempts: 1,
  });
  for (const bad of [undefined, null, 7, {}, { source: "other", pipelines: 1 }, { source: "registry" }]) {
    assert.equal(parseRegistryStamp(bad), null, JSON.stringify(bad));
  }
});

test("the condition key is stable", () => {
  // A key that changes spelling reads as one condition recovering and another
  // appearing (FIX-1036), which would reset the one-repeat escalation.
  assert.equal(KEY_REGISTRY_FALLBACK, "rollup_registry_fallback");
  assert.equal(KEY_REGISTRY_UNREAD, "rollup_registry_unread");
});
