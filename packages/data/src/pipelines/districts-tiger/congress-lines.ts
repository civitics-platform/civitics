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
 *
 * FIX-1572 (cc-510) — a second kind: one chamber of a state legislature. Its
 * layer and property are the same every year (`sldu` / `SLDUST`), so there the
 * year alone tells two files apart, and the file says it: `LSY`.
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

export type Chamber = "upper" | "lower";

/** One chamber's lines in the state legislatures, in one TIGER/Line release. */
export interface ChamberLines {
  chamber: Chamber;
  year: string;
  layer: string;
  property: string;
}

export const CHAMBER_LAYERS: Readonly<Record<Chamber, Pick<ChamberLines, "layer" | "property">>> = {
  upper: { layer: "sldu", property: "SLDUST" },
  lower: { layer: "sldl", property: "SLDLST" },
};

/** The releases a chamber's lines are read from: the annual load's, and the one a chamber redrawn since is loaded from. */
export const CHAMBER_YEARS = ["2024", "2026"] as const;

export function chamberLinesOf(chamber: Chamber, year: string): ChamberLines {
  if (!(CHAMBER_YEARS as readonly string[]).includes(year)) throw new Error(`no legislative lines for TIGER ${year}; the table has ${CHAMBER_YEARS.join(", ")}`);
  return { chamber, year, ...CHAMBER_LAYERS[chamber] };
}

export type Lines = CongressLines | ChamberLines;

/** `metadata.chamber` of the rows the lines are for. */
export const rowsChamber = (lines: Lines): "congressional" | Chamber => ("congress" in lines ? "congressional" : lines.chamber);

/** Whose lines they are, in words. */
export const linesName = (lines: Lines): string =>
  "congress" in lines ? `the ${lines.congress}th Congress's lines` : `TIGER ${lines.year}'s state ${lines.chamber === "upper" ? "senate" : "house"} lines`;

/** The label a row of these lines carries beside `tiger_year`: its key in `metadata`, and its value. */
export const linesLabel = (lines: Lines): { key: "cd_session" | "legislative_session_year"; value: string } =>
  "congress" in lines ? { key: "cd_session", value: String(lines.congress) } : { key: "legislative_session_year", value: lines.year };

export function linesFileName(lines: Lines, fips: string): string {
  return `tl_${lines.year}_${fips}_${lines.layer}.zip`;
}

export function linesUrl(lines: Lines, fips: string): string {
  return `https://www2.census.gov/geo/tiger/TIGER${lines.year}/${"congress" in lines ? "CD" : lines.layer.toUpperCase()}/${linesFileName(lines, fips)}`;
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
 * a `.dbf` has the same fields. Another Congress's file, another chamber's and
 * another year's are refused by name.
 */
export function checkLinesFile(props: Props, lines: Lines, file: string): void {
  if (!(lines.property in props)) {
    const other = Object.keys(props).filter((k) => /^(CD\d+FP|SLD[UL]ST)$/.test(k));
    throw new Error(`${file}: no ${lines.property}${other.length ? `, it holds ${other.join(", ")}` : ""}; not ${linesName(lines)}`);
  }
  if (!("congress" in lines)) {
    const year = text(props["LSY"]);
    if (year !== lines.year) throw new Error(`${file}: LSY is ${year || "missing"}, not ${lines.year}; not ${linesName(lines)}`);
    return;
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

/**
 * One record of a legislative file as a district, or null for one that is none
 * (`ZZZ`). The names and labels are the annual load's (index.ts), which wrote
 * the rows; the loader refuses a file that would change one.
 */
export function chamberLine(feature: Feature<Polygon | MultiPolygon | null, Props>, lines: ChamberLines): DistrictLine | null {
  const props = feature.properties ?? {};
  const state = FIPS_TO_STATE.get(text(props["STATEFP"]));
  const districtId = text(props[lines.property]);
  const geoid = text(props["GEOID20"] ?? props["GEOID"]);
  if (!feature.geometry || !state || !geoid || !districtId || districtId.toUpperCase().startsWith("ZZ")) return null;
  return {
    state,
    geoid,
    districtId,
    name: `${state.name} ${text(props["NAMELSAD20"] ?? props["NAMELSAD"]) || `District ${districtId}`}`,
    shortName: `${lines.chamber === "upper" ? "SD" : "HD"} ${districtId}`,
    metadata: {
      source: "tiger",
      tiger_year: lines.year,
      state_fips: state.fips,
      state_abbr: state.abbr,
      chamber: lines.chamber,
      district_id: districtId,
      legislative_session_year: text(props["LSY"]),
    },
    geometry: feature.geometry,
  };
}

/** Every district of one file, and how many records were none. Throws on a file of other lines. */
export async function readLinesShapefile(
  shpPath: string,
  dbfPath: string,
  lines: Lines,
): Promise<{ districts: DistrictLine[]; skipped: number }> {
  const source = await openCensusShapefile(shpPath, dbfPath); // FIX-1510: the .cpg names the encoding
  const districts: DistrictLine[] = [];
  let skipped = 0;
  for (let first = true; ; first = false) {
    const { done, value } = await source.read();
    if (done) break;
    const feature = value as Feature<Polygon | MultiPolygon | null, Props>;
    if (first) checkLinesFile(feature.properties ?? {}, lines, shpPath.replace(/^.*[\\/]/, ""));
    const d = "congress" in lines ? districtLine(feature, lines) : chamberLine(feature, lines);
    if (d) districts.push(d);
    else skipped++;
  }
  return { districts, skipped };
}

/** `readLinesShapefile` for a Congress's file. */
export const readCongressShapefile = (shpPath: string, dbfPath: string, lines: CongressLines): ReturnType<typeof readLinesShapefile> =>
  readLinesShapefile(shpPath, dbfPath, lines);
