/**
 * Which USASpending archives there are, and which of them a run reads.
 *
 * The list comes from USASpending's public API (`list_monthly_files`). The
 * loader used to ask the archive bucket itself, `?prefix=…`. From December 2026
 * that request answers 403 with an HTML page; nothing read the status, the page
 * held no `<Key>`, and every weekly would have logged "complete, nothing to do"
 * (cc-493). So here an answer that is not a listing is an error, and "nothing
 * to do" needs a listing that was read, that names a delta, and whose deltas
 * are all at or before the baseline.
 *
 * One request carries both kinds of file: the fiscal year's Full, when one is
 * published, and the category's delta, which has no fiscal year. The answer
 * holds no size and no start date. The size comes from a HEAD on the file. The
 * start date cannot be known before the file is read, so a delta run measures
 * the days between links of the chain instead (`chainGap`).
 *
 * File names (they still give a file's type and date):
 *   Full  : FY{YEAR}_All_{Contracts|Assistance}_Full_{YYYYMMDD}.zip
 *   Delta : FY(All)_All_{Contracts|Assistance}_Delta_{YYYYMMDD}.zip
 */

import * as fs from "fs";
import * as path from "path";
import type { BulkCategory } from "./index";
import type { CategoryBaseline } from "./state";

export const LIST_URL = "https://api.usaspending.gov/api/v2/bulk_download/list_monthly_files/";
const ARCHIVE_BASE_URL = "https://files.usaspending.gov/award_data_archive/";
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * The most days that may lie between two links of the delta chain. USASpending
 * makes one delta a month, each from the last one's date on, and lists only the
 * newest. A longer step means a file came and went unread.
 */
export const MAX_CHAIN_STEP_DAYS = 45;

const FILE_WORD: Record<BulkCategory, "Contracts" | "Assistance"> = {
  contracts: "Contracts",
  assistance: "Assistance",
};

export interface ArchiveFile {
  name: string;
  url:  string;
  date: string;   // YYYYMMDD
  type: "Full" | "Delta";
  /** The Full's fiscal year; null on a delta. */
  fiscalYear: number | null;
  part: number;   // 1-based (1 when the name has no part suffix)
  /** Bytes, from a HEAD on the file — the --keep-archive reuse check. */
  size: number | null;
  /** --local-archive only: the zip on disk; nothing is downloaded or deleted. */
  localPath?: string;
}

/** An answer that is not a listing. The run fails with this message. */
export class ListingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ListingError";
  }
}

export interface HttpAnswer {
  status: number;
  body:   string;
}

export interface ListingDeps {
  post?: (url: string, payload: unknown) => Promise<HttpAnswer>;
  /** Content-Length of a file, or null when it could not be read. */
  size?: (url: string) => Promise<number | null>;
}

async function postJson(url: string, payload: unknown): Promise<HttpAnswer> {
  const res = await fetch(url, {
    method:  "POST",
    headers: { "Content-Type": "application/json" },
    body:    JSON.stringify(payload),
    signal:  AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return { status: res.status, body: await res.text() };
}

async function headSize(url: string): Promise<number | null> {
  try {
    const res = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const n = Number(res.headers.get("content-length"));
    return res.ok && Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

/** A name in USASpending's own form, or null. Per-agency files do not match. */
export function parseArchiveName(name: string): Pick<ArchiveFile, "type" | "date" | "fiscalYear" | "part"> & { word: string } | null {
  const full = /^FY(\d{4})_All_(Contracts|Assistance)_Full_(\d{8})(?:_(\d+))?\.zip$/.exec(name);
  if (full) return { type: "Full", fiscalYear: Number(full[1]), word: full[2]!, date: full[3]!, part: Number(full[4] ?? 1) };
  const delta = /^FY\(All\)_All_(Contracts|Assistance)_Delta_(\d{8})(?:_(\d+))?\.zip$/.exec(name);
  if (delta) return { type: "Delta", fiscalYear: null, word: delta[1]!, date: delta[2]!, part: Number(delta[3] ?? 1) };
  return null;
}

/** The category's files the API lists for `fy`: that year's Full, and the delta. */
export async function listMonthlyFiles(
  category: BulkCategory,
  fy:       number,
  deps:     ListingDeps = {},
): Promise<ArchiveFile[]> {
  const word = FILE_WORD[category];
  const answer = await (deps.post ?? postJson)(LIST_URL, { agency: "all", fiscal_year: fy, type: category });
  const said = answer.body.replace(/\s+/g, " ").trim().slice(0, 120);
  if (answer.status !== 200) {
    throw new ListingError(`USASpending's file listing answered HTTP ${answer.status}, not a listing: ${said}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    throw new ListingError(`USASpending's file listing answered 200 with a body that is not JSON: ${said}`);
  }
  const listed = (parsed as { monthly_files?: unknown } | null)?.monthly_files;
  if (!Array.isArray(listed)) {
    throw new ListingError(`USASpending's file listing has no monthly_files in it: ${said}`);
  }

  const files: ArchiveFile[] = [];
  for (const entry of listed as Array<{ file_name?: unknown }>) {
    const name = typeof entry?.file_name === "string" ? entry.file_name : "";
    const p = parseArchiveName(name);
    if (!p || p.word !== word) continue;
    files.push({
      name,
      // The API's own url leaves the parentheses of "FY(All)" as they are.
      url: `${ARCHIVE_BASE_URL}${name.replace(/\(/g, "%28").replace(/\)/g, "%29")}`,
      date: p.date, type: p.type, fiscalYear: p.fiscalYear, part: p.part, size: null,
    });
  }
  if (files.length === 0) {
    throw new ListingError(
      `USASpending's file listing for FY${fy} names no ${word} file at all (${listed.length} entries) — not read as "nothing new"`,
    );
  }
  return files;
}

// ---------------------------------------------------------------------------
// The Full listing and the fiscal-year rollover (FIX-1268)
// ---------------------------------------------------------------------------

/** The fiscal-year facts a run stamps into data_sync_log.metadata (FIX-1268). */
export interface FullFilesResolution {
  /** The newest Full set of the year used. Empty when neither year has one. */
  files: ArchiveFile[];
  /** The deltas the same listing named. */
  deltas: ArchiveFile[];
  fiscal_year_requested: number;
  /** null when neither year has a Full archive. */
  fiscal_year_used: number | null;
  fiscal_year_fallback: boolean;
}

export type FyMeta = Omit<FullFilesResolution, "files" | "deltas">;

const deltasOf = (files: ArchiveFile[]): ArchiveFile[] =>
  files.filter((f) => f.type === "Delta").sort((a, b) => a.date.localeCompare(b.date) || a.part - b.part);

function latestFullSet(files: ArchiveFile[], fy: number): ArchiveFile[] {
  const fulls = files.filter((f) => f.type === "Full" && f.fiscalYear === fy);
  const latest = fulls.reduce((max, f) => (f.date > max ? f.date : max), "");
  return fulls.filter((f) => f.date === latest).sort((a, b) => a.part - b.part);
}

/**
 * FIX-1268 — the Full for `fy`, falling back to `fy − 1` ONCE.
 *
 * currentFy() rolls to the new fiscal year on Oct 1, but USASpending publishes
 * that year's Full on its own schedule, months later (FY2027's was not out on
 * 2026-12-26). Until it does, the prior year's Full is the newest one there is.
 */
export async function resolveFullFiles(
  category: BulkCategory,
  fy:       number,
  deps:     ListingDeps = {},
): Promise<FullFilesResolution> {
  const requested = await listMonthlyFiles(category, fy, deps);
  const own = latestFullSet(requested, fy);
  if (own.length > 0) {
    return { files: own, deltas: deltasOf(requested), fiscal_year_requested: fy, fiscal_year_used: fy, fiscal_year_fallback: false };
  }
  const prior = await listMonthlyFiles(category, fy - 1, deps);
  const files = latestFullSet(prior, fy - 1);
  return {
    files,
    deltas: deltasOf(prior),
    fiscal_year_requested: fy,
    fiscal_year_used: files.length > 0 ? fy - 1 : null,
    fiscal_year_fallback: files.length > 0,
  };
}

// ---------------------------------------------------------------------------
// The chain
// ---------------------------------------------------------------------------

/** What a run can say about the files between our baseline and the ones it reads. */
export interface ChainReading {
  baseline:       string;
  oldest_unread:  string;
  newest_unread:  string;
  /** The longest step between two links: baseline → delta → delta. */
  longest_step_days: number;
  /** A Full newer than the baseline that this same run reads first. */
  full_in_plan:   string | null;
  /** The step is too long to prove that no delta was missed. */
  broken:         boolean;
  /** Broken, and --accept-gap let it run. */
  accepted:       boolean;
}

function dayOf(yyyymmdd: string): number {
  return Date.parse(`${yyyymmdd.slice(0, 4)}-${yyyymmdd.slice(4, 6)}-${yyyymmdd.slice(6, 8)}T00:00:00Z`) / 86_400_000;
}

export function chainGap(
  baseline:  string,
  unread:    ArchiveFile[],
  full:      ArchiveFile | null,
  acceptGap: boolean,
): ChainReading | null {
  if (unread.length === 0) return null;
  const dates = [...new Set(unread.map((f) => f.date))].sort();
  let longest = 0;
  let prev = baseline;
  for (const d of dates) {
    longest = Math.max(longest, dayOf(d) - dayOf(prev));
    prev = d;
  }
  const broken = longest > MAX_CHAIN_STEP_DAYS;
  return {
    baseline,
    oldest_unread:     dates[0]!,
    newest_unread:     dates[dates.length - 1]!,
    longest_step_days: longest,
    full_in_plan:      full && full.date > baseline ? full.name : null,
    broken,
    accepted:          broken && acceptGap,
  };
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

export interface RunPlan {
  mode:  "full" | "delta";
  /** In reading order: a Full before the deltas, so the delta's word is last. */
  files: ArchiveFile[];
  /** FIX-1268 — runs that read a Full only. */
  fyMeta: FyMeta | null;
  /** What the baseline becomes when every file is read. null = it stays: one named year is not a link of the chain. */
  baselineAfter: string | null;
  chain: ChainReading | null;
  /** Set when the plan itself is the failure. */
  error?: string;
  /** The listing was read, it names a delta, and none is newer than the baseline. */
  nothingToDo?: boolean;
}

/** --local-archive: the zip on disk is the run's one archive. */
export function localArchiveFile(zipPath: string): ArchiveFile {
  const name = path.basename(zipPath);
  const own  = parseArchiveName(name);
  const date = own?.date ?? name.match(/(\d{8})/)?.[1];
  if (!date) {
    throw new Error(`--local-archive ${name}: no YYYYMMDD in the file name to date the archive by`);
  }
  if (!fs.existsSync(zipPath)) throw new Error(`--local-archive ${zipPath}: no such file`);
  return {
    name,
    url:        "",
    date,
    // A name that is not USASpending's own is read as a delta, as it always was.
    type:       own?.type ?? "Delta",
    fiscalYear: own?.fiscalYear ?? null,
    part:       1,
    size:       fs.statSync(zipPath).size,
    localPath:  zipPath,
  };
}

export interface PlanOpts extends ListingDeps {
  localArchive?: string | null;
  /** --force: the newest Full first, then every delta the baseline has not seen. */
  force?:        boolean;
  /** --fy: that year's Full alone. */
  fullFy?:       number | null;
  /** --accept-gap: run a delta although the chain may be broken. */
  acceptGap?:    boolean;
}

/**
 * What this run reads.
 *
 *   --local-archive   that zip.
 *   --fy N            FY N's Full, alone. The baseline does not move.
 *   no baseline, or --force
 *                     the newest Full (FIX-1268's rollover), then every listed
 *                     delta the baseline has not seen. A Full holds one fiscal
 *                     year; the delta holds every year's changes, and it is
 *                     often dated a few days BEFORE the Full. Taking the Full's
 *                     date as the baseline and stopping there would skip it.
 *   otherwise         the deltas newer than the baseline.
 */
export async function planRun(
  category: BulkCategory,
  baseline: CategoryBaseline | null,
  fy:       number,
  opts:     PlanOpts = {},
): Promise<RunPlan> {
  const word = FILE_WORD[category];
  const base = baseline?.lastArchiveDate ?? "";
  const sized = async (plan: RunPlan): Promise<RunPlan> => {
    for (const f of plan.files) f.size = await (opts.size ?? headSize)(f.url);
    return plan;
  };

  if (opts.localArchive) {
    const file = localArchiveFile(opts.localArchive);
    return {
      mode: file.type === "Full" ? "full" : "delta", files: [file], fyMeta: null, chain: null,
      baselineAfter: file.type === "Full" ? null : file.date,
    };
  }

  if (opts.fullFy != null) {
    const files = latestFullSet(await listMonthlyFiles(category, opts.fullFy, opts), opts.fullFy);
    const fyMeta: FyMeta = {
      fiscal_year_requested: opts.fullFy,
      fiscal_year_used:      files.length > 0 ? opts.fullFy : null,
      fiscal_year_fallback:  false,
    };
    const plan: RunPlan = { mode: "full", files, fyMeta, chain: null, baselineAfter: null };
    if (files.length === 0) return { ...plan, error: `No Full ${word} archive found for FY${opts.fullFy}` };
    return sized(plan);
  }

  if (!baseline || opts.force) {
    const { files: fulls, deltas, ...fyMeta } = await resolveFullFiles(category, fy, opts);
    const unread = deltas.filter((f) => f.date > base);
    const chain  = baseline ? chainGap(base, unread, fulls[0] ?? null, opts.acceptGap ?? false) : null;
    if (fulls.length === 0) {
      return {
        mode: "full", files: [], fyMeta, chain, baselineAfter: null,
        error: `No Full ${word} archive found for FY${fy} or FY${fy - 1}`,
      };
    }
    const newest = unread.length > 0 ? unread[unread.length - 1]!.date : fulls[0]!.date;
    const plan: RunPlan = {
      mode: "full", files: [...fulls, ...unread], fyMeta, chain,
      baselineAfter: newest > base ? newest : base,
    };
    const refusal = refuseBroken(chain, word);
    return refusal ? { ...plan, error: refusal } : sized(plan);
  }

  const deltas = deltasOf(await listMonthlyFiles(category, fy, opts));
  if (deltas.length === 0) {
    throw new ListingError(`USASpending's file listing names no ${word} delta — not read as "nothing new"`);
  }
  const files = deltas.filter((f) => f.date > base);
  const chain = chainGap(base, files, null, opts.acceptGap ?? false);
  const plan: RunPlan = {
    mode: "delta", files, fyMeta: null, chain,
    baselineAfter: files.length > 0 ? files[files.length - 1]!.date : null,
  };
  if (files.length === 0) return { ...plan, nothingToDo: true };
  const refusal = refuseBroken(chain, word);
  return refusal ? { ...plan, error: refusal } : sized(plan);
}

function refuseBroken(chain: ChainReading | null, word: string): string | null {
  if (!chain?.broken || chain.accepted || chain.full_in_plan) return null;
  return (
    `Refused: ${chain.longest_step_days} days lie between our ${word} baseline ${chain.baseline} and the delta of ` +
    `${chain.newest_unread}, more than ${MAX_CHAIN_STEP_DAYS}. A delta in between may have come and gone unread. ` +
    `Run --force (the newest Full, then the delta), or --accept-gap to read the delta alone and keep the hole.`
  );
}
