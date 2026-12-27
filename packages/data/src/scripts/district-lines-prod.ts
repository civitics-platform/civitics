/**
 * FIX-1568 (cc-506) — a Congress's district lines loaded on prod, under the
 * supervised prod session.
 *
 *   pnpm run data:districts:lines:prod -- --congress 120 --states … --plan <tsv> --check
 *       → which lines the rows hold. It writes nothing and takes no claim.
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:districts:lines:prod -- … --apply"
 *       → runs under the GATE's claim, named in CIVITICS_PROD_SESSION_CLAIMANT.
 *   pnpm run data:districts:lines:prod -- … --apply
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *
 * The command is districts-tiger/lines-load.ts. On the clone
 * (`data:districts -- --congress …`) it takes the same claim, so the rehearsal
 * is the path prod runs. Runbook: docs/OPERATIONS.md §The 120th Congress's
 * district lines.
 *
 * One chamber of a state legislature goes the same way, with `--chamber upper
 * --states mi` in place of `--congress …` (FIX-1572, cc-510).
 */

import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { runLinesCli } from "../pipelines/districts-tiger/lines-load";
import { underGatesClaim } from "./agency-leadership-prod";

/** Runs the load under the gate's claim when it holds one, else under a claim of its own. */
export async function claimForLines(dsn: string, run: () => Promise<void>): Promise<void> {
  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(dsn, readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  await runUnderProdSession({ script: "district-lines", expectedMinutes: 3 }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c, cc-474).
  runLinesCli(process.argv.slice(2), claimForLines)
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
