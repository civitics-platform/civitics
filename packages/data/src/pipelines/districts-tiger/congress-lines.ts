/**
 * FIX-1568 (cc-506) — which Census file holds a Congress's district lines, and
 * the one way to read it.
 *
 * Three values move together: the TIGER year, the layer's name and the
 * property that holds a district's number. A `cd120` file has no `CD119FP`, so
 * one of them moved alone used to load nothing and say nothing
 * (docs/audits/2026-12-25-congress-turn.md §1a). They live in one table here,
 * and a file that does not carry the asked Congress's property is refused.
 *
 * The 120th has its own row because nine states redrew their districts for the
 * 2026 election. The annual load (index.ts) takes `ANNUAL_CONGRESS`; the
 * loader of a Congress's lines for named states is lines-load.ts.
 */

import type { Feature, MultiPolygon, Polygon } from "geojson";
import { openCensusShapefile } from "../../lib/census-shapefile";
import { STATE_DATA } from "../../jurisdictions/us-states";

export interface CongressLines {
  congress: number;
  /** The TIGER/Line release the lines are read from; `metadata.tiger_year`. */
  year: string;
  /** The layer's name in the file's: `tl_<year>_<fips>_<layer>.zip`. */
  layer: string;
  /** The property holding a district's two-digit number. */
  property: string;
}

export const CONGRESS_LINES: Readonly<Record<number, CongressLines>> = {
  119: { congress: 119, year: "2024", layer: "cd119", property: "CD119FP" },
  120: { congress: 120, year: "2026", layer: "cd120", property: "CD120FP" },
};

/** The Congress the annual load reads: the one whose lines are in the TIGER year its legislative passes read. */
export const ANNUAL_CONGRESS = 119;

/** A Congress's row of the table, or an error naming the ones there are. */
export function linesOf(congress: number): CongressLines {
  const lines = CONGRESS_LINES[congress];
  if (!lines) throw new Error(`no district lines for Congress ${congress}; the table has ${Object.keys(CONGRESS_LINES).join(", ")}`);
  return lines;
}

export function linesFileName(lines: CongressLines, fips: string): string {
  return `tl_${lines.year}_${fips}_${lines.layer}.zip`;
}

export function linesUrl(lines: CongressLines, fips: string): string {
  return `https://www2.census.gov/geo/tiger/TIGER${lines.year}/CD/${linesFileName(lines, fips)}`;
}

export interface StateRef {
  abbr: string;
  name: string;
  fips: string;
}

const FIPS_TO_STATE = new Map<string, StateRef>(STATE_DATA.map((s) => [s.fips, s]));

/** One district as its row is written: what the file says and the names built from it. */
export interface DistrictLine {
  state: StateRef;
  geoid: string;
  districtId: string;
  name: string;
  shortName: string;
  metadata: Record<string, string>;
  geometry: Polygon | MultiPolygon;
}

type Props = Record<string, string | number | null>;

const text = (v: string | number | null | undefined): string => (v == null ? "" : String(v).trim());

/**
 * The property a file must carry, checked on its first record: every record of
 * a `.dbf` has the same fields. Another Congress's file is refused by name.
 */
export function checkLinesFile(props: Props, lines: CongressLines, file: string): void {
  if (!(lines.property in props)) {
    const other = Object.keys(props).filter((k) => /^CD\d+FP$/.test(k));
    throw new Error(`${file}: no ${lines.property}${other.length ? `, it holds ${other.join(", ")}` : ""}; not the ${lines.congress}th Congress's lines`);
  }
  const session = text(props["CDSESSN"]);
  if (session !== "" && session !== String(lines.congress)) {
    throw new Error(`${file}: CDSESSN is ${session}, not ${lines.congress}`);
  }
}

/**
 * One record as a district, or null for a record that is none: `ZZ` (water or
 * land in no district) or a state we hold no row for.
 *
 * An at-large seat is `00`; its row reads "At-Large" (AK, DE, ND, SD, VT, WY).
 */
export function districtLine(feature: Feature<Polygon | MultiPolygon | null, Props>, lines: CongressLines): DistrictLine | null {
  const props = feature.properties ?? {};
  const state = FIPS_TO_STATE.get(text(props["STATEFP"]));
  const districtId = text(props[lines.property]);
  if (!feature.geometry || !state || !districtId || districtId.toUpperCase() === "ZZ") return null;
  const namelsad = text(props["NAMELSAD20"] ?? props["NAMELSAD"]) || `Congressional District ${districtId}`;
  const atLarge = districtId === "00";
  return {
    state,
    geoid: text(props["GEOID20"] ?? props["GEOID"]) || `${state.fips}${districtId}`,
    districtId,
    name: atLarge ? `${state.name} At-Large Congressional District` : `${state.name} ${namelsad}`,
    shortName: atLarge ? `${state.abbr}-AL` : `${state.abbr}-${districtId.replace(/^0+/, "") || districtId}`,
    metadata: {
      source: "tiger",
      tiger_year: lines.year,
      state_fips: state.fips,
      state_abbr: state.abbr,
      chamber: "congressional",
      district_id: districtId,
      cd_session: String(lines.congress),
    },
    geometry: feature.geometry,
  };
}

/** Every district of one file, and how many records were none. Throws on another Congress's file. */
export async function readCongressShapefile(
  shpPath: string,
  dbfPath: string,
  lines: CongressLines,
): Promise<{ districts: DistrictLine[]; skipped: number }> {
  const source = await openCensusShapefile(shpPath, dbfPath); // FIX-1510: the .cpg names the encoding
  const districts: DistrictLine[] = [];
  let skipped = 0;
  for (let first = true; ; first = false) {
    const { done, value } = await source.read();
    if (done) break;
    const feature = value as Feature<Polygon | MultiPolygon | null, Props>;
    if (first) checkLinesFile(feature.properties ?? {}, lines, shpPath.replace(/^.*[\\/]/, ""));
    const d = districtLine(feature, lines);
    if (d) districts.push(d);
    else skipped++;
  }
  return { districts, skipped };
}
