/**
 * Two small FEC drops that differ in known rows, and a landing of one as the
 * nightly runs it (cc-471): the stage, the keeper, the shadow, the three cursored
 * writers. It writes to whatever `pg.Client` is: the fake (fake-pg.ts), or the
 * clone. R2 is a directory.
 */

import * as fs   from "node:fs";
import * as path from "node:path";
import { streamFixture, type FixtureRow } from "./indiv-fixture";
import { keepAggregate, type AggregateUploader } from "../../pipelines/fec-bulk/keep-aggregate";
import {
  startLandingShadow,
  type AggregateDownloader,
  type LandingShadow,
  type LandingShadowDeps,
  type LandingShadowInput,
  type ShadowReport,
} from "../../pipelines/fec-bulk/landing-shadow";
import {
  streamIndividualDonations,
  streamIndividualDonorEntities,
  streamIndividualToCommitteeDonations,
  type OnWritten,
  type StreamedUpsertResult,
} from "../../pipelines/fec-bulk/writer";
import type { EmitSink } from "../../pipelines/fec-bulk/emit-set";
import { openLanding, type Landing, type LandingInput } from "../../pipelines/fec-bulk/landing";
import type { IndivStreamResult } from "../../pipelines/fec-bulk/indiv";
import { loadRunState, stageIsComplete, type CursoredStage, type FecBulkRunState } from "../../pipelines/fec-bulk/run-state";
import { parseFecDate } from "../../pipelines/fec-bulk/util";

const HOUSE = "C00000001";  // → candidate H6OH00001, route C
const SENATE = "C00000003"; // → candidate S6OH00003, route C
const CMTE = "C00000002";   // → itself, route M

export const BASE_DROP: FixtureRow[] = [
  { cmte: HOUSE,  name: "ADAMS, ANN",   amt: 500, dt: "01052026" },
  { cmte: HOUSE,  name: "BAKER, BOB",   amt: 300, dt: "01062026" },
  { cmte: HOUSE,  name: "CHEN, CY",     amt: 50,  dt: "01072026" },
  { cmte: CMTE,   name: "DIAZ, DEE",    amt: 900, dt: "01082026" },
  { cmte: CMTE,   name: "EVANS, EVE",   amt: 20,  dt: "01092026" },
  { cmte: HOUSE,  name: "FOX, FAY",     amt: 400, dt: "01102026" },
  { cmte: CMTE,   name: "GRAY, GUS",    amt: 700, dt: "01112026" },
  { cmte: HOUSE,  name: "HILL, HAL",    amt: 100, dt: "01122026" },
  { cmte: HOUSE,  name: "HILL, HAL",    amt: 100, dt: "01122026" },
  { cmte: CMTE,   name: "IVES, IVY",    amt: 250, dt: "01132026" },
  { cmte: HOUSE,  name: "JONES, JO",    amt: 600, dt: "01142026" },
  { cmte: HOUSE,  name: "KING, KAY",    amt: 210, dt: "01152026" },
  { cmte: SENATE, name: "KING, KAY",    amt: 220, dt: "01152026" },
  { cmte: CMTE,   name: "KING, KAY",    amt: 230, dt: "01152026" },
];

export const NEXT_DROP: FixtureRow[] = [
  { cmte: CMTE,   name: "ZHOU, ZOE",    amt: 1000, dt: "02012026" },                // a new pair; every line below moves by one
  { cmte: HOUSE,  name: "ADAMS, ANN",   amt: 500, dt: "01052026" },                 // its line number alone moved
  { cmte: HOUSE,  name: "BAKER, BOB",   amt: 301, dt: "01062026" },                 // cents
  { cmte: HOUSE,  name: "CHEN, CY",     amt: 250, dt: "01072026" },                 // over the floor now
  { cmte: CMTE,   name: "DIAZ, DEE",    amt: 900, dt: "01082026", employer: "NEWCO" }, // a donor field
  { cmte: CMTE,   name: "EVANS, EVE",   amt: 20,  dt: "01092026", employer: "NEWCO" }, // a donor field, nothing at the floor
  // FOX is gone.
  { cmte: CMTE,   name: "GRAY, GUS",    amt: 150, dt: "01112026" },                 // under the floor now
  { cmte: HOUSE,  name: "HILL, HAL",    amt: 200, dt: "01122026" },                 // count, the cents the same
  { cmte: CMTE,   name: "IVES, IVY",    amt: 250, dt: "01142026" },                 // date
  { cmte: CMTE,   name: "JONES, JO",    amt: 600, dt: "01142026" },                 // a route changed: gone on C, new on M
  { cmte: HOUSE,  name: "KING, KAY",    amt: 210, dt: "01152026" },
  { cmte: SENATE, name: "KING, KAY",    amt: 225, dt: "01152026" },                 // one of the donor's three pairs
  { cmte: CMTE,   name: "KING, KAY",    amt: 230, dt: "01152026" },
];

export interface LandingMaps { candidates: Map<string, string>; committees: Map<string, string> }

export async function landFixture(
  result: IndivStreamResult,
  maps: LandingMaps,
  watch: (stage: CursoredStage) => OnWritten | undefined = () => undefined,
  done: (stage: CursoredStage, result: StreamedUpsertResult) => void = () => undefined,
): Promise<Record<CursoredStage, StreamedUpsertResult>> {
  const donors = await streamIndividualDonorEntities(
    result.readDonorInputs(), result.stats.donorRows, false, undefined, watch("donor-entities"),
  );
  done("donor-entities", donors);
  const candidate = await streamIndividualDonations({
    source: result.readAggregations(), totalItems: result.stats.candPairs, cycleYear: 2026,
    officialIdByCandId: maps.candidates, parseDate: parseFecDate, onWritten: watch("indiv-to-candidate"),
  });
  done("indiv-to-candidate", candidate);
  const committee = await streamIndividualToCommitteeDonations({
    source: result.readCommitteeAggregations(), totalItems: result.stats.cmtePairs, cycleYear: 2026,
    entityIdByCmteId: maps.committees, parseDate: parseFecDate, onWritten: watch("indiv-to-committee"),
  });
  done("indiv-to-committee", committee);
  return { "donor-entities": donors, "indiv-to-candidate": candidate, "indiv-to-committee": committee };
}

/** A directory standing in for the bucket. */
export function bucketIn(dir: string) {
  const file = (key: string): string => path.join(dir, key);
  const upload: AggregateUploader = async (key, src) => {
    fs.mkdirSync(path.dirname(file(key)), { recursive: true });
    fs.copyFileSync(src, file(key));
    return true;
  };
  const download: AggregateDownloader = async (key, dest) => {
    if (!fs.existsSync(file(key))) return false;
    fs.copyFileSync(file(key), dest);
    return true;
  };
  return { file, upload, download };
}

/** A database that is not local, so the keeper keeps. */
export const PROD_LIKE = { NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co" } as unknown as NodeJS.ProcessEnv;
export const DROP_1 = "Sun, 13 Dec 2026 18:54:43 GMT", DROP_2 = "Sun, 20 Dec 2026 19:18:23 GMT";

export interface LandingOptions {
  lastModified: string;
  /** The watermark's value before this landing. */
  landed: string | null;
  maps: LandingMaps;
  input?: Partial<LandingShadowInput>;
  deps?: LandingShadowDeps;
  /** A writer is meant to throw: swallowed as index.ts swallows it. Without it the throw is the test's. */
  mayFail?: boolean;
  /** Where the run state is kept. Without one the landing saves none, as beside another's pending state. */
  db?: unknown;
  /** Defaults: the nightly's run, FEC_LANDING_WHOLE unset. */
  landing?: Partial<Pick<LandingInput, "nightly" | "forceWhole" | "replacesPartLanded" | "cyclesListed" | "isScoped" | "slotFree">>;
  /** The emit sets a whole landing opens. */
  sinks?: Partial<Record<CursoredStage, EmitSink>>;
  /** The runner dies when this stage asks for this item: nothing after it runs, no catch, no finally. */
  kill?: { stage: CursoredStage; item: number; exit?: () => never };
  /** The recipient committees' upsert, or on a later night their read: fills `maps.committees` for the ones named. */
  recipientEntities?: (named: ReadonlySet<string>, doneBefore: boolean) => Promise<void>;
  /** Around each stage, to time it. */
  around?: <T>(stage: string, run: () => Promise<T>) => Promise<T>;
  /** Each reading is 21 s after the last, so that every batch's cursor is saved. */
  everyCheckpoint?: boolean;
}

/** pipeline_state for a landing given none: it reads empty, and keeps nothing. */
const NO_STATE = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }), upsert: async () => ({ error: null }) }) };

class Killed extends Error {}
async function* killedAt<T>(source: AsyncIterable<T>, { item, exit }: NonNullable<LandingOptions["kill"]>): AsyncGenerator<T> {
  let n = 0;
  for await (const x of source) { if (n++ === item) { exit?.(); throw new Killed(); } yield x; }
}

export interface Landed { results: Record<CursoredStage, StreamedUpsertResult>; report: ShadowReport | null; state: FecBulkRunState | null; killed: boolean }
type Bucket = Pick<ReturnType<typeof bucketIn>, "upload" | "download">;

/** One landing's night over a small file. */
export async function landDrop(work: string, rows: FixtureRow[], bucket: Bucket, o: LandingOptions): Promise<Landed> {
  return landResult(await streamFixture(work, rows), bucket, o);
}

/** One landing's night, in index.ts's order. `results` holds the stages that ran to their end this night. */
export async function landResult(result: IndivStreamResult, bucket: Bucket, o: LandingOptions): Promise<Landed> {
  const around = o.around ?? (<T>(_stage: string, run: () => Promise<T>) => run());
  const fecHead = { lastModified: o.lastModified, etag: null, contentLength: 1 };
  const isScoped = o.input?.isScoped ?? false;
  const keeping = keepAggregate(result, { cycle: "2026", fecHead, isScoped }, { upload: bucket.upload, env: PROD_LIKE });
  const results = {} as Record<CursoredStage, StreamedUpsertResult>;
  let shadow: LandingShadow | null = null, landing: Landing | null = null, report: ShadowReport | null = null, killed = false;
  try {
    const pending = o.db ? await loadRunState(o.db) : null;
    const started = shadow = await around("compare", () => startLandingShadow(
      result,
      { cycle: "2026", landedLastModified: o.landed, fecHead, candidates: o.maps.candidates, resumed: pending !== null, isScoped, enabled: true, ...o.input },
      { ...bucket, env: PROD_LIKE, ...o.deps },
    ));
    let clock = Date.now();
    const land = landing = await openLanding(
      result,
      {
        db: o.db ?? NO_STATE, cycle: "2026", fecHead, latestDateRule: "text", isScoped, pending, slotFree: o.db !== undefined && pending === null,
        candidates: o.maps.candidates, nightly: true, forceWhole: false, replacesPartLanded: false, cyclesListed: 1, landedLastModified: o.landed, shadow: started, ...o.landing,
      },
      { now: o.everyCheckpoint ? () => (clock += 21_000) : undefined, download: bucket.download, timeoutMs: o.deps?.smallTimeoutMs },
    );
    const source = <T>(stage: CursoredStage, items: AsyncIterable<T>): AsyncIterable<T> =>
      o.kill?.stage === stage ? killedAt(items, o.kill) : items;
    const run = async (stage: CursoredStage, write: () => Promise<StreamedUpsertResult>): Promise<void> => {
      if (land.saves && stageIsComplete(land.state, stage)) return;
      const r = results[stage] = await around(stage, write);
      started.stageDone(stage, r);
      land.stageDone(stage, r);
      await land.complete(stage);
    };

    const sink = (stage: CursoredStage): EmitSink | undefined => (land.mode === "whole" ? o.sinks?.[stage] : undefined);
    await run("donor-entities", async () => {
      const donors = await land.donors();
      return streamIndividualDonorEntities(
        source("donor-entities", donors.source), donors.total, isScoped, land.resume("donor-entities"), started.watch("donor-entities"),
      );
    });
    await run("indiv-to-candidate", async () => {
      const send = await land.toCandidates();
      return streamIndividualDonations({
        source: source("indiv-to-candidate", send.source), totalItems: send.total, cycleYear: 2026, officialIdByCandId: o.maps.candidates,
        parseDate: parseFecDate, resume: land.resume("indiv-to-candidate"), emitSink: sink("indiv-to-candidate"), onWritten: started.watch("indiv-to-candidate"),
      });
    });
    const named = new Set<string>();
    await around("recipient-entities", async () => {
      for await (const agg of result.readCommitteeAggregations()) named.add(agg.cmteId);
      const doneBefore = land.saves && stageIsComplete(land.state, "recipient-entities");
      await o.recipientEntities?.(named, doneBefore);
      if (!doneBefore) await land.complete("recipient-entities");
    });
    void keeping.keepRecipients(o.maps);
    started.committees(o.maps.committees);
    land.committees(o.maps.committees, named);
    await run("indiv-to-committee", async () => {
      const send = await land.toCommittees();
      return streamIndividualToCommitteeDonations({
        source: source("indiv-to-committee", send.source), totalItems: send.total, cycleYear: 2026, entityIdByCmteId: o.maps.committees,
        parseDate: parseFecDate, resume: land.resume("indiv-to-committee"), emitSink: sink("indiv-to-committee"), onWritten: started.watch("indiv-to-committee"),
      });
    });
  } catch (err) {
    if (err instanceof Killed) killed = true;
    else if (!o.mayFail) throw err;
    else {
      shadow?.stageFailed(err instanceof Error ? err.message : String(err));
      await landing?.failed(err instanceof Error ? err.message : String(err));
    }
  } finally {
    if (!killed) report = (await shadow?.finish()) ?? null;
    await keeping.dispose();
  }
  return { results, report, state: landing?.state ?? null, killed };
}
