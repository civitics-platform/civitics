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
import type { IndivStreamResult } from "../../pipelines/fec-bulk/indiv";
import type { CursoredStage } from "../../pipelines/fec-bulk/run-state";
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
}

/** One landing, in index.ts's order. `results` holds the stages that ran to their end. */
export async function landDrop(
  work: string,
  rows: FixtureRow[],
  bucket: Pick<ReturnType<typeof bucketIn>, "upload" | "download">,
  o: LandingOptions,
): Promise<{ results: Record<CursoredStage, StreamedUpsertResult>; report: ShadowReport | null }> {
  const result = await streamFixture(work, rows);
  const fecHead = { lastModified: o.lastModified, etag: null, contentLength: 1 };
  const isScoped = o.input?.isScoped ?? false;
  const keeping = keepAggregate(result, { cycle: "2026", fecHead, isScoped }, { upload: bucket.upload, env: PROD_LIKE });
  const results = {} as Record<CursoredStage, StreamedUpsertResult>;
  let shadow: LandingShadow | null = null, report: ShadowReport | null = null;
  try {
    const started = shadow = await startLandingShadow(
      result,
      { cycle: "2026", landedLastModified: o.landed, fecHead, candidates: o.maps.candidates, resumed: false, isScoped, enabled: true, ...o.input },
      { ...bucket, env: PROD_LIKE, ...o.deps },
    );
    await landFixture(result, o.maps, (stage) => started.watch(stage), (stage, r) => {
      results[stage] = r;
      started.stageDone(stage, r);
      if (stage !== "indiv-to-candidate") return;
      void keeping.keepRecipients(o.maps);
      started.committees(o.maps.committees);
    });
  } catch (err) {
    if (!o.mayFail) throw err;
    shadow?.stageFailed(err instanceof Error ? err.message : String(err));
  } finally {
    report = (await shadow?.finish()) ?? null;
    await keeping.dispose();
  }
  return { results, report };
}
