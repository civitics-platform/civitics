/**
 * cc-508 K — CourtListener's judges alone, run by hand against prod under the
 * supervised prod session: the courts, then the judges with their link to the
 * Federal Judicial Center, then a log row of its own (`courtlistener_judges`).
 * No opinions. What the weekly run writes of a judge, and nothing else.
 *
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:courts:judges:prod"
 *       → runs under the GATE's claim, named in CIVITICS_PROD_SESSION_CLAIMANT.
 *   pnpm run data:courts:judges:prod
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *
 * It has no dry run: it writes the names and ids CourtListener holds, never that
 * a judge serves (OPERATIONS §Which federal judges serve).
 */

import { runByHand } from "../pipelines/courtlistener";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { underGatesClaim } from "./agency-leadership-prod";

async function main(): Promise<void> {
  const unknown = process.argv.slice(2).find((a) => a !== "--" && a !== "--allow-prod");
  if (unknown !== undefined) {
    console.error(`unknown argument ${unknown}: this run takes none`);
    process.exit(2);
  }
  const run = async (): Promise<void> => { await runByHand({ judgesOnly: true }); };

  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(buildDbUrl(), readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  await runUnderProdSession({ script: "courts-judges-prod", expectedMinutes: 5 }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed (cc-474).
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
