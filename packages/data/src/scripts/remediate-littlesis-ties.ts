/**
 * FIX-1469 (cc-549) — let go of the ties LittleSis's import made to an official by
 * the name, in one transaction; the next import writes again those an id bears out.
 * What it deletes and puts right: pipelines/littlesis/release.ts. The order on
 * prod, and what to read after: docs/OPERATIONS.md §LittleSis's repair.
 *
 *   pnpm --filter @civitics/data data:remediate:littlesis-ties                 dry: counts, writes nothing, not even the file
 *   pnpm --filter @civitics/data data:remediate:littlesis-ties -- --apply
 *   (prod, from the PRIMARY's packages/data)
 *   pnpm run session:wait-for-gate:prod … --then "pnpm run data:remediate:littlesis-ties:prod -- --apply"
 *
 * Every row it deletes or changes is in ~/civitics-undo/littlesis/ first, and the
 * way back is data:restore:littlesis-ties over that file. It turns the ids switch
 * on, and refuses when it finds it on. A host that is not this machine needs
 * --allow-prod, which the :prod key carries, and is worked on under the supervised
 * session, a dry run too: the gate's, when the gate started this, else its own.
 */

import { Client } from "pg";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { readProdSessionState, runUnderProdSession, withClient } from "../lib/prod-session";
import { readKept, release, UNDO_DIR, WRITTEN_TABLES, writeUndo } from "../pipelines/littlesis/release";
import { underGatesClaim } from "./agency-leadership-prod";

export const SNAPSHOT = "BEGIN ISOLATION LEVEL REPEATABLE READ";
const BOUNDS = "SET LOCAL statement_timeout = '5min'; SET LOCAL lock_timeout = '5s'";

export interface Args { apply: boolean; allowProd: boolean; files: string[] }

/** An unknown flag is an error: a mistyped one must not pass unseen. */
export function parseArgs(argv: readonly string[]): Args {
  const flags = argv.filter((a) => a.startsWith("--") && a !== "--");
  for (const f of flags) if (!["--apply", "--allow-prod"].includes(f)) throw new Error(`unknown argument ${f}`);
  return { apply: flags.includes("--apply"), allowProd: flags.includes("--allow-prod"), files: argv.filter((a) => !a.startsWith("--")) };
}

/** The database's host, and whether it is this machine's. Read off pg, whose reading is the one that counts. */
export function target(url: string): { host: string; local: boolean } {
  const { host } = new Client({ connectionString: url });
  return { host, local: ["127.0.0.1", "localhost", "::1"].includes(host) };
}

/** One timed step, printed. */
export async function timed<T>(label: string, step: () => Promise<T> | T): Promise<T> {
  const t0 = Date.now();
  const out = await step();
  console.info(`  ${label.padEnd(44)} ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  return out;
}

/** CLAUDE.md: a bulk rewrite ends by vacuuming what it rewrote. */
export async function vacuumWritten(db: Client): Promise<void> {
  await db.query("SET statement_timeout = '15min'");
  for (const t of WRITTEN_TABLES) await timed(`VACUUM (ANALYZE) ${t}`, () => db.query(`VACUUM (ANALYZE) public.${t}`));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.files.length > 0) throw new Error(`unknown argument ${args.files[0]}`);
  const url = buildDbUrl(), { host, local } = target(url);
  if (!local && !args.allowProd) throw new Error(`${host} is not this machine: it needs --allow-prod`);

  const run = async (): Promise<void> => {
    console.info(`[littlesis-ties] release on ${host}: ${args.apply ? "APPLY" : "DRY RUN, nothing is written"}`);
    const db = new Client({ connectionString: url });
    await db.connect();
    let file = "";
    try {
      await db.query(`${SNAPSHOT}${args.apply ? "" : " READ ONLY"}`);
      await db.query(BOUNDS);
      const kept = await timed("read what goes", () => readKept(db));
      console.info(`  ${kept.tie.length} ties, ${kept.relationship.length} relationships, ${kept.official.length} officials with LittleSis as their source, ${kept.state.length} fingerprint row`);
      if (!args.apply) { await db.query("ROLLBACK"); return; }

      file = await timed("the file", () => writeUndo(UNDO_DIR, host, "littlesis", kept));
      console.info(`  the way back: ${file}`);
      const done = await timed("the release", () => release(db, kept));
      await timed("commit", () => db.query("COMMIT"));
      console.info(`  deleted ${done.ties} ties on ${done.officialsLetGo} officials and ${done.relationships} relationships`);
      console.info(`  the officials whose source was LittleSis, now: ${Object.entries(done.sources).map(([s, n]) => `${s} ${n}`).join(", ")}`);
      await vacuumWritten(db);
      console.info("  The next import cannot skip, and ties a person by an id alone.");
    } catch (err) {
      await db.query("ROLLBACK").catch(() => undefined);
      if (file) console.error(`  ${file} was written first. If pipeline_state.littlesis_ids_apply is absent the release did not happen, and the file is of no use.`);
      throw err;
    } finally {
      await db.end();
    }
  };
  if (local) return run();
  const claimant = process.env["CIVITICS_PROD_SESSION_CLAIMANT"];
  if (underGatesClaim(claimant ? await withClient(url, readProdSessionState) : null, claimant)) return run();
  await runUnderProdSession({ script: "remediate-littlesis-ties", expectedMinutes: 10, force: false }, run);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
