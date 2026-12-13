/**
 * FIX-1512 (cc-414, record-pages s5b) — a member's Bills tab: the measures they
 * sponsored, then the ones they cosponsored, as they are on record HERE.
 *
 * The bill-details fill stores the sponsor on bill_details.primary_sponsor_id
 * (when the source's bioguide resolves to one officials row) and one
 * proposal_cosponsors row per cosponsor that resolves. The route
 * /api/officials/[id]/bills reads both by their official indexes
 * (shadow_bill_details_primary_sponsor, proposal_cosponsors_official_id) and
 * validates with parseBillsQuery; the tab (BillsTab.tsx) prints the words
 * below. No "N of M": Congress.gov's counts are a member's whole career, ours
 * begin at the 117th Congress, and the 117th and 118th hold mostly the
 * measures that came to a recorded vote (Craig's ruling B1, 2026-12-12).
 *
 * Pure and free of next/* so the app test runner discovers it under src/.
 */

import { congressOf, ordinal } from "./official-votes";
import { recordDate } from "./proposal-detail/bill-record";

// ── The Congresses on record ─────────────────────────────────────────────────

/**
 * The first Congress whose measures this platform collects. The votes backfill
 * (packages/data/src/pipelines/congress/votes-backfill.ts, FIX-051) walks
 * 117 → 118 → 119 and nothing reads an older one, so a count "by Congress"
 * starts here. The newest Congress is never a literal: currentCongress().
 */
export const FIRST_CONGRESS_ON_RECORD = 117;

/** The Congress sitting on `now`: a Congress opens on January 3 of an odd year. */
export function currentCongress(now: Date = new Date()): number {
  // congressOf reads a valid instant; a Date always gives one.
  return congressOf(now.toISOString()) ?? FIRST_CONGRESS_ON_RECORD;
}

/** "119th Congress (2025–26)". */
export function congressName(c: number): string {
  const start = 1787 + 2 * c;
  return `${ordinal(c)} Congress (${start}–${String(start + 1).slice(2)})`;
}

// ── Bounds ───────────────────────────────────────────────────────────────────

/** view=sponsored returns at most this many rows (PostgREST's max_rows is the same 1,000). */
export const SPONSORED_CAP = 1000;
/** view=cosponsored returns this many rows a call. */
export const COSPONSORED_PAGE = 50;
/** view=summary reads cosponsored rows this many a request (max_rows)… */
export const SUMMARY_PAGE = 1000;
/** …and stops after this many requests, saying so (prod's largest member holds a few thousand). */
export const SUMMARY_MAX_PAGES = 10;

// ── The cursor ───────────────────────────────────────────────────────────────
//
// Cosponsored rows are read newest date_added first, rows with no date last,
// then by the row's id, descending. The cursor is the last row's key:
// "<date_added>_<id>", or "none_<id>" for a row with no date.

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`);
const CURSOR_RE = new RegExp(`^(?:(\\d{4})-(\\d{2})-(\\d{2})|none)_(${UUID})$`);

export type BillsCursor = { dateAdded: string | null; id: string };

const realDate = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

export function parseBillsCursor(s: string | null | undefined): BillsCursor | null {
  if (typeof s !== "string") return null;
  const m = CURSOR_RE.exec(s);
  if (!m) return null;
  const id = m[4]!;
  if (m[1] === undefined) return { dateAdded: null, id };
  if (!realDate(Number(m[1]), Number(m[2]), Number(m[3]))) return null;
  return { dateAdded: `${m[1]}-${m[2]}-${m[3]}`, id };
}

/** The cursor of a row the route read, or null when its key is not one this file writes. */
export function billsCursorOf(row: { id: string; date_added: string | null }): string | null {
  const d = row.date_added?.slice(0, 10) ?? null;
  return parseBillsCursor(`${d ?? "none"}_${row.id}`) ? `${d ?? "none"}_${row.id}` : null;
}

/**
 * The PostgREST `or=(…)` body for "after this cursor" in the order above:
 * an earlier date, or the same date and a smaller id, or no date at all; past
 * the dated rows, no date and a smaller id.
 */
export function cursorFilter(c: BillsCursor): string {
  if (c.dateAdded === null) return `and(date_added.is.null,id.lt.${c.id})`;
  return `date_added.lt.${c.dateAdded},and(date_added.eq.${c.dateAdded},id.lt.${c.id}),date_added.is.null`;
}

// ── The route's parameters ───────────────────────────────────────────────────

export type BillsView = "summary" | "sponsored" | "cosponsored";
export const BILLS_VIEWS: readonly BillsView[] = ["summary", "sponsored", "cosponsored"];

export type BillsQuery = { id: string; view: BillsView; congress: number | null; after: BillsCursor | null };

const QUERY_KEYS = ["view", "congress", "after"] as const;

/**
 * Every parameter validated; anything else is a 400 before any database call.
 * Unknown or repeated keys are refused, so a query string cannot mint uncached
 * variants of one answer. `congress` is a Congress on record (the 117th to the
 * sitting one) and only for a list; `after` only for the cosponsored list.
 */
export function parseBillsQuery(
  id: string,
  params: URLSearchParams,
  now: Date = new Date(),
): { ok: true; query: BillsQuery } | { ok: false; error: string } {
  if (!UUID_RE.test(id)) return { ok: false, error: "id must be a uuid" };
  const seen = new Set<string>();
  for (const k of params.keys()) {
    if (!(QUERY_KEYS as readonly string[]).includes(k)) return { ok: false, error: `unknown parameter: ${k}` };
    if (seen.has(k)) return { ok: false, error: `repeated parameter: ${k}` };
    seen.add(k);
  }
  const view = params.get("view");
  if (view === null) return { ok: false, error: `view is required: one of ${BILLS_VIEWS.join(", ")}` };
  if (!(BILLS_VIEWS as readonly string[]).includes(view)) {
    return { ok: false, error: `view must be one of ${BILLS_VIEWS.join(", ")}` };
  }
  const q: BillsQuery = { id, view: view as BillsView, congress: null, after: null };

  const congress = params.get("congress");
  if (congress !== null) {
    if (q.view === "summary") return { ok: false, error: "congress is for view=sponsored or view=cosponsored" };
    const hi = currentCongress(now);
    if (!/^[1-9][0-9]{0,2}$/.test(congress) || Number(congress) < FIRST_CONGRESS_ON_RECORD || Number(congress) > hi) {
      return { ok: false, error: `congress must be a number from ${FIRST_CONGRESS_ON_RECORD} to ${hi}` };
    }
    q.congress = Number(congress);
  }
  const after = params.get("after");
  if (after !== null) {
    if (q.view !== "cosponsored") return { ok: false, error: "after is for view=cosponsored" };
    q.after = parseBillsCursor(after);
    if (q.after === null) return { ok: false, error: "after is not a cursor" };
  }
  return { ok: true, query: q };
}

/** The route's query string, keys always in one order so one answer has one URL. */
export function billsQueryString(q: { view: BillsView; congress?: number | null; after?: string | null }): string {
  const p = new URLSearchParams();
  p.set("view", q.view);
  if (q.congress != null) p.set("congress", String(q.congress));
  if (q.after) p.set("after", q.after);
  return p.toString();
}

// ── Rows ─────────────────────────────────────────────────────────────────────

/** A bill_details row with its proposal (the sponsored read). */
export type RawSponsored = {
  proposal_id: string;
  bill_number: string | null;
  congress_number: number | null;
  proposals: { id: string; title: string | null; introduced_at: string | null; status: string | null } | null;
};

/** A proposal_cosponsors row with its proposal and the proposal's bill_details (the cosponsored read). */
export type RawCosponsored = {
  id: string;
  proposal_id: string;
  is_original_cosponsor: boolean | null;
  date_added: string | null;
  date_withdrawn: string | null;
  proposals: {
    id: string;
    title: string | null;
    introduced_at: string | null;
    status: string | null;
    bill_details: { bill_number: string | null; congress_number: number | null } | null;
  } | null;
};

export type BillRow = {
  proposal_id: string;
  bill_number: string | null;
  congress_number: number | null;
  /** proposals.title — a list keeps the stored title (cc-332), never the short title. */
  title: string;
  introduced_at: string | null;
  status: string | null;
};

export type CosponsoredRow = BillRow & {
  is_original_cosponsor: boolean;
  date_added: string | null;
  date_withdrawn: string | null;
};

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

export function sponsoredRow(r: RawSponsored): BillRow {
  const number = text(r.bill_number);
  return {
    proposal_id: r.proposal_id,
    bill_number: number,
    congress_number: r.congress_number ?? null,
    title: text(r.proposals?.title) ?? number ?? "Untitled measure",
    introduced_at: r.proposals?.introduced_at ?? null,
    status: r.proposals?.status ?? null,
  };
}

export function cosponsoredRow(r: RawCosponsored): CosponsoredRow {
  const bd = r.proposals?.bill_details ?? null;
  const number = text(bd?.bill_number);
  return {
    proposal_id: r.proposal_id,
    bill_number: number,
    congress_number: bd?.congress_number ?? null,
    title: text(r.proposals?.title) ?? number ?? "Untitled measure",
    introduced_at: r.proposals?.introduced_at ?? null,
    status: r.proposals?.status ?? null,
    is_original_cosponsor: r.is_original_cosponsor === true,
    date_added: r.date_added ?? null,
    date_withdrawn: r.date_withdrawn ?? null,
  };
}

// ── The summary ──────────────────────────────────────────────────────────────

export type CongressCount = {
  congress: number;
  sponsored: number;
  /** Cosponsorships still standing (withdrawn excluded). */
  cosponsored: number;
  /** Cosponsorships withdrawn: listed, and marked, in the cosponsored list. */
  withdrawn: number;
};

export type BillsSummary = {
  first_congress: number;
  current_congress: number;
  /** Newest first, every Congress from the sitting one back to the first on record. */
  congresses: CongressCount[];
  sponsored: number;
  cosponsored: number;
  withdrawn: number;
  /** True when a read stopped at its bound, so a count is a floor. */
  capped: boolean;
};

/** Per-Congress counts from the rows the summary read. */
export function buildBillsSummary(o: {
  sponsored: Array<{ congress_number: number | null }>;
  cosponsored: Array<{ congress_number: number | null; withdrawn: boolean }>;
  current: number;
  capped: boolean;
}): BillsSummary {
  const by = new Map<number, CongressCount>();
  const at = (c: number) => {
    let e = by.get(c);
    if (!e) by.set(c, (e = { congress: c, sponsored: 0, cosponsored: 0, withdrawn: 0 }));
    return e;
  };
  let hi = o.current;
  for (let c = o.current; c >= FIRST_CONGRESS_ON_RECORD; c--) at(c);
  let sponsored = 0;
  let cosponsored = 0;
  let withdrawn = 0;
  for (const r of o.sponsored) {
    if (r.congress_number == null) continue;
    at(r.congress_number).sponsored++;
    hi = Math.max(hi, r.congress_number);
    sponsored++;
  }
  for (const r of o.cosponsored) {
    if (r.congress_number == null) continue;
    const e = at(r.congress_number);
    if (r.withdrawn) {
      e.withdrawn++;
      withdrawn++;
    } else {
      e.cosponsored++;
      cosponsored++;
    }
    hi = Math.max(hi, r.congress_number);
  }
  return {
    first_congress: FIRST_CONGRESS_ON_RECORD,
    current_congress: o.current,
    congresses: [...by.values()].sort((a, b) => b.congress - a.congress),
    sponsored,
    cosponsored,
    withdrawn,
    capped: o.capped,
  };
}

// ── The tab's words ──────────────────────────────────────────────────────────

/** The member's own page on Congress.gov, from their bioguide id; null for anything else. */
export function congressGovMemberUrl(bioguide: string | null | undefined): string | null {
  const b = text(bioguide);
  return b && /^[A-Z][0-9]{6}$/.test(b) ? `https://www.congress.gov/member/${b}` : null;
}

/**
 * What "on record here" is, as the congress pipelines make it true: the votes
 * path mints a proposal for every measure a roll call names, from the 117th on
 * (votes.ts, votes-backfill.ts); its first step reads Congress.gov's 50 most
 * recently updated bills and joint resolutions of each kind (hr, s, hjres,
 * sjres) — nightly for the sitting Congress, once per backfilled one.
 */
export const ON_RECORD_SENTENCE =
  `Bills and resolutions that came to a recorded vote in the House or Senate from the ` +
  `${ordinal(FIRST_CONGRESS_ON_RECORD)} Congress (${1787 + 2 * FIRST_CONGRESS_ON_RECORD}) on, and the bills ` +
  `and joint resolutions read from Congress.gov's lists of recently updated measures.`;

export const EMPTY_SENTENCE = "No sponsored or cosponsored measures on record here.";

/** The Congress filter: All, then each Congress that holds a row, newest first, with its count. */
export function congressFilterOptions(s: BillsSummary | null): Array<{ value: number; label: string; count: number }> {
  if (!s) return [];
  return s.congresses
    .map((c) => ({ value: c.congress, count: c.sponsored + c.cosponsored + c.withdrawn }))
    .filter((c) => c.count > 0)
    .map((c) => ({ ...c, label: `${congressName(c.value)} · ${c.count.toLocaleString("en-US")}` }));
}

/** The counts the two headings print, for the Congress picked (null: all). */
export function sectionCounts(
  s: BillsSummary,
  congress: number | null,
): { sponsored: number; cosponsored: number; withdrawn: number } {
  if (congress === null) return { sponsored: s.sponsored, cosponsored: s.cosponsored, withdrawn: s.withdrawn };
  const c = s.congresses.find((x) => x.congress === congress);
  return { sponsored: c?.sponsored ?? 0, cosponsored: c?.cosponsored ?? 0, withdrawn: c?.withdrawn ?? 0 };
}

/** "and 2 withdrawn, marked below"; null when none were. */
export function withdrawnNote(withdrawn: number): string | null {
  return withdrawn > 0 ? `and ${withdrawn.toLocaleString("en-US")} withdrawn, marked below` : null;
}

/** "Withdrew March 4, 2025"; "Withdrew" when the date is not one. */
export function withdrewLabel(dateWithdrawn: string | null | undefined): string {
  const d = recordDate(dateWithdrawn);
  return d ? `Withdrew ${d}` : "Withdrew";
}

/** "Mar 4, 2025" from a stored date, read in UTC; null when it is not one. */
export function shortDate(iso: string | null | undefined): string | null {
  const t = text(iso);
  if (!t || !/^\d{4}-\d{2}-\d{2}/.test(t)) return null;
  const d = new Date(`${t.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** The proposal status as the proposals list words it (ProposalCard's STATUS_BADGE). */
const STATUS_WORDS: Record<string, string> = {
  introduced: "Introduced",
  in_committee: "In Committee",
  passed_committee: "Passed Committee",
  floor_vote: "Floor Vote",
  passed_chamber: "Passed Chamber",
  passed_both_chambers: "Passed Both",
  signed: "Signed",
  vetoed: "Vetoed",
  veto_overridden: "Veto Overridden",
  enacted: "Enacted",
  failed: "Failed",
  withdrawn: "Withdrawn",
  tabled: "Tabled",
};

export function statusWord(status: string | null | undefined): string | null {
  if (!status) return null;
  return STATUS_WORDS[status] ?? status.replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase());
}

/** "Showing 50 of 1,240" over the cosponsored list; the whole count includes the withdrawn rows. */
export function shownLine(shown: number, total: number): string | null {
  if (total <= 0 || shown >= total) return null;
  return `Showing ${shown.toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;
}
