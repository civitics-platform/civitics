/**
 * One archive, reduced to one line an award (FIX-1298).
 *
 * The archive is a million-row CSV after another, one row a TRANSACTION, and an
 * award's transactions lie anywhere in them. Writing them as they come is what
 * left a row holding one payment. So the whole archive is folded by award key
 * first, outside Postgres, through lib/external-sort.ts: memory is one buffer,
 * the rest is on disk. Nothing is filtered by sign: a zero or a negative
 * transaction can be the latest one, and always counts in the sum.
 *
 * The result is a gzip file sorted by award key, with a stamp beside it. The
 * stamp names the archive, its size and REDUCTION_VERSION; a later invocation
 * that finds a matching one reads it instead of the archive. The same archive
 * always gives the same rows in the same order, so a row number is a cursor.
 *
 * `D` rows (a delta's deletions) name a transaction, not an award, and carry no
 * amount. They are left out. An award that only `D` rows name is listed.
 */

import * as fs from "fs";
import * as path from "path";
import {
  escapeField,
  ExternalGroupSorter,
  openSortedGroups,
  unescapeField,
} from "../../lib/external-sort";
import { classifyAssistanceCode } from "./codes";
import { csvBatches } from "./csv";
import type { BulkCategory } from "./index";
import { openCsvParts } from "./zip";

/** Raise it when what a reduced line holds, or how it is folded, changes. */
export const REDUCTION_VERSION = 1;

/** Distinct awards in memory before the buffer goes to disk. */
export const REDUCE_BUFFER_AWARDS = 250_000;

export interface AwardSum {
  /** Live transactions in the archive. */
  transactions: number;
  sumCents:     number;
  /** The latest transaction: action date, modification number, transaction key. */
  actionDate:   string;
  modification: string;
  transaction:  string;
  /** The running total printed on it. null when blank. */
  runningCents: number | null;
  /** contracts: transaction number → its modification 0 is in the archive. */
  series:       Map<string, boolean>;
  agency:       string;
  subAgency:    string;
  recipient:    string;
  /** NAICS code (contracts) or CFDA number (assistance). */
  code:         string;
}

export function encodeAward(a: AwardSum): string {
  return [
    a.transactions,
    a.sumCents,
    a.actionDate,
    escapeField(a.modification),
    escapeField(a.transaction),
    a.runningCents ?? "",
    [...a.series].sort((p, q) => (p[0] < q[0] ? -1 : 1)).map(([n, base]) => `${base ? "+" : "-"}${n}`).join(","),
    escapeField(a.agency),
    escapeField(a.subAgency),
    escapeField(a.recipient),
    escapeField(a.code),
  ].join("\t");
}

export function decodeAward(payload: string): AwardSum {
  const f = payload.split("\t");
  return {
    transactions: Number(f[0]),
    sumCents:     Number(f[1]),
    actionDate:   f[2]!,
    modification: unescapeField(f[3]!),
    transaction:  unescapeField(f[4]!),
    runningCents: f[5] === "" ? null : Number(f[5]),
    series:       new Map(f[6] ? f[6].split(",").map((s) => [s.slice(1), s[0] === "+"]) : []),
    agency:       unescapeField(f[7]!),
    subAgency:    unescapeField(f[8]!),
    recipient:    unescapeField(f[9]!),
    code:         unescapeField(f[10]!),
  };
}

/**
 * USASpending's own order for an award's latest transaction
 * (etl/award_helpers.py `txn_latest`): action date, then modification number,
 * then transaction key, all descending.
 */
export function isLater(a: AwardSum, b: AwardSum): boolean {
  if (a.actionDate !== b.actionDate) return a.actionDate > b.actionDate;
  if (a.modification !== b.modification) return a.modification > b.modification;
  return a.transaction > b.transaction;
}

/** Associative and commutative, as external-sort demands: sums, a union, and a maximum. */
export function mergeAwards(a: AwardSum, b: AwardSum): AwardSum {
  const series = new Map(a.series);
  for (const [n, base] of b.series) series.set(n, (series.get(n) ?? false) || base);
  return {
    ...(isLater(a, b) ? a : b),
    transactions: a.transactions + b.transactions,
    sumCents:     a.sumCents + b.sumCents,
    series,
  };
}

// ---------------------------------------------------------------------------
// The columns
// ---------------------------------------------------------------------------

const COLUMNS: Record<BulkCategory, readonly string[]> = {
  contracts: [
    "contract_award_unique_key", "contract_transaction_unique_key", "modification_number", "action_date",
    "federal_action_obligation", "total_dollars_obligated", "awarding_agency_name", "awarding_sub_agency_name",
    "recipient_name", "naics_code", "correction_delete_ind", "transaction_number",
  ],
  assistance: [
    "assistance_award_unique_key", "assistance_transaction_unique_key", "modification_number", "action_date",
    "federal_action_obligation", "total_obligated_amount", "awarding_agency_name", "awarding_sub_agency_name",
    "recipient_name", "cfda_number", "correction_delete_ind", "assistance_type_code",
  ],
};
/** Only a delta has it. */
const OPTIONAL = new Set(["correction_delete_ind"]);

function toCents(raw: string): number | null {
  const n = parseFloat(raw);
  return Number.isNaN(n) ? null : Math.round(n * 100);
}

/** A string of its own: a slice would keep the 64 KB chunk it was cut from alive. */
const own = (s: string): string => Buffer.from(s, "utf8").toString("utf8");

/**
 * The award a deleted transaction belonged to, built from the transaction key.
 *   contract    agency_parentAgency_piid_mod_parentPiid_number
 *   assistance  subAgency_fain_uri_cfda_mod
 * The assistance award key ends in the department's code, which a `D` row does
 * not carry: it is learned from the archive's live rows of the same sub-agency.
 * null when the key does not take that shape.
 */
export function awardOfDeleted(
  category: BulkCategory,
  txKey:    string,
  department: ReadonlyMap<string, string>,
): string | null {
  const p = txKey.split("_");
  if (category === "contracts") {
    if (p.length !== 6) return null;
    const [agency, parentAgency, piid, , parentPiid, number] = p as [string, string, string, string, string, string];
    return number === "-NONE-"
      ? `CONT_IDV_${piid}_${agency}`
      : `CONT_AWD_${piid}_${agency}_${parentPiid}_${parentAgency}`;
  }
  const dept = department.get(p[0]!);
  if (p.length !== 5 || !dept) return null;
  return p[1] !== "-NONE-" ? `ASST_NON_${p[1]}_${dept}` : `ASST_AGG_${p[2]}_${dept}`;
}

// ---------------------------------------------------------------------------
// The reduction
// ---------------------------------------------------------------------------

export interface ReductionStamp {
  archive:      string;
  /** The archive's bytes. */
  size:         number;
  version:      number;
  category:     BulkCategory;
  awards:       number;
  /** Live rows folded in. */
  transactions: number;
  rows_read:    number;
  zero:         number;
  negative:     number;
  /** Rows with no award key: skipped. */
  no_key:       number;
  /** Assistance rows skipped because the type code is not a grant's, by code. */
  codes_skipped: Record<string, number>;
  deleted: {
    /** `D` rows. */
    transactions: number;
    /** `D` rows whose award could not be told from the key. */
    unresolved:   number;
    awards_named: number;
    /** Awards no live transaction of this archive belongs to. */
    gone:         string[];
  };
  csv_parts:    number;
  seconds:      number;
  peak_rss_mb:  number;
  peak_disk_mb: number;
  file_mb:      number;
}

export interface Reduction {
  stamp: ReductionStamp;
  /** The reduced file. */
  path:  string;
}

const dataPath  = (dir: string, archive: string): string => path.join(dir, `${archive}.reduced.gz`);
const stampPath = (dir: string, archive: string): string => path.join(dir, `${archive}.reduced.json`);

/** A finished reduction of this very archive by this very code, or null. */
export function findReduction(dir: string, archive: string, size: number | null): Reduction | null {
  try {
    const stamp = JSON.parse(fs.readFileSync(stampPath(dir, archive), "utf8")) as ReductionStamp;
    const file = dataPath(dir, archive);
    if (stamp.archive !== archive || stamp.version !== REDUCTION_VERSION) return null;
    if (size === null || stamp.size !== size || !fs.existsSync(file)) return null;
    return { stamp, path: file };
  } catch {
    return null;
  }
}

export function removeReduction(dir: string, archive: string): void {
  for (const f of [stampPath(dir, archive), dataPath(dir, archive)]) {
    try { fs.unlinkSync(f); } catch { /* not there */ }
  }
}

export interface ReduceOpts {
  category: BulkCategory;
  zipPath:  string;
  archive:  string;
  dir:      string;
  /** Before each CSV part. false stops the reduction; nothing of it is kept. */
  onPart?:  (part: number, parts: number) => Promise<boolean>;
  /** Tests spill early with a small one. */
  bufferAwards?: number;
}

/** Fold the archive. null when `onPart` stopped it. */
export async function reduceArchive(opts: ReduceOpts): Promise<Reduction | null> {
  const { category, zipPath, archive, dir } = opts;
  const t0 = Date.now();
  const contracts = category === "contracts";
  removeReduction(dir, archive);
  const parts = await openCsvParts(zipPath);
  if (parts.length === 0) throw new Error(`No .csv inside ${archive}`);

  const sorter = new ExternalGroupSorter<string>({
    tempDir: dir,
    name:    `${archive}.reducing`,
    encode:  (v) => v,
    decode:  (v) => v,
    combine: (a, b) => encodeAward(mergeAwards(decodeAward(a), decodeAward(b))),
    maxBufferEntries: opts.bufferAwards ?? REDUCE_BUFFER_AWARDS,
  });

  let rowsRead = 0;
  let transactions = 0;
  let zero = 0;
  let negative = 0;
  let noKey = 0;
  let peakRss = 0;
  const codesSkipped: Record<string, number> = {};
  const deletedTx: string[] = [];
  const department = new Map<string, string>();

  try {
    for (let k = 0; k < parts.length; k++) {
      if (opts.onPart && !(await opts.onPart(k + 1, parts.length))) {
        await sorter.abort();
        return null;
      }
      for await (const rows of csvBatches(parts[k]!.stream(), COLUMNS[category], OPTIONAL)) {
        for (const r of rows) {
          const [key, tx, mod, date, obligation, running, agency, sub, recipient, code, indicator, last] = r as [
            string, string, string, string, string, string, string, string, string, string, string, string,
          ];
          rowsRead++;
          if (indicator === "D") { deletedTx.push(own(tx)); continue; }
          if (!key) { noKey++; continue; }
          if (!contracts) {
            const cut = tx.indexOf("_");
            const subCode = tx.slice(0, cut);
            if (!department.has(subCode)) department.set(own(subCode), own(key.slice(key.lastIndexOf("_") + 1)));
            if (classifyAssistanceCode(last) !== "grant") {
              codesSkipped[last] = (codesSkipped[last] ?? 0) + 1;
              continue;
            }
          }
          const cents = toCents(obligation) ?? 0;
          if (cents === 0) zero++;
          else if (cents < 0) negative++;
          transactions++;
          const payload = encodeAward({
            transactions: 1,
            sumCents:     cents,
            actionDate:   date.slice(0, 10),
            modification: mod,
            transaction:  tx,
            runningCents: toCents(running),
            series:       new Map(contracts ? [[last || "-", mod === "0"]] : []),
            agency, subAgency: sub, recipient, code,
          });
          if (sorter.add(own(key), payload)) {
            peakRss = Math.max(peakRss, process.memoryUsage.rss());
            await sorter.spill();
          }
        }
      }
      peakRss = Math.max(peakRss, process.memoryUsage.rss());
      console.info(`    reduced CSV part ${k + 1}/${parts.length}: ${rowsRead.toLocaleString()} rows read, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }

    // Which awards do the deletions name, and which of those have no live row left?
    const named = new Set<string>();
    let unresolved = 0;
    for (const tx of deletedTx) {
      const award = awardOfDeleted(category, tx, department);
      if (award) named.add(award); else unresolved++;
    }
    const sorted = await sorter.finalize();
    const gone = new Set(named);
    if (gone.size > 0) {
      for await (const { key } of sorted) gone.delete(key);
    }
    peakRss = Math.max(peakRss, process.memoryUsage.rss());

    fs.renameSync(sorted.outputPath, dataPath(dir, archive));
    const mb = (n: number): number => Math.round(n / 1024 / 1024);
    const stamp: ReductionStamp = {
      archive, size: fs.statSync(zipPath).size, version: REDUCTION_VERSION, category,
      awards: sorted.groupCount, transactions, rows_read: rowsRead, zero, negative, no_key: noKey,
      codes_skipped: codesSkipped,
      deleted: { transactions: deletedTx.length, unresolved, awards_named: named.size, gone: [...gone].sort() },
      csv_parts: parts.length,
      seconds: Math.round((Date.now() - t0) / 1000),
      peak_rss_mb: mb(peakRss), peak_disk_mb: mb(sorter.stats.peakDiskBytes), file_mb: mb(sorted.outputBytes),
    };
    // The stamp last: a reduction without one was never finished.
    fs.writeFileSync(stampPath(dir, archive), JSON.stringify(stamp));
    return { stamp, path: dataPath(dir, archive) };
  } catch (err) {
    await sorter.abort().catch(() => undefined);
    throw err;
  }
}

export interface ReducedRow {
  /** 1-based position in the file; the cursor after this row is done. */
  row:   number;
  key:   string;
  award: AwardSum;
}

/** The reduced file, from the row after `cursor` on. */
export async function* readReduction(r: Reduction, cursor = 0): AsyncGenerator<ReducedRow> {
  let row = 0;
  for await (const { key, value } of openSortedGroups(r.path, (p) => p)) {
    if (++row <= cursor) continue;
    yield { row, key, award: decodeAward(value) };
  }
}
