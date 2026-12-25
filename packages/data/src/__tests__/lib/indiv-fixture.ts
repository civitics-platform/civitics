/**
 * A small indiv file, and the stage run over it — for the kept-aggregate tests
 * (cc-462). Rows go through the real `streamIndivText`, so what a test compares
 * is what a drop night would keep.
 */

import * as fs   from "node:fs";
import * as path from "node:path";
import { streamIndivText, type IndivStreamResult } from "../../pipelines/fec-bulk/indiv";
import type { LatestDateRule } from "../../pipelines/fec-bulk/util";

export interface FixtureRow {
  cmte: string;
  name: string;
  amt: number;
  /** MMDDYYYY, as FEC writes it. */
  dt: string;
  zip?: string;
  city?: string;
  state?: string;
  employer?: string;
  occupation?: string;
  tx?: string;
}

/** One pipe-delimited indiv row, FEC's column order. */
export function indivLine(r: FixtureRow): string {
  return [
    r.cmte, "N", "Q1", "P2026", "202600000000000001", r.tx ?? "15", "IND", r.name,
    r.city ?? "DAYTON", r.state ?? "OH", r.zip ?? "45402", r.employer ?? "ACME", r.occupation ?? "ENGINEER",
    r.dt, String(r.amt), "", "SA1", "1", "", "", "1",
  ].join("|");
}

/** C1 belongs to candidate H1 and C3 to candidate S3; C2 is a committee with no candidate. */
export const CMTE_TO_CAND = new Map([["C00000001", "H6OH00001"], ["C00000003", "S6OH00003"]]);
export const NON_CAND_CMTES = new Set(["C00000002"]);

/** Write `rows` as an indiv file under `dir` and stream it. The caller disposes. */
export async function streamFixture(
  dir: string,
  rows: FixtureRow[],
  sortBufferEntries?: number,
  latestDateRule?: LatestDateRule,
  latestDateBound?: string | null,
): Promise<IndivStreamResult> {
  fs.mkdirSync(dir, { recursive: true });
  const txt = path.join(dir, "itcont.txt");
  fs.writeFileSync(txt, `${rows.map(indivLine).join("\n")}\n`, "latin1");
  const info = console.info;
  console.info = () => undefined;
  try {
    return await streamIndivText(
      txt, CMTE_TO_CAND, new Set(CMTE_TO_CAND.values()), NON_CAND_CMTES, dir,
      new Set(["15", "15E", "10"]), { sortBufferEntries, latestDateRule, latestDateBound },
    );
  } finally {
    console.info = info;
  }
}
