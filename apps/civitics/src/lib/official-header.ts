/**
 * What an official is called where their title stands alone (cc-542): the role
 * line under the name, and with it the page's description, its structured data
 * and its share image. One answer for the four, so that a page which says
 * "Former State Representative" is not found or shared as a State Representative.
 *
 * The rules are the page's: a person with several records is named by the first
 * of them (`personHeader`), "Former" stands before an office nobody holds now and
 * never before a candidacy or a title that already says it (`headerRoleLine`),
 * and a row whose city's record ends says so instead (`recordEndsRole`).
 */

import {
  headerRecord, headerRoleLine, personHeader, recordStatus, type Person, type PersonHeader, type PersonRecord,
} from "./person-records";
import { recordEndsOn, recordEndsRole } from "./record-ends";

/** The columns of an `officials` row the header is made from. */
export type HeaderRow = { id: string; role_title: string; is_active: boolean | null; tier: string | null; record_ends?: unknown };

export type OfficialHeader = PersonHeader & {
  /** The record the header describes, on a person's page; null where it is this row itself. */
  record: PersonRecord | null;
  isCandidacy: boolean;
  /** The day this row's city stopped recording, where the header describes this row. */
  recordEnds: string | null;
  roleLine: string;
};

/** The person whose page this row is; null for a row of nobody else, for one of a person's other records, and for a person left with one record. */
export function personOfPage(person: Person | null, officialId: string): Person | null {
  return person && person.records.length >= 2 && person.pageOfficialId === officialId ? person : null;
}

export function officialHeader(row: HeaderRow, person: Person | null): OfficialHeader {
  const page = personOfPage(person, row.id);
  const record = page ? headerRecord(page.records) : null;
  const header = page
    ? personHeader(page.records, { roleTitle: row.role_title, isActive: row.is_active })
    : { roleTitle: row.role_title, former: row.is_active === false, active: row.is_active === true };
  const isCandidacy = record ? recordStatus(record) === "candidacy" : row.tier === "candidate";
  const recordEnds = record && record.officialId !== row.id ? null : recordEndsOn(row);
  const roleLine = recordEnds ? recordEndsRole(header.roleTitle, recordEnds) : headerRoleLine(header, isCandidacy);
  return { ...header, record, isCandidacy, recordEnds, roleLine };
}

/** True of a role line that says its office is not held now: nobody is affiliated with it. */
export function saysFormer(roleLine: string): boolean {
  return /^former\s/i.test(roleLine);
}

// ── The share image, which has the one row ──────────────────────────────────

/** From this row's link, by its key: whether each of the person's records is an office held now. */
export const PERSON_OFFICES_SELECT = "people!person_id(official_person_links!person_id(officials!official_id(tier, is_active)))";

/**
 * True only where the read proves that none of the person's records is an office
 * held now, which a row of no person proves too. A read that failed, or did not
 * come whole, proves nothing.
 */
export function noOfficeHeldNow({ data, error }: { data: unknown; error?: unknown }): boolean {
  if (error) return false;
  if (!data) return true;
  const one = (v: unknown) => (Array.isArray(v) ? v[0] : v) as Record<string, unknown> | null | undefined;
  const links = one(one(data)?.["people"])?.["official_person_links"];
  if (!Array.isArray(links) || links.length === 0) return false;
  return links.every((l) => {
    const o = one(one(l)?.["officials"]);
    return typeof o?.["is_active"] === "boolean" && recordStatus({ tier: o["tier"] as string | null, isActive: o["is_active"] }) !== "held";
  });
}

/** The image's role line: the page's, but for a "Former" that was not proved, and then the title as stored. */
export async function imageRoleLine(row: HeaderRow, readOffices: () => PromiseLike<{ data: unknown; error?: unknown }>): Promise<string> {
  const { roleLine } = officialHeader(row, null);
  return roleLine === row.role_title || !saysFormer(roleLine) || noOfficeHeldNow(await readOffices()) ? roleLine : row.role_title;
}
