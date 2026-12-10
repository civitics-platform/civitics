/**
 * FIX-1317's state on the clone, for the clone cases that read or re-apply what
 * it changes (cc-390; cc-380's H2 named them).
 *
 * The two FIX-1317 files are held (supabase/held/), so the clone normally carries
 * FIX-1221's list_scheduled_rollup_pipelines body and the seventeen override rows
 * as the tree's migrations wrote them. A rehearsal, and the push once the files
 * are migrations, leave the clone in the new state: file 1's body, the ten copies
 * at cadence_hours NULL, the five sweeps at NULL too once the sweeps file has run.
 * A case that asserts the old rows calls `fix1317ToOld()` inside its own
 * rolled-back transaction; a case that only reads asks `fix1317Applied()`.
 */
import path from "node:path";
import { read } from "./migration-text";

/** list_scheduled_rollup_pipelines with FIX-1317's registry read (file 1). */
export const FIX1317_NEW_MD5 = "b0cf44e02c85c128ac6a644b545a1277";

const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
const SWEEPS_REVERT = path.join(ROOT, "scripts", "fix1317-revert-sweeps-registry-cadence.sql");
const FILE1_REVERT = path.join(ROOT, "scripts", "fix1317-revert-canary-reads-registry.sql");

type Q = { query: (sql: string) => Promise<{ rows: Array<Record<string, unknown>> }> };

/** True when the clone carries file 1's body. */
export async function fix1317Applied(c: Q): Promise<boolean> {
  const r = await c.query(
    "SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace",
  );
  return r.rows[0]?.["m"] === FIX1317_NEW_MD5;
}

/**
 * Inside the caller's transaction: when the clone carries FIX-1317, run its two
 * reverts in their order (the sweeps file's, then file 1's), so the case starts
 * from the rows it was written against. Both reverts are idempotent. Returns
 * whether it ran them.
 */
export async function fix1317ToOld(c: Q): Promise<boolean> {
  if (!(await fix1317Applied(c))) return false;
  await c.query(read(SWEEPS_REVERT));
  await c.query(read(FILE1_REVERT));
  return true;
}
