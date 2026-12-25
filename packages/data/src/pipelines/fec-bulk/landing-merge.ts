/**
 * FIX-1533, the landing's shadow (cc-471) — one drop's merged aggregate against
 * the last one that landed: which donors changed, what a landing that sent only
 * those would send, and which pairs the file no longer has.
 *
 * Reads both pairs of kept files (keep-aggregate.ts) as streams by key, one
 * donor in memory at a time. No database, no network.
 *
 * THE UNIT OF CHANGE IS THE DONOR, never the pair: an official can hold two FEC
 * candidate ids, and the writer sums a donor's records that resolve to one row
 * (`rowMergeKeyOf`, writer.ts). A donor is changed when
 *
 *   - a record at or over the floor is new, gone, or differs in cents, count or
 *     date. One that crosses the floor is new or gone, not "changed": under it a
 *     record reaches no writer;
 *   - or the donor has a record at the floor now and one of the six fields
 *     `streamIndividualDonorEntities` sends differs. The line number the record
 *     also carries is never compared: it moves for nearly every donor each week.
 *
 * `scripts/fec-aggregate-diff.mjs` sizes the same difference by hand and by
 * record; landing-merge.test.ts holds the two to one count.
 */

import * as fs   from "fs";
import * as zlib from "zlib";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { KEY_FIELD_SEP } from "../../lib/external-sort";
import { INDIV_KEY_LAYOUT, INDIV_RECORD_FORMAT, MIN_AGGREGATE_CENTS } from "./indiv";

/** Past this many changed donors the set is not worth holding, and the merge gives up. */
export const MAX_CHANGED_DONORS = 1_500_000;

export interface AggregateFiles { agg: string; meta: string }

type Route = "C" | "M";
export interface RouteTally { new: number; gone: number; changed: number; unchanged: number }
export interface GoneTally { absent: number; under_floor: number }

export interface LandingDiff {
  /** Fingerprints. In memory: up to MAX_CHANGED_DONORS of them. */
  changedDonors: ReadonlySet<string>;
  /** Records at the floor on either side, by route. */
  records: Record<Route, RouteTally>;
  /** Changed donors by reason. A donor counts once under each reason it has. */
  donorsByReason: { new_record: number; gone_record: number; changed_record: number; donor_field: number };
  /** What each writer would be handed if only changed donors were sent, each one whole. */
  wouldSend: { donors: number } & Record<Route, number>;
  gone: Record<Route, GoneTally>;
}

// ---------------------------------------------------------------------------
// May this kept aggregate be merged against? (B2)
// ---------------------------------------------------------------------------

/** The manifest fields the shadow reads. Version 1 has no `writer_version`. */
export interface BaseManifest {
  manifest_version: number;
  floor_cents: number;
  key_layout: { version: number };
  record_format: { version: number };
  latest_date_rule?: string;
  latest_date_bound?: string | null;
  writer_version?: number;
  files: { agg: { sha256: string }; meta: { sha256: string } };
}

const READABLE_MANIFESTS: readonly unknown[] = [1, 2];

/** Why a kept aggregate cannot be the base, or null when its format is this run's. */
export function baseRefusal(manifest: unknown): string | null {
  const m = (manifest ?? {}) as Partial<BaseManifest>;
  const want: Array<[string, unknown, unknown]> = [
    ["key layout",    m.key_layout?.version,    INDIV_KEY_LAYOUT.version],
    ["record format", m.record_format?.version, INDIV_RECORD_FORMAT.version],
    ["floor",         m.floor_cents,            MIN_AGGREGATE_CENTS],
  ];
  if (!READABLE_MANIFESTS.includes(m.manifest_version)) return `manifest version ${m.manifest_version}; this run reads 1 and 2`;
  for (const [name, theirs, ours] of want) {
    if (theirs !== ours) return `${name} ${theirs}; this run's is ${ours}`;
  }
  if (!m.files?.agg?.sha256 || !m.files?.meta?.sha256) return "the manifest names no file hashes";
  return null;
}

/** The same for the two files' bytes. */
export function hashRefusal(manifest: BaseManifest, sha256: { agg: string; meta: string }): string | null {
  for (const which of ["agg", "meta"] as const) {
    if (manifest.files[which].sha256 !== sha256[which]) return `${which}.sorted.gz does not match the manifest's sha256`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** `{key, payload}` in file order. A read or gunzip error rejects the iteration. */
async function* records(file: string): AsyncGenerator<{ key: string; payload: string }> {
  const raw = fs.createReadStream(file);
  const gunzip = zlib.createGunzip({ chunkSize: 256 * 1024 });
  raw.on("error", (err) => gunzip.destroy(err));
  raw.pipe(gunzip).setEncoding("utf8");
  try {
    let tail = "";
    for await (const chunk of gunzip as AsyncIterable<string>) {
      const lines = (tail + chunk).split("\n");
      tail = lines.pop()!;
      for (const line of lines) {
        const t = line.indexOf("\t");
        yield { key: line.slice(0, t), payload: line.slice(t + 1) };
      }
    }
    if (tail) throw new Error("the file ends in the middle of a record");
  } finally {
    raw.destroy();
    gunzip.destroy();
  }
}

interface AggRecord { /** route, 0x1F, recipient */ key: string; cents: number; payload: string }
interface Donor { fp: string; records: AggRecord[]; /** The six fields, as written; the line number left out. */ sent: string | null }

/** One side's donors in fingerprint order, each with all its records and its meta. */
async function* donorsOf(files: AggregateFiles): AsyncGenerator<Donor> {
  const meta = records(files.meta);
  try {
    let m = await meta.next();
    let donor: Donor | null = null;
    for await (const { key, payload } of records(files.agg)) {
      const t = key.indexOf(KEY_FIELD_SEP);
      const fp = key.slice(0, t);
      if (donor === null || donor.fp !== fp) {
        if (donor !== null) yield donor;
        while (!m.done && m.value.key < fp) m = await meta.next();
        const own = !m.done && m.value.key === fp ? m.value.payload : null;
        donor = { fp, records: [], sent: own === null ? null : own.slice(own.indexOf("\t") + 1) };
      }
      donor.records.push({ key: key.slice(t + 1), cents: Number(payload.slice(0, payload.indexOf("\t"))), payload });
    }
    if (donor !== null) yield donor;
  } finally {
    await meta.return(undefined);
  }
}

/** Walk two key-ordered lists as one, null for the side that has no such key. */
function* paired(xs: AggRecord[], ys: AggRecord[]): Generator<[AggRecord | null, AggRecord | null]> {
  for (let i = 0, j = 0; i < xs.length || j < ys.length;) {
    const x = xs[i], y = ys[j];
    const useX = x !== undefined && (y === undefined || x.key <= y.key);
    const useY = y !== undefined && (x === undefined || y.key <= x.key);
    if (useX) i++;
    if (useY) j++;
    yield [useX ? x : null, useY ? y : null];
  }
}

/** A copy that does not pin the 256 KB chunk it was sliced from. */
const flat = (s: string): string => Buffer.from(s, "utf8").toString("utf8");

// ---------------------------------------------------------------------------
// The merge
// ---------------------------------------------------------------------------

export interface MergeOptions {
  /**
   * Where the gone pairs go, gzip'd: fingerprint, route, recipient's FEC id, the
   * base's cents, count and date, and `absent` or `under floor`. No header line.
   */
  gonePath: string;
  maxChangedDonors?: number;
  /** Aborting it rejects the merge at the next donor. */
  signal?: AbortSignal;
}

export async function mergeAggregates(base: AggregateFiles, next: AggregateFiles, opts: MergeOptions): Promise<LandingDiff> {
  const limit = opts.maxChangedDonors ?? MAX_CHANGED_DONORS;
  const changedDonors = new Set<string>();
  const route = (): RouteTally => ({ new: 0, gone: 0, changed: 0, unchanged: 0 });
  const diff: LandingDiff = {
    changedDonors,
    records: { C: route(), M: route() },
    donorsByReason: { new_record: 0, gone_record: 0, changed_record: 0, donor_field: 0 },
    wouldSend: { donors: 0, C: 0, M: 0 },
    gone: { C: { absent: 0, under_floor: 0 }, M: { absent: 0, under_floor: 0 } },
  };

  /** Tallies one donor and returns its gone pairs' lines. */
  function compare(was: Donor | null, now: Donor | null): string {
    const fp = (was ?? now)!.fp;
    const atFloor = { C: 0, M: 0 };
    let added = 0, gone = 0, changed = 0, lines = "";
    for (const [x, y] of paired(was?.records ?? [], now?.records ?? [])) {
      const wasSent = x !== null && x.cents >= MIN_AGGREGATE_CENTS;
      const isSent  = y !== null && y.cents >= MIN_AGGREGATE_CENTS;
      if (!wasSent && !isSent) continue;
      const [r, recipient] = (x ?? y)!.key.split(KEY_FIELD_SEP) as [Route, string];
      const tally = diff.records[r];
      if (!tally) throw new Error(`a record has route ${JSON.stringify(r)}; expected C or M`);
      if (isSent) atFloor[r]++;
      if (!wasSent) { tally.new++; added++; }
      else if (!isSent) {
        tally.gone++; gone++;
        diff.gone[r][y === null ? "absent" : "under_floor"]++;
        lines += `${fp}\t${r}\t${recipient}\t${x.payload}\t${y === null ? "absent" : "under floor"}\n`;
      }
      else if (x.payload === y.payload) tally.unchanged++;
      else { tally.changed++; changed++; }
    }
    const sends = atFloor.C + atFloor.M > 0;
    const field = sends && was !== null && was.sent !== now!.sent;
    if (added + gone + changed === 0 && !field) return "";

    if (changedDonors.size >= limit) throw new Error(`too large: over ${limit.toLocaleString("en-US")} changed donors`);
    changedDonors.add(flat(fp));
    if (added)   diff.donorsByReason.new_record++;
    if (gone)    diff.donorsByReason.gone_record++;
    if (changed) diff.donorsByReason.changed_record++;
    if (field)   diff.donorsByReason.donor_field++;
    if (sends)   diff.wouldSend.donors++;
    diff.wouldSend.C += atFloor.C;
    diff.wouldSend.M += atFloor.M;
    return lines;
  }

  async function* goneLines(): AsyncGenerator<string> {
    const older = donorsOf(base), newer = donorsOf(next);
    try {
      let a = await older.next(), b = await newer.next();
      while (!a.done || !b.done) {
        opts.signal?.throwIfAborted();
        const was = !a.done && (b.done || a.value.fp <= b.value.fp) ? a.value : null;
        const now = !b.done && (a.done || b.value.fp <= a.value.fp) ? b.value : null;
        const lines = compare(was, now);
        if (lines) yield lines;
        if (was) a = await older.next();
        if (now) b = await newer.next();
      }
    } finally {
      await older.return(undefined);
      await newer.return(undefined);
    }
  }

  await pipeline(Readable.from(goneLines()), zlib.createGzip(), fs.createWriteStream(opts.gonePath));
  return diff;
}
