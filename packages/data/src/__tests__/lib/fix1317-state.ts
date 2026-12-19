/**
 * FIX-1317's state on the clone, for the clone cases that read or re-apply what
 * it changes (cc-390; cc-380's H2 named them).
 *
 * The two FIX-1317 files are migrations since cc-394 (20261211001000 /
 * 20261211002000): the clone carries file 1's body, the ten copies at
 * cadence_hours NULL, and the five sweeps at NULL too. Since cc-442 it also
 * carries FIX-1516's repair (20261219003000 / 20261219004000): the list body
 * moved b0cf44e0… → 93f5950c… (PIN_LINEAGE in migration-text.ts), and FIX-1317's
 * rows are unchanged by it. A case that asserts the old rows calls
 * `fix1317ToOld()` inside its own rolled-back transaction; a case that only
 * reads asks `fix1317Applied()`.
 */
import path from "node:path";
import { read } from "./migration-text";
import { FRESH_NEW, LIST_NEW, REVERT_CLOCK, REVERT_ROWS } from "./fix1516-clone";

/** list_scheduled_rollup_pipelines with FIX-1317's registry read (file 1, 20261211001000). */
export const FIX1317_NEW_MD5 = "b0cf44e02c85c128ac6a644b545a1277";
/**
 * cc-442: the live list body since FIX-1516's file 1 (20261219003000), which
 * keeps FIX-1317's registry read and admits github_actions rows (W3). The pin
 * moved b0cf44e0… → 93f5950c…; b0cf44e0… is now the target of
 * scripts/fix1516-revert-canary-clock.sql.
 */
export const LIST_LIVE_MD5 = LIST_NEW;

const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
const SWEEPS_REVERT = path.join(ROOT, "scripts", "fix1317-revert-sweeps-registry-cadence.sql");
const FILE1_REVERT = path.join(ROOT, "scripts", "fix1317-revert-canary-reads-registry.sql");

/**
 * A query sent as `{ text }` is never rewritten by withCurrentPins() (it rewrites
 * string SQL only): each revert here names its target md5, a PIN_LINEAGE key,
 * so it must run as written whatever client the caller holds (cc-442 G3;
 * dispatcher-r6 calls fix1317ToOld on a withCurrentPins() client).
 */
type Q = { query: (sql: string | { text: string }) => Promise<{ rows: Array<Record<string, unknown>> }> };
const raw = (c: Q, sql: string) => c.query({ text: sql });

async function md5s(c: Q): Promise<{ list: unknown; fresh: unknown }> {
  const r = await raw(
    c,
    `SELECT (SELECT md5(prosrc) FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace) AS list,
            (SELECT md5(prosrc) FROM pg_proc WHERE proname = 'check_rollup_freshness' AND pronamespace = 'public'::regnamespace) AS fresh`,
  );
  return { list: r.rows[0]?.["list"], fresh: r.rows[0]?.["fresh"] };
}

/** True when the clone carries file 1's body, or a later one that keeps it (FIX-1516's). */
export async function fix1317Applied(c: Q): Promise<boolean> {
  const m = (await md5s(c)).list;
  return m === FIX1317_NEW_MD5 || m === LIST_LIVE_MD5;
}

/**
 * Inside the caller's transaction: when the clone carries FIX-1516's repair,
 * run its two reverts first (the rows, then the bodies), which put the list
 * back on FIX-1317's body; then, when the clone carries FIX-1317, its two
 * reverts in their order (the sweeps file's, then file 1's), so the case starts
 * from the rows it was written against. Every revert is idempotent. Returns
 * whether it ran FIX-1317's.
 */
export async function fix1317ToOld(c: Q): Promise<boolean> {
  const m = await md5s(c);
  if (m.list === LIST_LIVE_MD5 || m.fresh === FRESH_NEW) {
    await raw(c, REVERT_ROWS());
    await raw(c, REVERT_CLOCK());
  }
  if ((await md5s(c)).list !== FIX1317_NEW_MD5) return false;
  await raw(c, read(SWEEPS_REVERT));
  await raw(c, read(FILE1_REVERT));
  return true;
}
