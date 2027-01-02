/**
 * FIX-1274 / FIX-1291 — the USASpending dials, parsed ONCE for both entries.
 *
 * The standalone entry (`src/scripts/usaspending-bulk.ts`, the
 * `data:usaspending-bulk*` scripts) and
 * the CI entry (`pipelines/index.ts usaspending`, `data:usaspending-bulk:ci`)
 * read the same flags through this one function, so a dial cannot mean one
 * thing on a supervised run and another in a workflow.
 *
 *   --category contracts|assistance|both   default both
 *   --force                                the newest Full first, then every
 *                                          delta the baseline has not seen
 *   --fy N                                 fiscal year N's Full, alone; the
 *                                          baseline does not move
 *   --accept-gap                           read a delta although one before it
 *                                          may have been missed (listing.ts)
 *   --only-stored                          update the awards we hold, add none
 *                                          (for the Fulls of older years)
 *   --max-parts N                          parts this INVOCATION may load; a
 *                                          part is 250,000 awards of the reduced
 *                                          file (load.ts)
 *   --max-minutes N                        wall dial; checked at part boundaries
 *                                          and every 100k awards. A soft stop:
 *                                          the current write finishes and the
 *                                          next run goes on from that line
 *   --gate-wait-s N                        box_backoff_gate wait, default 1800.
 *                                          0 = gate OFF — local only
 *   --breather-s N                         sleep between parts, default 60
 *   --keep-archive / --no-keep-archive     keep the downloaded zip and its
 *                                          reduction across invocations
 *                                          (standalone default ON, CI OFF)
 *   --work-dir <path>                      the folder for every file the loader
 *                                          makes: folds, stamps, zips, the record
 *                                          file. Absolute; made if it is not there.
 *                                          Default: usaspending-bulk/ in the OS
 *                                          temp folder (work-dir.ts)
 *   --require-folds                        standalone only: a planned file with no
 *                                          fold in that folder ends the sitting
 *                                          before its claim, exit 3. Without it the
 *                                          run downloads the archive
 *   --witness N                            awards to compare with USASpending's
 *                                          own record when a category completes,
 *                                          0..200, default 200 (witness.ts)
 *   --records N                            contracts: the largest awards no file
 *                                          can check, read from USASpending's own
 *                                          record before the load, one a second.
 *                                          0..5000, default 1000. Beside them, up
 *                                          to 600 that show two transaction
 *                                          numbers. 0 = none of either
 *                                          (records.ts)
 *   --no-undo                              do not keep what is overwritten in an
 *                                          undo file (undo.ts). Refused with
 *                                          --allow-prod. The CI entry keeps none:
 *                                          its disk goes with the runner
 *   --local-archive <zip>                  dev only: this zip is the run's one
 *                                          archive, skip the listing
 *   --shard K/N                            dev only: the awards whose key hashes
 *                                          to K of N
 *   --shard-keys <file>                    dev only: with --shard, these award
 *                                          keys too, one a line
 *   --allow-prod                           createAdminClient's FIX-158 guard
 *
 * Both `--flag value` and `--flag=value` are accepted. An unknown flag is an
 * error, not a no-op: a typo'd `--categroy` silently running BOTH categories
 * against prod is the failure this refuses.
 *
 * Why the two waits are capped at 3000 s: the nightly's reaper reaps a
 * `running` row whose heartbeat is older than 60 min (FIX-1291), and neither
 * the gate's poll nor the breather stamps one. A wait past the reaper's
 * threshold would get a live run reaped.
 */

import * as path from "path";
import type { BulkCategory } from "./index";
import { RECORD_AWARDS } from "./records";
import { WITNESS_AWARDS } from "./witness";

export type CategoryChoice = BulkCategory | "both";
export type UsaSpendingEntry = "standalone" | "ci";

export interface UsaSpendingFlags {
  category:     CategoryChoice;
  /** The categories to run, in order. */
  categories:   BulkCategory[];
  force:        boolean;
  maxParts:     number | null;
  maxMinutes:   number | null;
  /** 0 = the box gate is off (refused with --allow-prod). */
  gateWaitS:    number;
  breatherS:    number;
  keepArchive:  boolean;
  localArchive: string | null;
  /** --work-dir: a folder of the operator's. null = the loader's own, in the OS temp folder. */
  workDir:      string | null;
  requireFolds: boolean;
  /** --fy: that year's Full alone. null = the plan decides. */
  fullFy:       number | null;
  acceptGap:    boolean;
  onlyStored:   boolean;
  witness:      number;
  records:      number;
  undo:         boolean;
  shard:        { index: number; of: number } | null;
  shardKeys:    string | null;
  allowProd:    boolean;
}

export const DEFAULT_GATE_WAIT_S = 1800;
export const DEFAULT_BREATHER_S  = 60;
/** Under the reaper's 60-minute staleness rule, with ten minutes to spare. */
export const MAX_WAIT_S          = 3000;
/** At one request a second, about 80 minutes. */
export const MAX_RECORD_AWARDS   = 5000;
/** The oldest fiscal year USASpending publishes a Full for. */
export const FIRST_FULL_FY       = 2007;

export class UsaSpendingFlagError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsaSpendingFlagError";
  }
}

const VALUE_FLAGS = new Set([
  "--category", "--max-parts", "--max-minutes", "--gate-wait-s", "--breather-s", "--local-archive", "--fy",
  "--witness", "--records", "--shard", "--shard-keys", "--work-dir",
]);
const BOOLEAN_FLAGS = new Set(["--force", "--keep-archive", "--no-keep-archive", "--allow-prod", "--accept-gap", "--only-stored", "--no-undo", "--require-folds"]);

function toNumber(flag: string, raw: string, opts: { integer: boolean; min: number; max?: number }): number {
  const n = Number(raw);
  const bad =
    raw.trim() === "" ||
    !Number.isFinite(n) ||
    (opts.integer && !Number.isInteger(n)) ||
    n < opts.min ||
    (opts.max !== undefined && n > opts.max);
  if (bad) {
    const range = opts.max !== undefined ? `${opts.min}..${opts.max}` : `>= ${opts.min}`;
    throw new UsaSpendingFlagError(
      `${flag} ${JSON.stringify(raw)}: expected ${opts.integer ? "an integer" : "a number"} ${range}`,
    );
  }
  return n;
}

export function parseUsaSpendingFlags(
  argv:  readonly string[],
  entry: UsaSpendingEntry,
): UsaSpendingFlags {
  const values = new Map<string, string>();
  const bools  = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") continue;                 // pnpm's separator, passed through
    const eq   = arg.indexOf("=");
    const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;

    if (VALUE_FLAGS.has(name)) {
      const value = eq > 0 && arg.startsWith("--") ? arg.slice(eq + 1) : argv[++i];
      if (value === undefined || (eq < 0 && value.startsWith("--"))) {
        throw new UsaSpendingFlagError(`${name} needs a value`);
      }
      values.set(name, value);
    } else if (BOOLEAN_FLAGS.has(arg)) {
      bools.add(arg);
    } else {
      throw new UsaSpendingFlagError(`unknown argument ${JSON.stringify(arg)}`);
    }
  }

  const categoryRaw = (values.get("--category") ?? "both").toLowerCase();
  if (categoryRaw !== "contracts" && categoryRaw !== "assistance" && categoryRaw !== "both") {
    throw new UsaSpendingFlagError(
      `--category ${JSON.stringify(categoryRaw)}: expected contracts, assistance or both`,
    );
  }
  const category = categoryRaw as CategoryChoice;
  const categories: BulkCategory[] =
    category === "both" ? ["contracts", "assistance"] : [category];

  const maxPartsRaw   = values.get("--max-parts");
  const maxMinutesRaw = values.get("--max-minutes");
  const gateRaw       = values.get("--gate-wait-s");
  const breatherRaw   = values.get("--breather-s");
  const fyRaw         = values.get("--fy");
  const witnessRaw    = values.get("--witness");
  const recordsRaw    = values.get("--records");
  const shardRaw      = values.get("--shard");
  const shard         = shardRaw === undefined ? null : /^(\d+)\/(\d+)$/.exec(shardRaw);
  if (shardRaw !== undefined && (!shard || Number(shard[2]) < 1 || Number(shard[1]) >= Number(shard[2]))) {
    throw new UsaSpendingFlagError(`--shard ${JSON.stringify(shardRaw)}: expected K/N with 0 <= K < N`);
  }

  const workDirRaw = values.get("--work-dir");
  if (workDirRaw !== undefined && !path.isAbsolute(workDirRaw)) {
    throw new UsaSpendingFlagError(`--work-dir ${JSON.stringify(workDirRaw)}: expected an absolute path`);
  }

  if (bools.has("--keep-archive") && bools.has("--no-keep-archive")) {
    throw new UsaSpendingFlagError("--keep-archive and --no-keep-archive are mutually exclusive");
  }

  const flags: UsaSpendingFlags = {
    category,
    categories,
    force:        bools.has("--force"),
    maxParts:     maxPartsRaw === undefined ? null : toNumber("--max-parts", maxPartsRaw, { integer: true, min: 1 }),
    maxMinutes:   maxMinutesRaw === undefined ? null : toNumber("--max-minutes", maxMinutesRaw, { integer: false, min: 0.01 }),
    gateWaitS:    gateRaw === undefined
      ? DEFAULT_GATE_WAIT_S
      : toNumber("--gate-wait-s", gateRaw, { integer: true, min: 0, max: MAX_WAIT_S }),
    breatherS:    breatherRaw === undefined
      ? DEFAULT_BREATHER_S
      : toNumber("--breather-s", breatherRaw, { integer: false, min: 0, max: MAX_WAIT_S }),
    keepArchive:  bools.has("--keep-archive")
      ? true
      : bools.has("--no-keep-archive")
        ? false
        : entry === "standalone",
    localArchive: values.get("--local-archive") ?? null,
    workDir:      workDirRaw === undefined ? null : path.resolve(workDirRaw),
    requireFolds: bools.has("--require-folds"),
    fullFy:       fyRaw === undefined ? null : toNumber("--fy", fyRaw, { integer: true, min: FIRST_FULL_FY }),
    acceptGap:    bools.has("--accept-gap"),
    onlyStored:   bools.has("--only-stored"),
    witness:      witnessRaw === undefined
      ? WITNESS_AWARDS
      : toNumber("--witness", witnessRaw, { integer: true, min: 0, max: WITNESS_AWARDS }),
    records:      recordsRaw === undefined
      ? RECORD_AWARDS
      : toNumber("--records", recordsRaw, { integer: true, min: 0, max: MAX_RECORD_AWARDS }),
    undo:         entry === "standalone" && !bools.has("--no-undo"),
    shard:        shard ? { index: Number(shard[1]), of: Number(shard[2]) } : null,
    shardKeys:    values.get("--shard-keys") ?? null,
    allowProd:    bools.has("--allow-prod"),
  };

  // FIX-1291 — the two levers that exist for the clone rehearsal are refused
  // wherever prod is in play. --allow-prod is on both prod scripts (:ci, :prod).
  if (flags.allowProd && flags.gateWaitS === 0) {
    throw new UsaSpendingFlagError(
      "--gate-wait-s 0 turns the box gate OFF, which is local-only — refused with --allow-prod (FIX-1291)",
    );
  }
  if (flags.allowProd && flags.localArchive !== null) {
    throw new UsaSpendingFlagError("--local-archive is a dev lever — refused with --allow-prod (FIX-1291)");
  }
  if (flags.allowProd && (flags.shard !== null || flags.shardKeys !== null)) {
    throw new UsaSpendingFlagError("--shard loads a part of the awards: a rehearsal lever — refused with --allow-prod (FIX-1298)");
  }
  if (flags.allowProd && flags.witness === 0) {
    throw new UsaSpendingFlagError("--witness 0 turns the check against USASpending off — refused with --allow-prod (FIX-1298)");
  }
  if (flags.allowProd && bools.has("--no-undo")) {
    throw new UsaSpendingFlagError("--no-undo leaves no way back from a load — refused with --allow-prod (cc-499)");
  }
  if (flags.shardKeys !== null && flags.shard === null) {
    throw new UsaSpendingFlagError("--shard-keys adds awards to a --shard — pass both");
  }
  if (flags.localArchive !== null && categories.length !== 1) {
    throw new UsaSpendingFlagError(
      "--local-archive is one category's zip — pass --category contracts or --category assistance",
    );
  }
  if (flags.localArchive !== null && flags.force) {
    throw new UsaSpendingFlagError("--local-archive is the run's one archive — --force (a Full re-run) contradicts it");
  }
  if (flags.requireFolds && entry === "ci") {
    throw new UsaSpendingFlagError("--require-folds is for a sitting by hand: a CI run folds as it goes (FIX-1598)");
  }
  if (flags.requireFolds && flags.localArchive !== null) {
    throw new UsaSpendingFlagError("--local-archive hands the loader a zip to fold — --require-folds contradicts it");
  }
  if (flags.fullFy !== null && (flags.force || flags.localArchive !== null)) {
    throw new UsaSpendingFlagError("--fy names the one Full to read — it cannot go with --force or --local-archive");
  }

  return flags;
}
