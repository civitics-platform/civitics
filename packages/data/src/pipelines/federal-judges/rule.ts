/**
 * Which federal judges serve on a day (cc-507 decisions A to C, E). Pure
 * functions over the Federal Judicial Center's own record of a judge: no
 * network, no database.
 *
 * The Center keeps one line a judge, every service on it with its court, its
 * commission, its senior status and its termination. A judge is never read as
 * serving for want of an end date somewhere else.
 */

/** One service on one court. Dates are YYYY-MM-DD, or null where the file has none. */
export interface Service {
  /** The Center's own name of the court. */
  court: string;
  /** "Supreme Court", "U.S. Court of Appeals", "U.S. District Court", and the courts since abolished. */
  type: string;
  /** The Center's title: "Chief Justice", "Associate Justice", "Judge". */
  title: string;
  commission: string | null;
  recess: string | null;
  senior: string | null;
  end: string | null;
  /** Why it ended, in the Center's words. */
  reason: string | null;
}

export interface Judge {
  /** The Center's id for a judge. */
  nid: string;
  /** Its older id, the one CourtListener keeps as `fjc_id`. */
  jid: string | null;
  first: string; middle: string; last: string; suffix: string;
  /** A death is on the file, whether or not its day is. */
  dead: boolean;
  services: Service[];
}

/** The fourteen courts we keep a body for, by CourtListener's id: the Center's name, and the seats the law gives (28 U.S.C. 1 and 44), printed beside a count. */
export const COURTS: Readonly<Record<string, { name: string; seats: number }>> = {
  scotus: { name: "Supreme Court of the United States", seats: 9 },
  ca1: { name: "U.S. Court of Appeals for the First Circuit", seats: 6 },
  ca2: { name: "U.S. Court of Appeals for the Second Circuit", seats: 13 },
  ca3: { name: "U.S. Court of Appeals for the Third Circuit", seats: 14 },
  ca4: { name: "U.S. Court of Appeals for the Fourth Circuit", seats: 15 },
  ca5: { name: "U.S. Court of Appeals for the Fifth Circuit", seats: 17 },
  ca6: { name: "U.S. Court of Appeals for the Sixth Circuit", seats: 16 },
  ca7: { name: "U.S. Court of Appeals for the Seventh Circuit", seats: 11 },
  ca8: { name: "U.S. Court of Appeals for the Eighth Circuit", seats: 11 },
  ca9: { name: "U.S. Court of Appeals for the Ninth Circuit", seats: 29 },
  ca10: { name: "U.S. Court of Appeals for the Tenth Circuit", seats: 12 },
  ca11: { name: "U.S. Court of Appeals for the Eleventh Circuit", seats: 12 },
  cadc: { name: "U.S. Court of Appeals for the District of Columbia Circuit", seats: 11 },
  cafc: { name: "U.S. Court of Appeals for the Federal Circuit", seats: 12 },
};
const ID_OF = new Map(Object.entries(COURTS).map(([id, c]) => [c.name, id]));

/** CourtListener's id of a court the Center names; null for a court we keep no body for. */
export const courtIdOf = (court: string): string | null => ID_OF.get(court) ?? null;

/** A: begun by the day, by commission or by recess appointment. A judge confirmed and not commissioned has begun nothing. */
const begun = (s: Service, day: string): boolean => [s.commission, s.recess].some((d) => d !== null && d <= day);
/** The day a begun service is dated from: its commission, or the recess appointment of one not commissioned. */
const startOf = (s: Service, day: string): string | null => (s.commission !== null && s.commission <= day ? s.commission : s.recess);
/** A: a termination counts from its day, as a commission does: one written in advance has not come. */
const over = (s: Service, day: string): boolean => s.end !== null && s.end <= day;

export interface Standing {
  /** A: a service in force, active or senior. */
  serves: boolean;
  /** B: in force, and without the seat. */
  senior: boolean;
  /** C: the service the row shows: the one in force, else the last. */
  service: Service;
  start: string | null;
  /** The day the last service ended; null while one is in force, unless its end is written in advance. */
  end: string | null;
  reason: string | null;
}

/** Later first, a day before none. */
const later = (a: string | null, b: string | null): number => (b ?? "").localeCompare(a ?? "");
/** Of two on one day, a court we keep a body for; then the file's order, as a sort keeps it. */
const bodied = (a: Service, b: Service): number => Number(courtIdOf(a.court) === null) - Number(courtIdOf(b.court) === null);

/** A to C: where a judge stands on a day; null for one no service of whom has begun. */
export function standingOn(j: Judge, day: string): Standing | null {
  const start = (s: Service): string | null => startOf(s, day);
  const all = j.services.filter((s) => begun(s, day)).sort((a, b) => later(start(a), start(b)) || bodied(a, b));
  const now = j.dead ? undefined : all.find((s) => !over(s, day));
  const service = now ?? [...all].sort((a, b) => later(a.end, b.end))[0];
  if (service === undefined) return null;
  return {
    serves: now !== undefined, senior: now !== undefined && now.senior !== null && now.senior <= day,
    service, start: start(service), end: service.end, reason: service.reason,
  };
}

/** Active service on one of the fourteen courts: who holds a seat. */
export const holdsSeat = (s: Standing | null): boolean => s !== null && s.serves && !s.senior && courtIdOf(s.service.court) !== null;

/** E: the title a row shows; null for a court none of the four titles is of (the Court of Claims, the Court of International Trade). */
export function titleOf({ service: { court, type, title }, senior }: Standing): string | null {
  const plain =
    courtIdOf(court) === "scotus" ? (title === "Chief Justice" ? "Chief Justice" : "Associate Justice")
    : /^U\.S\. (Court of Appeals|Circuit Court)\b/.test(type) ? "Circuit Judge"
    : type === "U.S. District Court" ? "District Judge"
    : null;
  return plain === null ? null : senior ? `Senior ${plain}` : plain;
}

/** F: the Center's name in reading order: "John Glover Roberts Jr.". */
export const nameOf = (j: Judge): string => [j.first, j.middle, j.last, j.suffix].filter((p) => p !== "").join(" ");

/** A surname as it is compared: any case, no accents, no punctuation. */
export const surnameKey = (s: string): string => s.normalize("NFD").replace(/[^\p{L}\s]/gu, "").trim().replace(/\s+/g, " ").toLowerCase();
