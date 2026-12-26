/**
 * FIX-1503 — a fallback run carries the last verdict forward. No database.
 *
 * Each case is a sequence of nights: `night()` builds the conditions the way
 * canary-check.ts's main() does (what the run judged, what it carried, the
 * registry's own conditions), classifies them against the row the night before
 * stored, and stores its own. The last two tests hold main() to that order.
 *
 * Runs via:  tsx --test src/scripts/canary-carry.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { carryUnjudged, rateHoldsFrom } from "./canary-carry";
import { classifyRateRegressions } from "./canary-rate";
import {
  KEY_REGISTRY_FALLBACK,
  KEY_REGISTRY_UNREAD,
  type PreviousRun,
  readRollupRegistry,
} from "./canary-rollup-registry";
import {
  type AlertDecision,
  type Condition,
  type Transition,
  classifyTransitions,
  conditionText,
  decideAlert,
  describeTransitions,
  withUnchangedRuns,
} from "./canary-transitions";

const DAY = 24;
const LITERAL = "donor_rollup_refresh";
const T0 = Date.parse("2026-12-20T11:50:00Z");
const at = (n: number) => new Date(T0 + n * DAY * 3_600_000);

/** A rollup's condition as canary-check.ts pushes it: severity is hours since it completed. */
const rollup = (pipeline: string, hours: number, tier: Condition["tier"] = "escalate"): Condition => ({
  key: `rollup:${pipeline}`, tier, severity: hours, detail: `rollup ${pipeline} last complete (${hours}h ago)`,
});
const orphan = (pipeline: string): Condition => ({ key: `orphan:${pipeline}`, tier: "report", severity: 1, detail: `orphaned watch entry ${pipeline}` });

type Night = { previous: PreviousRun; conditions: Condition[]; transitions: Transition[]; decision: AlertDecision };

/** One run, `n` days after the first. `found` is what the detectors that ran came back with. */
async function night(n: number, last: Night | null, kind: "good" | "fallback", found: Condition[]): Promise<Night> {
  const previous = last?.previous ?? { conditions: null, rollupRegistry: null, startedAt: null };
  const now = at(n);
  const read = await readRollupRegistry({
    read: async () => {
      if (kind === "fallback") throw new Error("canceling statement due to statement timeout");
      return { answer: { pipelines: Array.from({ length: 55 }, () => ({})) }, ms: 1000 };
    },
    map: () => "registry", fallback: () => "literal", literalLength: 1, previous, now, sleep: async () => {},
  });
  const conditions = [...found];
  if (read.fallback) {
    conditions.push(...carryUnjudged({ previous: previous.conditions, previousStartedAt: previous.startedAt, judged: [LITERAL], now }));
    conditions.push({ key: KEY_REGISTRY_FALLBACK, ...read.fallback });
  }
  if (read.unread) conditions.push({ key: KEY_REGISTRY_UNREAD, ...read.unread });
  const transitions = classifyTransitions(conditions, previous.conditions);
  const decision = decideAlert(conditions, transitions, previous.conditions === null);
  const stored = withUnchangedRuns(conditions, transitions);
  // Through JSON, as the meta row goes.
  return {
    previous: JSON.parse(JSON.stringify({ conditions: stored, rollupRegistry: read.stamp, startedAt: now.toISOString() })) as PreviousRun,
    conditions: stored, transitions, decision,
  };
}

const kinds = (r: Night) => Object.fromEntries(r.transitions.map((t) => [t.key, t.kind]));
const kept = (r: Night, key: string) => r.conditions.find((c) => c.key === key);

test("good, fallback, good with a rollup stale throughout: the rollup is never a transition and nothing escalates", async () => {
  const seed = await night(0, null, "good", [rollup("x", 400), orphan("y")]);
  const good = await night(1, seed, "good", [rollup("x", 424), orphan("y")]);
  assert.equal(good.decision.send, false);

  const fell = await night(2, good, "fallback", []);
  assert.deepEqual(kinds(fell), { "rollup:x": "unchanged", "orphan:y": "unchanged", [KEY_REGISTRY_FALLBACK]: "new" });
  assert.equal(fell.decision.tier, "REPORT", "the fallback's own line, not a recovery");

  const back = await night(3, fell, "good", [rollup("x", 472), orphan("y")]);
  assert.deepEqual(kinds(back), { "rollup:x": "unchanged", "orphan:y": "unchanged", [KEY_REGISTRY_FALLBACK]: "recovered" });
  assert.notEqual(back.decision.tier, "ESCALATE", "cc-401's false alarm");

  // The rollups alone would send nothing on either night.
  for (const [r, was] of [[fell, good], [back, fell]] as const) {
    const own = (cs: Condition[] | null) => (cs ?? []).filter((c) => c.key !== KEY_REGISTRY_FALLBACK);
    const ts = classifyTransitions(own(r.conditions), own(was.previous.conditions));
    assert.equal(decideAlert(own(r.conditions), ts, false).send, false);
  }
});

test("a carried condition stands as it stood: tier, severity and count, marked with when it was first carried", async () => {
  const good = await night(1, await night(0, null, "good", [rollup("x", 400)]), "good", [rollup("x", 424)]);
  assert.equal(kept(good, "rollup:x")!.unchangedRuns, 1);
  const fell = await night(2, good, "fallback", []);
  assert.deepEqual(kept(fell, "rollup:x"), {
    ...rollup("x", 424), unchangedRuns: 1, carried: { since: at(2).toISOString(), aged_hours: 24 },
  });
  const back = await night(3, fell, "good", [rollup("x", 472)]);
  assert.equal(kept(back, "rollup:x")!.unchangedRuns, 2, "the count picks up where it stood");
  assert.equal(kept(back, "rollup:x")!.carried, undefined, "a judged condition is not carried");
});

test("a rollup that recovers in between: one recovery, on the good run", async () => {
  const good = await night(0, null, "good", [rollup("x", 400)]);
  const fell = await night(1, good, "fallback", []);
  assert.equal(kinds(fell)["rollup:x"], "unchanged");
  const back = await night(2, fell, "good", []);
  assert.equal(kinds(back)["rollup:x"], "recovered");
  const after = await night(3, back, "good", []);
  assert.deepEqual(kinds(after), {});
});

test("a rollup that goes stale during the fallback: new once, on the good run", async () => {
  const good = await night(0, null, "good", []);
  const fell = await night(1, good, "fallback", []);
  const back = await night(2, fell, "good", [rollup("z", 90)]);
  assert.equal(kinds(back)["rollup:z"], "new");
  assert.equal(back.decision.tier, "ESCALATE");
  const after = await night(3, back, "good", [rollup("z", 114)]);
  assert.equal(kinds(after)["rollup:z"], "unchanged");
  assert.equal(after.decision.send, false);
});

test("a young rollup does not read as worse for the hours nobody looked", async () => {
  // 60 h, a missed night, 108 h: 1.8x from what was measured, 1.29x from where a
  // judged night would have put it. The second is what the good run is told.
  const good = await night(0, null, "good", [rollup("x", 60)]);
  const back = await night(2, await night(1, good, "fallback", []), "good", [rollup("x", 108)]);
  assert.equal(kinds(back)["rollup:x"], "unchanged");
  // A real jump still is one.
  const jump = await night(2, await night(1, good, "fallback", []), "good", [rollup("x", 300)]);
  assert.equal(kinds(jump)["rollup:x"], "worsening");
  // And so is a tier that hardened.
  const r = await night(0, null, "good", [rollup("x", 60, "report")]);
  const hard = await night(2, await night(1, r, "fallback", []), "good", [rollup("x", 108)]);
  assert.equal(kinds(hard)["rollup:x"], "worsening");
});

test("what the literal judges is judged: its recovery shows on the fallback run itself", async () => {
  const good = await night(0, null, "good", [rollup(LITERAL, 100), rollup("x", 400)]);
  const fell = await night(1, good, "fallback", []);
  assert.equal(kinds(fell)[`rollup:${LITERAL}`], "recovered");
  assert.equal(kinds(fell)["rollup:x"], "unchanged");
  const still = await night(1, good, "fallback", [rollup(LITERAL, 124)]);
  assert.equal(kinds(still)[`rollup:${LITERAL}`], "unchanged");
  assert.equal(kept(still, `rollup:${LITERAL}`)!.carried, undefined);
  assert.equal(still.conditions.filter((c) => c.key === `rollup:${LITERAL}`).length, 1);
});

test("three fallbacks: one verdict through all of them, and the third says the registry is unread", async () => {
  const good = await night(0, null, "good", [rollup("x", 60), orphan("y")]);
  const f1 = await night(1, good, "fallback", []);
  const f2 = await night(2, f1, "fallback", []);
  const f3 = await night(3, f2, "fallback", []);
  for (const f of [f1, f2, f3]) {
    assert.equal(kinds(f)["rollup:x"], "unchanged");
    assert.equal(kept(f, "rollup:x")!.severity, 60);
    assert.equal(kept(f, "rollup:x")!.carried!.since, at(1).toISOString(), "since the first of them");
  }
  assert.equal(kept(f3, "rollup:x")!.carried!.aged_hours, 72);
  assert.equal(kept(f3, "orphan:y")!.carried!.aged_hours, 0);

  assert.equal(kept(f1, KEY_REGISTRY_UNREAD), undefined);
  assert.equal(kept(f2, KEY_REGISTRY_UNREAD), undefined);
  const unread = kept(f3, KEY_REGISTRY_UNREAD)!;
  assert.equal(unread.tier, "escalate");
  assert.match(unread.detail, /has not been read for 3 runs in a row, since 2026-12-21T11:50:00\.000Z/);
  assert.equal(kinds(f3)[KEY_REGISTRY_UNREAD], "new");
  assert.equal(f3.decision.tier, "ESCALATE");

  const f4 = await night(4, f3, "fallback", []);
  assert.equal(kinds(f4)[KEY_REGISTRY_UNREAD], "unchanged", "said once, not nightly");
  assert.equal(f4.decision.send, false);
  const back = await night(5, f4, "good", [rollup("x", 180), orphan("y")]);
  assert.deepEqual(kinds(back), {
    "rollup:x": "unchanged", "orphan:y": "unchanged", [KEY_REGISTRY_FALLBACK]: "recovered", [KEY_REGISTRY_UNREAD]: "recovered",
  });
  const again = await night(6, back, "fallback", []);
  assert.equal(kept(again, KEY_REGISTRY_UNREAD), undefined, "a good run resets the count");
});

test("the text names a carried condition as carried, in the email's list and in the run's own lines", async () => {
  const good = await night(0, null, "good", [rollup("x", 400)]);
  const fell = await night(1, good, "fallback", []);
  const line = describeTransitions(fell.transitions).find((l) => l.includes("rollup x"))!;
  assert.match(line, /^ {2}\[CARRIED\] \(escalating\) rollup x .*\[not judged since 2026-12-21T11:50:00\.000Z; the verdict before it is carried\]$/);
  assert.match(conditionText(kept(fell, "rollup:x")!), /the verdict before it is carried\]$/);
  assert.equal(kept(fell, "rollup:x")!.detail, rollup("x", 400).detail, "the stored detail does not grow a note a night");
  assert.equal(conditionText(rollup("x", 1)), rollup("x", 1).detail);
});

test("an escalating carried condition keeps the run red", async () => {
  const fell = await night(1, await night(0, null, "good", [rollup("x", 400)]), "fallback", []);
  assert.ok(fell.conditions.some((c) => c.tier === "escalate" && c.carried));
});

test("nothing readable before a fallback: nothing is carried, and nothing is invented", () => {
  assert.deepEqual(carryUnjudged({ previous: null, previousStartedAt: null, judged: [], now: at(1) }), []);
  const [c] = carryUnjudged({ previous: [rollup("x", 60)], previousStartedAt: null, judged: [], now: at(1) });
  assert.equal(c!.carried!.aged_hours, 0, "no start to measure from");
});

test("only what the registry judges is carried, and a literal pipeline whose own read failed is", () => {
  const vm: Condition = { key: "vm_degraded:t", tier: "escalate", severity: 60, detail: "vm" };
  const keys = (judged: string[]) =>
    carryUnjudged({ previous: [vm, rollup(LITERAL, 90), orphan("y")], previousStartedAt: null, judged, now: at(1) }).map((c) => c.key);
  assert.deepEqual(keys([LITERAL]), ["orphan:y"]);
  assert.deepEqual(keys([]), [`rollup:${LITERAL}`, "orphan:y"]);
});

test("a held pipeline's rate regression stays demoted on a fallback run", () => {
  const prev: Condition[] = [
    { key: "rate_regression:held_one", tier: "report", severity: 2, detail: "" },
    { key: "rate_regression:slow_one", tier: "escalate", severity: 2, detail: "" },
  ];
  const f = [{ pipeline: "held_one" }, { pipeline: "slow_one" }, { pipeline: "first_seen" }];
  const names = (r: ReturnType<typeof classifyRateRegressions<{ pipeline: string }>>) =>
    ({ escalate: r.escalate.map((x) => x.pipeline), report: r.report.map((x) => x.f.pipeline) });
  assert.deepEqual(names(classifyRateRegressions(f, [])), { escalate: ["held_one", "slow_one", "first_seen"], report: [] }, "the false escalation");
  assert.deepEqual(names(classifyRateRegressions(f, rateHoldsFrom(prev, []))), { escalate: ["slow_one", "first_seen"], report: ["held_one"] });
  assert.deepEqual(rateHoldsFrom(prev, ["held_one"]), [], "a pipeline this run read keeps its own answer");
  assert.deepEqual(rateHoldsFrom(null, []), []);
});

const MAIN = fs.readFileSync(path.join(__dirname, "canary-check.ts"), "utf8");
const inOrder = (needles: string[]) => {
  let from = MAIN.indexOf("async function main()");
  for (const n of needles) {
    const i = MAIN.indexOf(n, from);
    assert.ok(i > from, `main() has \`${n}\` after what comes before it`);
    from = i;
  }
};

test("main() carries on a fallback only, before the conditions are read by anything", () => {
  inOrder([
    "const previousRun = await fetchPreviousRun(now);",
    "const registryRead = await fetchRollupRegistry(previousRun, now);",
    "const judged = rollups.map((r) => r.pipeline);",
    "if (registryRead.fallback) {",
    "...carryUnjudged({ previous: previousRun.conditions, previousStartedAt: previousRun.startedAt, judged, now })",
    "if (registryRead.unread) {",
    "const failures   = conditions.filter((c) => c.tier === \"escalate\").map(conditionText);",
    "const transitions = classifyTransitions(conditions, previous);",
  ]);
});

test("main() gives the rate check the last run's holds on a fallback", () => {
  inOrder([
    "registryRead.fallback ? [...rollups, ...rateHoldsFrom(previousRun.conditions, judged)] : rollups",
    "const conditions: Condition[] = [];",
  ]);
});
