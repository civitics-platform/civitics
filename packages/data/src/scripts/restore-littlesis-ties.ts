/**
 * FIX-1469 (cc-549) — the way back of data:remediate:littlesis-ties, over the file
 * that release wrote: each tie, each relationship, the officials' stored source,
 * the two files' fingerprint and the switch, as they were.
 *
 *   pnpm --filter @civitics/data data:restore:littlesis-ties -- <file.undo.gz>            dry: how the kept rows stand now
 *   pnpm --filter @civitics/data data:restore:littlesis-ties -- <file.undo.gz> --apply
 *   (prod, from the PRIMARY's packages/data)
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:restore:littlesis-ties:prod -- <file.undo.gz> --apply"
 *
 * Exact until the next import, officials.updated_at aside. After one, a kept row
 * still ends as it was, and what the import wrote under other keys stays:
 * docs/OPERATIONS.md §LittleSis's repair lists it. Running it twice changes nothing
 * more. The host and session rules are the release's.
 */

import { Client } from "pg";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { LITTLESIS, readUndo, restore, standing } from "../pipelines/littlesis/release";
import { underGatesClaim } from "./agency-leadership-prod";
import { parseArgs, SNAPSHOT, target, timed, vacuumWritten } from "./remediate-littlesis-ties";

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.files.length !== 1) throw new Error("name the release's file, and one only");
  const url = buildDbUrl(), { host, local } = target(url);
  if (!local && !args.allowProd) throw new Error(`${host} is not this machine: it needs --allow-prod`);
  const { head, kept } = readUndo(args.files[0]!);
  if (head.host !== host) throw new Error(`the file is of ${head.host}, not of ${host}`);
  if (head.source !== LITTLESIS.source) throw new Error(`the file is of ${head.source}`);

  const run = async (): Promise<void> => {
    console.info(`[littlesis-ties] way back on ${host}, over the release of ${head.run}: ${args.apply ? "APPLY" : "DRY RUN, nothing is written"}`);
    const db = new Client({ connectionString: url });
    await db.connect();
    try {
      await db.query(`${SNAPSHOT}${args.apply ? "" : " READ ONLY"}`);
      await db.query("SET LOCAL statement_timeout = '5min'; SET LOCAL lock_timeout = '5s'");
      const now = await timed("how the kept rows stand", () => standing(db, kept));
      for (const [kind, s] of Object.entries(now)) console.info(`    ${kind.padEnd(14)} ${s.absent} absent, ${s.changed} changed since, ${s.asKept} as kept`);
      if (!args.apply) { await db.query("ROLLBACK"); return; }
      await timed("put back, and read back", () => restore(db, kept));
      await timed("commit", () => db.query("COMMIT"));
      await vacuumWritten(db);
      console.info("  The switch is off. The next import ties a person to a donor by the name again.");
    } catch (err) {
      await db.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      await db.end();
    }
  };
  if (local) return run();
  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  if (underGatesClaim(claimant ? await withClient(url, readProdSessionState) : null, claimant)) return run();
  await runUnderProdSession({ script: "restore-littlesis-ties", expectedMinutes: 10, force: false }, run);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
