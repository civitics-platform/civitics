/**
 * FIX-1518 (cc-424) — the second of a minute the platform snapshot's status
 * half starts at.
 *
 * pg_cron launches `box-health-probe` every minute and `dispatcher-tick` on odd
 * minutes, at second 0, and a launch that falls inside the status half's
 * fan-out can fail with `job startup timeout` after 10 s. Nothing used to state
 * when the status half started: until 2026-12-09 it began just after the :01
 * and :31 launches by accident of where Vercel fired the route; after that it
 * began a median 36.8 s past the minute and 16 of 85 runs crossed a launch
 * (cc-419). The runner (app/api/cron/platform-snapshot/_lib) now waits here
 * before the status write, so a run under 58 s crosses no launch.
 *
 * Any minute will do: the probe launches every minute, so second 2 of any
 * minute leaves 58 s before the next launch. Nothing aims for :01 or :31.
 *
 * Pure apart from `waitForStatusStart`'s defaults (Date.now, setTimeout), and
 * both are injectable, so the test runs the real wait on a fake clock.
 */

/** Second 2: after pg_cron's second-0 launches; the old accident's earliest start was 0.6 s after one and never met a timeout. */
export const STATUS_START_SECOND = 2;

/** Up to second 10 a late arrival starts at once, so an invocation that lands just past second 2 does not wait a whole minute for nothing. */
export const STATUS_START_WINDOW_END_SECOND = 10;

const MINUTE_MS = 60_000;
const START_MS = STATUS_START_SECOND * 1000;
const WINDOW_END_MS = STATUS_START_WINDOW_END_SECOND * 1000;

/**
 * Milliseconds to wait from `nowMs` (epoch ms) before the status half starts:
 * 0 when the second-of-minute is at or over 2 and under 10, otherwise the time
 * to the next instant whose second-of-minute is 2.000. The longest wait is
 * 52,000 ms, from second 10.000.
 */
export function msUntilStatusStart(nowMs: number): number {
  const inMinute = ((nowMs % MINUTE_MS) + MINUTE_MS) % MINUTE_MS;
  if (inMinute < START_MS) return START_MS - inMinute;
  if (inMinute < WINDOW_END_MS) return 0;
  return MINUTE_MS - inMinute + START_MS;
}

export type StatusStartDeps = {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

const realSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until the status half may start; returns the milliseconds waited (0 when inside the window). */
export async function waitForStatusStart(deps: StatusStartDeps = {}): Promise<number> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const ms = msUntilStatusStart(now());
  if (ms > 0) await sleep(ms);
  return ms;
}
