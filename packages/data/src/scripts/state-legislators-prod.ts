/**
 * cc-520 — who has left their state's legislature, run by hand against prod
 * under the supervised prod session, as council-membership-prod.ts runs the
 * councils' pass.
 *
 *   pnpm run data:state-legislators:prod -- --dry-run --plan <file>
 *       → decides and writes only its own data_sync_log row. It takes no claim.
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:state-legislators:prod -- --plan <file>"
 *       → runs under the GATE's claim, named in CIVITICS_PROD_SESSION_CLAIMANT.
 *   pnpm run data:state-legislators:prod -- --plan <file>
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *   pnpm run data:state-legislators:prod -- --undo <the applied run's plan>
 *       → puts back what that run wrote, under a claim as well.
 *
 * Without --dry-run the pass still writes only while its switch is on
 * (pipeline_state state_legislators_apply; OPERATIONS §Who serves in a state
 * legislature). --undo does not ask the switch. The nightly's run does not come
 * through here.
 */

import { parseArgs, runStateLegislatorsPipeline } from "../pipelines/openstates-bulk/membership";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { underGatesClaim } from "./agency-leadership-prod";

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exit(2);
  }
  const run = async (): Promise<void> => { await runStateLegislatorsPipeline(args); };
  if (args.dryRun) return run();

  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(buildDbUrl(), readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  await runUnderProdSession({ script: "state-legislators-prod", expectedMinutes: 5 }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed (cc-474).
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
