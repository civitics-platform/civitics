/**
 * FIX-1533, first step (cc-462) — keep each drop's merged aggregate in R2.
 *
 * WHY: Sunday's landing sends 4.1 to 4.3 million rows and 2.3 to 5.5 % of them
 * change anything (docs/audits/2026-12-22-fec-landing-read.md). Landing only
 * what changed needs last week's aggregate to compare with, and nothing keeps
 * one: `dispose()` deletes the two merged sort files when the cycle's writers
 * are done, and R2 holds the raw zip under one name per cycle.
 *
 * So the two files and a manifest go to R2 after the sort, and the maps the two
 * donation writers are handed go beside them (cc-471, recipients.ts). The next
 * landing merges its own against them, and may be measured from them (landing.ts).
 *
 *   fec/<cycle>/aggregate/<stamp>/agg.sorted.gz
 *   fec/<cycle>/aggregate/<stamp>/meta.sorted.gz
 *   fec/<cycle>/aggregate/<stamp>/manifest.json      (last: its presence means
 *                                                     both files are whole)
 *   fec/<cycle>/aggregate/<stamp>/recipients.json.gz (when both maps are built)
 *   fec/<cycle>/aggregate/<stamp>/landed.json        (once the watermark is saved:
 *                                                     landing-record.ts)
 *
 * `<stamp>` is the indiv file's FEC Last-Modified, the identity a run already
 * has (run-state.ts), so a resumed night overwrites its own key.
 *
 * BEST EFFORT. The upload starts before the first writer and runs beside the
 * writers. `dispose()` waits for it, because it deletes the files being sent,
 * and never longer than `AGGREGATE_KEEP_TIMEOUT_MS` from the start. Any failure
 * is one warning and `ok: false`; nothing here throws.
 *
 * `scripts/fec-aggregate-diff.mjs` sizes the difference between two kept
 * aggregates, by hand.
 */

import * as crypto from "crypto";
import * as fs     from "fs";
import * as path   from "path";
import { uploadCacheObjectFromDisk } from "@civitics/db/server-storage";
import {
  INDIV_KEY_LAYOUT,
  INDIV_RECORD_FORMAT,
  MIN_AGGREGATE_CENTS,
  type IndivStreamResult,
} from "./indiv";
import { encodeRecipients, type RecipientMaps } from "./recipients";
import { parseLastModified, type FecHead } from "./util";
import { FEC_WRITER_VERSION } from "./writer";

/** From the upload's start to giving up on it. */
export const AGGREGATE_KEEP_TIMEOUT_MS = 5 * 60_000;

/** The same, for each small object that goes beside the aggregate. */
export const SMALL_OBJECT_TIMEOUT_MS = 60_000;

/** Bump when the manifest's own shape changes. 2 added `writer_version` (cc-471). */
export const AGGREGATE_MANIFEST_VERSION = 2;

export const AGG_FILE_NAME        = "agg.sorted.gz";
export const META_FILE_NAME       = "meta.sorted.gz";
export const MANIFEST_FILE_NAME   = "manifest.json";
export const RECIPIENTS_FILE_NAME = "recipients.json.gz";

/** `uploadCacheObjectFromDisk`'s shape: false for any failure, no R2 included. */
export type AggregateUploader = (key: string, srcPath: string, contentType: string) => Promise<boolean>;

/** What the sync row's `metadata.aggregate_kept.cycles[<cycle>]` carries. */
export type AggregateKept =
  | { ok: true;  key: string; agg_bytes: number; meta_bytes: number }
  | { ok: false; key: string; reason: string };

/**
 * The sync row's one new key, or nothing when no cycle was streamed whole. `ok`
 * is every cycle's: an odd year can keep two in one run (FIX-1532).
 */
export function aggregateKeptMetadata(
  byCycle: Record<string, AggregateKept>,
): { aggregate_kept?: { ok: boolean; cycles: Record<string, AggregateKept> } } {
  const all = Object.values(byCycle);
  if (all.length === 0) return {};
  return { aggregate_kept: { ok: all.every((k) => k.ok), cycles: byCycle } };
}

export interface KeepAggregateInput {
  cycle: string;
  /** FEC's HEAD for the zip that was streamed. */
  fecHead: FecHead | null;
  /** A scoped run's aggregate is a subset: it is never kept. */
  isScoped: boolean;
}

export interface KeepAggregateDeps {
  upload?: AggregateUploader;
  timeoutMs?: number;
  smallTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

/** `Sun, 20 Dec 2026 19:18:23 GMT` → `20261220T191823Z`, or null when unparseable. */
export function aggregateStamp(lastModified: string | null | undefined): string | null {
  const d = parseLastModified(lastModified);
  return d ? d.toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "") : null;
}

/** The R2 prefix one drop is kept under, ending in a slash. */
export function aggregateKeyPrefix(cycle: string, stamp: string): string {
  return `fec/${cycle}/aggregate/${stamp}/`;
}

/**
 * The candidate route holds only candidates OUR database knows, so an aggregate
 * belongs to the database it was streamed for — and the key does not name one.
 * `.env.local` carries the R2 credentials, so without this a hand run against
 * the clone would overwrite prod's aggregate for the same drop.
 */
export function databaseIsLocal(env: NodeJS.ProcessEnv): boolean {
  const url = env["NEXT_PUBLIC_SUPABASE_URL"] ?? "";
  return url.includes("127.0.0.1") || url.includes("localhost");
}

export async function sha256OfFile(filePath: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** `work`, or `late()` once `ms` have passed. A late `work` is left to settle alone. */
export async function within<T>(ms: number, work: Promise<T>, late: () => T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<T>((resolve) => { timer = setTimeout(() => resolve(late()), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Put one small object under a drop's prefix. Best effort, as the keeper: it
 * settles within `timeoutMs`, and a failure is one warning and `false`.
 */
export async function keepBeside(
  key: string,
  srcPath: string,
  upload: AggregateUploader,
  timeoutMs: number = SMALL_OBJECT_TIMEOUT_MS,
): Promise<boolean> {
  const type = key.endsWith(".gz") ? "application/gzip" : "application/json";
  const why = await within<string | null>(
    timeoutMs,
    Promise.resolve().then(() => upload(key, srcPath, type)).then(
      (ok) => (ok ? null : "no R2 credentials, or R2 refused it"),
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    ),
    () => `no answer from R2 in ${timeoutMs / 1000} s`,
  );
  if (why !== null) console.warn(`    ! ${key} was not uploaded: ${why} — the run goes on (FIX-1533)`);
  return why === null;
}

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

async function uploadAll(
  result: IndivStreamResult,
  input:  KeepAggregateInput,
  prefix: string,
  upload: AggregateUploader,
  env:    NodeJS.ProcessEnv,
): Promise<AggregateKept> {
  const { agg, meta } = result.mergedFiles;
  const { uniqueDonors, candPairs, cmtePairs, donorRows, residualGroups, residualCents } = result.stats;

  const manifest = {
    manifest_version: AGGREGATE_MANIFEST_VERSION,
    cycle: input.cycle,
    source: {
      file:           `indiv${input.cycle.slice(2)}.zip`,
      last_modified:  input.fecHead?.lastModified ?? null,
      etag:           input.fecHead?.etag ?? null,
      content_length: input.fecHead?.contentLength ?? null,
    },
    counts: { uniqueDonors, candPairs, cmtePairs, donorRows, residualGroups, residualCents },
    floor_cents:   MIN_AGGREGATE_CENTS,
    key_layout:    INDIV_KEY_LAYOUT,
    record_format: INDIV_RECORD_FORMAT,
    latest_date_rule:  result.latestDateRule,
    latest_date_bound: result.latestDateBound,
    writer_version:    FEC_WRITER_VERSION,
    files: {
      agg:  { name: AGG_FILE_NAME,  bytes: agg.bytes,  sha256: await sha256OfFile(agg.path) },
      meta: { name: META_FILE_NAME, bytes: meta.bytes, sha256: await sha256OfFile(meta.path) },
    },
    github_sha:    env["GITHUB_SHA"] || null,
    github_run_id: env["GITHUB_RUN_ID"] || null,
  };
  // Beside the merged files, so the stage's own dispose() removes it with them.
  const manifestPath = path.join(path.dirname(agg.path), MANIFEST_FILE_NAME);
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const failed = (name: string): AggregateKept => ({
    ok: false, key: prefix, reason: `${name} was not uploaded (no R2 credentials, or R2 refused it)`,
  });
  const [aggOk, metaOk] = await Promise.all([
    upload(prefix + AGG_FILE_NAME,  agg.path,  "application/gzip"),
    upload(prefix + META_FILE_NAME, meta.path, "application/gzip"),
  ]);
  if (!aggOk)  return failed(AGG_FILE_NAME);
  if (!metaOk) return failed(META_FILE_NAME);
  if (!(await upload(prefix + MANIFEST_FILE_NAME, manifestPath, "application/json"))) {
    return failed(MANIFEST_FILE_NAME);
  }
  return { ok: true, key: prefix, agg_bytes: agg.bytes, meta_bytes: meta.bytes };
}

export interface Keeping {
  /** Null when the run is scoped. Settles within the timeout and never rejects. */
  kept: Promise<AggregateKept> | null;
  /**
   * Keep the maps as the two donation writers are handed them. Returns at once,
   * the maps already copied; false for a run whose aggregate is not kept, and for
   * an upload that failed (one warning).
   */
  keepRecipients(maps: RecipientMaps): Promise<boolean>;
  /** Waits for every upload, then deletes the files under them. */
  dispose(): Promise<void>;
}

/**
 * Start keeping `result`'s two merged files. Returns at once.
 *
 * Dispose through the returned `dispose`, not `result.dispose()`: it waits for
 * the uploads before the files under them are deleted.
 */
export function keepAggregate(
  result: IndivStreamResult,
  input:  KeepAggregateInput,
  deps:   KeepAggregateDeps = {},
): Keeping {
  if (input.isScoped) {
    return { kept: null, keepRecipients: async () => false, dispose: () => result.dispose() };
  }

  const upload    = deps.upload ?? uploadCacheObjectFromDisk;
  const timeoutMs = deps.timeoutMs ?? AGGREGATE_KEEP_TIMEOUT_MS;
  const env       = deps.env ?? process.env;
  const stamp     = aggregateStamp(input.fecHead?.lastModified);
  const prefix    = aggregateKeyPrefix(input.cycle, stamp ?? "no-last-modified");

  const attempt = async (): Promise<AggregateKept> => {
    if (!stamp) {
      return { ok: false, key: prefix, reason: "FEC gave no Last-Modified for the indiv file, so the drop has no name" };
    }
    if (databaseIsLocal(env)) {
      return { ok: false, key: prefix, reason: "the database is local, and this key is prod's" };
    }
    try {
      return await within<AggregateKept>(timeoutMs, uploadAll(result, input, prefix, upload, env), () => ({
        ok: false, key: prefix, reason: `no answer from R2 in ${timeoutMs / 1000} s`,
      }));
    } catch (err) {
      return { ok: false, key: prefix, reason: err instanceof Error ? err.message : String(err) };
    }
  };

  const t0 = Date.now();
  const kept = attempt().then((k) => {
    if (k.ok) {
      console.info(
        `    ⟳ aggregate kept at ${k.key} — agg ${mb(k.agg_bytes)}, meta ${mb(k.meta_bytes)}, ` +
          `${((Date.now() - t0) / 1000).toFixed(1)}s (the next landing's base; FIX-1533)`,
      );
    } else {
      console.warn(`    ! aggregate NOT kept at ${k.key}: ${k.reason} — the run goes on (FIX-1533)`);
    }
    return k;
  });

  let recipients: Promise<boolean> = Promise.resolve(false);
  return {
    kept,
    keepRecipients(maps) {
      // The keeper has already said why, once.
      if (!stamp || databaseIsLocal(env)) return recipients;
      if (maps.committees === null) console.info("    ⟳ recipient maps: no committee map was built this run; kept as null (FIX-1533)");
      const attemptMaps = async (): Promise<boolean> => {
        // Before the first await: the caller's maps go on growing.
        const bytes = encodeRecipients(input.cycle, maps);
        const sizes = [maps.candidates.size, maps.committees?.size ?? 0].map((n) => n.toLocaleString());
        const file = path.join(path.dirname(result.mergedFiles.agg.path), RECIPIENTS_FILE_NAME);
        await fs.promises.writeFile(file, bytes);
        if (!(await keepBeside(prefix + RECIPIENTS_FILE_NAME, file, upload, deps.smallTimeoutMs))) return false;
        console.info(
          `    ⟳ recipient maps kept — ${sizes[0]} candidate id(s), ${sizes[1]} committee id(s), ` +
            `${(bytes.length / 1024).toFixed(0)} KB (FIX-1533)`,
        );
        return true;
      };
      recipients = attemptMaps().catch((err: unknown) => {
        console.warn(`    ! ${RECIPIENTS_FILE_NAME} was not kept: ${err instanceof Error ? err.message : String(err)} — the run goes on (FIX-1533)`);
        return false;
      });
      return recipients;
    },
    async dispose() {
      await kept;
      await recipients;
      await result.dispose();
    },
  };
}
