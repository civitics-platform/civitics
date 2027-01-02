/**
 * USASpending bulk archive pipeline — supersedes the paginated API approach.
 *
 * Downloads pre-built annual award archives from:
 *   https://files.usaspending.gov/award_data_archive/
 *
 * Two categories supported:
 *   - "contracts"   → procurement contracts (FY{year}_All_Contracts_*.zip)
 *   - "assistance"  → grants & financial assistance (FY{year}_All_Assistance_*.zip)
 *
 * Advantages over the legacy paginated API approach (removed in FIX-224):
 *   - All agencies (not just the hardcoded top 20)
 *   - All award sizes (no $1M minimum)
 *   - All awards in the FY (not just top 100 per agency)
 *   - Static files — no rate limits, no async polling
 *
 * Strategy:
 *   - ./listing.ts asks USASpending's API which files there are and plans the
 *     run: with no baseline (or --force) the newest Full, then every delta the
 *     baseline has not seen; otherwise the deltas since the baseline; --fy N
 *     that year's Full alone.
 *   - Each archive — Full OR Delta — holds MULTIPLE 1,000,000-row CSV parts
 *     inside one zip (the December 2026 contracts Full = 6 parts); ./zip.ts
 *     enumerates every one (FIX-766).
 *   - ./reduce.ts folds the whole archive to one line an AWARD first, outside
 *     Postgres. ./amount.ts says what the award's total is. ./load.ts writes the
 *     lines, a part at a time, through ./writer.ts applyAwards (FIX-1298).
 *   - The agency is matched by name against public.agencies when a line is
 *     written; an award with no agency of ours is counted and listed by name.
 *   - The row's key is the AWARD key: contract_award_unique_key /
 *     assistance_award_unique_key.
 *   - For assistance, only grant-shaped assistance_type_codes (./codes.ts);
 *     loans, insurance, and direct payments are skipped because the
 *     financial_relationships enum has no row for them.
 *   - ./undo.ts keeps every row a standalone run overwrites on this machine,
 *     before the statement goes; scripts/usaspending-undo.mjs puts them back.
 *   - `D` rows are never applied. An award that only `D` rows name, and that we
 *     store, is listed in the run's metadata for a supervised step.
 *   - ./records.ts reads the largest contracts no file can check from
 *     USASpending's own record, before the first write; those rows take its total,
 *     unless it is plainly short.
 *   - ./witness.ts compares up to 200 other awards with that record at the end.
 *
 * State: pipeline_state.usaspending_bulk_state (DB, JSONB per-category — FIX-739;
 *        see ./state.ts). Was a runner-local .usaspending-bulk-state.json that
 *        died with each ephemeral CI runner, so every dispatch re-ran Full and
 *        delta mode was dead in CI. Each DB holds its own state; a one-time lift
 *        migrates the legacy file's active-env slice on first run. Every run
 *        saves its place, a line of the reduced file, as it goes: a killed or
 *        dial-stopped invocation goes on from there.
 *
 * FIX-1274 / FIX-1291 — a prod writer that can run for hours is made visible
 * and stoppable (ENGINEERING_PLAYBOOK rule C9):
 *   - the dials (./flags.ts): --category, --max-parts, --max-minutes,
 *     --gate-wait-s, --breather-s, --keep-archive, --local-archive, --fy,
 *     --accept-gap, --only-stored, --witness, --records, --work-dir,
 *     --require-folds;
 *   - the box gate: box_backoff_gate('usaspending-bulk', N) before each part and
 *     at every 100k awards; not clear after the wait → the category stops
 *     `partial` with metadata.gate;
 *   - a heartbeat: metadata.heartbeat_at on the data_sync_log row at every flush
 *     and part boundary — reap_stale_sync_log() reads it before started_at
 *     (migration 20261010050000), so a live run spanning the nightly's reap is
 *     no longer reaped;
 *   - the claim: the standalone entry runs under the FIX-950 supervised-session
 *     claim; the CI entry claims nothing and writes `skipped` when a session is
 *     held (runUsaSpendingBulkCi);
 *   - the tail: VACUUM (ANALYZE) external_source_refs when a category
 *     completes. NOT financial_relationships / financial_entities — their
 *     owners are `fr-vacuum-analyze` and `fe-vacuum-analyze` (FIX-1133), which
 *     the dispatcher starts on their dead rows and which defer to a held session.
 *
 * Run standalone — src/scripts/usaspending-bulk.ts (every standalone run takes
 * the claim, local too, FIX-950):
 *   cd packages/data && pnpm run data:usaspending-bulk                 # both categories, local
 *   cd packages/data && pnpm run data:usaspending-bulk -- --category contracts --max-parts 2
 *   cd packages/data && pnpm run data:usaspending-bulk-assistance
 *   cd packages/data && pnpm run data:usaspending-bulk:prod -- --category contracts --max-minutes 240
 *   cd packages/data && pnpm run data:usaspending-bulk:prod -- --category contracts --fy 2025 --only-stored
 */

import * as https    from "https";
import * as http     from "http";
import * as fs       from "fs";
import * as path     from "path";
import type { Client } from "pg";
import { createAdminClient } from "@civitics/db";
import {
  startSync,
  completeSync,
  failSync,
  skipSync,
  type PipelineResult,
} from "../sync-log";
import { applyAwards, FR_COLUMNS } from "./writer";
import { UNDO_DIR, UndoFile } from "./undo";
import {
  askRecords,
  chooseRecords,
  describeRecords,
  figuresOf,
  readRecordFile,
  readUnchecked,
  RECORD_AWARDS,
  recordStamp,
  refusedOf,
  removeRecordFile,
  SPLIT_AWARDS,
  writeRecordFile,
  type RecordFile,
  type StoredBasis,
} from "./records";
import { withDirectClient } from "../../lib/direct-pg-upsert";
import { buildDbUrl } from "../../lib/heavy-rebuild";
import {
  readProdSessionState,
  withClient,
  type ProdSessionState,
} from "../../lib/prod-session";
import { prodSessionHoldReason } from "../nightly-hold";
import { awardTotal } from "./amount";
import { classifyAssistanceCode } from "./codes";
import {
  addCounts,
  emptyCounts,
  loadPart,
  PART_AWARDS,
  settledAtZero,
  type GateReading,
  type LoadCounts,
  type PartOutcome,
  type StopReason,
  type StopSignal,
} from "./load";
import { planRun, type ArchiveFile, type FyMeta } from "./listing";
import { findReduction, readReduction, reduceArchive, removeReduction, type AwardSum, type Reduction } from "./reduce";
import {
  chooseWitnesses,
  fetchAwardTotal,
  hashOf,
  readWitness,
  WITNESS_AWARDS,
  WitnessPicker,
  type StoredAmount,
  type WitnessReading,
} from "./witness";
import {
  DEFAULT_BREATHER_S,
  DEFAULT_GATE_WAIT_S,
  type UsaSpendingFlags,
} from "./flags";
import {
  loadRecordKeys,
  loadState,
  saveRecordKeys,
  saveState,
  getBaseline,
  startRun,
  cursorFor,
  setCursor,
  isArchiveDone,
  markArchiveDone,
  completeRun,
  describeState,
  envKey,
} from "./state";
import { cleanTempDir, cleanWorkDir, mbOf, TEMP_WORK_DIR } from "./work-dir";

export type { GateReading, StopReason, StopSignal } from "./load";

export {
  planRun,
  resolveFullFiles,
  localArchiveFile,
  type ArchiveFile,
  type RunPlan,
} from "./listing";

// ---------------------------------------------------------------------------
// Category config
// ---------------------------------------------------------------------------

export type BulkCategory = "contracts" | "assistance";

interface CategoryConfig {
  category:           BulkCategory;
  syncLogName:        "usaspending_bulk" | "usaspending_bulk_assistance";
  relationshipType:   "contract" | "grant";
}

const CATEGORY_CONFIGS: Record<BulkCategory, CategoryConfig> = {
  contracts: {
    category:          "contracts",
    syncLogName:       "usaspending_bulk",
    relationshipType:  "contract",
  },
  assistance: {
    category:          "assistance",
    syncLogName:       "usaspending_bulk_assistance",
    relationshipType:  "grant",
  },
};

// ---------------------------------------------------------------------------
// Fiscal year helper
// ---------------------------------------------------------------------------

export function currentFy(): number {
  const now = new Date();
  // FY runs Oct 1 → Sep 30; month is 0-based, so month >= 9 means Oct+
  return now.getUTCMonth() >= 9 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
}

// ---------------------------------------------------------------------------
// Download helper (follows redirects, works for http + https)
// ---------------------------------------------------------------------------

function downloadFile(url: string, destPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const follow = (u: string): void => {
      const lib = u.startsWith("https") ? https : http;
      const file = fs.createWriteStream(destPath);
      lib.get(u, (res) => {
        if (res.statusCode === 301 || res.statusCode === 302) {
          res.resume();
          file.destroy();
          follow(res.headers.location ?? u);
          return;
        }
        if (res.statusCode !== 200) {
          file.destroy();
          reject(new Error(`HTTP ${res.statusCode} — ${u}`));
          return;
        }
        res.pipe(file);
        file.on("finish", () => file.close(() => resolve()));
        file.on("error", (err) => {
          fs.unlink(destPath, () => undefined);
          reject(err);
        });
      }).on("error", (err) => {
        file.destroy();
        reject(err);
      });
    };
    follow(url);
  });
}

/**
 * FIX-1274 — get the archive onto disk. With --keep-archive a zip already at
 * `zipPath` whose size matches the listing's is reused (a 1.45 GB delta is not
 * re-fetched for every invocation of a multi-invocation catch-up); anything
 * else is downloaded to `<zip>.part` and renamed, so an interrupted download
 * can never pass for a complete one.
 */
async function ensureArchive(file: ArchiveFile, zipPath: string, keepArchive: boolean): Promise<void> {
  if (keepArchive && fs.existsSync(zipPath)) {
    const have = fs.statSync(zipPath).size;
    if (file.size !== null && have === file.size) {
      console.info(`    Reusing kept archive ${zipPath} (${(have / 1024 / 1024).toFixed(0)} MB, size matches the listing)`);
      return;
    }
    console.info(
      `    Kept archive ${zipPath} is ${have} bytes, the listing says ${file.size ?? "unknown"} — re-downloading`,
    );
  }
  console.info("    Downloading (large file — please wait)...");
  const partPath = `${zipPath}.part`;
  await downloadFile(file.url, partPath);
  fs.renameSync(partPath, zipPath);
}

// ---------------------------------------------------------------------------
// Agency map
// ---------------------------------------------------------------------------

async function loadAgencyMap(
  db: ReturnType<typeof createAdminClient>,
): Promise<Map<string, string>> {
  const { data, error } = await db
    .from("agencies")
    .select("id, name, acronym");

  if (error || !data) {
    console.error("  Failed to load agencies:", error?.message);
    return new Map();
  }

  const map = new Map<string, string>();
  for (const row of data as Array<{ id: string; name: string | null; acronym: string | null }>) {
    if (row.name) {
      const upper = row.name.toUpperCase().trim();
      map.set(upper, row.id);
      // Also index without "U.S. " prefix so CSV names like "Department of Agriculture"
      // match DB entries like "U.S. Department of Agriculture".
      const stripped = upper.replace(/^U\.S\.\s+/, "");
      if (stripped !== upper) map.set(stripped, row.id);
    }
    if (row.acronym) map.set(row.acronym.toUpperCase().trim(), row.id);
  }

  console.info(`  Loaded ${data.length} agencies (${map.size} name/acronym keys)`);
  return map;
}

/** Our agency for an award: its sub-agency by name, else its department. */
function agencyIdOf(map: Map<string, string>, a: Pick<AwardSum, "agency" | "subAgency">): string | undefined {
  const subRaw = a.subAgency.toUpperCase().trim();
  const subKey = subRaw.replace(/^U\.S\.\s+/, "");
  const agRaw  = a.agency.toUpperCase().trim();
  const agKey  = agRaw.replace(/^U\.S\.\s+/, "");
  return (subKey ? map.get(subKey) ?? map.get(subRaw) : undefined) ?? map.get(agKey) ?? map.get(agRaw);
}

export const GATE_JOB = "usaspending-bulk";

/**
 * FIX-1291 — the shared box gate the pg_cron rollups use (P1-A), read at a
 * unit boundary. Returns null when the gate is off (--gate-wait-s 0, local
 * only). The direct client connects as `postgres`, the function's owner, so it
 * needs no grant beyond the one service_role already has.
 */
async function readGate(client: Client, waitS: number): Promise<GateReading | null> {
  if (waitS <= 0) return null;
  const res = await client.query<{ g: GateReading }>(
    `SELECT public.box_backoff_gate($1, $2) AS g`,
    [GATE_JOB, waitS],
  );
  const g = res.rows[0]?.g ?? null;
  if (g && !g.clear) {
    console.warn(
      `    [box gate] not clear after ${g.waited_s}s (reason=${g.reason}, polls=${g.polls}) — stopping (FIX-1291)`,
    );
  }
  return g;
}

/**
 * FIX-1291 — stamp `metadata.heartbeat_at` on this run's data_sync_log row.
 * reap_stale_sync_log() reads it before `started_at`, so a run that is still
 * writing is never reaped as an orphan. One small UPDATE per 1,000-row flush
 * (≤ 0.2/s at the 10-08 rate) plus the part boundaries. Best-effort: a failed
 * stamp is logged once per part and never stops the load.
 */
async function heartbeat(
  client: Client,
  logId:  string,
  extra:  Record<string, unknown> = {},
): Promise<boolean> {
  if (!logId) return true;
  try {
    await client.query(
      `UPDATE public.data_sync_log
          SET metadata = COALESCE(metadata, '{}'::jsonb)
                         || jsonb_build_object('heartbeat_at', now())
                         || $2::jsonb
        WHERE id = $1`,
      [logId, JSON.stringify(extra)],
    );
    return true;
  } catch (err) {
    console.warn(`    [heartbeat] stamp failed (continuing): ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** What the load loop may do, and where it reports to. */
interface LoadControl {
  /** data_sync_log row id ("" when startSync could not write one). */
  logId:      string;
  /** 0 = gate off. */
  gateWaitS:  number;
  /** Epoch ms after which the part stops at its next 100k line; null = none. */
  deadlineMs: number | null;
  onlyStored: boolean;
  wanted?:    (key: string) => boolean;
  zeroOn:     ReadonlyMap<string, string>;
  records:    ReadonlyMap<string, number>;
  undo:       UndoFile | null;
  saveCursor: (row: number) => Promise<void>;
  onNoAgency: (a: AwardSum, cents: number) => void;
}

/**
 * One part of the reduced file, on its own direct client: the gate, then the
 * lines. FIX-586: one session-pooler client for the whole part, with the raised
 * 90 min statement_timeout, not one per write.
 */
async function processPart(
  cfg:       CategoryConfig,
  rows:      ReturnType<typeof readReduction>,
  cursor:    number,
  agencyMap: Map<string, string>,
  ctl:       LoadControl,
  label:     string,
): Promise<PartOutcome> {
  return withDirectClient(async (client) => {
    const gate = async (): Promise<StopSignal | null> => {
      const g = await readGate(client, ctl.gateWaitS);
      return g && !g.clear ? { reason: "gate", gate: g } : null;
    };
    // The gate BEFORE the part — before a line is read.
    const shut = await gate();
    if (shut) return { counts: emptyCounts(), cursor, ended: false, stop: shut };
    await heartbeat(client, ctl.logId, { heartbeat_part: label });

    const part = await loadPart(rows, cursor, {
      category:   cfg.category,
      agencyOf:   (a) => agencyIdOf(agencyMap, a),
      wanted:     ctl.wanted,
      zeroOn:     ctl.zeroOn,
      records:    ctl.records,
      apply:      (batch) => applyAwards(client, batch, { onlyStored: ctl.onlyStored, undo: ctl.undo }),
      gate,
      beat:       async () => { await heartbeat(client, ctl.logId); },
      saveCursor: ctl.saveCursor,
      deadlineMs: ctl.deadlineMs,
      onNoAgency: ctl.onNoAgency,
    });
    await heartbeat(client, ctl.logId, { heartbeat_part: label });
    return part;
  });
}

// ---------------------------------------------------------------------------
// After the last line: the deletions and the witness
// ---------------------------------------------------------------------------

/** What `D` rows leave behind: awards we store and no file shows live. */
interface DeletedReading {
  /** Awards that only `D` rows name, over the whole run. */
  no_live_transaction: number;
  /** Of those, the ones we store. Never deleted by the loader (B8). */
  stored: Array<{ key: string; dollars: number }>;
  stored_dollars: number;
}

/**
 * One more pass over the run's reduced files. It drops from `gone` every award a
 * file of this run shows live, and draws the witness's candidates: never an award
 * that took its figure from the record it would be compared with, or whose record
 * was refused (`asked`).
 */
export async function closingPass(
  cfg:        CategoryConfig,
  reductions: Reduction[],
  witness:    number,
  asked:      { has(key: string): boolean },
  wanted?:    (key: string) => boolean,
): Promise<{ gone: string[]; candidates: string[] }> {
  const gone = new Set(reductions.flatMap((r) => r.stamp.deleted.gone).filter((k) => !wanted || wanted(k)));
  const picker = new WitnessPicker(Math.max(1, witness));
  for (const r of reductions) {
    for await (const { key, award } of readReduction(r)) {
      if (gone.size > 0) gone.delete(key);
      if (witness === 0 || asked.has(key) || (wanted && !wanted(key))) continue;
      const total = awardTotal(cfg.category, award);
      if (total) picker.add(key, total.cents);
    }
  }
  return { gone: [...gone].sort(), candidates: picker.keys() };
}

/** `witnessOnly`: the rows a witness can speak to — labelled, and not the record's own figure. */
async function readStoredAmounts(client: Client, keys: string[], witnessOnly: boolean): Promise<StoredAmount[]> {
  if (keys.length === 0) return [];
  const res = await client.query<{ key: string; cents: string }>(
    `SELECT usaspending_award_id AS key, COALESCE(amount_cents, 0)::text AS cents
       FROM public.financial_relationships
      WHERE usaspending_award_id = ANY($1::text[])
        AND (NOT $2::boolean OR metadata->>'amount_basis' <> 'award_record')
      ORDER BY 1`,
    [keys, witnessOnly],
  );
  return res.rows.map((r) => ({ key: r.key, cents: Number(r.cents) }));
}

async function readStoredBasis(client: Client, keys: string[]): Promise<StoredBasis> {
  const res = await client.query<{ key: string; basis: string | null; as_of: string | null }>(
    `SELECT usaspending_award_id AS key, metadata->>'amount_basis' AS basis, metadata->>'as_of' AS as_of
       FROM public.financial_relationships
      WHERE usaspending_award_id = ANY($1::text[])`,
    [keys],
  );
  return new Map(res.rows.map((r) => [r.key, { basis: r.basis, asOf: r.as_of }]));
}

/**
 * The largest awards no file of the run can check, and those of two transaction
 * numbers, at USASpending's own total (./records.ts). What was asked is kept beside
 * the folds, so a resumed run asks for what is missing only. null when `goOn`
 * stopped it.
 */
async function readRecords(
  db:         ReturnType<typeof createAdminClient>,
  workDir:    string,
  reductions: Reduction[],
  opts: {
    limit: number; onlyStored: boolean; agencyMap: Map<string, string>;
    wanted?: (key: string) => boolean; goOn: () => Promise<boolean>;
  },
): Promise<{ figures: Map<string, number>; refused: Set<string>; file: RecordFile } | null> {
  const stamp = recordStamp(
    `${reductions.map((r) => `${r.stamp.archive}:${r.stamp.size}:${r.stamp.version}`).join("+")}|${opts.limit}+${SPLIT_AWARDS}|${opts.onlyStored}`,
    envKey(),
  );
  const known = await loadRecordKeys(db);
  let file = readRecordFile(workDir, stamp);
  if (file) {
    console.info(`  [records] going on: ${file.answers.size} of ${file.chosen.length} awards were asked for already`);
  } else {
    const found = await readUnchecked(
      reductions.map((r) => () => readReduction(r)),
      { known, agencyOf: (a) => agencyIdOf(opts.agencyMap, a), wanted: opts.wanted },
    );
    const chosen = await withDirectClient((client) => chooseRecords(found, {
      limit: opts.limit, split: SPLIT_AWARDS, onlyStored: opts.onlyStored, stored: (keys) => readStoredBasis(client, keys),
    }));
    file = { chosen, answers: new Map() };
    console.info(`  [records] ${found.unchecked.size.toLocaleString()} awards no file can check; asking USASpending for ${chosen.length}, one a second (${chosen.filter((c) => c.why === "split").length} for showing two transaction numbers)`);
  }
  const aside = writeRecordFile(workDir, stamp, file);
  if (aside) console.info(`  [records] the record file that was there is another run's or another database's: kept as ${aside}`);
  const { stopped } = await askRecords(workDir, file, { total: fetchAwardTotal, sleep, goOn: opts.goOn });
  if (stopped === "deadline") return null;
  const r = describeRecords(file);
  if (stopped === "refused") console.warn(`  ⚠ [records] USASpending refused too many in a row; ${r.not_asked} not asked. They keep the running total`);
  console.info(
    `  [records] ${r.answered} answered, ${r.not_answered} not. The largest unchecked: $${r.file_dollars.toLocaleString()} in the files, ` +
    `$${r.record_dollars.toLocaleString()} in the record; ${r.off_5_pct} differ by over 5 %`,
  );
  if (r.split.asked > 0) {
    console.info(
      `  [records] of two transaction numbers, beside them: ${r.split.taken} of ${r.split.asked} taken, ` +
      `$${r.split.file_dollars.toLocaleString()} in the files, $${r.split.record_dollars.toLocaleString()} in the record`,
    );
  }
  for (const p of r.refused) {
    console.warn(`  ⚠ [records] refused, under a tenth of the files' figure: ${p.key} files $${p.file.toLocaleString()} record $${p.record.toLocaleString()}`);
  }
  const figures = figuresOf(file);
  // Before the first row is written: a run that dies after it still knows them.
  if ([...figures.keys()].some((k) => !known.has(k))) await saveRecordKeys(db, new Set([...known, ...figures.keys()]));
  return { figures, refused: refusedOf(file), file };
}

function printWitness(w: WitnessReading): void {
  console.info(
    `  [witness] ${w.read} of ${w.asked} awards read from USASpending's own record: ` +
    `${w.equal} equal, ${w.within_1_pct} within 1 %, ${w.off} off by more than 5 %` +
    `${w.unread > 0 ? `, ${w.unread} not answered` : ""}`,
  );
  for (const m of w.misses.slice(0, 10)) {
    console.info(`    off: ${m.key} ours $${m.ours.toLocaleString()} theirs $${m.theirs.toLocaleString()}`);
  }
  if (w.asked > 0 && w.read === 0) console.warn("  ⚠ [witness] nothing was read: these amounts are not confirmed");
}

/** `06 169,310, F006 13,676` — most rows first. */
function describeCodes(codes: Record<string, number>): string {
  const rows = Object.entries(codes).sort((a, b) => b[1] - a[1]);
  return rows.length === 0 ? "0" : rows.map(([c, n]) => `${c || "(blank)"} ${n.toLocaleString()}`).join(", ");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * FIX-1274 C8 — the bulk-rewrite tail (CLAUDE.md, FIX-943), scoped by owner.
 * external_source_refs has NO vacuum owner, so the landing vacuums it.
 * financial_relationships and financial_entities DO — `fr-vacuum-analyze` and
 * `fe-vacuum-analyze`, dispatched on their dead rows since October 2026, no
 * longer at an hour — and a script VACUUM of FR on prod is FIX-1133's front-door
 * incident, so they are left to them. A fresh client: VACUUM cannot run inside a transaction block, and the
 * direct client is autocommit.
 */
async function vacuumExternalSourceRefs(): Promise<Record<string, unknown>> {
  const t0 = Date.now();
  try {
    await withDirectClient((client) => client.query("VACUUM (ANALYZE) public.external_source_refs"));
    const seconds = +((Date.now() - t0) / 1000).toFixed(1);
    console.info(`  [tail] VACUUM (ANALYZE) external_source_refs — ${seconds}s (FR/FE: their owners, FIX-1133)`);
    return { ok: true, seconds };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`  [tail] VACUUM (ANALYZE) external_source_refs failed (continuing): ${msg}`);
    return { ok: false, seconds: +((Date.now() - t0) / 1000).toFixed(1), error: msg.slice(0, 300) };
  }
}

// ---------------------------------------------------------------------------
// Main pipeline — one category
// ---------------------------------------------------------------------------

export interface BulkPipelineOpts {
  force?:        boolean;
  category?:     BulkCategory;
  /** Parts (./load.ts PART_AWARDS) this category may load in this invocation; null = no limit. */
  maxParts?:     number | null;
  /** Epoch ms of the --max-minutes wall; null = none. */
  deadlineMs?:   number | null;
  /** box_backoff_gate wait. 0 = off (local only — the flag parser refuses it with --allow-prod). */
  gateWaitS?:    number;
  /** Sleep between parts. */
  breatherS?:    number;
  /** Keep the zip and its reduction across invocations; both go when the category completes. */
  keepArchive?:  boolean;
  /** Dev lever: this zip is the run's one archive. */
  localArchive?: string | null;
  /** --work-dir: a folder of the operator's (./work-dir.ts). Absent or null = the loader's own, in the OS temp folder. */
  workDir?:      string | null;
  /** --require-folds: a file with no fold fails the category; nothing is downloaded. */
  requireFolds?: boolean;
  /** --fy: that year's Full alone; the baseline does not move. */
  fullFy?:       number | null;
  /** --accept-gap: read a delta although one before it may have been missed. */
  acceptGap?:    boolean;
  /** --only-stored: update the awards we hold, add none. */
  onlyStored?:   boolean;
  /** Awards to compare with USASpending's own record at the end; 0 = none. */
  witness?:      number;
  /** Contracts: the largest unchecked awards to read from USASpending's own record; 0 = none. */
  records?:      number;
  /** Keep what is overwritten in an undo file on this machine (./undo.ts). */
  undo?:         boolean;
  /** Dev lever: the awards whose key hashes to `index` of `of`, and `keys`. */
  shard?:        { index: number; of: number; keys: ReadonlySet<string> } | null;
}

export interface BulkPipelineResult extends PipelineResult {
  status:              "complete" | "partial" | "failed";
  stopReason:          StopReason | null;
  /** Parts loaded by THIS invocation. */
  partsThisInvocation: number;
}

export async function runUsaSpendingBulkPipeline(
  opts: BulkPipelineOpts = {},
): Promise<BulkPipelineResult> {
  const cfg         = CATEGORY_CONFIGS[opts.category ?? "contracts"];
  const keepArchive = opts.keepArchive ?? false;
  const gateWaitS   = opts.gateWaitS ?? DEFAULT_GATE_WAIT_S;
  const breatherS   = opts.breatherS ?? DEFAULT_BREATHER_S;
  const maxParts    = opts.maxParts ?? null;
  const deadlineMs  = opts.deadlineMs ?? null;
  const workDir     = opts.workDir ?? TEMP_WORK_DIR;
  let planned: ArchiveFile[] = [];
  const cleanUp = (): void => {
    if (opts.workDir) cleanWorkDir(workDir, keepArchive, { files: planned, category: cfg.category, database: envKey() });
    else cleanTempDir(workDir, keepArchive);
  };

  console.info(`\n=== USASpending bulk archive pipeline (${cfg.category}) ===`);
  const logId = await startSync(cfg.syncLogName);
  const db    = createAdminClient();

  const shard   = opts.shard ?? null;
  const witness = opts.witness ?? WITNESS_AWARDS;
  const recordAwards = cfg.category === "contracts" ? (opts.records ?? RECORD_AWARDS) : 0;
  const wanted  = shard
    ? (key: string): boolean => shard.keys.has(key) || hashOf(key) % shard.of === shard.index
    : undefined;
  const totals: LoadCounts = emptyCounts();
  let fyMeta: FyMeta | null = null;
  let partsThisInvocation = 0;
  // FIX-1274 — every exit path writes these (complete / partial / failed).
  const runMeta: Record<string, unknown> = {
    run_type:    null,
    archive:     null,
    archives:    [],
    stop_reason: null,
    dials: {
      max_parts:    maxParts,
      max_minutes_deadline: deadlineMs === null ? null : new Date(deadlineMs).toISOString(),
      gate_wait_s:  gateWaitS,
      breather_s:   breatherS,
      keep_archive: keepArchive,
      local_archive: opts.localArchive ? path.basename(opts.localArchive) : null,
      require_folds: opts.requireFolds ?? false,
      only_stored:   opts.onlyStored ?? false,
      witness,
      records:       recordAwards,
      ...(shard ? { shard: `${shard.index}/${shard.of}`, shard_keys: shard.keys.size } : {}),
    },
  };
  const rowMeta = (): Record<string, unknown> => ({
    ...(fyMeta ?? {}),
    ...runMeta,
    parts_this_invocation: partsThisInvocation,
    fr_rows_changed:       totals.changed,
    awards:                totals,
  });
  /** rows_inserted / rows_updated: what the server did, not what was sent. */
  const counted = (): Pick<PipelineResult, "inserted" | "updated" | "failed" | "estimatedMb"> => ({
    inserted: totals.added, updated: Math.max(0, totals.changed - totals.added), failed: totals.failed, estimatedMb: 0,
  });

  let undo: UndoFile | null = null;
  const undoMeta = (): void => {
    if (undo) runMeta["undo"] = { file: undo.path, rows_kept: undo.kept, keys_added: undo.added, mb: +(undo.bytes / 1024 / 1024).toFixed(1) };
  };

  try {
    // ── [1/5] Plan: Full or Delta, listing only what that mode needs ───────
    console.info("\n  [1/5] Discovering archive files...");
    const fy = currentFy();

    // FIX-739: DB-backed state (one-time lift from the legacy file on first run).
    const state    = await loadState(db);
    console.info(`  State: ${describeState(state, cfg.category)}`);
    const baseline = getBaseline(state, cfg.category);

    const plan = await planRun(cfg.category, baseline, fy, {
      localArchive: opts.localArchive ?? null,
      force:        opts.force ?? false,
      fullFy:       opts.fullFy ?? null,
      acceptGap:    opts.acceptGap ?? false,
    });
    planned = plan.files;
    fyMeta = plan.fyMeta;
    runMeta["run_type"] = plan.mode;
    if (plan.chain) runMeta["chain"] = plan.chain;

    if (plan.mode === "full" && plan.fyMeta) {
      if (plan.fyMeta.fiscal_year_fallback) {
        console.info(`  FY${fy} Full: not published yet; falling back to FY${fy - 1}`);
      }
    }
    for (const f of plan.files) {
      console.info(`  To read: ${f.name} (${mbOf(f.size)})`);
    }
    if (plan.chain?.broken && !plan.error) {
      console.warn(
        `  ⚠ ${plan.chain.longest_step_days} days between baseline ${plan.chain.baseline} and the delta of ` +
        `${plan.chain.newest_unread}: a delta may be missing. ` +
        (plan.chain.full_in_plan
          ? `${plan.chain.full_in_plan} fills it for its own fiscal year only.`
          : "--accept-gap was passed; the hole stays."),
      );
    }

    if (plan.error) {
      console.warn(`  ${plan.error}`);
      await failSync(logId, plan.error, rowMeta());
      return { inserted: 0, updated: 0, failed: 1, estimatedMb: 0, status: "failed", stopReason: null, partsThisInvocation };
    }

    // ── [2/5] Run identity: begin or resume ─────────────────────────────────
    console.info("\n  [2/5] Determining run mode...");
    if (plan.nothingToDo) {
      console.info(`  The listing was read; no delta is newer than ${baseline?.lastArchiveDate} — nothing to do`);
      await completeSync(logId, { inserted: 0, updated: 0, failed: 0, estimatedMb: 0, metadata: rowMeta() });
      return { inserted: 0, updated: 0, failed: 0, estimatedMb: 0, status: "complete", stopReason: null, partsThisInvocation };
    }

    const names    = plan.files.map((f) => f.name);
    runMeta["archive"] = names.join(" + ");

    // Begin or resume. The same archives go on from the saved line; anything else
    // starts again. Persist now, so a resume is visible even if this invocation
    // dies before its first write.
    const start = startRun(state, cfg.category, { runType: plan.mode, archives: names });
    await saveState(db, state);
    if (start.abandoned) console.info(`  Discarded ${start.abandoned}`);
    const how = start.resumed
      ? `Resuming a ${plan.mode} run (${describeState(state, cfg.category)})`
      : opts.fullFy != null
        ? `FY${opts.fullFy}'s Full alone (the baseline does not move)`
        : opts.force
          ? "Forced full re-run"
          : plan.mode === "full"
            ? "No prior baseline — first run"
            : `Delta mode: ${plan.files.length} file(s) since ${baseline?.lastArchiveDate ?? "(local archive)"}`;
    console.info(`  ${how}: ${names.join(" + ")}`);

    // ── [3/5] Load agency map ──────────────────────────────────────────────
    console.info("\n  [3/5] Loading agency map...");
    const agencyMap = await loadAgencyMap(db);
    if (agencyMap.size === 0) {
      await failSync(logId, "No agencies loaded — cannot filter archive rows", rowMeta());
      return { inserted: 0, updated: 0, failed: 1, estimatedMb: 0, status: "failed", stopReason: null, partsThisInvocation };
    }

    // ── [4/5] Reduce every archive, read the records, then load part by part ─
    console.info("\n  [4/5] Processing archive files...");
    fs.mkdirSync(workDir, { recursive: true });

    const archives: Array<Record<string, unknown>> = [];
    runMeta["archives"] = archives;
    const reductions: Reduction[] = [];
    const unmatched = new Map<string, { awards: number; cents: number }>();
    const beat = async (label: string): Promise<void> => {
      await withDirectClient((client) => heartbeat(client, logId, { heartbeat_part: label })).catch(() => false);
    };
    let stop: StopSignal | null = null;
    // What is left to load, in the plan's order.
    const toLoad: Array<{ name: string; reduction: Reduction; counts: LoadCounts }> = [];
    let records: ReadonlyMap<string, number> = new Map();
    let refused: ReadonlySet<string> = new Set();

    for (const archiveFile of plan.files) {
      const name = archiveFile.name;
      console.info(`\n  Processing ${name}...`);
      let reduction = findReduction(workDir, name, archiveFile.size);
      if (reduction) console.info(`    Reusing its reduction (${reduction.stamp.awards.toLocaleString()} awards)`);
      if (isArchiveDone(state, cfg.category, name)) {
        console.info("    Already loaded by this run — skipping");
        if (reduction) reductions.push(reduction);
        continue;
      }

      if (!reduction) {
        if (opts.requireFolds) throw new Error(`No fold for ${name} (${mbOf(archiveFile.size)}): --require-folds, so it was not downloaded`);
        const zipPath = archiveFile.localPath ?? path.join(workDir, name);
        try {
          if (!archiveFile.localPath) await ensureArchive(archiveFile, zipPath, keepArchive);
          console.info(`    Archive ${zipPath} — ${(fs.statSync(zipPath).size / 1024 / 1024).toFixed(0)} MB`);
          reduction = await reduceArchive({
            category: cfg.category, zipPath, archive: name, dir: workDir,
            onPart: async (k, of) => {
              if (deadlineMs !== null && Date.now() >= deadlineMs) return false;
              await beat(`reducing ${name} ${k}/${of}`);
              return true;
            },
          });
        } finally {
          // CI (no --keep-archive): the zip has done its job once it is reduced.
          // A --local-archive zip is never ours to delete.
          if (!archiveFile.localPath && !keepArchive) {
            try { if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath); } catch { /* ok */ }
          }
        }
        if (!reduction) {
          console.info("    [--max-minutes] deadline passed while reducing — nothing of the reduction is kept");
          stop = { reason: "max_minutes" };
          break;
        }
      }
      reductions.push(reduction);
      const { stamp } = reduction;
      const { gone, ...deleted } = stamp.deleted;
      const counts = emptyCounts();
      archives.push({ ...stamp, deleted: { ...deleted, gone: gone.length }, load: counts });
      console.info(
        `    ${stamp.transactions.toLocaleString()} transactions → ${stamp.awards.toLocaleString()} awards ` +
        `(${stamp.zero.toLocaleString()} zero, ${stamp.negative.toLocaleString()} negative, ` +
        `${stamp.deleted.transactions.toLocaleString()} deletions left out)`,
      );
      if (cfg.category === "assistance") {
        console.info(`    Not grants, skipped by code: ${describeCodes(stamp.codes_skipped)}`);
        const unknown = Object.fromEntries(
          Object.entries(stamp.codes_skipped).filter(([code]) => classifyAssistanceCode(code) === "unknown"),
        );
        if (Object.keys(unknown).length > 0) {
          runMeta["assistance_codes_unknown"] = {
            ...(runMeta["assistance_codes_unknown"] as Record<string, number> | undefined), ...unknown,
          };
          console.warn(`  ⚠ assistance type codes in neither list, skipped: ${describeCodes(unknown)} (./codes.ts)`);
        }
      }

      toLoad.push({ name, reduction, counts });
    }

    // The largest awards nothing in these files can check (./records.ts).
    if (!stop && recordAwards > 0 && toLoad.length > 0) {
      const got = await readRecords(db, workDir, reductions, {
        limit: recordAwards, onlyStored: opts.onlyStored ?? false, agencyMap, wanted,
        goOn: async () => {
          if (deadlineMs !== null && Date.now() >= deadlineMs) return false;
          await beat("reading USASpending's award records");
          return true;
        },
      });
      if (got) {
        records = got.figures;
        refused = got.refused;
        runMeta["records"] = describeRecords(got.file);
      } else {
        console.info("    [--max-minutes] deadline passed while reading award records — the answers are kept");
        stop = { reason: "max_minutes" };
      }
    }

    // The way back, open before the first write. It fails the run when the disk has no room.
    if (!stop && opts.undo && toLoad.length > 0) {
      undo = new UndoFile(UNDO_DIR, {
        host:     new URL(process.env["NEXT_PUBLIC_SUPABASE_URL"] ?? "").host,
        category: cfg.category,
        run:      state[cfg.category]!.runInProgress!.startedAt,
        archives: names,
        columns:  FR_COLUMNS,
      });
      undoMeta();
      console.info(`  Undo file: ${undo.path} (put back with scripts/usaspending-undo.mjs)`);
    }

    loadLoop:
    for (const { name, reduction, counts } of stop ? [] : toLoad) {
      const { stamp } = reduction;
      console.info(`\n  Loading ${name}...`);
      const stampId = `${stamp.size}:${stamp.version}`;
      let cursor = cursorFor(state, cfg.category, name, stampId);
      if (cursor > 0) console.info(`    Going on from line ${cursor.toLocaleString()}`);
      const earlier = reductions.slice(0, reductions.indexOf(reduction));
      const zeroOn = await settledAtZero(cfg.category, earlier.map((r) => readReduction(r)), wanted);
      const rows = readReduction(reduction, cursor);
      const of = Math.max(1, Math.ceil(stamp.awards / PART_AWARDS));
      try {
        for (;;) {
          const label = `${name} part ${Math.min(of, Math.floor(cursor / PART_AWARDS) + 1)}/${of}`;
          // The boundary dials, before a new part starts.
          if (maxParts !== null && partsThisInvocation >= maxParts) {
            console.info(`    [--max-parts] ${partsThisInvocation} part(s) loaded — stopping before ${label}`);
            stop = { reason: "max_parts" };
            break loadLoop;
          }
          if (deadlineMs !== null && Date.now() >= deadlineMs) {
            console.info(`    [--max-minutes] deadline passed — stopping before ${label}`);
            stop = { reason: "max_minutes" };
            break loadLoop;
          }
          if (partsThisInvocation > 0 && breatherS > 0) {
            console.info(`    [breather] ${breatherS}s before ${label}`);
            await sleep(breatherS * 1000);
          }

          const t0 = Date.now();
          const part = await processPart(cfg, rows, cursor, agencyMap, {
            logId, gateWaitS, deadlineMs, onlyStored: opts.onlyStored ?? false, wanted, zeroOn, records, undo,
            saveCursor: async (row) => {
              setCursor(state, cfg.category, { archive: name, stamp: stampId, row });
              await saveState(db, state);
            },
            onNoAgency: (a, cents) => {
              const u = unmatched.get(a.agency) ?? { awards: 0, cents: 0 };
              u.awards++;
              u.cents += cents;
              unmatched.set(a.agency, u);
            },
          }, label);
          cursor = part.cursor;
          addCounts(counts, part.counts);
          addCounts(totals, part.counts);
          if (part.stop) {
            stop = part.stop;
            break loadLoop;
          }
          partsThisInvocation++;
          const secs = (Date.now() - t0) / 1000;
          console.info(
            `    ✓ ${label}: ${part.counts.sent.toLocaleString()} sent, ${part.counts.changed.toLocaleString()} changed ` +
            `(${part.counts.added.toLocaleString()} new), ${(part.counts.unchanged + part.counts.right_unlabelled).toLocaleString()} already right, ` +
            `${(secs / 60).toFixed(1)} min (${Math.round(part.counts.read / Math.max(secs, 0.001))} awards/s)`,
          );
          if (part.ended) break;
        }
      } finally {
        await rows.return(undefined);
      }
      markArchiveDone(state, cfg.category, name);
      await saveState(db, state);
    }

    undoMeta();
    if (undo) console.info(`  Undo file: ${undo.kept.toLocaleString()} rows kept and ${undo.added.toLocaleString()} keys added, ${(undo.bytes / 1024 / 1024).toFixed(1)} MB`);
    runMeta["agencies_unmatched"] = [...unmatched]
      .sort((a, b) => b[1].cents - a[1].cents)
      .slice(0, 20)
      .map(([agency, u]) => ({ agency, awards: u.awards, dollars: Math.round(u.cents / 100) }));

    // ── A dial stopped the category: `partial`, resumable ────────────────────
    if (stop) {
      runMeta["stop_reason"] = stop.reason;
      if (stop.gate) runMeta["gate"] = stop.gate;
      cleanUp();
      console.info(
        `\n  ⏸  ${cfg.category} stopped (${stop.reason}) — ${describeState(state, cfg.category)}; ` +
        `the next invocation goes on from there`,
      );
      const partial: PipelineResult = { ...counted(), metadata: rowMeta() };
      await completeSync(logId, partial, "partial");
      return { ...partial, status: "partial", stopReason: stop.reason, partsThisInvocation };
    }

    // ── [5/5] Finalize ─────────────────────────────────────────────────────
    console.info("\n  [5/5] Finalising...");

    // FIX-739: the baseline advances only when every file of the plan is read,
    // and to the date the plan chose (./listing.ts). null = --fy: it stays.
    completeRun(state, cfg.category, plan.mode, plan.baselineAfter);
    await saveState(db, state);

    // FIX-1274 C8 — the tail, after the baseline advanced.
    runMeta["xsr_vacuum"] = await vacuumExternalSourceRefs();

    // The deletions we hold, and the witness (./witness.ts).
    const { gone, candidates } = await closingPass(
      cfg, reductions, witness, { has: (k) => records.has(k) || refused.has(k) }, wanted,
    );
    const { deletedStored, repaired } = await withDirectClient(async (client) => ({
      deletedStored: await readStoredAmounts(client, gone, false),
      repaired:      await readStoredAmounts(client, candidates, true),
    }));
    const deletedReading: DeletedReading = {
      no_live_transaction: gone.length,
      stored:              deletedStored.map((d) => ({ key: d.key, dollars: d.cents / 100 })),
      stored_dollars:      deletedStored.reduce((sum, d) => sum + d.cents, 0) / 100,
    };
    runMeta["deleted_awards"] = deletedReading;
    if (deletedStored.length > 0) {
      console.warn(
        `  ⚠ ${deletedStored.length} stored award(s) that USASpending's deletions name and no file shows live ` +
        `($${deletedReading.stored_dollars.toLocaleString()}). Not deleted: metadata.deleted_awards lists them`,
      );
      for (const d of deletedReading.stored.slice(0, 10)) console.warn(`    ${d.key} $${d.dollars.toLocaleString()}`);
    }
    const chosen = chooseWitnesses(repaired, witness);
    if (chosen.length > 0) console.info(`  [witness] asking USASpending for ${chosen.length} awards, one a second`);
    const reading = await readWitness(chosen, { total: fetchAwardTotal, sleep });
    runMeta["witness"] = { ...reading, misses: reading.misses.slice(0, 50) };
    printWitness(reading);

    // The category completed: a kept archive and its reduction have done their job.
    if (cfg.category === "contracts") removeRecordFile(workDir, envKey());
    for (const f of plan.files) {
      removeReduction(workDir, f.name);
      if (f.localPath) continue;
      try {
        const p = path.join(workDir, f.name);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } catch { /* ok */ }
    }
    cleanUp();

    if (reading.failed) {
      runMeta["stop_reason"] = "witness";
      console.warn(
        `  ⚠ ${reading.off} of ${reading.read} awards read are off by more than 5 % — the run ends partial. ` +
        "Every line is loaded; the amounts need a look before the next run",
      );
      const partial: PipelineResult = { ...counted(), metadata: rowMeta() };
      await completeSync(logId, partial, "partial");
      return { ...partial, status: "partial", stopReason: "witness", partsThisInvocation };
    }

    const result: PipelineResult = {
      ...counted(),   // estimatedMb 0: the dashboard derives size from the DB
      metadata: rowMeta(),
    };

    console.info("\n  ──────────────────────────────────────────────────");
    console.info(`  USASpending bulk pipeline report (${cfg.category})`);
    console.info("  ──────────────────────────────────────────────────");
    console.info(`  ${"Run mode:".padEnd(30)} ${plan.mode}`);
    if (fyMeta) {
      console.info(`  ${"FY:".padEnd(30)} ${fyMeta.fiscal_year_used}${fyMeta.fiscal_year_fallback ? ` (fallback; FY${fy} not published)` : ""}`);
    }
    console.info(`  ${"Files processed:".padEnd(30)} ${plan.files.length}`);
    console.info(`  ${"Parts this invocation:".padEnd(30)} ${partsThisInvocation}`);
    console.info(`  ${"Awards read:".padEnd(30)} ${totals.read}`);
    console.info(`  ${"Sent / changed / new:".padEnd(30)} ${totals.sent} / ${totals.changed} / ${totals.added}`);
    console.info(`  ${"Already right:".padEnd(30)} ${totals.unchanged}`);
    if (cfg.category === "contracts") console.info(`  ${"Right, one payment, no label:".padEnd(30)} ${totals.right_unlabelled}`);
    console.info(`  ${"Left (a later answer stored):".padEnd(30)} ${totals.left_newer + totals.left_sum}`);
    if (totals.left_record > 0) console.info(`  ${"Left (the award record's):".padEnd(30)} ${totals.left_record}`);
    console.info(`  ${"Not added (total <= 0):".padEnd(30)} ${totals.not_added}`);
    if (opts.onlyStored) console.info(`  ${"Not stored, left out:".padEnd(30)} ${totals.not_stored}`);
    if (cfg.category === "contracts") {
      console.info(`  ${"Sum / record / unchecked:".padEnd(30)} ${totals.sum_taken} / ${totals.record_taken} / ${totals.unchecked}`);
    }
    console.info(`  ${"No agency of ours:".padEnd(30)} ${totals.no_agency}`);
    console.info(`  ${"Failed:".padEnd(30)} ${totals.failed}`);

    await completeSync(logId, result);
    return { ...result, status: "complete", stopReason: null, partsThisInvocation };

  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`  USASpending bulk pipeline (${cfg.category}) fatal error:`, msg);
    cleanUp();
    undoMeta();
    await failSync(logId, msg, rowMeta());
    return {
      ...counted(),
      status: "failed", stopReason: null, partsThisInvocation,
    };
  } finally {
    undo?.close();
  }
}

// ---------------------------------------------------------------------------
// One invocation — the categories in order, one dial budget
// ---------------------------------------------------------------------------

export interface CategoryOutcome extends BulkPipelineResult {
  category: BulkCategory;
}

/**
 * Run the categories the flags name, in order, under ONE budget: --max-parts
 * counts parts across the invocation, and --max-minutes is a wall from its
 * start. A dial stop (`partial`) ends the invocation — the next category is
 * not started. A FAILED category does not: the two are independent archives,
 * as they were before FIX-1274.
 */
export async function runUsaSpendingBulkInvocation(
  flags: UsaSpendingFlags,
  deps:  { runCategory?: (opts: BulkPipelineOpts) => Promise<BulkPipelineResult>; nowMs?: () => number } = {},
): Promise<CategoryOutcome[]> {
  const runCategory = deps.runCategory ?? runUsaSpendingBulkPipeline;
  const startedMs   = (deps.nowMs ?? Date.now)();
  const deadlineMs  = flags.maxMinutes === null ? null : startedMs + flags.maxMinutes * 60_000;
  let partsLeft     = flags.maxParts;
  const out: CategoryOutcome[] = [];

  for (const category of flags.categories) {
    const r = await runCategory({
      category,
      force:        flags.force,
      maxParts:     partsLeft,
      deadlineMs,
      gateWaitS:    flags.gateWaitS,
      breatherS:    flags.breatherS,
      keepArchive:  flags.keepArchive,
      localArchive: flags.localArchive,
      workDir:      flags.workDir,
      requireFolds: flags.requireFolds,
      fullFy:       flags.fullFy,
      acceptGap:    flags.acceptGap,
      onlyStored:   flags.onlyStored,
      witness:      flags.witness,
      records:      flags.records,
      undo:         flags.undo,
      shard:        flags.shard && { ...flags.shard, keys: readShardKeys(flags.shardKeys) },
    });
    out.push({ category, ...r });
    if (partsLeft !== null) partsLeft = Math.max(0, partsLeft - r.partsThisInvocation);
    if (r.status === "partial") {
      console.info(`\n  Invocation stopped at ${category} (${r.stopReason}) — later categories not started`);
      break;
    }
  }
  return out;
}

function readShardKeys(file: string | null): ReadonlySet<string> {
  if (!file) return new Set();
  return new Set(fs.readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
}

// ---------------------------------------------------------------------------
// The CI entry's preflight (FIX-1274 C7)
// ---------------------------------------------------------------------------

/**
 * A GitHub-Actions run claims nothing — it is unattended, and a claim exists
 * for a human to hold. Instead it READS the interlock first: when a supervised
 * session holds the box, it writes a `skipped` row per category and does no
 * work, so a dispatch never lands on top of a supervised op. The skip_reason
 * is spelled `prod session held: …` exactly as the nightly and the guarded
 * pg_cron procedures spell theirs (FIX-1137 keys on that prefix). Fails open,
 * like every FIX-950 reader: an unreadable state is not a hold.
 */
export function usaSpendingCiPreflight(
  state: ProdSessionState | null,
): { skip: false } | { skip: true; reason: string } {
  if (!state?.held) return { skip: false };
  const who = state.claimed_by ? ` (claimed by ${state.claimed_by})` : "";
  return { skip: true, reason: `${prodSessionHoldReason(state.reason)}${who}` };
}

export interface CiDeps {
  readState?:    () => Promise<ProdSessionState | null>;
  writeSkipped?: (pipeline: string, reason: string) => Promise<void>;
  invoke?:       (flags: UsaSpendingFlags) => Promise<CategoryOutcome[]>;
}

async function writeSkippedRow(pipeline: string, reason: string): Promise<void> {
  const id = await startSync(pipeline);
  await skipSync(id, reason);
}

/** The CI path: preflight the interlock, then the invocation. Never claims. */
export async function runUsaSpendingBulkCi(
  flags: UsaSpendingFlags,
  deps:  CiDeps = {},
): Promise<{ skipped: string | null; outcomes: CategoryOutcome[] }> {
  const readState    = deps.readState ?? (() => withClient(buildDbUrl(), readProdSessionState));
  const writeSkipped = deps.writeSkipped ?? writeSkippedRow;
  const invoke       = deps.invoke ?? ((f: UsaSpendingFlags) => runUsaSpendingBulkInvocation(f));

  const decision = usaSpendingCiPreflight(await readState());
  if (decision.skip) {
    console.warn(`  [usaspending-bulk] ⏸  ${decision.reason} — no work this run (FIX-1274)`);
    for (const category of flags.categories) {
      await writeSkipped(CATEGORY_CONFIGS[category].syncLogName, decision.reason);
    }
    return { skipped: decision.reason, outcomes: [] };
  }
  return { skipped: null, outcomes: await invoke(flags) };
}

// The standalone entry point is src/scripts/usaspending-bulk.ts (FIX-1274 C7):
// it runs an invocation under the FIX-950 claim, and the FIX-1174 census
// (prod-scripts-interlock.test.ts) reads `:prod` entries from src/scripts/.
