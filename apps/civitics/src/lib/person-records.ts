// FIX-1475 (cc-370, s5m) — one person, many records: the pure layer.
//
// A row in `officials` is a role (Craig's P1, 2026-11-28). `people` +
// `official_person_links` (migration 20261202001000) say which rows belong to
// one person, by keys only (P2). The person's page is the primary row's own
// /officials/[id] (P3, X2: the row `people.primary_official_id` names, which
// carries the bioguide); every other linked row's URL answers 307 to it from the
// middleware (person-redirects.ts) and stays reachable with `?record=1`.
//
// Everything here is pure — no next/*, no @civitics/db, no fetch — so the edge
// middleware can import `redirectPairs` and the unit tests can pin each rule:
//   - G3  the order the records are listed in (`orderRecords`);
//   - G4  when a sum line is drawn, and what it sums (`sumAcrossRecords`);
//   - G5  why each record is linked, from the stored evidence (`linkReasonParts`;
//         cc-377 D11: the reviewed list's date and evidence link, the Wikidata id);
//   - G8  the header's role line and badges (`personHeader`);
//   - G6  the list read's rows → (other record → person's page) pairs (`redirectPairs`);
//   - G1  the one read's answer → a Person (`personFromRow`), and which read
//         failures are transient (`isTransientReadError`);
//   - FIX-1488 (cc-393) the readers: the "also" line (`alsoLine`), the
//         directory's one card a person (`directoryPersonCards`), the graph
//         picker's rows of one person together (`groupPersonRows`).
// The copy never says "primary" or "sibling": a record is a record.
// SQL twin: packages/data/src/__tests__/search-index-person-rows.test.ts reads person_search_rows(); a G3 or G8 change moves both.

import { isStateOfficeRow } from "./state-office-money";

// ─── Types ──────────────────────────────────────────────────────────────────

/** One linked `officials` row, with the fields the records section prints. */
export interface PersonRecord {
  officialId: string;
  roleTitle: string;
  tier: string | null;
  isActive: boolean | null;
  termStart: string | null;
  termEnd: string | null;
  /** `officials.metadata->>'cycle'` — the FEC election cycle on a candidacy. */
  cycle: string | null;
  /** governing body, state, district — the page's own words for each. */
  bodyName: string | null;
  stateName: string | null;
  districtName: string | null;
  /** FIX-1487 (T8): the header's links and chamber pill, read off the same record. */
  bodyId: string | null;
  bodyShortName: string | null;
  jurisdictionId: string | null;
  /** `officials.primary_source` (a source-registry key) and its URL. */
  sourceKey: string | null;
  sourceUrl: string | null;
  /** cc-496: a governor's or a state legislator's row, whose money is not loaded (state-office-money.ts). */
  stateOffice: boolean;
  evidenceKind: string;
  evidenceRef: string;
  linkedAt: string | null;
}

export interface Person {
  personId: string;
  displayName: string;
  /** The row whose page is the person's page (people.primary_official_id). */
  pageOfficialId: string;
  /** In G3's order. */
  records: PersonRecord[];
}

/** A record's own figures. null = not read (never printed as a zero). */
export interface RecordFigures {
  votes: number | null;
  donorRecords: number | null;
  donationCents: number | null;
}

// ─── G3: the order ──────────────────────────────────────────────────────────

export type RecordStatus = "held" | "ended" | "candidacy";

/** held = an office held now (`is_active`, not a candidacy); a candidacy is tier `candidate`. */
export function recordStatus(r: Pick<PersonRecord, "tier" | "isActive">): RecordStatus {
  if (r.tier === "candidate") return "candidacy";
  return r.isActive === true ? "held" : "ended";
}

const STATUS_RANK: Record<RecordStatus, number> = { held: 0, ended: 1, candidacy: 2 };

/** Descending by a sortable string; a missing value sorts last. */
function newestFirst(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null || a === "") return 1;
  if (b === null || b === "") return -1;
  return a < b ? 1 : -1;
}

/** The fields G3 orders by. */
export type OrderedFields = Pick<PersonRecord, "officialId" | "tier" | "isActive" | "termStart" | "cycle">;

/**
 * G3: offices held now (newest `term_start` first), then offices that ended
 * (newest `term_start` first), then candidacies (newest cycle first). Ties
 * fall to the id, so the order never depends on the read's row order.
 */
export function orderRecords<T extends OrderedFields>(records: readonly T[]): T[] {
  return [...records].sort((a, b) => {
    const sa = recordStatus(a);
    const sb = recordStatus(b);
    if (sa !== sb) return STATUS_RANK[sa] - STATUS_RANK[sb];
    const byDate = sa === "candidacy" ? newestFirst(a.cycle, b.cycle) : newestFirst(a.termStart, b.termStart);
    if (byDate !== 0) return byDate;
    return a.officialId < b.officialId ? -1 : a.officialId > b.officialId ? 1 : 0;
  });
}

/** The record's name in a label: its role, and the cycle for a candidacy. */
export function recordName(r: Pick<PersonRecord, "roleTitle" | "tier" | "isActive" | "cycle">): string {
  return recordStatus(r) === "candidacy" && r.cycle ? `${r.roleTitle}, ${r.cycle}` : r.roleTitle;
}

/**
 * FIX-1488 (R3a) — the "also" line under a person's one search result: the
 * other records by name (the index's also_records: every record but the
 * header record, in G3's order), two at most, then "+N more". null when there
 * is nothing to print, so a row without also_records renders as before.
 */
export function alsoLine(records: readonly string[] | null | undefined): string | null {
  const names = (records ?? []).filter((r) => typeof r === "string" && r.trim() !== "");
  if (names.length === 0) return null;
  const shown = `also: ${names.slice(0, 2).join(" · ")}`;
  return names.length > 2 ? `${shown} +${names.length - 2} more` : shown;
}

/** The fragment a record's row carries, and the 307 lands on. */
export function recordAnchor(officialId: string): string {
  return `record-${officialId.toLowerCase()}`;
}

// ─── G5: why a record is linked ─────────────────────────────────────────────

const EXECUTIVE_OFFICE: Record<string, string> = {
  prez: "president",
  viceprez: "vice president",
};

/** The reviewed list's key kinds (cc-377 D2), in the page's words. */
const KEY_WORDS: Record<string, string> = {
  bioguide: "bioguide ID",
  fec: "FEC ID",
  plum: "Plum Book ID",
  nomination: "Senate nomination",
  wikidata: "Wikidata ID",
  seed: "record key",
};

/** Why a record is linked: the sentence, and the evidence link when the ref names one (cc-377 D11). */
export interface LinkReason {
  text: string;
  /** `href` is set only for an http or https URL; anything else is printed as text (`label` is then the URL as stored). */
  evidence: { href: string | null; label: string } | null;
}

/** A real calendar date, YYYY-MM-DD. */
const isIsoDate = (s: string | undefined): s is string => {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** The evidence URL: an outbound link only when it is http or https, labelled by its host. */
function evidenceOf(raw: string): LinkReason["evidence"] {
  let u: URL | null = null;
  try {
    u = new URL(raw);
  } catch {
    u = null;
  }
  if (u && (u.protocol === "http:" || u.protocol === "https:")) return { href: u.href, label: u.host.replace(/^www\./, "") };
  return { href: null, label: raw };
}

/**
 * G5, from the stored evidence (packages/data/src/pipelines/congress/person-links.ts
 * writes each shape):
 *   primary_bioguide    `<bioguide>`
 *   feed_fec_id         `<file> <bioguide> id.fec <id>[,<id>…]` — or, for a
 *                       record whose filings were merged into the member's
 *                       record, the same with ` retired` after the ids
 *   executive_bioguide  `executive.json <prez|viceprez> <term start> <bioguide>`
 *   reviewed            `reviewed <YYYY-MM-DD> <kind>:<key> <evidence URL>` (K3, cc-377)
 *   feed_wikidata_id    `<file> <bioguide> id.wikidata <Q>` (K4, cc-377)
 *   primary_reviewed    `reviewed <YYYY-MM-DD> seed:<id> <evidence URL>` — the
 *                       page's own record, read as primary_bioguide is
 * A kind this build does not know, or a ref that does not parse, prints the
 * kind and the ref as stored.
 */
export function linkReasonParts(kind: string, ref: string): LinkReason {
  const asStored: LinkReason = { text: `Linked by ${kind}: ${ref}`, evidence: null };
  const t = ref.trim().split(/\s+/);
  switch (kind) {
    case "primary_bioguide":
      if (t.length === 1 && t[0]) {
        return { text: `This record carries bioguide ID ${t[0]} in the congress-legislators data. Every other record here is linked to it through that ID.`, evidence: null };
      }
      return asStored;
    case "feed_fec_id": {
      // <file> <bioguide> id.fec <ids> [retired]
      const retired = t.length === 5 && t[4] === "retired";
      if ((t.length !== 4 && !retired) || t[2] !== "id.fec" || !t[0] || !t[1] || !t[3]) return asStored;
      const ids = t[3].split(",").filter(Boolean);
      if (ids.length === 0) return asStored;
      const idWords = ids.length === 1 ? `FEC ID ${ids[0]}` : `FEC IDs ${ids.join(", ")}`;
      const base = `Linked because the congress-legislators file ${t[0]} lists ${idWords} for bioguide ${t[1]}.`;
      return { text: retired ? `${base} This record's filings have since been merged into the member's record.` : base, evidence: null };
    }
    case "executive_bioguide": {
      // executive.json <office> <term start> <bioguide>
      if (t.length !== 4 || t[0] !== "executive.json") return asStored;
      const office = EXECUTIVE_OFFICE[t[1] ?? ""];
      if (!office || !t[2] || !t[3]) return asStored;
      return { text: `Linked because the congress-legislators file executive.json names bioguide ${t[3]} as the ${office} whose term began ${t[2]}.`, evidence: null };
    }
    case "feed_wikidata_id": {
      // <file> <bioguide> id.wikidata <Q>
      if (t.length !== 4 || t[2] !== "id.wikidata" || !t[0] || !t[1] || !/^Q\d+$/.test(t[3] ?? "")) return asStored;
      return {
        text: `Linked because the congress-legislators file ${t[0]} gives bioguide ${t[1]} the Wikidata ID ${t[3]}, the ID this record was created under.`,
        evidence: null,
      };
    }
    case "reviewed":
    case "primary_reviewed": {
      // reviewed <date> <kind>:<key> <url>
      if (t.length !== 4 || t[0] !== "reviewed" || !isIsoDate(t[1]) || !t[2] || !t[3]) return asStored;
      const i = t[2].indexOf(":");
      const words = i > 0 ? KEY_WORDS[t[2].slice(0, i)] : undefined;
      if (!words || i === t[2].length - 1) return asStored;
      const key = t[2].slice(i + 1);
      const text = kind === "reviewed"
        ? `Linked by review on ${t[1]}, by this record's ${words} ${key}.`
        : `This record is this person's page by review on ${t[1]}: none of their records carries a bioguide ID. Every other record here is linked to it.`;
      return { text, evidence: evidenceOf(t[3]) };
    }
    default:
      return asStored;
  }
}

/** G5 as one line of text: the sentence, then the evidence as written (the page renders `linkReasonParts`). */
export function linkReason(kind: string, ref: string): string {
  const r = linkReasonParts(kind, ref);
  return r.evidence ? `${r.text} Evidence: ${r.evidence.href ?? r.evidence.label}` : r.text;
}

// ─── G4: the sum line ───────────────────────────────────────────────────────

export interface RecordSum {
  /** How many records hold money (≥ 2, or there is no line). */
  records: number;
  cents: number;
  donorRecords: number;
}

/**
 * G4 (P4): money is never added into a headline. Each record's figure sits on
 * its own row; when TWO OR MORE rows hold money, one line under the rows gives
 * their sum, named as the sum across those records. One row with money, or
 * none: no line. A row whose figures were not read is not counted.
 */
export function sumAcrossRecords(figures: readonly RecordFigures[]): RecordSum | null {
  const withMoney = figures.filter((f) => (f.donationCents ?? 0) > 0);
  if (withMoney.length < 2) return null;
  return {
    records: withMoney.length,
    cents: withMoney.reduce((s, f) => s + (f.donationCents ?? 0), 0),
    donorRecords: withMoney.reduce((s, f) => s + (f.donorRecords ?? 0), 0),
  };
}

/** True when a record's figures were read and every one is zero. */
export function holdsNothing(f: RecordFigures): boolean {
  return f.votes === 0 && (f.donorRecords ?? 0) === 0 && f.donationCents === 0;
}

// ─── G8: the header ─────────────────────────────────────────────────────────

export interface PersonHeader {
  roleTitle: string;
  /** Show "Former": no linked record is an office held now, and the page's row is inactive. */
  former: boolean;
  /** Show "Active": a linked record is an office held now, or the page's row is active. */
  active: boolean;
}

/**
 * G8 (X2): the role line is the first record in G3's order — Vance's page reads
 * Vice President of the United States, Hageman's Representative. The Former
 * badge shows only when no linked record is an office held now. The name,
 * photo, party and every tab stay the page's own row's.
 */
export function personHeader(
  ordered: readonly PersonRecord[],
  pageRow: { roleTitle: string; isActive: boolean | null },
): PersonHeader {
  const heldNow = ordered.some((r) => recordStatus(r) === "held");
  return {
    roleTitle: ordered[0]?.roleTitle ?? pageRow.roleTitle,
    former: !heldNow && pageRow.isActive === false,
    active: heldNow || pageRow.isActive === true,
  };
}

/**
 * cc-472 A: the role line of a header that is `former` says so in words,
 * "Former Secretary of Homeland Security". The pill beside the name was the
 * only thing that did, and it is easy to miss. A candidacy is not an office
 * held, so it keeps its title; so does a title already stored as "Former …".
 * Only the role line is built here: the JSON-LD, the metadata and the OG image
 * print the title as stored.
 */
export function headerRoleLine(header: Pick<PersonHeader, "roleTitle" | "former">, isCandidacy: boolean): string {
  if (!header.former || isCandidacy || /^former\s/i.test(header.roleTitle)) return header.roleTitle;
  return `Former ${header.roleTitle}`;
}

/**
 * FIX-1487 (cc-375 T8): the record a person's header describes — the one its
 * role line names, the first in G3's order. The governing body, the place, the
 * chamber pill, the Term line and Years in office all read this record; a line
 * it cannot fill is absent, never borrowed from the page's own row.
 */
export function headerRecord<T extends PersonRecord>(ordered: readonly T[]): T | null {
  return ordered[0] ?? null;
}

// ─── G1: the read's row → a Person ──────────────────────────────────────────

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const one = (v: unknown): Record<string, unknown> | null => {
  const x = Array.isArray(v) ? v[0] : v;
  return x && typeof x === "object" ? (x as Record<string, unknown>) : null;
};

/**
 * The one G1 request's answer (official_person_links → people!person_id →
 * official_person_links!person_id → officials!official_id) → a Person, records
 * in G3 order. null when the row is absent, or malformed enough that showing a
 * section would be a guess (no person id, no page row, or the page row not
 * among the person's own records). A link whose officials row did not embed is
 * dropped, not invented.
 */
export function personFromRow(row: unknown): Person | null {
  const r = one(row);
  const p = one(r?.["people"]);
  if (!p) return null;
  const personId = str(p["id"]);
  const pageOfficialId = str(p["primary_official_id"]);
  if (!personId || !pageOfficialId) return null;

  const links = Array.isArray(p["official_person_links"]) ? (p["official_person_links"] as unknown[]) : [];
  const records: PersonRecord[] = [];
  for (const l of links) {
    const link = one(l);
    const o = one(link?.["officials"]);
    const officialId = str(o?.["id"]);
    const kind = str(link?.["evidence_kind"]);
    const ref = str(link?.["evidence_ref"]);
    if (!o || !officialId || !kind || !ref) continue;
    const body = one(o["governing_bodies"]);
    records.push({
      officialId,
      roleTitle: str(o["role_title"]) ?? "Official",
      tier: str(o["tier"]),
      isActive: bool(o["is_active"]),
      termStart: str(o["term_start"]),
      termEnd: str(o["term_end"]),
      cycle: str(o["cycle"]),
      bodyName: str(body?.["name"]) ?? str(body?.["short_name"]),
      stateName: str(one(o["jurisdictions"])?.["name"]),
      districtName: str(o["district_name"]),
      bodyId: str(body?.["id"]),
      bodyShortName: str(body?.["short_name"]),
      jurisdictionId: str(one(o["jurisdictions"])?.["id"]),
      sourceKey: str(o["primary_source"]),
      sourceUrl: str(o["primary_source_url"]),
      stateOffice: isStateOfficeRow(o),
      evidenceKind: kind,
      evidenceRef: ref,
      linkedAt: str(link?.["linked_at"]),
    });
  }
  if (!records.some((x) => x.officialId === pageOfficialId)) return null;
  return {
    personId,
    displayName: str(p["display_name"]) ?? "",
    pageOfficialId,
    records: orderRecords(records),
  };
}

/**
 * Which failed reads are TRANSIENT — a timeout, a cancel, a pool or network
 * failure, a 5xx — and so recorded as a degraded read (the render is not
 * cached), as against a STRUCTURAL one (a PostgREST schema/embed code PGRST1xx
 * /PGRST2xx, or a Postgres 42xxx undefined-object class) that every render
 * would hit alike. A structural error fails OPEN — the page renders with no
 * records section and is logged — because recording it would make every
 * officials page uncacheable (a first ISR render that degrades answers 500,
 * degraded-render.ts), the outcome withDbTimeout itself refuses for a
 * permanent error.
 */
export function isTransientReadError(error: unknown): boolean {
  if (!error) return false;
  const code = (error as { code?: unknown })?.code;
  if (typeof code !== "string" || code === "") return true;
  if (/^PGRST[12]\d\d$/.test(code)) return false;
  if (/^42/.test(code)) return false;
  return true;
}

// ─── G6: the redirect list ──────────────────────────────────────────────────

/**
 * The middleware's person list (person-redirects.ts) → Map<other record's id,
 * the person's page id>, keys lowercased. Each row is
 * `{ official_id, people: { primary_official_id } }`. Dropped:
 *   - a malformed row (either id missing or not a string);
 *   - a self row (the person's page row is never in the list);
 *   - an entry whose target is itself another entry's key — a person whose
 *     page row is linked to someone else as one of their records. Following it
 *     would chain two redirects; cc-370 read 8 found 0 such rows on prod, and
 *     nothing is repaired here.
 */
export function redirectPairs(body: readonly unknown[]): Map<string, string> {
  const raw = new Map<string, string>();
  for (const row of body) {
    const r = one(row);
    const from = str(r?.["official_id"]);
    const to = str(one(r?.["people"])?.["primary_official_id"]);
    if (!from || !to) continue;
    const f = from.toLowerCase();
    const t = to.toLowerCase();
    if (f === t) continue;
    raw.set(f, t);
  }
  const out = new Map<string, string>();
  for (const [f, t] of raw) if (!raw.has(t)) out.set(f, t);
  return out;
}

/** `?record=1` on a record's URL skips the 307, so the record's own page stays reachable. */
export function skipsPersonRedirect(searchParams: { get(name: string): string | null }): boolean {
  return searchParams.get("record") === "1";
}

// ─── FIX-1488 R5: the directory lists a person once ────────────────────────

/** One `official_person_links` row, with its person's page row. */
export interface DirectoryLink {
  officialId: string;
  personId: string;
  /** `people.primary_official_id`: the row whose page is the person's page. */
  pageOfficialId: string;
}

/** A card the directory keeps. */
export interface DirectoryCard {
  id: string;
  /** The person's page row; the card opens /officials/<this>. null for an unlinked row. */
  personPageId: string | null;
  /** The person's records − 1, printed "+N records" (nothing at 0). 0 for an unlinked row. */
  moreRecords: number;
}

/**
 * R5, from the list's ids in the list's own order and every link:
 *   - a record whose person's page row is in the list, and which is not that
 *     page row, leaves;
 *   - when the person's page row is not in the list (it is inactive, or past
 *     the first 1,000), the first of that person's records in the list's
 *     order stays and the rest leave;
 *   - a kept card of a linked person carries the person's page id and the
 *     person's records − 1;
 *   - an unlinked row is untouched.
 * The kept cards come back in the list's order, and every person with a
 * record in the list keeps exactly one card. A link missing an id is ignored.
 */
export function directoryPersonCards(listIds: readonly string[], links: readonly DirectoryLink[]): DirectoryCard[] {
  const linkOf = new Map<string, DirectoryLink>();
  const recordsOf = new Map<string, number>();
  for (const l of links) {
    if (!l.officialId || !l.personId || !l.pageOfficialId) continue;
    linkOf.set(l.officialId, l);
    recordsOf.set(l.personId, (recordsOf.get(l.personId) ?? 0) + 1);
  }
  const inList = new Set(listIds);
  const carded = new Set<string>();
  const out: DirectoryCard[] = [];
  for (const id of listIds) {
    const l = linkOf.get(id);
    if (!l) {
      out.push({ id, personPageId: null, moreRecords: 0 });
      continue;
    }
    const keep = inList.has(l.pageOfficialId) ? id === l.pageOfficialId : !carded.has(l.personId);
    if (!keep) continue;
    carded.add(l.personId);
    out.push({ id, personPageId: l.pageOfficialId, moreRecords: Math.max(0, (recordsOf.get(l.personId) ?? 1) - 1) });
  }
  return out;
}

// ─── FIX-1488 R6(a): the graph picker keeps a person's rows together ───────

/**
 * After the route's own ranking, a person's rows sit together at the
 * best-ranked one's place, in G3's order; a row of no person keeps its place.
 * No row is added and none is merged: a node is a record. `personOf` answers
 * a row's person and the fields G3 orders by, or null for a row of no person.
 */
export function groupPersonRows<T>(
  ranked: readonly T[],
  personOf: (row: T) => { personId: string; record: OrderedFields } | null,
): T[] {
  const groups = new Map<string, Array<OrderedFields & { row: T }>>();
  for (const row of ranked) {
    const p = personOf(row);
    if (!p) continue;
    const g = groups.get(p.personId) ?? [];
    g.push({ ...p.record, row });
    groups.set(p.personId, g);
  }
  const out: T[] = [];
  const placed = new Set<string>();
  for (const row of ranked) {
    const p = personOf(row);
    if (!p) {
      out.push(row);
      continue;
    }
    if (placed.has(p.personId)) continue;
    placed.add(p.personId);
    for (const r of orderRecords(groups.get(p.personId) ?? [])) out.push(r.row);
  }
  return out;
}
