/**
 * FIX-1533, the landing's shadow (cc-471) — beside a whole landing, count what a
 * landing that sent only the changed donors would have missed.
 *
 * On a night the indiv stage streams a whole cycle, before the first writer:
 *
 *   1. the last landed drop's kept aggregate comes down from R2. Its name is the
 *      cycle's watermark, which is written only when a landing finishes, so the
 *      aggregate being there proves nothing and the watermark does;
 *   2. it is checked against its manifest and merged with this drop's
 *      (landing-merge.ts), which gives the changed donors;
 *   3. each writer then says which rows it really wrote. One whose donor is not
 *      in the changed set is a miss.
 *
 * THE SHADOW SENDS NOTHING LESS AND DELETES NOTHING. On a whole landing every row
 * goes, and with no base in hand the writers' statements are what they always
 * were. Whether a landing is whole is landing.ts's to say (cc-488), which takes
 * the base compared here. On a changed-only one there is no miss to count: the
 * statements are the plain ones, and `missed` reads "not measured", never 0.
 *
 * BOUNDED, AND IT CANNOT FAIL THE LANDING. The three steps share
 * `SHADOW_TIMEOUT_MS` from the first request. Past it, or on any error, the
 * shadow is given up for the night with one warning. A fault in the shadow's own
 * code is the same: `startLandingShadow` catches every call the stage makes in,
 * because a throw there would cost the night's donations, and one out of
 * `finish()`, which the stage awaits in its `finally`, the whole run.
 *
 * What it found goes to the log (`[landing-shadow]`, one line a fact), to the
 * sync row's `metadata.landing_shadow`, and to `shadow.json` and `gone.tsv.gz`
 * under the drop's own prefix. docs/OPERATIONS.md §The FEC loader reads them.
 */

import * as fs   from "fs";
import * as path from "path";
import { downloadCacheObjectToDisk, uploadCacheObjectFromDisk } from "@civitics/db/server-storage";
import type { IndivStreamResult } from "./indiv";
import {
  AGG_FILE_NAME,
  MANIFEST_FILE_NAME,
  META_FILE_NAME,
  RECIPIENTS_FILE_NAME,
  aggregateKeyPrefix,
  aggregateStamp,
  databaseIsLocal,
  keepBeside,
  sha256OfFile,
  within,
  type AggregateUploader,
} from "./keep-aggregate";
import { baseRefusal, hashRefusal, mergeAggregates, type BaseManifest, type LandingDiff } from "./landing-merge";
import type { LandingBase } from "./landing-mode";
import { compareRecipients, decodeRecipients, type RecipientMoves, type RecipientsFile } from "./recipients";
import type { CursoredStage, LandingMode } from "./run-state";
import type { FecHead } from "./util";
import { FEC_WRITER_VERSION, type OnWritten, type StreamedUpsertResult } from "./writer";

/** From the first request to giving up: the download, the check and the merge together. */
export const SHADOW_TIMEOUT_MS = 5 * 60_000;

/** Bump when the report's shape changes. 2 added `failed` and `stage_error` (cc-473); 3 the mode, its reason and `sent` (cc-488). */
export const SHADOW_REPORT_VERSION = 3;

export const GONE_FILE_NAME   = "gone.tsv.gz";
export const SHADOW_FILE_NAME = "shadow.json";

// ---------------------------------------------------------------------------
// One stage's count
// ---------------------------------------------------------------------------

/** Misses kept as samples, a stage. */
export const MAX_MISS_SAMPLES = 200;

export type MissClass = "recipient moved" | "unexplained";
export interface MissSample { donor: string; to_id: string | null; class: MissClass }

export interface MissCounts { recipient_moved: number; unexplained: number }

export interface StageCounts {
  /** Rows the whole landing sent, and rows it would have sent for changed donors alone. */
  sent: number;
  would_send: number;
  /** Rows the statements returned as written; `changed` is the server's own count of the same. */
  written: number;
  changed: number;
  /** Rows written whose donor is not in the changed set: what a changed-only landing would not have sent. A changed-only landing did not send them, and cannot say. */
  missed: MissCounts | "not measured";
  /** The counting failed part way, so `written` and `missed` stop short. */
  partial: boolean;
  /** Of `sent`, the rows in batches the database refused: not stored, and no miss. Absent in version 1. */
  failed?: number;
}

export interface StageWatch {
  onWritten: OnWritten;
  counts(result: StreamedUpsertResult, wouldSend: number): StageCounts & { missed: MissCounts };
  samples: MissSample[];
}

/** A changed-only landing's stage: nothing watched it, so `written` is the server's count. */
const unwatched = (result: StreamedUpsertResult, wouldSend: number): StageCounts => ({
  sent: result.upserted + result.failed, would_send: wouldSend, written: result.changed, changed: result.changed,
  missed: "not measured", partial: false, failed: result.failed,
});

/** `movedIds`: our ids on either side of a recipient-map entry that moved or left. */
export function watchStage(changedDonors: ReadonlySet<string>, movedIds: ReadonlySet<string>): StageWatch {
  let written = 0;
  const missed = { recipient_moved: 0, unexplained: 0 };
  const samples: MissSample[] = [];
  return {
    samples,
    onWritten(rows) {
      written += rows.length;
      for (const { donorFingerprint, toId } of rows) {
        if (changedDonors.has(donorFingerprint)) continue;
        const moved = toId !== null && movedIds.has(toId);
        missed[moved ? "recipient_moved" : "unexplained"]++;
        if (samples.length < MAX_MISS_SAMPLES) {
          samples.push({ donor: donorFingerprint, to_id: toId, class: moved ? "recipient moved" : "unexplained" });
        }
      }
    },
    counts: (result, wouldSend) => ({
      sent: result.upserted + result.failed,
      would_send: wouldSend,
      written,
      changed: result.changed,
      missed,
      partial: result.hookFailed,
      failed: result.failed,
    }),
  };
}

// ---------------------------------------------------------------------------
// The landing's
// ---------------------------------------------------------------------------

/** `downloadCacheObjectToDisk`'s shape: false for a missing key and for any failure alike. */
export type AggregateDownloader = (key: string, destPath: string) => Promise<boolean>;

interface DateChoice { rule: string; bound: string | null }

/** What `metadata.landing_shadow.cycles[<cycle>]` and `shadow.json` carry. */
export interface ShadowReport {
  version: number;
  /** What the landing sent, and why; null when it stopped before that was decided. Absent before version 3. */
  mode?: LandingMode | null;
  mode_reason?: string | null;
  /** Rows sent this night by writer, with a base or without; null for a writer that did not run to its end. Absent before version 3. */
  sent?: Record<CursoredStage, number | null>;
  /** The base's stamp, or "none" when there was nothing to compare with. */
  base: string;
  /** A base was merged, so the counts below are there. False too once the shadow was given up. */
  base_ok: boolean;
  /** Why not, when it was not. */
  reason: string | null;
  /** An earlier night landed part of this drop: the counts are this night's alone. */
  resumed: boolean;
  latest_date: { base: DateChoice | null; now: DateChoice };
  writer_version: { base: number | null; now: number };
  seconds: { download: number | null; check: number | null; merge: number | null };
  changed_donors: number | null;
  changed_by_reason: LandingDiff["donorsByReason"] | null;
  /** Records at the floor on either side, by route: C a candidate, M a committee. */
  records: LandingDiff["records"] | null;
  gone: LandingDiff["gone"] | null;
  /** Rows, by writer, if only changed donors were sent. */
  would_send: LandingDiff["wouldSend"] | null;
  recipients: { candidates: RecipientMoves; committees: RecipientMoves | null } | "not computable" | null;
  /** Null for a stage that did not run to its end this night. */
  stages: Record<CursoredStage, StageCounts | null>;
  /** What stopped the cycle's indiv stage, which the run goes on from; else null. Absent in version 1. */
  stage_error?: string | null;
}

/** The sync row's one new key, or nothing when no cycle was streamed whole. */
export function landingShadowMetadata(
  byCycle: Record<string, ShadowReport>,
): { landing_shadow?: { cycles: Record<string, ShadowReport> } } {
  return Object.keys(byCycle).length === 0 ? {} : { landing_shadow: { cycles: byCycle } };
}

export interface LandingShadowInput {
  cycle: string;
  /** The cycle's watermark as loaded at the run's start: the last drop that landed. */
  landedLastModified: string | null | undefined;
  /** FEC's HEAD for the zip that was streamed. */
  fecHead: FecHead | null;
  /** The candidate map as the writer will be handed it. */
  candidates: ReadonlyMap<string, string>;
  resumed: boolean;
  isScoped: boolean;
  /** `readLandingShadow()`, read once a run. */
  enabled: boolean;
}

/** Where a fault is caught: what the warning and the report's `reason` name. */
export type ShadowSite =
  | "start" | "after the merge" | "committees" | "stageFailed" | "finish"
  | `watch ${CursoredStage}` | `stageDone ${CursoredStage}`;

export interface LandingShadowDeps {
  download?: AggregateDownloader;
  upload?: AggregateUploader;
  now?: () => number;
  timeoutMs?: number;
  smallTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** For tests alone: called on entry to each guarded site, so one can throw there. */
  enter?: (site: ShadowSite) => void;
}

/** No method throws and `finish` never rejects. Given up, `watch` gives undefined and the rest do nothing. */
export interface LandingShadow {
  /** The base as compared, or why there is none. For landing.ts, which decides by it. */
  base(): LandingBase | { none: string };
  /** What this landing sends, once that is decided. Before the first `watch`. */
  decided(mode: LandingMode, reason: string): void;
  /** The committee map as the writer will be handed it. Before that stage. */
  committees(map: ReadonlyMap<string, string>): void;
  /** The stage's hook, or undefined when there is no base: today's statements. */
  watch(stage: CursoredStage): OnWritten | undefined;
  stageDone(stage: CursoredStage, result: StreamedUpsertResult): void;
  /** The indiv stage threw and the run goes on without the rest of it. Kept when the shadow was given up too. */
  stageFailed(message: string): void;
  /** Say it, keep it, return it. Null for a scoped run. Before the sort files go. */
  finish(): Promise<ShadowReport | null>;
}

const n = (v: number): string => v.toLocaleString("en-US");
const say  = (line: string): void => console.info(`    [landing-shadow] ${line}`);
const warn = (line: string): void => console.warn(`    ! [landing-shadow] ${line} (FIX-1533)`);
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

type Compared = { base: Omit<LandingBase, "stamp"> } | { none: string } | { failed: string };

/** Steps 1 and 2. Fills `seconds` as each finishes. Rejects on anything but "nothing kept". */
async function compareWithBase(
  result: IndivStreamResult,
  prefix: string,
  download: AggregateDownloader,
  seconds: ShadowReport["seconds"],
  now: () => number,
  signal: AbortSignal,
): Promise<Compared> {
  const { agg, meta } = result.mergedFiles;
  const work = path.dirname(agg.path); // the stage's dispose() removes it all
  const dir = path.join(work, "base");
  await fs.promises.mkdir(dir, { recursive: true });
  const at = (name: string): string => path.join(dir, name);
  const get = (name: string): Promise<boolean> => download(prefix + name, at(name));
  let t = now();
  const lap = (): number => { const from = t; t = now(); return Math.round((t - from) / 100) / 10; };

  if (!(await get(MANIFEST_FILE_NAME))) return { none: `no aggregate is kept at ${prefix}, or R2 cannot be read` };
  const manifest = JSON.parse(await fs.promises.readFile(at(MANIFEST_FILE_NAME), "utf8")) as BaseManifest;
  const refused = baseRefusal(manifest);
  if (refused) throw new Error(refused);
  const [aggOk, metaOk, recipientsOk] = await Promise.all([get(AGG_FILE_NAME), get(META_FILE_NAME), get(RECIPIENTS_FILE_NAME)]);
  if (!aggOk || !metaOk) throw new Error(`${aggOk ? META_FILE_NAME : AGG_FILE_NAME} was not downloaded`);
  seconds.download = lap();
  signal.throwIfAborted();

  const wrong = hashRefusal(manifest, { agg: await sha256OfFile(at(AGG_FILE_NAME)), meta: await sha256OfFile(at(META_FILE_NAME)) });
  if (wrong) throw new Error(wrong);
  seconds.check = lap();

  const diff = await mergeAggregates(
    { agg: at(AGG_FILE_NAME), meta: at(META_FILE_NAME) },
    { agg: agg.path, meta: meta.path },
    { gonePath: path.join(work, GONE_FILE_NAME), signal },
  );
  seconds.merge = lap();

  let recipients: RecipientsFile | null = null;
  if (recipientsOk) {
    try { recipients = decodeRecipients(await fs.promises.readFile(at(RECIPIENTS_FILE_NAME))); }
    catch (err) { warn(`the base's recipient maps cannot be read: ${reasonOf(err)}`); }
  }
  return { base: { diff, manifest, recipients } };
}

/**
 * Compare this drop with the last one landed. Awaited before the first writer;
 * settles within the timeout and never rejects.
 *
 * The first fault, here or in a method, gives the shadow up for the night: one
 * warning, and the report `finish` returns stops where it got to.
 */
export async function startLandingShadow(
  result: IndivStreamResult,
  input:  LandingShadowInput,
  deps:   LandingShadowDeps = {},
): Promise<LandingShadow> {
  const report: ShadowReport = {
    version: SHADOW_REPORT_VERSION,
    mode: null,
    mode_reason: null,
    sent: { "donor-entities": null, "indiv-to-candidate": null, "indiv-to-committee": null },
    base: "none",
    base_ok: false,
    reason: null,
    resumed: input.resumed,
    latest_date: { base: null, now: { rule: result.latestDateRule, bound: result.latestDateBound } },
    writer_version: { base: null, now: FEC_WRITER_VERSION },
    seconds: { download: null, check: null, merge: null },
    changed_donors: null,
    changed_by_reason: null,
    records: null,
    gone: null,
    would_send: null,
    recipients: null,
    stages: { "donor-entities": null, "indiv-to-candidate": null, "indiv-to-committee": null },
    stage_error: null,
  };

  let shadow: UnguardedShadow | null = null; // null: given up
  let at: ShadowSite = "start";
  const enter = (site: ShadowSite): void => { at = site; deps.enter?.(site); };
  const giveUp = (err: unknown): void => {
    shadow = null;
    report.base_ok = false;
    report.reason = `${at}: ${reasonOf(err)}`;
    warn(`given up for this landing, which goes on as before: ${report.reason}`);
  };
  const call = <T>(site: ShadowSite, run: (s: UnguardedShadow) => T): T | undefined => {
    if (!shadow) return undefined;
    try { enter(site); return run(shadow); }
    catch (err) { giveUp(err); return undefined; }
  };

  try { enter("start"); shadow = await begin(result, input, deps, report, enter); }
  catch (err) { giveUp(err); }

  return {
    base: () => shadow?.base ?? { none: report.reason ?? "no base" },
    // The landing's own facts, like the stage's error: kept when the shadow was given up.
    decided(mode, reason) { report.mode = mode; report.mode_reason = reason; },
    committees: (map) => call("committees", (s) => s.committees(map)),
    watch: (stage) => call(`watch ${stage}`, (s) => s.watch(stage)),
    stageDone(stage, written) {
      report.sent![stage] = written.upserted + written.failed;
      call(`stageDone ${stage}`, (s) => s.stageDone(stage, written));
    },
    stageFailed(message) {
      try { enter("stageFailed"); report.stage_error = message; }
      catch (err) { giveUp(err); }
    },
    async finish() {
      try { await call("finish", (s) => s.keep()); }
      catch (err) { giveUp(err); }
      return input.isScoped ? null : report;
    },
  };
}

interface UnguardedShadow extends Omit<LandingShadow, "stageFailed" | "finish" | "decided" | "base"> {
  base: LandingBase | null;
  /** Put the report and the gone pairs beside the drop's aggregate. */
  keep(): Promise<void>;
}

/** The shadow itself, filling `report` as it goes. Anything here may throw: its one caller is the guard above. */
async function begin(
  result: IndivStreamResult,
  input:  LandingShadowInput,
  deps:   LandingShadowDeps,
  report: ShadowReport,
  enter:  (site: ShadowSite) => void,
): Promise<UnguardedShadow> {
  const env       = deps.env ?? process.env;
  const upload    = deps.upload ?? uploadCacheObjectFromDisk;
  const timeoutMs = deps.timeoutMs ?? SHADOW_TIMEOUT_MS;
  const landed    = aggregateStamp(input.landedLastModified);
  const local     = databaseIsLocal(env);

  const seconds: ShadowReport["seconds"] = { download: null, check: null, merge: null };
  const abort = new AbortController();
  const compare = async (): Promise<Compared> => {
    if (input.isScoped)  return { none: "a scoped run" };
    if (!input.enabled)  return { none: "FEC_LANDING_SHADOW=off" };
    if (local)           return { none: "the database is local, and the kept aggregates are prod's" };
    if (landed === null) return { none: `no drop of cycle ${input.cycle} has landed yet` };
    return within<Compared>(
      timeoutMs,
      compareWithBase(
        result, aggregateKeyPrefix(input.cycle, landed), deps.download ?? downloadCacheObjectToDisk,
        seconds, deps.now ?? Date.now, abort.signal,
      ).catch((err: unknown) => ({ failed: reasonOf(err) })),
      () => {
        abort.abort(new Error("out of time"));
        return { failed: `not done in ${timeoutMs / 1000} s` };
      },
    );
  };
  const compared = await compare();
  const base = "base" in compared ? compared.base : null;
  report.base = "none" in compared ? "none" : landed!;
  report.reason = "none" in compared ? compared.none : "failed" in compared ? compared.failed : null;
  report.seconds = { ...seconds }; // a step given up on may still finish, and must not write here

  enter("after the merge");
  if (base) {
    const { manifest, diff } = base;
    report.base_ok = true;
    report.latest_date.base = { rule: manifest.latest_date_rule ?? "text", bound: manifest.latest_date_bound ?? null };
    report.writer_version.base = manifest.writer_version ?? null;
    report.changed_donors = diff.changedDonors.size;
    report.changed_by_reason = diff.donorsByReason;
    report.records = diff.records;
    report.gone = diff.gone;
    report.would_send = diff.wouldSend;
  }

  const movedIds = new Set<string>();
  const watches = new Map<CursoredStage, StageWatch>();
  const moves = (what: string, was: Record<string, string>, now: ReadonlyMap<string, string>): RecipientMoves => {
    const { counts, movedIds: ids } = compareRecipients(was, now);
    for (const id of ids) movedIds.add(id);
    say(`${what} ids: ${n(counts.moved)} moved, ${n(counts.new)} new, ${n(counts.left)} left`);
    return counts;
  };

  if (!input.isScoped) {
    if ("none" in compared) say(`base: none — ${compared.none}`);
    if ("failed" in compared) warn(`given up for this landing, which goes on as before: base ${landed}: ${compared.failed}`);
  }
  if (base) {
    const { records, wouldSend, donorsByReason: by, gone } = base.diff;
    const { base: was, now } = report.latest_date;
    const dates = (d: DateChoice): string => (d.bound ? `${d.rule}, none after ${d.bound}` : d.rule);
    say(`base: ${landed} — download ${seconds.download}s, check ${seconds.check}s, merge ${seconds.merge}s`);
    if (input.resumed) say("resumed: an earlier night landed part of this drop; the counts are this night's alone");
    say(`latest-gift date: base ${dates(was!)}; this drop ${dates(now)}`);
    say(`writer version: base ${report.writer_version.base ?? "not named"}; this run ${FEC_WRITER_VERSION}`);
    for (const [route, name] of [["C", "candidate"], ["M", "committee"]] as const) {
      const r = records[route];
      say(`${name} records at the floor: ${n(r.new)} new, ${n(r.gone)} gone, ${n(r.changed)} changed, ${n(r.unchanged)} unchanged`);
    }
    say(
      `changed donors: ${n(base.diff.changedDonors.size)} (${n(by.new_record)} with a new record, ${n(by.gone_record)} a gone one, ` +
        `${n(by.changed_record)} a changed one, ${n(by.donor_field)} a changed name, place or job)`,
    );
    say(`would send: ${n(wouldSend.donors)} donor, ${n(wouldSend.C)} candidate and ${n(wouldSend.M)} committee rows`);
    say(
      `gone pairs: candidate ${n(gone.C.absent)} absent, ${n(gone.C.under_floor)} under the floor; ` +
        `committee ${n(gone.M.absent)} absent, ${n(gone.M.under_floor)} under the floor — nothing is deleted`,
    );
    report.recipients = base.recipients
      ? { candidates: moves("candidate", base.recipients.candidates, input.candidates), committees: null }
      : "not computable";
    if (!base.recipients) say("recipient ids: not computable, the base keeps no maps");
  }

  const stamp  = aggregateStamp(input.fecHead?.lastModified);
  const keeps  = !input.isScoped && input.enabled && !local && stamp !== null;
  const prefix = aggregateKeyPrefix(input.cycle, stamp ?? "no-last-modified");
  const keep = async (): Promise<void> => {
    const work = path.dirname(result.mergedFiles.agg.path);
    const file = path.join(work, SHADOW_FILE_NAME);
    const samples = Object.fromEntries([...watches].map(([stage, w]) => [stage, w.samples]));
    await fs.promises.writeFile(file, `${JSON.stringify({ cycle: input.cycle, drop: stamp, ...report, samples }, null, 2)}\n`);
    const objects: Array<[string, string]> = [[SHADOW_FILE_NAME, file]];
    if (base) objects.push([GONE_FILE_NAME, path.join(work, GONE_FILE_NAME)]);
    const kept = await Promise.all(objects.map(([name, src]) => keepBeside(prefix + name, src, upload, deps.smallTimeoutMs)));
    const names = objects.filter((_, i) => kept[i]).map(([name]) => name);
    if (names.length > 0) say(`kept ${names.join(" and ")} at ${prefix}`);
  };

  return {
    base: base && { stamp: landed!, ...base },
    committees(map) {
      if (!base?.recipients?.committees || typeof report.recipients !== "object" || !report.recipients) return;
      report.recipients.committees = moves("committee", base.recipients.committees, map);
    },
    watch(stage) {
      if (!base || report.mode === "changed-only") return undefined;
      const watch = watchStage(base.diff.changedDonors, movedIds);
      watches.set(stage, watch);
      return watch.onWritten;
    },
    stageDone(stage, written) {
      if (!base) return;
      const { wouldSend } = base.diff;
      const would = { "donor-entities": wouldSend.donors, "indiv-to-candidate": wouldSend.C, "indiv-to-committee": wouldSend.M };
      const c = report.mode === "changed-only" ? unwatched(written, would[stage]) : watches.get(stage)?.counts(written, would[stage]);
      if (!c) return;
      report.stages[stage] = c;
      const missed = c.missed === "not measured" ? "missed not measured"
        : `missed ${n(c.missed.recipient_moved + c.missed.unexplained)} ` +
          `(${n(c.missed.recipient_moved)} recipient moved, ${n(c.missed.unexplained)} unexplained)`;
      say(
        `${stage}: sent ${n(c.sent)}, would send ${n(c.would_send)}, written ${n(c.written)}, ` +
          `${missed}, failed ${n(written.failed)}${c.partial ? " — PARTIAL" : ""}`,
      );
      if (!c.partial && c.written !== c.changed) warn(`${stage}: ${n(c.written)} written rows came back, and the server counted ${n(c.changed)}`);
    },
    async keep() {
      if (keeps) await keep().catch((err: unknown) => warn(`${SHADOW_FILE_NAME} was not kept: ${reasonOf(err)}`));
    },
  };
}
