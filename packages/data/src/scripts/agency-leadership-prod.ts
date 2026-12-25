/**
 * FIX-1527 (cc-466) — agency-leadership run by hand against prod, under the
 * supervised prod session (FIX-1174: every operator-run `:prod` writer claims it).
 *
 *   pnpm run data:agency-leadership:prod -- --dry-run --plan <file>
 *       → decides and writes only its own data_sync_log row. It takes no claim,
 *         so a plan can be read while somebody else holds the box.
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:agency-leadership:prod -- --plan <file>"
 *       → runs under the GATE's claim: the gate holds the session and names it in
 *         CIVITICS_PROD_SESSION_CLAIMANT. A second claim inside it would be refused.
 *   pnpm run data:agency-leadership:prod -- --plan <file>
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *
 * Without --dry-run the pass still writes only while its switch is on
 * (pipeline_state agency_leadership_apply; OPERATIONS §Who heads an agency). The
 * weekly run in the nightly does not come through here.
 */

import { runAgencyLeadershipPipeline } from "../pipelines/agency-leadership";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient, type ProdSessionState } from "../lib/prod-session";

export interface Args { dryRun: boolean; planFile: string | undefined }

/** An unknown flag is an error: a mistyped --dry-run must not become an applied run. */
export function parseArgs(argv: readonly string[]): Args | { error: string } {
  const out: Args = { dryRun: false, planFile: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--" || a === "--allow-prod") continue; // pnpm's own, and createAdminClient's guard, which the package key carries
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--plan") {
      const file = argv[++i];
      if (!file || file.startsWith("--")) return { error: "--plan needs a file" };
      out.planFile = file;
    } else return { error: `unknown argument ${a}` };
  }
  return out;
}

/** True when the session that is held is the one whose holder started this process. */
export function underGatesClaim(state: Pick<ProdSessionState, "held" | "reason"> | null, claimant: string | undefined): boolean {
  return claimant !== undefined && claimant !== "" && state?.held === true && state.reason === claimant;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exit(2);
  }
  const run = async (): Promise<void> => { await runAgencyLeadershipPipeline(args); };
  if (args.dryRun) return run();

  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(buildDbUrl(), readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  await runUnderProdSession({ script: "agency-leadership-prod", expectedMinutes: 5 }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed (cc-474).
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
