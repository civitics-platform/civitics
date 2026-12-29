/**
 * cc-518 — the cities' bills, meetings and votes, run by hand against prod under
 * the supervised prod session, as council-membership-prod.ts runs the councils'.
 *
 *   pnpm run data:legistar-bills:prod -- --dry-run
 *       → asks the feed, prints the counts, writes only its own data_sync_log
 *         row. It takes no claim.
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:legistar-bills:prod"
 *       → runs under the GATE's claim, named in CIVITICS_PROD_SESSION_CLAIMANT.
 *   pnpm run data:legistar-bills:prod
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *
 * Without --dry-run the pass still writes only while its switch is on
 * (pipeline_state legistar_bills_apply; OPERATIONS §The cities' bills). The
 * weekly run in the nightly does not come through here.
 */

import { parseBillsArgs, runLegistarBillsPipeline } from "../pipelines/legistar/bills";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { underGatesClaim } from "./agency-leadership-prod";

async function main(): Promise<void> {
  const args = parseBillsArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exit(2);
  }
  const run = async (): Promise<void> => { if ((await runLegistarBillsPipeline(args)).failed > 0) process.exitCode = 1; };
  if (args.dryRun) return run();

  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(buildDbUrl(), readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  await runUnderProdSession({ script: "legistar-bills-prod", expectedMinutes: 15 }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed (cc-474).
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
