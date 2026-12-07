/**
 * FIX-1487 (cc-375 T1–T6) — a member of Congress's `officials.term_start` and
 * `term_end`, from the congress-legislators feeds.
 *
 * WHY. `officials.ts` wrote `term_start` as Jan 3 of Congress.gov's year-only
 * `startYear` and `term_end` as the literal 2027-01-03 for every Representative,
 * and nothing re-dated a member who left: a promoted former row held its LAST
 * term's dates (FIX-1464), and a row the nightly reconciled held the dates it
 * had while sitting, so Lindsey Graham's former Senate row read "→ present".
 *
 * T1 THE MEANING (Craig, 12-05). For a row carrying a bioguide that is a
 * Senator or a Representative, `term_start` is the first day of the member's
 * unbroken service in the chamber the row holds ("in this chamber since"), and
 * `term_end` is the day that service ended, for a member who has left.
 *
 * T2 THE RULE (`chamberRun`). The member's feed terms of the row's chamber,
 * ordered by start: take the last, and walk back while the term before ends no
 * more than RUN_GAP_DAYS before the next one starts. The run's first term gives
 * the start; its last term gives the end. No term of that chamber gives nothing.
 *
 * T3 A SITTING MEMBER (`sittingTermDates`): the run's start; a Representative
 * the run's end, a senator null (not ruled on; FIX-1487's out-of-scope line).
 *
 * T4 NO FEED, NO WRITE. The feeds load once a run under one bound and never
 * throw (`loadTermFeeds`). Without them, or for a member they do not list with
 * a term of the row's chamber, an update sends neither column.
 *
 * T5 A DEPARTED MEMBER (`planDeparted`): every inactive bioguide row by T2; a
 * feed end after the run's day is not written (the end is null and the row is
 * named). Only a row whose dates differ is written.
 *
 * Pure but for `loadTermFeeds` (two GETs, bounded by one AbortSignal).
 */

import type { FeedMember, FeedTerm } from "./former-members";
import { loadSenateKeyFeeds, type SenateKeyFeeds } from "./senate-key";

/** T2: two terms are one run when the earlier ends no more than this many days before the later starts. */
export const RUN_GAP_DAYS = 31;

/** T4: both feed GETs, both attempts, share one bound (the Senate key's). */
export const TERM_FEEDS_TIMEOUT_MS = 60_000;

/** T4: how many kept / named rows the sync row lists. */
export const NAMED_KEPT = 20;

export type Chamber = "sen" | "rep";

export interface TermRun {
  /** YYYY-MM-DD: the first term of the run's start. */
  start: string;
  /** YYYY-MM-DD: the last term's end. */
  end: string;
  /** How many feed terms the run spans. */
  terms: number;
}

const DAY_MS = 86_400_000;

/** Whole days from `a` to `b` (YYYY-MM-DD, UTC). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/** The chamber a row's role holds, or null for any other role. */
export function chamberOfRole(roleTitle: string | null | undefined): Chamber | null {
  return roleTitle === "Senator" ? "sen" : roleTitle === "Representative" ? "rep" : null;
}

/** T2 — the member's last unbroken run of terms in `chamber`, or null. Pure. */
export function chamberRun(terms: readonly FeedTerm[], chamber: Chamber): TermRun | null {
  const own = terms
    .filter((t) => t.type === chamber)
    .slice()
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  if (own.length === 0) return null;
  let first = own.length - 1;
  while (first > 0 && daysBetween(own[first - 1]!.end, own[first]!.start) <= RUN_GAP_DAYS) first -= 1;
  return { start: own[first]!.start, end: own[own.length - 1]!.end, terms: own.length - first };
}

// ---------------------------------------------------------------------------
// The feeds, as one index
// ---------------------------------------------------------------------------

export interface TermFeedRef {
  url: string;
  last_modified: string | null;
  listings: number;
}

export interface TermIndex {
  /** bioguide → the member; the current file wins over the historical one. */
  byBioguide: ReadonlyMap<string, FeedMember>;
  feeds: { current: TermFeedRef; historical: TermFeedRef };
}

/** Both parsed files as one index. Pure. */
export function buildTermIndex(feeds: SenateKeyFeeds): TermIndex {
  const byBioguide = new Map<string, FeedMember>();
  for (const m of feeds.historical.listings) byBioguide.set(m.bioguide, m);
  for (const m of feeds.current.listings) byBioguide.set(m.bioguide, m);
  const ref = (f: SenateKeyFeeds["current"]): TermFeedRef => ({ url: f.ref.url, last_modified: f.ref.last_modified, listings: f.listings.length });
  return { byBioguide, feeds: { current: ref(feeds.current), historical: ref(feeds.historical) } };
}

export interface TermFeedsRun {
  /** The index, or null: the run writes no term date from the feed. */
  index: TermIndex | null;
  mode: "feed" | "stored";
  /** Why the run is `stored`, or null. */
  reason: string | null;
  ms: number;
}

/**
 * T4 — the run's feeds: two GETs under one bound, through the tree's fetch and
 * floors. Never throws: a failed or timed-out GET is a `stored` run with the reason.
 */
export async function loadTermFeeds(
  deps: { loadFeeds?: (signal: AbortSignal) => Promise<SenateKeyFeeds>; timeoutMs?: number } = {},
): Promise<TermFeedsRun> {
  const t0 = Date.now();
  const timeoutMs = deps.timeoutMs ?? TERM_FEEDS_TIMEOUT_MS;
  try {
    const feeds = await (deps.loadFeeds ?? loadSenateKeyFeeds)(AbortSignal.timeout(timeoutMs));
    return { index: buildTermIndex(feeds), mode: "feed", reason: null, ms: Date.now() - t0 };
  } catch (err) {
    const msg = err instanceof Error
      ? `${err.name === "TimeoutError" || err.name === "AbortError" ? `no answer in ${timeoutMs / 1000} s: ` : ""}${err.message}`
      : String(err);
    return { index: null, mode: "stored", reason: `feeds: ${msg}`.slice(0, 240), ms: Date.now() - t0 };
  }
}

// ---------------------------------------------------------------------------
// T3 — a sitting member
// ---------------------------------------------------------------------------

export type KeptWhy = "no_feed" | "not_in_feed" | "no_chamber_term";

export type SittingDates =
  | { kind: "feed"; term_start: string; term_end: string | null; run: TermRun }
  | { kind: "kept"; why: KeptWhy };

/** T3 — a sitting member's two dates from the feed, or why there are none. Pure. */
export function sittingTermDates(bioguide: string, chamber: Chamber, index: TermIndex | null): SittingDates {
  if (!index) return { kind: "kept", why: "no_feed" };
  const m = index.byBioguide.get(bioguide);
  if (!m) return { kind: "kept", why: "not_in_feed" };
  const run = chamberRun(m.terms, chamber);
  if (!run) return { kind: "kept", why: "no_chamber_term" };
  return { kind: "feed", term_start: run.start, term_end: chamber === "sen" ? null : run.end, run };
}

/**
 * T3 / T4 — the two columns of the main loop's payload. An update with no feed
 * dates sends neither column (the FIX-755 pattern). An insert with none falls
 * back to Jan 3 of Congress.gov's year with a null end.
 */
export function termPayload(
  dates: SittingDates,
  op: "insert" | "update",
  startYear: number | string | null | undefined,
): { term_start?: string | null; term_end?: string | null } {
  if (dates.kind === "feed") return { term_start: dates.term_start, term_end: dates.term_end };
  if (op === "update") return {};
  return { term_start: startYear ? `${startYear}-01-03` : null, term_end: null };
}

// ---------------------------------------------------------------------------
// The rows (T5 and the dry run read the same shape)
// ---------------------------------------------------------------------------

export interface TermRow {
  id: string;
  bioguide: string;
  full_name: string | null;
  role_title: string | null;
  is_active: boolean;
  /** YYYY-MM-DD or null. */
  term_start: string | null;
  term_end: string | null;
}

// ---------------------------------------------------------------------------
// T3 as a plan over the stored rows (the dry run's sitting half)
// ---------------------------------------------------------------------------

export type SittingClass = "write" | "same" | KeptWhy | "not_member_role";

export const SITTING_CLASSES: readonly SittingClass[] = ["write", "same", "not_in_feed", "no_chamber_term", "not_member_role"];

export interface SittingEntry {
  row: TermRow;
  cls: SittingClass;
  term_start: string | null;
  term_end: string | null;
}

/**
 * T3 over every ACTIVE bioguide row, by the row's role. The nightly decides by
 * Congress.gov's list and chamber instead; after a night they are the same
 * rows. A `kept` member keeps its stored dates. Pure.
 */
export function planSitting(rows: readonly TermRow[], index: TermIndex): SittingEntry[] {
  return rows
    .filter((r) => r.is_active)
    .map((row): SittingEntry => {
      const chamber = chamberOfRole(row.role_title);
      if (!chamber) return { row, cls: "not_member_role", term_start: row.term_start, term_end: row.term_end };
      const d = sittingTermDates(row.bioguide, chamber, index);
      if (d.kind === "kept") return { row, cls: d.why, term_start: row.term_start, term_end: row.term_end };
      const same = row.term_start === d.term_start && row.term_end === d.term_end;
      return { row, cls: same ? "same" : "write", term_start: d.term_start, term_end: d.term_end };
    })
    .sort((a, b) => (a.row.bioguide < b.row.bioguide ? -1 : a.row.bioguide > b.row.bioguide ? 1 : a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0));
}

export function sittingCounts(plan: readonly SittingEntry[]): Record<SittingClass, number> {
  const out = Object.fromEntries(SITTING_CLASSES.map((c) => [c, 0])) as Record<SittingClass, number>;
  for (const e of plan) out[e.cls] += 1;
  return out;
}

/** How far a start moves, in the report's bands. */
export type ShiftBand = "0" | "1-7" | "8-31" | "32-365" | ">365" | "set" | "cleared";

export function shiftBand(before: string | null, after: string | null): ShiftBand {
  if (before === after) return "0";
  if (before === null) return "set";
  if (after === null) return "cleared";
  const d = Math.abs(daysBetween(before, after));
  return d === 0 ? "0" : d <= 7 ? "1-7" : d <= 31 ? "8-31" : d <= 365 ? "32-365" : ">365";
}

// ---------------------------------------------------------------------------
// T5 — a departed member
// ---------------------------------------------------------------------------

export type DepartedClass =
  | "write"          // the dates differ: written
  | "write_future"   // the dates differ and the feed's end is after the run's day: written with a null end, named
  | "same"           // already the feed's dates (a future end already null counts here too)
  | "not_in_feed"    // the feeds do not list the bioguide: nothing written, named
  | "no_chamber_term" // listed, with no term of the row's chamber: nothing written, named
  | "not_member_role"; // not a Senator or Representative: outside T1, nothing written

export const DEPARTED_CLASSES: readonly DepartedClass[] = [
  "write", "write_future", "same", "not_in_feed", "no_chamber_term", "not_member_role",
];

export interface DepartedEntry {
  row: TermRow;
  cls: DepartedClass;
  /** The dates to write, for `write` / `write_future`; otherwise the stored ones. */
  term_start: string | null;
  term_end: string | null;
  /** The feed's end when it is after the run's day (`write_future`, or `same` with a held-back end). */
  future_end: string | null;
}

/** T5 — one inactive row. `today` is the run's day, YYYY-MM-DD. Pure. */
export function departedEntry(row: TermRow, index: TermIndex, today: string): DepartedEntry {
  const keep = (cls: DepartedClass): DepartedEntry => ({ row, cls, term_start: row.term_start, term_end: row.term_end, future_end: null });
  const chamber = chamberOfRole(row.role_title);
  if (!chamber) return keep("not_member_role");
  const m = index.byBioguide.get(row.bioguide);
  if (!m) return keep("not_in_feed");
  const run = chamberRun(m.terms, chamber);
  if (!run) return keep("no_chamber_term");
  const future = run.end > today;
  const term_start = run.start;
  const term_end = future ? null : run.end;
  const same = row.term_start === term_start && row.term_end === term_end;
  return {
    row,
    cls: same ? "same" : future ? "write_future" : "write",
    term_start,
    term_end,
    future_end: future ? run.end : null,
  };
}

/** T5 — every inactive bioguide row (active rows are the main loop's). Pure. */
export function planDeparted(rows: readonly TermRow[], index: TermIndex, today: string): DepartedEntry[] {
  return rows
    .filter((r) => !r.is_active)
    .map((r) => departedEntry(r, index, today))
    .sort((a, b) => (a.row.bioguide < b.row.bioguide ? -1 : a.row.bioguide > b.row.bioguide ? 1 : a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0));
}

export function departedCounts(plan: readonly DepartedEntry[]): Record<DepartedClass, number> {
  const out = Object.fromEntries(DEPARTED_CLASSES.map((c) => [c, 0])) as Record<DepartedClass, number>;
  for (const e of plan) out[e.cls] += 1;
  return out;
}

/** The entries T5 writes. */
export function departedWrites(plan: readonly DepartedEntry[]): DepartedEntry[] {
  return plan.filter((e) => e.cls === "write" || e.cls === "write_future");
}

// ---------------------------------------------------------------------------
// The run's tally: the sync row's one block (T4)
// ---------------------------------------------------------------------------

export interface TermTally {
  run: TermFeedsRun;
  /** Sitting rows whose two dates came from the feed (an update or an insert). */
  set: number;
  /** Updates that sent neither column, by why; the first NAMED_KEPT named. */
  kept: Record<KeptWhy, number>;
  keptNamed: string[];
  /** Inserts that fell back to Congress.gov's year with a null end, named. */
  insertedYearOnly: string[];
}

export function newTermTally(run: TermFeedsRun): TermTally {
  return { run, set: 0, kept: { no_feed: 0, not_in_feed: 0, no_chamber_term: 0 }, keptNamed: [], insertedYearOnly: [] };
}

/** Count one sitting member of the main loop. */
export function tallySitting(t: TermTally, label: string, dates: SittingDates, op: "insert" | "update"): void {
  if (dates.kind === "feed") {
    t.set += 1;
    return;
  }
  if (op === "insert") {
    t.insertedYearOnly.push(`${label} (${dates.why})`);
    return;
  }
  t.kept[dates.why] += 1;
  // A failed load keeps every row; the mode and the reason already say why.
  if (dates.why !== "no_feed" && t.keptNamed.length < NAMED_KEPT) t.keptNamed.push(`${label} (${dates.why})`);
}

/** What T5's step did this run. */
export interface DepartedResult {
  /** `skipped`: no feed this run; `failed`: the read threw (the step is non-fatal). */
  mode: "ran" | "skipped" | "failed";
  reason: string | null;
  read: number;
  counts: Record<DepartedClass, number> | null;
  written: number;
  write_failed: number;
  /** Rows whose feed end is after the run's day: their end is null (T5). */
  future_end_held: string[];
  not_in_feed: string[];
  no_chamber_term: string[];
}

/** The sync row's `term_dates` block. Pure. */
export function termDatesMetadata(t: TermTally, departed: DepartedResult | null): Record<string, unknown> {
  const idx = t.run.index;
  const keptTotal = t.kept.no_feed + t.kept.not_in_feed + t.kept.no_chamber_term;
  return {
    term_dates: {
      mode: t.run.mode,
      reason: t.run.reason,
      ms: t.run.ms,
      feeds_last_modified: idx ? { current: idx.feeds.current.last_modified, historical: idx.feeds.historical.last_modified } : null,
      set_from_feed: t.set,
      kept_as_stored: keptTotal,
      kept_by_why: t.kept,
      kept_named: t.keptNamed,
      inserted_year_only: t.insertedYearOnly.slice(0, NAMED_KEPT),
      inserted_year_only_count: t.insertedYearOnly.length,
      departed,
    },
  };
}

/** The run's sitting half, in one log line. */
export function termDatesLine(t: TermTally): string {
  if (t.run.mode === "stored") {
    return `  ⚠ FIX-1487: term dates kept as stored this run — ${t.run.reason} (${t.run.ms} ms)`;
  }
  const kept = t.kept.not_in_feed + t.kept.no_chamber_term;
  const lm = t.run.index ? ` · feeds Last-Modified ${t.run.index.feeds.current.last_modified ?? "?"}` : "";
  return `  FIX-1487: term dates from the feed — ${t.set} set, ${kept} kept as stored${t.insertedYearOnly.length ? `, ${t.insertedYearOnly.length} inserted year-only` : ""}${lm} (${t.run.ms} ms)` +
    (t.keptNamed.length ? `\n      kept: ${t.keptNamed.join("; ")}` : "");
}

/** How a row is named on the sync row and in the log. */
export function rowLabel(r: { bioguide: string; full_name: string | null }): string {
  return `${r.bioguide} ${r.full_name ?? "(no name)"}`;
}

/** YYYY-MM-DD of an instant, UTC. */
export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}
