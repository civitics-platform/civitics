/**
 * The folder the loader works in, and the check that its folds are there (FIX-1598).
 *
 * THE FOLDER holds the folds and their stamps, the zips, what is half made, and the
 * record file. Without `--work-dir` it is the loader's own, in the OS temp folder.
 * On 2026-12-30 a cleanup task had emptied that one 17 minutes before the first
 * contracts sitting on prod (cc-516), so `--work-dir` names one of the operator's.
 * That folder may hold other things: there the cleanup takes the loader's own files
 * only, and never the folder.
 *
 * `--require-folds` ENDS A SITTING BEFORE ITS CLAIM when a file it plans has no fold.
 * Without it a missing fold is a normal case: the run downloads the archive, under
 * the claim. The check plans the run the way the run does, from the same state row
 * and the same list, and writes nothing. The run carries the flag too (index.ts),
 * for a list that changed in between.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { UsaSpendingFlagError } from "./flags";
import type { BulkCategory } from "./index";
import { planRun, type ArchiveFile, type ListingDeps, type PlanOpts } from "./listing";
import { RECORD_FILE, removeRecordFile } from "./records";
import { findReduction } from "./reduce";
import { getBaseline, isArchiveDone, loadState, startRun } from "./state";

/** The loader's own folder, when no `--work-dir` names another. */
export const TEMP_WORK_DIR = path.join(os.tmpdir(), "usaspending-bulk");

/** The `--work-dir` folder, made if it is not there. null: the loader's own, which the run makes. */
export function openWorkDir(workDir: string | null): void {
  if (workDir === null) return;
  try {
    fs.mkdirSync(workDir, { recursive: true });
  } catch (err) {
    throw new UsaSpendingFlagError(`--work-dir ${workDir} cannot be used: ${err instanceof Error ? err.message : String(err)}`);
  }
  console.info(`Work folder: ${workDir}`);
}

const HALF_MADE = /\.csv$|\.reducing\.|\.zip\.part$/i;

/**
 * Clear the loader's own temp folder. With `keep` the zips and the finished
 * reductions stay (the other category's too), and only what an interrupted run
 * left half made goes. A record file set aside is never deleted.
 */
export function cleanTempDir(dir: string, keep: boolean): void {
  try {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      if (keep && !HALF_MADE.test(f)) continue;
      if (f.startsWith(`${RECORD_FILE}.aside-`)) continue;
      fs.unlinkSync(path.join(dir, f));
    }
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // best effort
  }
}

/** Is `name` one the loader gives a file of this archive? A --local-archive zip is never ours. */
function isOfArchive(name: string, file: Pick<ArchiveFile, "name" | "localPath">, halfMadeOnly: boolean): boolean {
  if (!name.startsWith(file.name)) return false;
  const rest = name.slice(file.name.length);
  if (rest === ".part" || rest.startsWith(".reducing.")) return true;
  if (halfMadeOnly) return false;
  return rest === ".reduced.gz" || rest === ".reduced.json" || (rest === "" && !file.localPath);
}

/**
 * The same in a folder of the operator's: only files the loader makes for the
 * archives of this run, and this database's record file. Never the folder.
 */
export function cleanWorkDir(
  dir:  string,
  keep: boolean,
  run:  { files: Array<Pick<ArchiveFile, "name" | "localPath">>; category: BulkCategory; database: string },
): void {
  try {
    for (const f of fs.readdirSync(dir)) {
      if (run.files.some((file) => isOfArchive(f, file, keep))) fs.unlinkSync(path.join(dir, f));
    }
    if (!keep && run.category === "contracts") removeRecordFile(dir, run.database);
  } catch {
    // best effort
  }
}

// ---------------------------------------------------------------------------
// --require-folds
// ---------------------------------------------------------------------------

/** What the check has to know of the flags; the run builds its plan from the same. */
export type PlanFlags = Required<Pick<PlanOpts, "force" | "fullFy" | "acceptGap">>;

export interface FoldsReading {
  planned: number;
  /** Files this run has loaded to their end already: they need no fold. */
  loaded:  number;
  missing: ArchiveFile[];
}

/** Which planned files have no fold in `dir`. Reads the state row and USASpending's list; writes nothing. */
export async function readFolds(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db:         any,
  categories: BulkCategory[],
  flags:      PlanFlags,
  dir:        string,
  fy:         number,
  deps:       ListingDeps = {},
): Promise<FoldsReading> {
  const out: FoldsReading = { planned: 0, loaded: 0, missing: [] };
  const state = await loadState(db, { readOnly: true });
  for (const category of categories) {
    const plan = await planRun(category, getBaseline(state, category), fy, { ...flags, ...deps });
    if (plan.error) throw new Error(plan.error);
    if (plan.files.length === 0) continue;
    // In memory only, as the run will do it: another list of files starts over, and
    // then nothing counts as loaded.
    startRun(state, category, { runType: plan.mode, archives: plan.files.map((f) => f.name) });
    for (const file of plan.files) {
      out.planned++;
      if (isArchiveDone(state, category, file.name)) out.loaded++;
      else if (!findReduction(dir, file.name, file.size)) out.missing.push(file);
    }
  }
  return out;
}

export const mbOf = (size: number | null): string => (size === null ? "size unknown" : `${(size / 1024 / 1024).toFixed(0)} MB`);

/** The sitting's check, before the claim. null: go on. Otherwise the exit code: 3 a fold is missing, 1 the plan could not be built. */
export async function refuseWithoutFolds(read: () => Promise<FoldsReading>, dir: string): Promise<1 | 3 | null> {
  let folds: FoldsReading;
  try {
    folds = await read();
  } catch (err) {
    console.error(`The folds could not be checked: ${err instanceof Error ? err.message : String(err)}`);
    console.error("Ended before the claim: nothing was claimed or written");
    return 1;
  }
  if (folds.missing.length > 0) {
    for (const f of folds.missing) console.error(`No fold for ${f.name} (${mbOf(f.size)}) in ${dir}`);
    console.error("Refused before the claim: --require-folds");
    return 3;
  }
  console.info(
    `Folds: ${folds.planned - folds.loaded} of ${folds.planned} planned files` +
    `${folds.loaded > 0 ? `, ${folds.loaded} loaded already` : ""}`,
  );
  return null;
}
