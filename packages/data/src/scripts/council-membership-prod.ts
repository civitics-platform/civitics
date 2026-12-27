/**
 * cc-508 — who sits on a city's council, run by hand against prod under the
 * supervised prod session, as federal-judges-prod.ts runs the judges' pass.
 *
 *   pnpm run data:council-membership:prod -- --dry-run --plan <file>
 *       → decides and writes only its own data_sync_log row. It takes no claim.
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:council-membership:prod -- --plan <file>"
 *       → runs under the GATE's claim, named in CIVITICS_PROD_SESSION_CLAIMANT.
 *   pnpm run data:council-membership:prod -- --plan <file>
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *   pnpm run data:council-membership:prod -- --undo <the applied run's plan>
 *       → puts back what that run wrote, under a claim as well.
 *
 * Without --dry-run the pass still writes only while its switch is on
 * (pipeline_state council_membership_apply; OPERATIONS §Who sits on a city's
 * council). --undo does not ask the switch. The weekly run in the nightly does
 * not come through here, and the full Legistar ingest cannot be started here.
 */

import { runCouncilMembershipPipeline } from "../pipelines/legistar/council-membership";
import { parseArgs } from "../pipelines/legistar";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { underGatesClaim } from "./agency-leadership-prod";

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args || !args.membershipOnly) {
    console.error("error" in args ? args.error : "the package key carries --membership-only: run it by its key");
    process.exit(2);
  }
  const run = async (): Promise<void> => { await runCouncilMembershipPipeline(args); };
  if (args.dryRun) return run();

  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(buildDbUrl(), readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  await runUnderProdSession({ script: "council-membership-prod", expectedMinutes: 5 }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed (cc-474).
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
