/**
 * Which of our agencies a PLUM position is at (FIX-1545, cc-475). PLUM puts the
 * agency behind the title's last comma: "CHAIR, FEDERAL COMMUNICATIONS COMMISSION".
 */

export interface AgencyRecord { id: string; name: string; acronym: string | null; short_name: string | null }

const letters = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** An agency's name for the match: a leading "U.S." or "United States" is not part of it. */
const nameKey = (s: string): string => letters(s.trim().replace(/^(?:u\.?\s?s\.?|united\s+states)\s+/i, ""));

/**
 * Bodies the file names in a way the comparison does not reach, as it writes
 * them, each with our row's acronym and name: a row under that acronym that is
 * another body is not taken. Add one only for a name read in the file.
 */
const AGENCY_ALIASES: ReadonlyMap<string, { acronym: string; name: string }> = new Map([
  ["OFFICE OF THE SECRETARY OF WAR", { acronym: "DOD", name: "Department of Defense" }],
  ["EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF MANAGEMENT AND BUDGET", { acronym: "OMB", name: "Office of Management and Budget" }],
  ["EXECUTIVE OFFICE OF THE PRESIDENT - OFFICE OF THE NATIONAL CYBER DIRECTOR", { acronym: "ONCD", name: "Office of the National Cyber Director" }],
  ["U.S. ACCESS BOARD (ARCHITECTURAL AND TRANSPORTATION BARRIERS COMPLIANCE BOARD)", { acronym: "ATBCB", name: "Architectural and Transportation Barriers Compliance Board" }],
]);

export type PositionMatch =
  /** `alias` is the segment when only the alias list matched it. */
  | { agency: AgencyRecord; posTitle: string; segment: string; alias: boolean }
  /** `couldBe` is the two or more agencies one name fits, else empty. */
  | { agency: null; segment: string; couldBe: AgencyRecord[] };

/**
 * The last segment, then the last two, then the last three (a sub-component's
 * name can span a comma), against each agency's name and short name by `nameKey`
 * and its acronym as it is; then the aliases, for the last segment. A segment
 * two agencies fit is given to neither.
 */
export function positionMatcher(agencies: readonly AgencyRecord[]): (positionName: string) => PositionMatch {
  const byName = new Map<string, Set<AgencyRecord>>(), byAcronym = new Map<string, Set<AgencyRecord>>();
  const add = (m: Map<string, Set<AgencyRecord>>, key: string, a: AgencyRecord) => { if (key !== "") m.set(key, (m.get(key) ?? new Set()).add(a)); };
  for (const a of agencies) {
    add(byName, nameKey(a.name), a);
    if (a.short_name) add(byName, nameKey(a.short_name), a);
    if (a.acronym) add(byAcronym, letters(a.acronym), a);
  }
  return (positionName) => {
    const parts = positionName.split(", ");
    const titleBefore = (take: number): string => parts.slice(0, parts.length - take).join(", ") || positionName;
    for (let take = 1; take <= Math.min(3, parts.length - 1); take++) {
      const segment = parts.slice(parts.length - take).join(", ");
      const [agency, ...others] = new Set([...(byName.get(nameKey(segment)) ?? []), ...(byAcronym.get(letters(segment)) ?? [])]);
      if (agency === undefined) continue;
      return others.length > 0 ? { agency: null, segment, couldBe: [agency, ...others] } : { agency, posTitle: titleBefore(take), segment, alias: false };
    }
    const segment = parts[parts.length - 1] ?? positionName;
    const known = parts.length > 1 ? AGENCY_ALIASES.get(segment.trim()) : undefined;
    const body = known && [...(byAcronym.get(letters(known.acronym)) ?? [])].filter((a) => nameKey(a.name) === nameKey(known.name));
    return body?.length === 1 ? { agency: body[0] as AgencyRecord, posTitle: titleBefore(1), segment, alias: true } : { agency: null, segment, couldBe: [] };
  };
}

/** The occupancies under one agency name of the file. */
export interface SegmentCount { segment: string; occupancies: number; current: number }
export interface UnmatchedSegment extends SegmentCount { could_be: string[] }
export interface AliasUsed extends SegmentCount { agency: string }

/** Counts names of the file, the most occupancies first. */
export class SegmentTally<T extends SegmentCount> {
  private readonly lines = new Map<string, T>();
  add(line: Omit<T, "occupancies" | "current"> & { segment: string }, current: boolean): void {
    const counted = this.lines.get(line.segment) ?? ({ ...line, occupancies: 0, current: 0 } as unknown as T);
    counted.occupancies++;
    if (current) counted.current++;
    this.lines.set(line.segment, counted);
  }
  list(): T[] {
    return [...this.lines.values()].sort((a, b) => b.occupancies - a.occupancies || (a.segment < b.segment ? -1 : 1));
  }
}
