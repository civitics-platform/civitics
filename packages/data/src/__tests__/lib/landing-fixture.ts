/**
 * The three cursored writers run over a fixture's stage result, in the order the
 * nightly runs them (cc-471). Against whatever `pg.Client` is: the fake
 * (fake-pg.ts), or the clone.
 */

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
