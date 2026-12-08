/**
 * FIX-1475 (cc-350 L5, L6) — role rows linked to a person: the plan, as pure
 * functions. The I/O half (the feed GETs, the reads, the manifest, the writes)
 * is `../../scripts/link-official-persons.ts`; the tables are
 * `supabase/migrations/20261202001000_fix1475_people_official_person_links.sql`.
 *
 * Craig's rulings (2026-11-28): a row in `officials` is a role (P1). Two rows
 * are linked only by a key or a reviewed list (P2): K1 the congress-legislators
 * feeds' own `id.fec` lists, K2 `executive.json`, K3 a reviewed list (not built
 * here). NEVER BY A NAME: `full_name` rides in the plan for the reader and
 * decides nothing. The person's page is the primary row's `/officials/[id]`, and
 * the primary is the row with the bioguide (P3).
 *
 * K1 (L5). For a listing whose bioguide is on exactly one `officials` row (the
 * primary), every OTHER row that authoritatively claims one of the listing's
 * `id.fec` is a sibling. It is linked only when it carries no bioguide, every
 * id it claims is listed for this one bioguide and no other, it is `candidate`
 * tier, and it is not linked to another person. First match wins:
 *
 *   hold_cross_bioguide  the sibling carries a bioguide, or claims an id the
 *                        feeds list for another bioguide too
 *   hold_unlisted_id     it claims an id the feeds list for no bioguide (L5's
 *                        "listed for this one bioguide" fails, and none of the
 *                        other names says why)
 *   hold_not_candidate   its tier is not `candidate`
 *   hold_other_person    it is linked to another person already
 *   link                 every test holds
 *
 * K1r, the retired key (cc-361, Craig's ruling R2 of 2026-12-02: K1 may read
 * a retired FEC id when the member's own row holds that id). A merge shell is
 * a row the merge tool left behind: it retired the row's own id into
 * `merged_fec_candidate_ids` (or the older scalar; `retiredClaims()` reads
 * both) when it moved the id to the member's row, so it claims nothing. For
 * the same listing and primary, a row is a retired sibling when it has NO
 * authoritative claim, carries a retired id, and one of its retired ids is
 * listed for this bioguide. First match wins:
 *
 *   hold_cross_bioguide  it carries a bioguide, or one of its retired ids is
 *                        listed for another bioguide too
 *   hold_unlisted_id     one of its retired ids is listed for no bioguide
 *   hold_not_candidate   its tier is not `candidate`
 *   hold_retired_unheld  the primary does not authoritatively claim every one
 *                        of its retired ids, or its `merged_into`, when it has
 *                        one, is not the primary (directly, or through
 *                        `official_redirects`, which is single-hop)
 *   hold_other_person    it is linked to another person already
 *   link                 `feed_fec_id`, the ref ending ` retired`
 *
 * A row with ANY authoritative claim stays K1's as before and its retired ids
 * are not read (D2); the plan counts those rows (`mixed_claims`). R3: a shell
 * becomes a link and stays a row.
 *
 * A listing whose bioguide is on no row, or on two, is `hold_no_primary` for
 * every row that would have been the person (a shell included), when there
 * are two or more of them; one lone row is nobody to link and is counted, not
 * listed.
 *
 * K2 (L6). A seed row (`source_ids.official_seed_id`) names an office
 * (`SEED_OFFICE`); `executive.json`'s term of that type which STARTS on the seed
 * row's `term_start` names its holder, and the holder's bioguide names the
 * primary. Office and date, never a name. A holder with no bioguide (a
 * president who never sat in Congress) is `hold_no_primary`.
 *
 * K4 (cc-377 D6, ruling 2a as Cowork narrowed it): the feeds' `id.wikidata`.
 * For a listing whose bioguide is on exactly one row, a row is a Wikidata
 * sibling when it carries no bioguide and no authoritative FEC claim, and its
 * OWN source key equals the listing's `id.wikidata`: `source_ids.wikidata_id`
 * on a row whose `metadata.source` is `wikidata_agency_leadership` (the one
 * writer of that key, at insert, agency-leadership/index.ts). A `Q` on any
 * other row decides nothing and is named (`wikidata_not_own`). cc-377 read 2:
 * a `Q`-shaped `plum_id` is never own here — plum-book's Phase 3b writes
 * `plum_id` by name onto any non-sitting row it matches, plum_book's own rows
 * included, so `metadata.source` cannot tell a created `plum_id` from a
 * re-keyed one; those rows are named too, for the reviewed list. Holds:
 * `hold_cross_bioguide` (the `Q` is listed for two bioguides),
 * `hold_other_person`, `hold_reviewed_never`; else `link`, `feed_wikidata_id`.
 *
 * K3 (cc-377 D1–D5): the reviewed list (`person-links-reviewed.tsv`, beside
 * this file). A line names two source keys (D2), never a row id or a name. A
 * `link` line joins its row key's row to its primary key's person; first match
 * wins: `hold_no_primary` → `hold_reviewed_unresolved` → `hold_cross_bioguide`
 * → `hold_other_person` → `link`, kind `reviewed`. A `seed:` primary (X1a: the
 * president, who never sat in Congress) makes the seed row the person's page,
 * its own link `primary_reviewed`, allowed only when no row of the person
 * carries a bioguide. `never` and `hold` lines plan nothing; a key (K1, K1r,
 * K2, K4) that would link a pair a `never` line names is `hold_reviewed_never`.
 *
 * D7: one plan, K1, K1r, K2, K4, K3. A row an earlier key linked or held stays
 * as that key left it; a reviewed line whose row a key links to the same person
 * is `already_linked`. One exception, of the primary and not the line's row:
 * K2's `hold_no_primary` on a seed row (executive.json gives its holder no
 * bioguide) is dropped when a reviewed line makes that seed row a person's
 * page — that is the case X1a decides.
 *
 * A new person is the primary's link plus at least one sibling's. An existing
 * person whose links have fallen below two and gains none here is `dissolve`.
 * Who claims an id is `authoritativeClaims()` (../fec-bulk/claims), as in
 * former-members.ts. Deterministic: sorted by person, class, then row id.
 */

import { authoritativeClaims, retiredClaims } from "../fec-bulk/claims";
import type { FeedMember } from "./former-members";

export type EvidenceKind =
  | "primary_bioguide"
  | "feed_fec_id"
  | "executive_bioguide"
  | "reviewed"
  | "feed_wikidata_id"
  | "primary_reviewed";

/** The DDL's CHECK, in its order (the four of 20261202001000, then the two of 20261208000000_fix1475_person_link_kinds.sql). */
export const EVIDENCE_KINDS: readonly EvidenceKind[] = [
  "primary_bioguide",
  "feed_fec_id",
  "executive_bioguide",
  "reviewed",
  "feed_wikidata_id",
  "primary_reviewed",
];

/** D4: a person's page row is linked as one of these, exactly once. */
export const PRIMARY_KINDS: ReadonlySet<string> = new Set(["primary_bioguide", "primary_reviewed"]);

export type LinkClass =
  | "primary"
  | "link"
  | "dissolve"
  | "hold_no_primary"
  | "hold_cross_bioguide"
  | "hold_unlisted_id"
  | "hold_not_candidate"
  | "hold_retired_unheld"
  | "hold_reviewed_unresolved"
  | "hold_reviewed_never"
  | "hold_other_person";

/** Every class, in the manifest's order. */
export const LINK_CLASSES: readonly LinkClass[] = [
  "primary",
  "link",
  "dissolve",
  "hold_no_primary",
  "hold_cross_bioguide",
  "hold_unlisted_id",
  "hold_not_candidate",
  "hold_retired_unheld",
  "hold_reviewed_unresolved",
  "hold_reviewed_never",
  "hold_other_person",
];

/** The classes `--apply` writes. Every hold is listed and never written. */
export const WRITTEN_CLASSES: ReadonlySet<LinkClass> = new Set(["primary", "link", "dissolve"]);

/** K2 — the seed id → the `executive.json` term type of the office it seeds. */
export const SEED_OFFICE: Readonly<Record<string, ExecutiveOffice>> = {
  potus_current: "prez",
  vpotus_current: "viceprez",
};

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** One `officials` row as the planner reads it. */
export interface PersonRow {
  id: string;
  tier: string | null;
  role_title: string | null;
  /** Shown, never matched on. */
  full_name: string | null;
  /** YYYY-MM-DD; K2 joins a seed row on it. */
  term_start: string | null;
  source_ids: Record<string, unknown> | null;
  /** `metadata->>'source'`, the pipeline that created the row. K4 reads it (D6); absent reads as none. */
  source?: string | null;
}

// ---------------------------------------------------------------------------
// K3 — the reviewed list (cc-377 D1, D2)
// ---------------------------------------------------------------------------

/** The list's file name; it sits beside this file. */
export const REVIEWED_FILE_NAME = "person-links-reviewed.tsv";
/** The list's first line must be `# format: <this>`. */
export const REVIEWED_FORMAT = "person-links-reviewed/1";
export const REVIEWED_COLUMNS = ["verdict", "primary_key", "row_key", "evidence_url", "reviewed_on", "note"] as const;

export type ReviewedVerdict = "link" | "never" | "hold";
export type SourceKeyKind = "bioguide" | "fec" | "plum" | "nomination" | "wikidata" | "seed";

/** D2: a source key. `bioguide` is `source_ids.congress_gov`; `fec` an authoritative claim; the rest the field `SOURCE_KEY_FIELD` names. */
export interface SourceKey {
  kind: SourceKeyKind;
  value: string;
}

export const SOURCE_KEY_FIELD: Readonly<Record<Exclude<SourceKeyKind, "fec">, string>> = {
  bioguide: "congress_gov",
  plum: "plum_id",
  nomination: "congress_nomination_id",
  wikidata: "wikidata_id",
  seed: "official_seed_id",
};

const KEY_SHAPE: Readonly<Record<SourceKeyKind, RegExp>> = {
  bioguide: /^[A-Z][0-9]{6}$/,
  fec: /^[HSP][0-9A-Z]{8}$/,
  plum: /^[A-Za-z0-9_-]+$/,
  nomination: /^[0-9]+-[0-9]+-[0-9]+$/,
  wikidata: /^Q[0-9]+$/,
  seed: /^[a-z0-9_]+$/,
};

export const keyText = (k: SourceKey): string => `${k.kind}:${k.value}`;

/** `kind:value` → a key, or why it is not one. */
export function parseSourceKey(text: string): SourceKey | { error: string } {
  const i = text.indexOf(":");
  const kind = i > 0 ? text.slice(0, i) : "";
  const value = i > 0 ? text.slice(i + 1) : "";
  if (!(kind in KEY_SHAPE)) return { error: `'${text}' is not kind:value with kind one of ${Object.keys(KEY_SHAPE).join(", ")}` };
  if (!KEY_SHAPE[kind as SourceKeyKind].test(value)) return { error: `'${text}': '${value}' is not a ${kind} value` };
  return { kind: kind as SourceKeyKind, value };
}

/** D2: does the row hold the key? `fec:` is an authoritative claim (`authoritativeClaims`), never a retired id. */
export function rowHoldsKey(r: { source_ids: Record<string, unknown> | null }, k: SourceKey): boolean {
  if (k.kind === "fec") return claimsOf(r).includes(k.value);
  return r.source_ids?.[SOURCE_KEY_FIELD[k.kind]] === k.value;
}

export interface ReviewedLine {
  /** 1-based, in the file. */
  line: number;
  verdict: ReviewedVerdict;
  primary: SourceKey;
  row: SourceKey;
  evidence_url: string;
  /** YYYY-MM-DD. */
  reviewed_on: string;
  note: string;
}

/** D1: a malformed list. The message names the file and the line. */
export class ReviewedListError extends Error {}

const isDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/**
 * D1 — the list's text → its lines, or a `ReviewedListError` naming the first
 * malformed line. The first line is `# format: person-links-reviewed/1`; `#`
 * lines and blank lines are skipped; the first other line is the header, the
 * six columns in order; every line after it is six tab-separated cells:
 * a verdict (`link`, `never`, `hold`), a primary key (`bioguide:` or `seed:`,
 * D4), a row key (any D2 kind, not the primary key), an evidence URL (one
 * token, required on a `link` line), a real `YYYY-MM-DD` date and a note. A
 * pair named twice, or a row key on two `link` lines (a row belongs to one
 * person), is malformed too.
 */
export function parseReviewedList(text: string, file = REVIEWED_FILE_NAME): ReviewedLine[] {
  const fail = (n: number, why: string): never => {
    throw new ReviewedListError(`${file} line ${n}: ${why}`);
  };
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== `# format: ${REVIEWED_FORMAT}`) fail(1, `the first line must be '# format: ${REVIEWED_FORMAT}'`);
  const out: ReviewedLine[] = [];
  const pairs = new Map<string, number>();
  const linkedRows = new Map<string, number>();
  let header = false;
  for (let i = 1; i < lines.length; i++) {
    const n = i + 1;
    const raw = lines[i]!;
    if (raw.trim() === "" || raw.startsWith("#")) continue;
    const cells = raw.split("\t");
    if (!header) {
      if (cells.join("\t") !== REVIEWED_COLUMNS.join("\t")) fail(n, `the header must be ${REVIEWED_COLUMNS.join(", ")}, tab-separated`);
      header = true;
      continue;
    }
    if (cells.length !== REVIEWED_COLUMNS.length) fail(n, `${cells.length} cells, not ${REVIEWED_COLUMNS.length}`);
    const [verdict, pk, rk, url, on, note] = cells.map((c) => c.trim()) as [string, string, string, string, string, string];
    if (verdict !== "link" && verdict !== "never" && verdict !== "hold") fail(n, `verdict '${verdict}' is not link, never or hold`);
    const primary = parseSourceKey(pk);
    if ("error" in primary) return fail(n, `primary_key ${primary.error}`);
    if (primary.kind !== "bioguide" && primary.kind !== "seed") fail(n, `primary_key '${pk}' must be a bioguide: or seed: key (D4)`);
    const row = parseSourceKey(rk);
    if ("error" in row) return fail(n, `row_key ${row.error}`);
    if (keyText(row) === keyText(primary)) fail(n, `row_key is the primary key`);
    if (/\s/.test(url)) fail(n, `evidence_url '${url}' is not one token`);
    if (verdict === "link" && url === "") fail(n, `a link line needs an evidence_url`);
    if (!isDate(on)) fail(n, `reviewed_on '${on}' is not a YYYY-MM-DD date`);
    if (note === "") fail(n, `the note is empty`);
    const pair = `${keyText(primary)}\t${keyText(row)}`;
    if (pairs.has(pair)) fail(n, `${keyText(primary)} and ${keyText(row)} are named on line ${pairs.get(pair)} already`);
    pairs.set(pair, n);
    if (verdict === "link") {
      if (linkedRows.has(keyText(row))) fail(n, `${keyText(row)} is linked on line ${linkedRows.get(keyText(row))} already; a row belongs to one person`);
      linkedRows.set(keyText(row), n);
    }
    out.push({ line: n, verdict: verdict as ReviewedVerdict, primary, row, evidence_url: url, reviewed_on: on, note });
  }
  if (!header) fail(lines.length, "no header line");
  return out;
}

/** What the plan made of one reviewed line (K3). */
export interface ReviewedOutcome {
  line: number;
  verdict: ReviewedVerdict;
  primary_key: string;
  row_key: string;
  /** A `link` line: the class it planned, `already_linked`, or `earlier_key` (an earlier key holds the row). A `never` or `hold` line: its verdict. */
  outcome: string;
  /** The rows its row key resolves to. */
  official_ids: string[];
  reason: string;
}

// ---------------------------------------------------------------------------
// K4 — the feeds' Wikidata id (cc-377 D6)
// ---------------------------------------------------------------------------

/** The one writer of `source_ids.wikidata_id` on `officials` (agency-leadership/index.ts, at insert). */
export const WIKIDATA_OWN_SOURCE = "wikidata_agency_leadership";
const Q_SHAPE = /^Q[0-9]+$/;

/** A row holding a listed member's `id.wikidata` that decides nothing (D6). */
export interface WikidataNotOwn {
  official_id: string;
  /** `wikidata_id` or `plum_id`. */
  key: string;
  q: string;
  /** The bioguides the feeds list the `Q` for. */
  bioguides: string[];
  source: string | null;
  role_title: string | null;
  name: string;
  reason: string;
}

export interface ExistingLink {
  official_id: string;
  person_id: string;
  evidence_kind: EvidenceKind;
  /** The key the link records. The plan ignores it; `primaryFailures` and the weekly receipt read it (cc-365). */
  evidence_ref?: string;
}

export interface ExistingPerson {
  id: string;
  primary_official_id: string;
}

/** One `official_redirects` row: a deleted row's id → the surviving row's (single-hop). */
export interface Redirect {
  old_id: string;
  new_id: string;
}

/** One file of the congress-legislators feeds, named for the evidence. */
export interface FeedFile {
  file: string;
  listings: readonly FeedMember[];
}

export type ExecutiveOffice = "prez" | "viceprez";

export interface ExecutiveEntry {
  bioguide: string | null;
  fec: string[];
  terms: Array<{ type: ExecutiveOffice; start: string; end: string }>;
}

/** `executive.json`: every entry, its bioguide when it has one, its prez / viceprez terms. */
export function parseExecutive(raw: unknown): ExecutiveEntry[] {
  if (!Array.isArray(raw)) throw new Error("executive.json is not an array");
  const out: ExecutiveEntry[] = [];
  for (const e of raw as Array<Record<string, unknown>>) {
    const id = (e["id"] ?? {}) as Record<string, unknown>;
    const terms: ExecutiveEntry["terms"] = [];
    for (const t of Array.isArray(e["terms"]) ? (e["terms"] as Array<Record<string, unknown>>) : []) {
      if ((t["type"] === "prez" || t["type"] === "viceprez") && typeof t["start"] === "string" && typeof t["end"] === "string") {
        terms.push({ type: t["type"], start: t["start"], end: t["end"] });
      }
    }
    if (terms.length === 0) continue;
    out.push({
      bioguide: typeof id["bioguide"] === "string" && id["bioguide"] ? id["bioguide"] : null,
      fec: Array.isArray(id["fec"]) ? (id["fec"] as unknown[]).filter((v): v is string => typeof v === "string" && v.length > 0) : [],
      terms,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

export interface PlanEntry {
  /** The person's key: the primary's bioguide (the listing's, or the executive holder's, when held). */
  person_key: string;
  cls: LinkClass;
  /** What a written link records; null on a hold or a dissolve. */
  evidence_kind: EvidenceKind | null;
  /** The key itself: the bioguide, the feed file and ids, the executive.json term. */
  evidence_ref: string;
  official_id: string;
  /** The primary row, or null when there is none. */
  primary_official_id: string | null;
  /** The existing person, or null for a new one. */
  person_id: string | null;
  tier: string | null;
  role_title: string | null;
  /** The row's own name, for the reader. */
  name: string;
  live: string | null;
  /** `authoritativeClaims`, sorted. The apply re-reads them. */
  claims: string[];
  /** `retiredClaims`, sorted. The apply re-reads them on a retired link. */
  retired: string[];
  seed_id: string | null;
  term_start: string | null;
  /** The source key the row is linked by (cc-377): K3's row key, K4's `wikidata:<Q>`, a seed page row's `seed:<id>`; "" otherwise. The apply re-reads it. */
  row_key: string;
  /** The row's `metadata->>'source'`; K4's guard re-reads it. */
  source: string | null;
  reason: string;
}

export interface PersonPlan {
  entries: PlanEntry[];
  /** Rows the plan would link that are linked so already (a resumed or repeated run). */
  already_linked: number;
  /** Listings with no bioguide row that one row alone claims or retired: nobody to link. */
  single_row: number;
  /** Rows read with an authoritative claim AND a retired id: K1's by the claim, the retired id unread (D2). */
  mixed_claims: number;
  /** K3: each reviewed line in file order, and what the plan made of it. */
  reviewed: ReviewedOutcome[];
  /** K4: rows holding a listed member's `id.wikidata` that decides nothing, each with why. */
  wikidata_not_own: WikidataNotOwn[];
  /** K4: listings whose `id.wikidata` a row holds as its own key, whose bioguide is on no row: counted, not listed. */
  wikidata_no_primary: number;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const claimsOf = (r: { source_ids: Record<string, unknown> | null }): string[] =>
  authoritativeClaims({ source_ids: (r.source_ids ?? {}) as Record<string, string> });
const retiredOf = (r: { source_ids: Record<string, unknown> | null }): string[] =>
  [...retiredClaims({ source_ids: (r.source_ids ?? {}) as Record<string, string> })].sort();
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A written K1 link whose evidence is a retired id (K1r): it claims nothing and retired something. */
export function isRetiredLink(e: Pick<PlanEntry, "cls" | "evidence_kind" | "claims" | "retired">): boolean {
  return e.cls === "link" && e.evidence_kind === "feed_fec_id" && e.claims.length === 0 && e.retired.length > 0;
}

/** A stored link that is a retired one (K1r), by what it records: `feed_fec_id`, the ref ending ` retired` (cc-361). */
export function isRetiredLinkRef(l: { evidence_kind: string; evidence_ref?: string | null }): boolean {
  return l.evidence_kind === "feed_fec_id" && (l.evidence_ref ?? "").endsWith(" retired");
}

export function planPersonLinks(input: {
  feeds: readonly FeedFile[];
  executive: readonly ExecutiveEntry[];
  rows: readonly PersonRow[];
  links: readonly ExistingLink[];
  people: readonly ExistingPerson[];
  /** `official_redirects`, for a shell's `merged_into` (D1). */
  redirects?: readonly Redirect[];
  /** K3: the reviewed list's lines (`parseReviewedList`). None: K3 plans nothing. */
  reviewed?: readonly ReviewedLine[];
}): PersonPlan {
  // The feeds: one listing a bioguide (both files merged), who each id is listed for, and each Wikidata id.
  const listing = new Map<string, { file: string; m: FeedMember; fec: Set<string>; wikidata: string | null }>();
  const listedFor = new Map<string, Set<string>>();
  const qListedFor = new Map<string, Set<string>>();
  for (const f of input.feeds) {
    for (const m of f.listings) {
      const l = listing.get(m.bioguide) ?? { file: f.file, m, fec: new Set<string>(), wikidata: null };
      for (const id of m.fec) l.fec.add(id);
      const q = str(m.wikidata);
      if (q && Q_SHAPE.test(q)) {
        if (!l.wikidata) l.wikidata = q;
        const s = qListedFor.get(q) ?? new Set<string>();
        s.add(m.bioguide);
        qListedFor.set(q, s);
      }
      listing.set(m.bioguide, l);
      for (const id of m.fec) {
        const s = listedFor.get(id) ?? new Set<string>();
        s.add(m.bioguide);
        listedFor.set(id, s);
      }
    }
  }

  const rowById = new Map<string, PersonRow>();
  for (const r of input.rows) if (!rowById.has(r.id)) rowById.set(r.id, r);
  const rows = [...rowById.values()].sort((a, b) => byString(a.id, b.id));
  const holders = new Map<string, PersonRow[]>();
  const claimants = new Map<string, PersonRow[]>();
  /** K1r: retired id → the rows with no authoritative claim that retired it. */
  const retirers = new Map<string, PersonRow[]>();
  let mixed = 0;
  for (const r of rows) {
    const b = str(r.source_ids?.["congress_gov"]);
    if (b) holders.set(b, [...(holders.get(b) ?? []), r]);
    const claims = claimsOf(r);
    const retired = retiredOf(r);
    for (const id of claims) claimants.set(id, [...(claimants.get(id) ?? []), r]);
    if (claims.length > 0 && retired.length > 0) mixed++;
    else if (retired.length > 0) for (const id of retired) retirers.set(id, [...(retirers.get(id) ?? []), r]);
  }
  const redirect = new Map((input.redirects ?? []).map((x) => [x.old_id, x.new_id]));
  const linkOf = new Map(input.links.map((l) => [l.official_id, l]));
  const personById = new Map(input.people.map((p) => [p.id, p]));
  const personOfPrimary = new Map(input.people.map((p) => [p.primary_official_id, p]));

  const entries: PlanEntry[] = [];
  let already = 0;
  let single = 0;
  /** How the person's page row is linked (D4): by its bioguide, or by a reviewed `seed:` line. */
  type PrimaryLinkOf = { kind: "primary_bioguide" | "primary_reviewed"; ref: string };
  /** primary id → its written entries so far (links), the person key, and how its page row is linked. */
  const groups = new Map<string, { key: string; primary: PersonRow; links: PlanEntry[]; how: PrimaryLinkOf }>();
  /** Rows this plan links, to the primary they join. */
  const planned = new Map<string, string>();

  const entry = (key: string, cls: LinkClass, r: PersonRow, primary: PersonRow | null, extra: Partial<PlanEntry>): PlanEntry => ({
    person_key: key,
    cls,
    evidence_kind: null,
    evidence_ref: "",
    official_id: r.id,
    primary_official_id: primary?.id ?? null,
    person_id: primary ? personOfPrimary.get(primary.id)?.id ?? null : null,
    tier: r.tier,
    role_title: r.role_title,
    name: r.full_name ?? "",
    live: str(r.source_ids?.["fec_candidate_id"]),
    claims: [...claimsOf(r)].sort(),
    retired: retiredOf(r),
    seed_id: str(r.source_ids?.["official_seed_id"]),
    term_start: r.term_start,
    row_key: "",
    source: str(r.source),
    reason: "",
    ...extra,
  });

  // K3's lines, resolved once: the rows each key is on (D2), and the `never` pairs (D5).
  const lines = input.reviewed ?? [];
  const onRows = new Map<string, PersonRow[]>();
  const rowsHolding = (k: SourceKey): PersonRow[] => {
    const t = keyText(k);
    let found = onRows.get(t);
    if (!found) {
      found = rows.filter((r) => rowHoldsKey(r, k));
      onRows.set(t, found);
    }
    return found;
  };
  /** The person key a line's primary names: the bare bioguide, or `seed:<id>`. */
  const personKeyOf = (k: SourceKey): string => (k.kind === "bioguide" ? k.value : keyText(k));
  const never = new Map<string, ReviewedLine>();
  for (const l of lines.filter((x) => x.verdict === "never")) {
    for (const r of rowsHolding(l.row)) never.set(`${personKeyOf(l.primary)}\t${r.id}`, l);
  }
  /** D5: the `never` line naming this pair, as a hold reason, or null. */
  const neverReason = (key: string, r: PersonRow): string | null => {
    const l = never.get(`${key}\t${r.id}`);
    return l ? `never: ${REVIEWED_FILE_NAME} line ${l.line} names ${keyText(l.primary)} and ${keyText(l.row)} (${l.note})` : null;
  };

  /** The hold, or null, for a row that would link to `primary`'s person (both keys). */
  const otherPerson = (r: PersonRow, primary: PersonRow): string | null => {
    const l = linkOf.get(r.id);
    const mine = personOfPrimary.get(primary.id);
    if (l && l.person_id !== mine?.id) {
      return `linked to person ${l.person_id} (primary ${personById.get(l.person_id)?.primary_official_id ?? "?"})`;
    }
    const p = planned.get(r.id);
    if (p !== undefined && p !== primary.id) return `this plan links it to the person of ${p}`;
    return null;
  };

  /** Plans the link, or counts it already linked (returns false). */
  const addLink = (key: string, primary: PersonRow, e: PlanEntry, how: PrimaryLinkOf = { kind: "primary_bioguide", ref: key }): boolean => {
    const l = linkOf.get(e.official_id);
    const mine = personOfPrimary.get(primary.id);
    if (l && mine && l.person_id === mine.id) {
      already++;
      return false;
    }
    const g = groups.get(primary.id) ?? { key, primary, links: [], how };
    g.links.push(e);
    groups.set(primary.id, g);
    planned.set(e.official_id, primary.id);
    return true;
  };

  /** D1: a shell's `merged_into`, when it has one, must be the primary, directly or through one redirect. */
  const mergedIntoFailure = (r: PersonRow, primary: PersonRow): string | null => {
    const v = r.source_ids?.["merged_into"];
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") return `merged_into is not a row id (${JSON.stringify(v)})`;
    if (v === primary.id) return null;
    const to = redirect.get(v);
    if (to === primary.id) return null;
    return to ? `merged_into ${v} redirects to ${to}, not the primary ${primary.id}` : `merged_into ${v}, not the primary ${primary.id}`;
  };

  // K1 — the feeds' ids.
  for (const b of [...listing.keys()].sort()) {
    const l = listing.get(b)!;
    const held = holders.get(b) ?? [];
    const claiming = new Map<string, PersonRow>();
    for (const id of [...l.fec].sort()) for (const r of claimants.get(id) ?? []) claiming.set(r.id, r);
    const shells = new Map<string, PersonRow>();
    for (const id of [...l.fec].sort()) for (const r of retirers.get(id) ?? []) shells.set(r.id, r);
    if (held.length !== 1) {
      const would = new Map<string, PersonRow>([...held.map((r) => [r.id, r] as [string, PersonRow]), ...claiming, ...shells]);
      if (would.size >= 2) {
        const why = held.length === 0 ? `no row carries ${b}` : `${b} is on ${held.length} rows`;
        for (const r of [...would.values()].sort((x, y) => byString(x.id, y.id))) {
          entries.push(entry(b, "hold_no_primary", r, null, { reason: why }));
        }
      } else if (held.length === 0 && would.size === 1) {
        single++;
      }
      continue;
    }
    const primary = held[0]!;
    for (const r of [...claiming.values()].sort((x, y) => byString(x.id, y.id))) {
      if (r.id === primary.id) continue;
      const claims = claimsOf(r);
      const otherBio = str(r.source_ids?.["congress_gov"]);
      const crossed = claims.flatMap((id) => {
        const others = [...(listedFor.get(id) ?? [])].filter((x) => x !== b).sort();
        return others.length ? [`${id} also listed for ${others.join(", ")}`] : [];
      });
      const unlisted = claims.filter((id) => !listedFor.has(id));
      const other = otherPerson(r, primary);
      const hold = (cls: LinkClass, reason: string) => entries.push(entry(b, cls, r, primary, { reason }));
      if (otherBio) hold("hold_cross_bioguide", `carries bioguide ${otherBio}`);
      else if (crossed.length) hold("hold_cross_bioguide", crossed.join("; "));
      else if (unlisted.length) hold("hold_unlisted_id", `${unlisted.join(", ")} listed for no bioguide`);
      else if (r.tier !== "candidate") hold("hold_not_candidate", `tier ${r.tier ?? "(none)"}`);
      else if (other) hold("hold_other_person", other);
      else if (neverReason(b, r)) hold("hold_reviewed_never", neverReason(b, r)!);
      else {
        const ids = claims.filter((id) => l.fec.has(id)).sort();
        addLink(b, primary, entry(b, "link", r, primary, {
          evidence_kind: "feed_fec_id",
          evidence_ref: `${l.file} ${b} id.fec ${ids.join(",")}`,
          reason: `claims ${ids.join(",")}, listed for ${b} only`,
        }));
      }
    }
    // K1r — the shells: no claim, a retired id listed for b, the primary claiming it.
    const primaryClaims = new Set(claimsOf(primary));
    for (const r of [...shells.values()].sort((x, y) => byString(x.id, y.id))) {
      if (r.id === primary.id) continue;
      const retired = retiredOf(r);
      const otherBio = str(r.source_ids?.["congress_gov"]);
      const crossed = retired.flatMap((id) => {
        const others = [...(listedFor.get(id) ?? [])].filter((x) => x !== b).sort();
        return others.length ? [`${id} also listed for ${others.join(", ")}`] : [];
      });
      const unlisted = retired.filter((id) => !listedFor.has(id));
      const unheld = retired.filter((id) => !primaryClaims.has(id));
      const into = mergedIntoFailure(r, primary);
      const other = otherPerson(r, primary);
      const hold = (cls: LinkClass, reason: string) => entries.push(entry(b, cls, r, primary, { reason }));
      if (otherBio) hold("hold_cross_bioguide", `carries bioguide ${otherBio}`);
      else if (crossed.length) hold("hold_cross_bioguide", crossed.join("; "));
      else if (unlisted.length) hold("hold_unlisted_id", `${unlisted.join(", ")} listed for no bioguide`);
      else if (r.tier !== "candidate") hold("hold_not_candidate", `tier ${r.tier ?? "(none)"}`);
      else if (unheld.length) hold("hold_retired_unheld", `${unheld.join(", ")} not claimed by the primary ${primary.id}`);
      else if (into) hold("hold_retired_unheld", into);
      else if (other) hold("hold_other_person", other);
      else if (neverReason(b, r)) hold("hold_reviewed_never", neverReason(b, r)!);
      else {
        // Every retired id is listed for b alone here (crossed and unlisted are empty).
        addLink(b, primary, entry(b, "link", r, primary, {
          evidence_kind: "feed_fec_id",
          evidence_ref: `${l.file} ${b} id.fec ${retired.join(",")} retired`,
          reason: `retired ${retired.join(",")}, claimed by the primary ${primary.id}, listed for ${b} only`,
        }));
      }
    }
  }

  // K2 — executive.json, by office and term start.
  for (const r of rows.filter((x) => str(x.source_ids?.["official_seed_id"])).sort((x, y) => byString(str(x.source_ids?.["official_seed_id"])!, str(y.source_ids?.["official_seed_id"])!))) {
    const seed = str(r.source_ids?.["official_seed_id"])!;
    const office = SEED_OFFICE[seed];
    const held = (reason: string, key = seed) => entries.push(entry(key, "hold_no_primary", r, null, { reason }));
    if (!office) { held(`seed id ${seed} names no office this build maps`); continue; }
    if (!r.term_start) { held(`the seed row has no term_start to join executive.json on`); continue; }
    const terms = input.executive.filter((e) => e.terms.some((t) => t.type === office && t.start === r.term_start));
    if (terms.length !== 1) { held(`executive.json has ${terms.length} ${office} terms starting ${r.term_start}`); continue; }
    const holder = terms[0]!;
    if (!holder.bioguide) { held(`executive.json gives no bioguide for the ${office} term starting ${r.term_start}`); continue; }
    const b = holder.bioguide;
    const on = holders.get(b) ?? [];
    if (on.length !== 1) { held(on.length === 0 ? `no row carries ${b}` : `${b} is on ${on.length} rows`, b); continue; }
    const primary = on[0]!;
    const otherBio = str(r.source_ids?.["congress_gov"]);
    const other = otherPerson(r, primary);
    const never2 = neverReason(b, r);
    if (otherBio) entries.push(entry(b, "hold_cross_bioguide", r, primary, { reason: `carries bioguide ${otherBio}` }));
    else if (other) entries.push(entry(b, "hold_other_person", r, primary, { reason: other }));
    else if (never2) entries.push(entry(b, "hold_reviewed_never", r, primary, { reason: never2 }));
    else {
      addLink(b, primary, entry(b, "link", r, primary, {
        evidence_kind: "executive_bioguide",
        evidence_ref: `executive.json ${office} ${r.term_start} ${b}`,
        reason: `${seed}: executive.json's ${office} term starting ${r.term_start} is ${b}`,
      }));
    }
  }

  // K4 — the feeds' Wikidata ids (D6): a row's OWN source key only.
  /** Rows an earlier key put in a hold, and the class (D7). */
  const heldBy = (): Map<string, LinkClass> => new Map(entries.filter((e) => e.cls.startsWith("hold_")).map((e) => [e.official_id, e.cls]));
  const wikidataNotOwn: WikidataNotOwn[] = [];
  let wikidataNoPrimary = 0;
  const qSiblings = new Map<string, PersonRow[]>();
  for (const r of rows) {
    const held: Array<[string, string]> = [];
    const wd = str(r.source_ids?.["wikidata_id"]);
    const plum = str(r.source_ids?.["plum_id"]);
    if (wd && qListedFor.has(wd)) held.push(["wikidata_id", wd]);
    if (plum && Q_SHAPE.test(plum) && qListedFor.has(plum)) held.push(["plum_id", plum]);
    for (const [key, q] of held) {
      const src = str(r.source);
      const bio = str(r.source_ids?.["congress_gov"]);
      const claims = claimsOf(r);
      const why = key === "plum_id"
        ? (src === "plum_book"
          ? "a plum_id on a plum_book row: plum-book's Phase 3b re-keys any non-sitting row it matches by name, its own included, so this Q may be a name's (cc-377 read 2)"
          : `a plum_id on a ${src ?? "(no source)"} row: plum-book's Phase 3b wrote it by name`)
        : src !== WIKIDATA_OWN_SOURCE ? `a wikidata_id on a ${src ?? "(no source)"} row, not ${WIKIDATA_OWN_SOURCE}'s`
        : bio ? `carries bioguide ${bio}`
        : claims.length ? `claims FEC ${[...claims].sort().join(",")}`
        : null;
      if (why === null) {
        qSiblings.set(q, [...(qSiblings.get(q) ?? []), r]);
        continue;
      }
      wikidataNotOwn.push({
        official_id: r.id, key, q, bioguides: [...qListedFor.get(q)!].sort(), source: src,
        role_title: r.role_title, name: r.full_name ?? "", reason: why,
      });
    }
  }
  const heldBeforeK4 = heldBy();
  for (const b of [...listing.keys()].sort()) {
    const l = listing.get(b)!;
    const siblings = l.wikidata ? qSiblings.get(l.wikidata) ?? [] : [];
    if (siblings.length === 0) continue;
    const q = l.wikidata!;
    const held = holders.get(b) ?? [];
    if (held.length === 0) {
      wikidataNoPrimary++;
      continue;
    }
    if (held.length > 1) {
      for (const r of siblings) entries.push(entry(b, "hold_no_primary", r, null, { row_key: `wikidata:${q}`, reason: `${b} is on ${held.length} rows` }));
      continue;
    }
    const primary = held[0]!;
    for (const r of siblings) {
      if (heldBeforeK4.has(r.id)) continue;
      const crossed = [...qListedFor.get(q)!].filter((x) => x !== b).sort();
      const other = otherPerson(r, primary);
      const nv = neverReason(b, r);
      const hold = (cls: LinkClass, reason: string) => entries.push(entry(b, cls, r, primary, { row_key: `wikidata:${q}`, reason }));
      if (crossed.length) hold("hold_cross_bioguide", `${q} also listed for ${crossed.join(", ")}`);
      else if (other) hold("hold_other_person", other);
      else if (nv) hold("hold_reviewed_never", nv);
      else {
        addLink(b, primary, entry(b, "link", r, primary, {
          evidence_kind: "feed_wikidata_id",
          evidence_ref: `${l.file} ${b} id.wikidata ${q}`,
          row_key: `wikidata:${q}`,
          reason: `its own wikidata_id ${q} (${WIKIDATA_OWN_SOURCE}) is ${b}'s id.wikidata in ${l.file}`,
        }));
      }
    }
  }

  // K3 — the reviewed list, in file order (D3–D5, D7).
  const reviewed: ReviewedOutcome[] = [];
  /** Seed rows a reviewed line makes (or found) a person's page row. */
  const reviewedPages = new Set<string>();
  const heldBeforeK3 = heldBy();
  for (const line of lines) {
    const pk = keyText(line.primary);
    const rk = keyText(line.row);
    const found = rowsHolding(line.row);
    const outcome = (o: string, reason: string) =>
      reviewed.push({ line: line.line, verdict: line.verdict, primary_key: pk, row_key: rk, outcome: o, official_ids: found.map((r) => r.id), reason });
    if (line.verdict !== "link") {
      outcome(line.verdict, line.note);
      continue;
    }
    const key = personKeyOf(line.primary);
    const prim = rowsHolding(line.primary);
    const ref = `reviewed ${line.reviewed_on} ${rk} ${line.evidence_url}`;
    const holdAll = (cls: LinkClass, reason: string, primary: PersonRow | null) => {
      for (const r of found) entries.push(entry(key, cls, r, primary, { row_key: rk, reason: `line ${line.line}: ${reason}` }));
      outcome(cls, reason);
    };
    if (prim.length !== 1) {
      holdAll("hold_no_primary", prim.length === 0 ? `no row holds ${pk}` : `${pk} is on ${prim.length} rows`, null);
      continue;
    }
    const primary = prim[0]!;
    if (line.primary.kind === "seed") {
      // D4: a seed row is a person's page only when no row of the person carries a bioguide.
      const bio = str(primary.source_ids?.["congress_gov"]);
      const at = planned.get(primary.id);
      const linked = linkOf.get(primary.id);
      const mine = personOfPrimary.get(primary.id);
      if (bio) { holdAll("hold_no_primary", `${pk}'s row ${primary.id} carries bioguide ${bio}: it cannot be a page row by review (D4)`, null); continue; }
      if (at !== undefined && at !== primary.id) { holdAll("hold_other_person", `${pk}'s row ${primary.id} is a record of the person of ${at} in this plan`, primary); continue; }
      if (linked && linked.person_id !== mine?.id) { holdAll("hold_other_person", `${pk}'s row ${primary.id} is a record of person ${linked.person_id}`, primary); continue; }
    }
    if (found.length !== 1) {
      holdAll("hold_reviewed_unresolved", found.length === 0 ? `no row holds ${rk}` : `${rk} is on ${found.length} rows`, primary);
      continue;
    }
    const r = found[0]!;
    if (r.id === primary.id) {
      holdAll("hold_reviewed_unresolved", `${rk} resolves to the primary ${primary.id} itself`, primary);
      continue;
    }
    if (planned.get(r.id) === primary.id) {
      already++;
      outcome("already_linked", `an earlier key links ${r.id} to this person`);
      continue;
    }
    const earlier = heldBeforeK3.get(r.id);
    if (earlier) {
      outcome("earlier_key", `an earlier key holds ${r.id} (${earlier}); it stays as that key left it`);
      continue;
    }
    const otherBio = str(r.source_ids?.["congress_gov"]);
    const primaryBio = line.primary.kind === "bioguide" ? line.primary.value : null;
    const crossed = line.row.kind === "fec" ? [...(listedFor.get(line.row.value) ?? [])].filter((x) => x !== primaryBio).sort() : [];
    const other = otherPerson(r, primary);
    if (otherBio) { holdAll("hold_cross_bioguide", `${r.id} carries bioguide ${otherBio}`, primary); continue; }
    if (crossed.length) { holdAll("hold_cross_bioguide", `the feeds list ${line.row.value} for ${crossed.join(", ")}`, primary); continue; }
    if (other) { holdAll("hold_other_person", other, primary); continue; }
    const how: PrimaryLinkOf = line.primary.kind === "seed"
      ? { kind: "primary_reviewed", ref: `reviewed ${line.reviewed_on} ${pk} ${line.evidence_url}` }
      : { kind: "primary_bioguide", ref: key };
    const added = addLink(key, primary, entry(key, "link", r, primary, {
      evidence_kind: "reviewed",
      evidence_ref: ref,
      row_key: rk,
      reason: `${REVIEWED_FILE_NAME} line ${line.line}: ${line.note}`,
    }), how);
    if (line.primary.kind === "seed") reviewedPages.add(primary.id);
    outcome(added ? "link" : "already_linked", added ? line.note : `${r.id} is linked to this person already`);
  }

  // The people: a primary entry where the person or its primary link is new.
  for (const g of groups.values()) {
    const mine = personOfPrimary.get(g.primary.id);
    const primaryLink = linkOf.get(g.primary.id);
    if (primaryLink && primaryLink.person_id !== mine?.id) {
      for (const e of g.links) {
        entries.push({ ...e, cls: "hold_other_person", evidence_kind: null, evidence_ref: "",
          reason: `the primary ${g.primary.id} is linked to person ${primaryLink.person_id}` });
      }
      reviewedPages.delete(g.primary.id);
      continue;
    }
    if (!mine || !primaryLink) {
      entries.push(entry(g.key, "primary", g.primary, g.primary, {
        evidence_kind: g.how.kind,
        evidence_ref: g.how.ref,
        row_key: g.how.kind === "primary_reviewed" ? g.key : "",
        reason: mine
          ? "the person's primary link is missing"
          : g.how.kind === "primary_reviewed" ? `a new person: the row holding ${g.key}, its page by review` : `a new person: the row carrying ${g.key}`,
      }));
    }
    entries.push(...g.links);
  }
  // D7's one exception: K2's no-primary hold on a seed row the reviewed list made a page row.
  if (reviewedPages.size > 0) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]!;
      if (e.cls === "hold_no_primary" && e.seed_id && e.primary_official_id === null && reviewedPages.has(e.official_id)) entries.splice(i, 1);
    }
  }

  // An existing person under two links that gains none here.
  const linksOfPerson = new Map<string, number>();
  for (const l of input.links) linksOfPerson.set(l.person_id, (linksOfPerson.get(l.person_id) ?? 0) + 1);
  for (const p of [...input.people].sort((a, b) => byString(a.id, b.id))) {
    const n = linksOfPerson.get(p.id) ?? 0;
    if (n >= 2 || groups.has(p.primary_official_id)) continue;
    const r = rowById.get(p.primary_official_id);
    const seedOf = str(r?.source_ids?.["official_seed_id"]);
    const key = str(r?.source_ids?.["congress_gov"]) ?? (seedOf ? `seed:${seedOf}` : p.primary_official_id);
    entries.push({
      ...entry(key, "dissolve", r ?? { id: p.primary_official_id, tier: null, role_title: null, full_name: null, term_start: null, source_ids: null }, null, {}),
      primary_official_id: p.primary_official_id,
      person_id: p.id,
      reason: `${n} link${n === 1 ? "" : "s"}`,
    });
  }

  const rank = new Map(LINK_CLASSES.map((c, i) => [c, i]));
  entries.sort((a, b) => byString(a.person_key, b.person_key) || rank.get(a.cls)! - rank.get(b.cls)! || byString(a.official_id, b.official_id));
  return {
    entries,
    already_linked: already,
    single_row: single,
    mixed_claims: mixed,
    reviewed,
    wikidata_not_own: wikidataNotOwn,
    wikidata_no_primary: wikidataNoPrimary,
  };
}

export function linkClassCounts(entries: readonly PlanEntry[]): Record<LinkClass, number> {
  const counts = Object.fromEntries(LINK_CLASSES.map((c) => [c, 0])) as Record<LinkClass, number>;
  for (const e of entries) counts[e.cls]++;
  return counts;
}

/** Distinct person keys a class covers. */
export function personCount(entries: readonly PlanEntry[], cls: LinkClass): number {
  return new Set(entries.filter((e) => e.cls === cls).map((e) => e.person_key)).size;
}

// ---------------------------------------------------------------------------
// The apply's guard and the verify's invariants (pure halves)
// ---------------------------------------------------------------------------

/** The row as the apply re-reads it, under FOR UPDATE. */
export interface LiveRow {
  id: string;
  tier: string | null;
  term_start: string | null;
  source_ids: Record<string, unknown> | null;
  /** `metadata->>'source'`; K4's guard re-reads it. */
  source?: string | null;
}

/**
 * Why a manifest's link row may not be written now, or null. It re-reads what
 * the manifest saw: for K1 the tier, no bioguide and the same claims; for K2
 * the same seed id and term start and no bioguide; for the primary the
 * bioguide it was keyed on.
 *
 * A retired link (K1r: the manifest saw no claim and a retired id) re-reads,
 * D5: still `candidate`, no bioguide, still no claim, the same retired ids,
 * and `primary` (the primary's row, locked in the same transaction) still
 * authoritatively claims each of them — `retired_moved …`, `primary_released …`.
 *
 * cc-377 D8. A reviewed link (K3): no bioguide, the row still holds its row
 * key, and — `keyHolders`, the apply's count — the key is on this row alone. A
 * Wikidata link (K4): no bioguide, no FEC claim, the same `Q` in the same key
 * and the same `metadata.source`. A reviewed page row (`primary_reviewed`, a
 * `seed:` person): no bioguide and the same seed id; the apply checks that the
 * seed is on one row and that no row of the person carries a bioguide.
 */
export function linkGuardFailure(
  row: {
    cls: string; evidence_kind: string; person_key: string; claims: string; retired?: string; seed_id: string; term_start: string;
    row_key?: string; source?: string;
  },
  live: LiveRow | undefined,
  primary?: LiveRow,
  keyHolders?: number,
): string | null {
  if (!live) return "row_gone";
  const bio = str(live.source_ids?.["congress_gov"]);
  if (row.cls === "primary" && row.evidence_kind === "primary_reviewed") {
    if (bio) return `primary carries bioguide ${bio}`;
    const seed = str(live.source_ids?.["official_seed_id"]);
    return seed === row.seed_id ? null : `seed_moved ${seed ?? "(none)"}`;
  }
  if (row.cls === "primary") return bio === row.person_key ? null : `primary carries ${bio ?? "no bioguide"}, not ${row.person_key}`;
  if (bio) return `carries bioguide ${bio}`;
  if (row.evidence_kind === "reviewed" || row.evidence_kind === "feed_wikidata_id") {
    const k = parseSourceKey(row.row_key ?? "");
    if ("error" in k) return `row_key ${row.row_key ? k.error : "missing in the manifest"}`;
    if (!rowHoldsKey(live, k)) return `key_moved ${keyText(k)} is not on this row`;
    if (row.evidence_kind === "reviewed") return keyHolders !== undefined && keyHolders !== 1 ? `${keyText(k)} is on ${keyHolders} rows` : null;
    if (k.kind !== "wikidata") return `row_key ${keyText(k)} is not a wikidata key`;
    const src = str(live.source);
    if (src !== (row.source || null)) return `source_moved ${src ?? "(none)"}`;
    const now = claimsOf(live);
    return now.length ? `claims ${[...now].sort().join(",")}` : null;
  }
  if (row.evidence_kind === "feed_fec_id") {
    if (live.tier !== "candidate") return `tier_changed ${live.tier ?? "(none)"}`;
    const now = [...claimsOf(live)].sort().join(",");
    if (now !== row.claims) return `claims_moved ${now || "(none)"}`;
    if (row.claims !== "") return null;
    const was = row.retired ?? "";
    if (was === "") return "neither a claim nor a retired id in the manifest";
    const nowRetired = retiredOf(live).join(",");
    if (nowRetired !== was) return `retired_moved ${nowRetired || "(none)"}`;
    const held = new Set(primary ? claimsOf(primary) : []);
    const released = was.split(",").filter((id) => !held.has(id));
    return released.length ? `primary_released ${released.join(",")}` : null;
  }
  if (row.evidence_kind === "executive_bioguide") {
    const seed = str(live.source_ids?.["official_seed_id"]);
    if (seed !== row.seed_id) return `seed_moved ${seed ?? "(none)"}`;
    return live.term_start === row.term_start ? null : `term_start_moved ${live.term_start ?? "(none)"}`;
  }
  return `evidence_kind ${row.evidence_kind} is never written by the linker`;
}

/** A person whose primary `--apply` would refuse today (cc-365): the guard, read in advance. */
export interface PrimaryFailure {
  person_id: string;
  primary_official_id: string;
  /** The bioguide the person is keyed on: its primary link's ref, else its primary row's bioguide. */
  key: string | null;
  reason: string;
}

/**
 * The apply's two refusals of a person's primary, read in advance over what a
 * plan read (no SQL of its own): the primary row carries the person's bioguide
 * (`linkGuardFailure`, the same message), and that bioguide is on exactly one
 * row (the apply's `BIOGUIDE_COUNT_SQL`, the same message). The plan's rows
 * hold every row carrying a bioguide, so a primary that is not among them
 * carries none. The key is the primary link's `evidence_ref` (the bioguide it
 * was keyed on), so a primary whose bioguide CHANGED is caught too. A deleted
 * primary is not here: its foreign key cascades the person away, and the
 * plan's own `primary` and `link` rows say so.
 *
 * cc-377 D9: a person whose page row is linked `primary_reviewed` (a `seed:`
 * person) is read by its seed key — the ref's third token — and fails only
 * when its row no longer holds that seed, carries a bioguide, or the seed is
 * on another row too. It is never printed refused for having no bioguide.
 */
export function primaryFailures(
  people: readonly ExistingPerson[],
  links: readonly ExistingLink[],
  rows: readonly PersonRow[],
): PrimaryFailure[] {
  const rowById = new Map<string, PersonRow>();
  for (const r of rows) if (!rowById.has(r.id)) rowById.set(r.id, r);
  const onRows = new Map<string, number>();
  const seedRows = new Map<string, number>();
  for (const r of rowById.values()) {
    const b = str(r.source_ids?.["congress_gov"]);
    if (b) onRows.set(b, (onRows.get(b) ?? 0) + 1);
    const s = str(r.source_ids?.["official_seed_id"]);
    if (s) seedRows.set(s, (seedRows.get(s) ?? 0) + 1);
  }
  const primaryRef = new Map<string, string>();
  const reviewedRef = new Map<string, string>();
  for (const l of links) {
    if (l.evidence_kind === "primary_bioguide" && l.evidence_ref) primaryRef.set(`${l.person_id}\t${l.official_id}`, l.evidence_ref);
    if (l.evidence_kind === "primary_reviewed") reviewedRef.set(`${l.person_id}\t${l.official_id}`, l.evidence_ref ?? "");
  }
  const out: PrimaryFailure[] = [];
  for (const p of [...people].sort((a, b) => byString(a.id, b.id))) {
    const r = rowById.get(p.primary_official_id);
    const rev = reviewedRef.get(`${p.id}\t${p.primary_official_id}`);
    if (rev !== undefined) {
      // reviewed <date> seed:<id> <url>
      const seedKey = rev.trim().split(/\s+/)[2] ?? "";
      const k = parseSourceKey(seedKey);
      const fail = (reason: string): void => {
        out.push({ person_id: p.id, primary_official_id: p.primary_official_id, key: seedKey || null, reason });
      };
      if ("error" in k || k.kind !== "seed") { fail(`its primary_reviewed ref '${rev}' names no seed key`); continue; }
      if (!r) { fail(`its row ${p.primary_official_id} is not among the rows read (it holds no seed id now)`); continue; }
      const g = linkGuardFailure({ cls: "primary", evidence_kind: "primary_reviewed", person_key: seedKey, claims: "", seed_id: k.value, term_start: "" }, r);
      if (g) { fail(g); continue; }
      const n = seedRows.get(k.value) ?? 0;
      if (n !== 1) fail(`${seedKey} is on ${n} rows`);
      continue;
    }
    const key = primaryRef.get(`${p.id}\t${p.primary_official_id}`) ?? str(r?.source_ids?.["congress_gov"]);
    const fail = (reason: string): void => {
      out.push({ person_id: p.id, primary_official_id: p.primary_official_id, key, reason });
    };
    if (!key) {
      fail("no primary_bioguide link and the primary carries no bioguide");
      continue;
    }
    if (!r) {
      fail(`primary carries no bioguide, not ${key} (it is not among the rows read)`);
      continue;
    }
    const g = linkGuardFailure({ cls: "primary", evidence_kind: "primary_bioguide", person_key: key, claims: "", seed_id: "", term_start: "" }, r);
    if (g) {
      fail(g);
      continue;
    }
    const n = onRows.get(key) ?? 0;
    if (n !== 1) fail(`${key} is on ${n} rows`);
  }
  return out;
}

/** One link as `--verify` reads it, with its row's bioguide and its person's primary. */
export interface VerifyLink {
  person_id: string;
  official_id: string;
  evidence_kind: string;
  /** What the link records; the read-back compares it to the manifest's. */
  evidence_ref?: string;
  bioguide: string | null;
  primary_official_id: string;
}

/**
 * The four invariants (L7) over every link: a person holds at most one
 * bioguide; a non-primary link's row carries none, so no link joins a second
 * bioguide; every person's primary is one of its links, as its one primary
 * link (`primary_bioguide` or, cc-377 D9, `primary_reviewed`); no person has
 * fewer than two links. A `primary_reviewed` person holds no bioguide at all.
 * `people` is every person (one with no link at all is caught too). Returns
 * the failures.
 */
export function invariantFailures(people: readonly ExistingPerson[], links: readonly VerifyLink[]): string[] {
  const out: string[] = [];
  const of = new Map<string, VerifyLink[]>();
  for (const l of links) of.set(l.person_id, [...(of.get(l.person_id) ?? []), l]);
  for (const p of [...people].sort((a, b) => byString(a.id, b.id))) {
    const mine = of.get(p.id) ?? [];
    const bios = [...new Set(mine.map((l) => l.bioguide).filter((b): b is string => b !== null))].sort();
    if (bios.length > 1) out.push(`person ${p.id} holds ${bios.length} bioguides (${bios.join(", ")})`);
    for (const l of mine) {
      if (l.official_id !== p.primary_official_id && l.bioguide !== null) {
        out.push(`person ${p.id}: the ${l.evidence_kind} link ${l.official_id} carries bioguide ${l.bioguide}`);
      }
    }
    const pl = mine.find((l) => l.official_id === p.primary_official_id);
    const primaries = mine.filter((l) => PRIMARY_KINDS.has(l.evidence_kind));
    if (!pl) out.push(`person ${p.id}: its primary ${p.primary_official_id} is not one of its links`);
    else if (!PRIMARY_KINDS.has(pl.evidence_kind)) out.push(`person ${p.id}: its primary is linked as ${pl.evidence_kind}`);
    else if (pl.evidence_kind === "primary_reviewed" && bios.length > 0) {
      out.push(`person ${p.id}: its page row is linked primary_reviewed and it holds bioguide ${bios.join(", ")}`);
    }
    if (primaries.length > 1) out.push(`person ${p.id} has ${primaries.length} primary links (${primaries.map((l) => `${l.official_id} ${l.evidence_kind}`).join(", ")})`);
    if (mine.length < 2) out.push(`person ${p.id} has ${mine.length} link${mine.length === 1 ? "" : "s"}`);
  }
  return out;
}
