/**
 * Illinois's state campaign money (FIX-1563, cc-517): from the State Board of
 * Elections' own files into state_campaign_totals and state_campaign_donors, and
 * into no other table. docs/OPERATIONS.md §State campaign money, Illinois.
 *
 * rules.ts says what a line means, whose committee it is and who a donor is;
 * files.ts fetches and reads; plan.ts adds up; store.ts compares and writes.
 *
 * THE SWITCH. A run writes only when `pipeline_state` `state_campaign_il_apply`
 * reads exactly {"enabled": true}. Otherwise it is dry: it prints the plan and
 * writes nothing at all, no data_sync_log row either.
 *
 *   tsx src/pipelines/state-campaign/index.ts [--dir <folder> [--file-date YYYY-MM-DD]] [--dry-run] [--plan <file>]
 *   tsx src/pipelines/state-campaign/index.ts --fetch <minutes> [--dir <folder>]
 *   tsx src/pipelines/state-campaign/index.ts --remove --dir <folder>
 *
 * Without --dir the first form fetches the seven files (1.3 GB, about 25 minutes)
 * into a new temp folder and leaves them there. The other two open no database:
 * --fetch fetches for that many minutes and stops, and goes on in the folder it is
 * given; --remove deletes the seven files, their .headers and the folder.
 */

import { writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { withDirectClient } from "../../lib/direct-pg-upsert";
import { readProdSessionState } from "../../lib/prod-session";
import { vacuumTables } from "../../lib/vacuum-tail";
import { prodSessionHoldReason } from "../nightly-hold";
import { completeSync, failSync, skipSync, startSync } from "../sync-log";
import { checkWhole, fetchFiles, fetchSitting, fileDay, removeFiles } from "./files";
import { planOf, STATE, type Plan } from "./plan";
import type { Official } from "./rules";
import { changesOf, countOf, isNothing, planRows, readOfficials, readStored, TABLE_NAMES, writePlan, type Changes, type Db } from "./store";

const PIPELINE = "state_campaign_il";

/** `pipeline_state` key: exactly {"enabled": true} lets the run write; no row, or any other value, is a dry run. */
export const APPLY_SWITCH_KEY = "state_campaign_il_apply";

export async function applySwitch(db: Db): Promise<{ on: boolean; why: string }> {
  const { rows } = await db.query("SELECT value FROM public.pipeline_state WHERE key = $1", [APPLY_SWITCH_KEY]);
  const on = isDeepStrictEqual(rows[0]?.value, { enabled: true });
  return { on, why: `pipeline_state.${APPLY_SWITCH_KEY} is ${rows.length ? (on ? "on" : "not enabled") : "absent"}` };
}

/** 6,595,104 receipts on 2026-12-26, and the state deletes none. */
const MIN_RECEIPTS = 6_000_000;
/**
 * Of Illinois's 178 seats: 118 in the House, 59 in the Senate, the governor. Not
 * a share of our rows: nothing marks a legislator who has left, so after an
 * election they stay in the list beside the new ones.
 */
const MIN_MATCHED = 160;
const NINE_TENTHS = 0.9;

/**
 * The donors' and committees' names a plan would store that hold a control character,
 * one entry a row, each with its official's: bytes read wrong, since no name has one.
 */
export function misread(plan: Pick<Plan, "totals" | "donors">, officials: ReadonlyArray<Pick<Official, "id" | "name">>): string[] {
  const names = [...plan.donors.map((d) => [d.official_id, d.donor] as const), ...plan.totals.flatMap((t) => t.committees.map((c) => [t.official_id, c.name] as const))];
  const shown = (name: string) => name.replace(/\p{Cc}/gu, (c) => `\\x${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
  return names.filter(([, name]) => /\p{Cc}/u.test(name)).map(([id, name]) => `"${shown(name)}" (${officials.find((o) => o.id === id)?.name ?? id})`);
}

/** Why a plan must not be written, or null: names or files misread, files cut short, or a match that has come apart. */
export function refusal(c: Plan["counts"], misreadNames: number): string | null {
  if (misreadNames) return `${misreadNames} name(s) to store hold a control character`;
  if (c.receipts < MIN_RECEIPTS) return `Receipts.txt has ${c.receipts} rows, under ${MIN_RECEIPTS}: it is not whole`;
  if (c.malformed * 1000 > c.receipts) return `${c.malformed} of ${c.receipts} receipts have not the cells they should`;
  if (c.with_a_committee < MIN_MATCHED) return `${c.with_a_committee} officials have a committee, under ${MIN_MATCHED} of the 178 seats`;
  if (c.agree_since_2012 < c.pairs_since_2012 * NINE_TENTHS) return `${c.agree_since_2012} of ${c.pairs_since_2012} totals since 2012 agree with the state's, under nine in ten`;
  return null;
}

export interface RunOptions {
  dir: string | undefined; fileDate: string | undefined; dryRun: boolean; planFile: string | undefined;
  /** Fetch for this many minutes, and do nothing else. */
  fetchMinutes: number | undefined;
  /** Delete the files in `dir`, and do nothing else. */
  remove: boolean;
}

/** A run that can write to no database: it needs no session's claim. */
export const writesNothing = (o: RunOptions): boolean => o.dryRun || o.remove || o.fetchMinutes !== undefined;

/** An unknown flag is an error: a mistyped --dry-run must not become an applied run. */
export function parseArgs(argv: readonly string[]): RunOptions | { error: string } {
  const out: RunOptions = { dir: undefined, fileDate: undefined, dryRun: false, planFile: undefined, fetchMinutes: undefined, remove: false };
  const takes = { "--dir": "dir", "--file-date": "fileDate", "--plan": "planFile", "--fetch": "fetch" } as const;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--" || a === "--allow-prod") continue; // pnpm's own, and createAdminClient's guard, which the prod keys carry
    if (a === "--dry-run") { out.dryRun = true; continue; }
    if (a === "--remove") { out.remove = true; continue; }
    if (!(a in takes)) return { error: `unknown argument ${a}` };
    const value = argv[++i];
    if (!value || value.startsWith("--")) return { error: `${a} needs a value` };
    const key = takes[a as keyof typeof takes];
    if (key !== "fetch") { out[key] = value; continue; }
    if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0 || Number(value) > 600) return { error: "--fetch takes the minutes to stop after, up to 600" };
    out.fetchMinutes = Number(value);
  }
  if (out.remove && out.dir === undefined) return { error: "--remove needs the folder: --dir <folder>" };
  if ((out.remove || out.fetchMinutes !== undefined) && (out.dryRun || out.fileDate !== undefined || out.planFile !== undefined || (out.remove && out.fetchMinutes !== undefined))) {
    return { error: "--fetch and --remove each do one thing: --dir is the only other argument they take" };
  }
  if (out.fileDate !== undefined && (out.dir === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(out.fileDate))) return { error: "--file-date is a day, YYYY-MM-DD, and goes with --dir" };
  return out;
}

function print(plan: Plan, changes: Changes | null): void {
  console.info(`  the files: ${JSON.stringify(plan.counts)}`);
  for (const u of plan.unmatched) console.info(`  not loaded: ${u.name}, ${u.office}${u.district ? ` ${u.district}` : ""}: ${u.why} (on record: ${u.on_record.join("; ") || "nobody"})`);
  for (const r of plan.reviewed_not_taken) console.warn(`  reviewed, not taken: ${r.official} (${r.openstates_id}), committee ${r.committee}: ${r.why}`);
  console.info(changes ? `  against what is stored: ${JSON.stringify(countOf(changes))}` : `  ${TABLE_NAMES.join(" and ")} are not in this database`);
}

/**
 * `yields`: a run nobody claimed the box for gives way to a supervised prod
 * session. The prod launcher, which holds that session itself, passes false.
 */
export async function runStateCampaignIl(opts: RunOptions, { yields }: { yields: boolean }): Promise<void> {
  console.info("\n=== State campaign money: Illinois ===");
  if (opts.remove) { console.info(`  deleted ${removeFiles(opts.dir!).length} files and ${opts.dir}`); return; }
  if (opts.fetchMinutes !== undefined) {
    const { dir, whole } = await fetchSitting(opts.dir, { until: Date.now() + opts.fetchMinutes * 60_000 });
    console.info(whole ? `  ✓ All seven are whole, of ${fileDay(dir)}: --dir "${dir}"` : `  not whole yet. Go on with --fetch ${opts.fetchMinutes} --dir "${dir}"`);
    return;
  }
  const { officials, on, why } = await withDirectClient(async (db) => ({ officials: await readOfficials(db, "Illinois"), ...(await applySwitch(db)) }));
  const apply = on && !opts.dryRun;
  console.info(`  ${apply ? "APPLY" : "DRY RUN"}: ${opts.dryRun ? "--dry-run" : why}`);

  const logId = apply ? await startSync(PIPELINE) : "";
  try {
    const dir = opts.dir ?? (await fetchFiles());
    checkWhole(dir);
    const fileDate = opts.fileDate ?? fileDay(dir);
    const plan = await planOf(dir, officials, { day: new Date().toISOString().slice(0, 10), fileDate });
    const bad = misread(plan, officials), no = refusal(plan.counts, bad.length);
    const planned = await withDirectClient(async (db) => { const s = await readStored(db, STATE); return s && changesOf(planRows(plan), s); });
    print(plan, planned);
    if (bad.length) console.error(`  misread: ${[...new Set(bad)].slice(0, 3).join(", ")}`); // here alone: the plan file and the sync row name no donor
    if (opts.planFile) writeFileSync(opts.planFile, JSON.stringify({ counts: plan.counts, refused: no, changes: planned && countOf(planned), unmatched: plan.unmatched, reviewed_not_taken: plan.reviewed_not_taken, totals: plan.totals }, null, 1) + "\n");
    if (no) throw new Error(`refused, nothing written: ${no}`);
    if (!apply) { console.info("  ✓ Done (dry: nothing written)"); return; }

    const written = await withDirectClient(async (db) => {
      const session = yields ? await readProdSessionState(db) : null;
      if (session?.held) return prodSessionHoldReason(session.reason);
      await db.query("BEGIN");
      let changes: Changes;
      try { changes = await writePlan(db, STATE, planRows(plan)); await db.query("COMMIT"); }
      catch (err) { await db.query("ROLLBACK").catch(() => {}); throw err; }
      if (!isNothing(changes)) await vacuumTables(db, TABLE_NAMES, "after state-campaign-il's write");
      return changes;
    });
    if (typeof written === "string") {
      console.warn(`  ${written}: nothing written`);
      await skipSync(logId, written);
      return;
    }
    const n = countOf(written);
    await completeSync(logId, {
      inserted: n.totals.add + n.donors.add, updated: n.totals.change + n.donors.change, failed: 0, estimatedMb: 0,
      metadata: { ...plan.counts, written: n, unmatched: plan.unmatched.map((u) => `${u.name} (${u.id}): ${u.why}`), reviewed_not_taken: plan.reviewed_not_taken.map((r) => `${r.official}, ${r.committee}: ${r.why}`) },
    });
    console.info(`  ✓ Done. Written: ${JSON.stringify(n)}`);
  } catch (err) {
    await failSync(logId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exitCode = 2;
  } else {
    // No process.exit(): right after a fetch it aborts node on Windows, and a run that wrote everything reads as failed (cc-474).
    runStateCampaignIl(args, { yields: true }).catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
  }
}
