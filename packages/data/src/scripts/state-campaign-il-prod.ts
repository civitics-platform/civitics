/**
 * cc-517 (FIX-1563) — Illinois's state campaign money run by hand against prod,
 * under the supervised prod session, as federal-judges-prod.ts runs that pass.
 *
 *   pnpm run data:state-campaign:il:prod -- --dry-run --dir <folder>
 *       → reads and prints the plan. It writes nothing and takes no claim.
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:state-campaign:il:prod -- --dir <folder>"
 *       → runs under the GATE's claim, named in CIVITICS_PROD_SESSION_CLAIMANT.
 *   pnpm run data:state-campaign:il:prod -- --dir <folder>
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *
 * Fetch the files first (data:state-campaign:il -- --fetch <minutes>, which opens
 * no database) and pass their folder: the claim is then held for the read and the
 * write, not for a 25-minute download. --fetch and --remove take no claim. Without
 * --dry-run the run still writes only while its switch is on
 * (pipeline_state state_campaign_il_apply; OPERATIONS §State campaign money, Illinois).
 */

import { parseArgs, runStateCampaignIl, writesNothing } from "../pipelines/state-campaign";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { underGatesClaim } from "./agency-leadership-prod";

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exit(2);
  }
  const run = (): Promise<void> => runStateCampaignIl(args, { yields: false });
  if (writesNothing(args)) return run();

  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(buildDbUrl(), readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  await runUnderProdSession({ script: "state-campaign-il-prod", expectedMinutes: 5 }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed (cc-474).
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
