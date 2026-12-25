/**
 * FIX-1549 (cc-476) — the PLUM Book import run by hand against prod, under the
 * supervised prod session, as agency-leadership-prod.ts runs the pass.
 *
 *   pnpm run data:plum-book:prod -- --force --dry-run --plan <file>
 *       → decides and writes only its own data_sync_log row. It takes no claim.
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:plum-book:prod -- --force --plan <file>"
 *       → runs under the GATE's claim, named in CIVITICS_PROD_SESSION_CLAIMANT.
 *   pnpm run data:plum-book:prod -- --force --plan <file>
 *       → takes the claim itself, or is refused (exit 2) when another holds it.
 *
 * --force reads a file whose version is stored already. Without --dry-run the
 * import still writes only while its switch is on (pipeline_state
 * plum_book_apply; OPERATIONS §Who heads an agency). The weekly run in the
 * nightly does not come through here.
 */

import { runPlumBookPipeline } from "../pipelines/plum-book";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { parseArgs as parsePassArgs, underGatesClaim, type Args as PassArgs } from "./agency-leadership-prod";

export interface Args extends PassArgs { force: boolean }

/** The pass's arguments, and --force. An unknown flag is an error, as there. */
export function parseArgs(argv: readonly string[]): Args | { error: string } {
  const rest = parsePassArgs(argv.filter((a) => a !== "--force"));
  return "error" in rest ? rest : { ...rest, force: argv.includes("--force") };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exit(2);
  }
  const run = async (): Promise<void> => { await runPlumBookPipeline(args); };
  if (args.dryRun) return run();

  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  const state = claimant ? await withClient(buildDbUrl(), readProdSessionState) : null;
  if (underGatesClaim(state, claimant)) {
    console.info(`  under the held session: ${claimant}`);
    return run();
  }
  // force: false: --force here is about PLUM's file, and must not also claim over live writers.
  await runUnderProdSession({ script: "plum-book-prod", expectedMinutes: 10, force: false }, run);
}

if (require.main === module) {
  // No process.exit(): right after a fetch it aborts node on Windows (libuv async.c), and a run that wrote everything reads as failed (cc-474).
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
