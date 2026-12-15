/**
 * FIX-1518 (cc-424) — the status half's start second. The table is the
 * prompt's: each second-of-minute and the wait it must give, at a minute, an
 * hour and a day boundary, on both sides of each.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  STATUS_START_SECOND,
  STATUS_START_WINDOW_END_SECOND,
  msUntilStatusStart,
  waitForStatusStart,
} from "./status-start-second";

const TABLE: Array<[secondOfMinute: number, waitMs: number]> = [
  [0, 2_000],
  [1.999, 1],
  [2, 0],
  [9.999, 0],
  [10, 52_000],
  [36.8, 25_200],
  [59.999, 2_001],
];

// A minute, an hour and a day boundary (UTC). Each is also read one minute
// earlier, so the waits from 10.000 and later run across the boundary itself.
const BOUNDARIES: Array<[label: string, ms: number]> = [
  ["minute 2026-12-15T04:37:00Z", Date.UTC(2026, 11, 15, 4, 37, 0)],
  ["hour 2026-12-15T05:00:00Z", Date.UTC(2026, 11, 15, 5, 0, 0)],
  ["day 2026-12-16T00:00:00Z", Date.UTC(2026, 11, 16, 0, 0, 0)],
];

test("FIX-1518: the two constants are second 2 and second 10", () => {
  assert.equal(STATUS_START_SECOND, 2);
  assert.equal(STATUS_START_WINDOW_END_SECOND, 10);
});

for (const [label, boundary] of BOUNDARIES) {
  for (const minuteStart of [boundary - 60_000, boundary]) {
    test(`FIX-1518: the wait table at the ${label} (minute starting ${new Date(minuteStart).toISOString()})`, () => {
      for (const [sec, want] of TABLE) {
        const now = minuteStart + Math.round(sec * 1000);
        const got = msUntilStatusStart(now);
        assert.equal(got, want, `second ${sec} → ${want} ms`);
        // A wait always lands on second 2.000 of a minute.
        if (got > 0) assert.equal((now + got) % 60_000, 2_000, `second ${sec} lands on :02.000`);
      }
    });
  }
}

test("FIX-1518: no instant waits longer than 52 s", () => {
  const base = Date.UTC(2026, 11, 15, 4, 37, 0);
  let max = 0;
  for (let ms = 0; ms < 60_000; ms++) max = Math.max(max, msUntilStatusStart(base + ms));
  assert.equal(max, 52_000);
});

test("FIX-1518: waitForStatusStart sleeps the helper's wait once, on the injected clock", async () => {
  const sleeps: number[] = [];
  const waited = await waitForStatusStart({
    now: () => Date.UTC(2026, 11, 15, 4, 37, 36, 800),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.equal(waited, 25_200);
  assert.deepEqual(sleeps, [25_200]);
});

test("FIX-1518: inside the window waitForStatusStart does not sleep", async () => {
  const sleeps: number[] = [];
  const waited = await waitForStatusStart({
    now: () => Date.UTC(2026, 11, 15, 4, 37, 5),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.equal(waited, 0);
  assert.deepEqual(sleeps, []);
});

test("FIX-1518: the default sleep is a real timer (1 ms from second 1.999)", async () => {
  const waited = await waitForStatusStart({ now: () => Date.UTC(2026, 11, 15, 4, 37, 1, 999) });
  assert.equal(waited, 1);
});
