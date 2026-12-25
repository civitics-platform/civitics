/**
 * FIX-1551 (cc-480) — the governors' pass run by hand against prod, under the
 * supervised prod session, as agency-leadership-prod.ts runs that pass.
 *
 *   pnpm run data:governors:prod -- --dry-run --plan <file>
 *       → decides and writes only its own data_sync_log row. It takes no claim.
 *         --as-of <day> is dry too, and takes none.
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:governors:prod -- --plan <file>"
 *       → runs under the GATE's claim, named in CIVITICS_PROD_SESSION_CLAIMANT.
 *   pnpm run data:governors:prod -- --plan <file>
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *
 * Without --dry-run the pass still writes only while its switch is on
 * (pipeline_state governors_apply; OPERATIONS §Who is a state's governor). The
 * daily run in the nightly does not come through here.
 */

import { parseArgs, runGovernorsPipeline } from "../pipelines/governors";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { underGatesClaim } from "./agency-leadership-prod";

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exit(2);
  }
  const run = async (): Promise<void> => { await runGovernorsPipeline(args); };
  if (args.dryRun || args.asOf !== undefined) return run();

  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(buildDbUrl(), readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  await runUnderProdSession({ script: "governors-prod", expectedMinutes: 5 }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed (cc-474).
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
