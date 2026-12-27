/**
 * The Federal Judicial Center's Biographical Directory of Article III judges,
 * as its export gives it: one line a judge, up to six services on the line. A
 * public government work, regenerated each night at about 06:05Z.
 *
 * The export has a second file, one line a service. It is not read: it holds
 * the same services (4,800 of 4,800 on 2026-12-26) and neither the deaths nor
 * the older id CourtListener links by.
 *
 * Only the columns named here are read. The file's sex, race and birthplace
 * columns are not.
 */

import { readFileSync, statSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { retryWithBackoff } from "../utils";
import type { Judge, Service } from "./rule";

export const JUDGES_URL = "https://www.fjc.gov/sites/default/files/history/judges.csv";
const USER_AGENT = "Civitics/1.0 (civic data platform; contact@civitics.com)";
const TIMEOUT_MS = 60_000;
/** The site's robots.txt asks for 30 s between requests; it went silent for ten minutes on 2026-12-27. */
const RETRY_AFTER_MS = [30_000];
const SERVICES = [1, 2, 3, 4, 5, 6];

/** The site did not give the file: nothing is decided, and no judge has left. */
export class JudgesFileUnread extends Error {}

export interface JudgesFile {
  judges: Judge[];
  /** Where it came from: the address, or the file's name. */
  from: string;
  /** J: the file's own date: the server's Last-Modified, or a kept file's (`curl -R` keeps the server's). */
  dated: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseJudges(csv: string): Judge[] {
  const lines = parse(csv, { bom: true, columns: (names: string[]) => names.map((n) => n.replace(/\s+/g, " ").trim()) }) as Array<Record<string, string>>;
  return lines.map((line) => {
    const text = (name: string): string => {
      const v = line[name];
      if (v === undefined) throw new Error(`the judges file has no column "${name}": its shape has changed`);
      return v.trim(); // a blank is often " ", inside its quotes
    };
    const day = (name: string): string | null => {
      const v = text(name);
      if (v !== "" && !DAY.test(v)) throw new Error(`the judges file: ${text("nid")} has "${v}" for "${name}", not a day`);
      return v || null;
    };
    const services = SERVICES.filter((n) => text(`Court Name (${n})`) !== "").map((n): Service => ({
      court: text(`Court Name (${n})`), type: text(`Court Type (${n})`), title: text(`Appointment Title (${n})`),
      commission: day(`Commission Date (${n})`), recess: day(`Recess Appointment Date (${n})`), senior: day(`Senior Status Date (${n})`),
      end: day(`Termination Date (${n})`), reason: text(`Termination (${n})`) || null,
    }));
    return {
      nid: text("nid"), jid: text("jid") || null, first: text("First Name"), middle: text("Middle Name"), last: text("Last Name"), suffix: text("Suffix"),
      dead: text("Death Year") !== "", services,
    };
  });
}

/** The newest date in the file that is not after the day: what the Center had entered by then. */
export function latestEntry(judges: readonly Judge[], day: string): string | null {
  const days = judges.flatMap((j) => j.services.flatMap((s) => [s.commission, s.recess, s.senior, s.end])).filter((d): d is string => d !== null && d <= day);
  return days.reduce<string | null>((a, d) => (a === null || d > a ? d : a), null);
}

export async function fetchJudges(): Promise<JudgesFile> {
  const ask = async () => {
    const res = await fetch(JUDGES_URL, { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const csv = await res.text(), modified = res.headers.get("last-modified");
    return { csv, dated: modified === null ? null : new Date(modified).toISOString() };
  };
  const { csv, dated } = await retryWithBackoff(ask, { delaysMs: RETRY_AFTER_MS }).catch((err: Error) => {
    throw new JudgesFileUnread(`${JUDGES_URL} was not read: ${err.message}: nothing is decided`);
  });
  return { judges: parseJudges(csv), from: JUDGES_URL, dated };
}

export const readJudgesFile = (path: string): JudgesFile => ({ judges: parseJudges(readFileSync(path, "utf8")), from: path, dated: statSync(path).mtime.toISOString() });
