/**
 * Votes backfill — FIX-051.
 *
 * One-shot script to backfill roll-call votes for historical Congresses. The
 * nightly reads the sitting Congress, and the one before it for 60 days; this
 * script walks every Congress from the 117th to the sitting one (FIX-1552).
 *
 * How it works: it spawns one child votes.ts process per Congress with
 * CONGRESS_OVERRIDE set, and that child reads the one Congress named
 * (congress-clock.ts).
 *
 * Run:
 *   pnpm --filter @civitics/data data:votes-backfill
 *
 * Expected runtime: ~2–3 hours end-to-end (Congress.gov caps us at 5k req/hr).
 * Safe to interrupt: each run is incremental, the next pass resumes from where
 * the last left off (votes.ts has a per-roll skip-if-exists guard).
 */

import { spawn } from "node:child_process";
import * as path from "node:path";
import { congressesSince } from "./congress-clock";

const TARGET_CONGRESSES = congressesSince(117, new Date());

async function runOneCongress(congress: number): Promise<number> {
  return new Promise((resolve) => {
    console.info(`\n── Backfilling ${congress}th Congress ─────────────────────`);
    // Forward our argv (e.g. --allow-prod) so the child's pipeline guard
    // sees the same flags. process.argv = [node, this-script, ...userArgs].
    const userArgs = process.argv.slice(2);
    const child = spawn(
      process.execPath,
      [
        "--import", "tsx",
        path.join(__dirname, "votes.ts"),
        ...userArgs,
      ],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          CONGRESS_OVERRIDE: String(congress),
        },
      },
    );
    child.on("exit", (code) => {
      console.info(`── ${congress}th exit code: ${code ?? "null"} ─────────────`);
      resolve(code ?? 1);
    });
  });
}

async function main() {
  console.info("=== Votes backfill — FIX-051 ===");
  console.info(`Target congresses: ${TARGET_CONGRESSES.join(", ")}`);
  console.info("This may take 2–3 hours. Safe to interrupt and re-run.\n");

  for (const c of TARGET_CONGRESSES) {
    const code = await runOneCongress(c);
    if (code !== 0) {
      console.error(`\n❌ ${c}th failed (exit ${code}). Re-run to resume.`);
      process.exit(code);
    }
  }

  console.info("\n✓ Backfill complete.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
