/**
 * FIX-1419 — a read that fails is tried again, 5 s and then 15 s later, and a
 * third failure throws the last error as it came.
 *
 * Mon 2026-11-16 23:38:32Z: irs990's run 43980962350 died 10 s in on one
 * statement timeout on one page of `officials`, before any archive. That read
 * left with the officers' name tie (cc-546), so these three cases hold
 * `retryWithBackoff` itself with the delays the read had.
 *
 * No database. The sleeps are injected.
 *
 * Runs via:  tsx --test src/pipelines/irs990/officials-retry.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { retryWithBackoff } from "../utils";

const DELAYS_MS = [5_000, 15_000] as const;
const timeout = (n: number) => new Error(`try ${n}: canceling statement due to statement timeout`);

/** A call that fails its first `failures` times and then answers, and what the retry did around it. */
function failing(failures: number) {
  const seen = { calls: 0, sleeps: [] as number[], told: [] as string[] };
  const run = () =>
    retryWithBackoff(async () => {
      seen.calls++;
      if (seen.calls <= failures) throw timeout(seen.calls);
      return "the page";
    }, {
      delaysMs: DELAYS_MS,
      sleep:    async (ms) => void seen.sleeps.push(ms),
      onRetry:  (attempt, err, waitMs) => void seen.told.push(`${attempt} ${err.message} ${waitMs}`),
    });
  return { seen, run };
}

test("two failures, then an answer: three tries, 5 s and 15 s apart", async () => {
  const { seen, run } = failing(2);
  assert.equal(await run(), "the page");
  assert.deepEqual(seen, {
    calls:  3,
    sleeps: [5_000, 15_000],
    told:   [`1 ${timeout(1).message} 5000`, `2 ${timeout(2).message} 15000`],
  });
});

test("one failure: the second try answers, 5 s later", async () => {
  const { seen, run } = failing(1);
  assert.equal(await run(), "the page");
  assert.deepEqual(seen, { calls: 2, sleeps: [5_000], told: [`1 ${timeout(1).message} 5000`] });
});

test("three failures: the last error is thrown, after 5 s and 15 s, and nothing is tried a fourth time", async () => {
  const { seen, run } = failing(3);
  await assert.rejects(run(), timeout(3));
  assert.deepEqual([seen.calls, seen.sleeps], [3, [5_000, 15_000]]);
});
