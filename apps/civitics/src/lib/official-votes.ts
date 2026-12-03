/**
 * FIX-1449 (cc-325 D2–D4) — the words the officials page prints about votes.
 *
 * get_official_page (20261126001000) returns the official's last 500 votes,
 * newest first, each with its roll's `vote_question`, `chamber` and
 * `roll_class` (vote_roll_class: 'final' | 'advance' | 'other'). The body
 * before it returned 500 votes in NO order and none of those keys, so:
 *   - the breakdown says what it counts: "Last 500 votes", never "all" — the
 *     rows are a window, even when the window happens to hold every vote;
 *   - against the old body (no `voted_at` on a row) the caption says "a sample",
 *     because an unordered 500 is not the last 500;
 *   - a key the old body lacks reads as absent, never as a zero: no class line,
 *     no class word, no issue bars.
 * Procedural is the roll's class, never a pattern on the bill's title.
 *
 * Pure and free of next/* so the app test runner discovers it under src/.
 */

export type OfficialVoteRow = {
  vote: string;
  voted_at?: string | null;
  roll_call_id?: string | null;
  vote_question?: string | null;
  chamber?: string | null;
  roll_class?: string | null;
};

export type VoteBreakdown = {
  yes: number;
  no: number;
  abstain: number;
  total: number;
  /** "Last 500 votes" / "A sample of 500 votes"; null when there are no rows. */
  caption: string | null;
  /** "312 on passage · 101 to advance · 87 procedural"; null when the rows carry no class. */
  classes: string | null;
};

const has = (r: object, k: string) => Object.prototype.hasOwnProperty.call(r, k);
const n = (v: number) => v.toLocaleString("en-US");

/** Rows from the FIX-1449 body are ordered newest first; the old body's were not. */
const ordered = (rows: OfficialVoteRow[]) => rows.length > 0 && rows.every((r) => has(r, "voted_at"));
const classed = (rows: OfficialVoteRow[]) => rows.length > 0 && rows.every((r) => has(r, "roll_class"));

/** A class this page does not know reads as procedural (as on the proposal page). */
export function voteClass(rollClass: string | null | undefined): "final" | "advance" | "other" | null {
  if (rollClass == null) return null;
  return rollClass === "final" || rollClass === "advance" ? rollClass : "other";
}

/** What the breakdown counts. Never "all": the rows are a window of at most 500. */
export function breakdownCaption(rows: OfficialVoteRow[]): string | null {
  if (rows.length === 0) return null;
  const noun = rows.length === 1 ? "vote" : "votes";
  return ordered(rows) ? `Last ${n(rows.length)} ${noun}` : `A sample of ${n(rows.length)} ${noun}`;
}

/** "N on passage · N to advance · N procedural", from each row's roll class. */
export function breakdownClasses(rows: OfficialVoteRow[]): string | null {
  if (!classed(rows)) return null;
  let final = 0;
  let advance = 0;
  let other = 0;
  for (const r of rows) {
    const c = voteClass(r.roll_class);
    if (c === "final") final++;
    else if (c === "advance") advance++;
    else other++;
  }
  return `${n(final)} on passage · ${n(advance)} to advance · ${n(other)} procedural`;
}

/** The Votes tab's breakdown: the three cast boxes, the caption and the class line. */
export function officialVoteBreakdown(rows: OfficialVoteRow[]): VoteBreakdown {
  let yes = 0;
  let no = 0;
  let abstain = 0;
  for (const r of rows) {
    if (r.vote === "yes" || r.vote === "paired_yes") yes++;
    else if (r.vote === "no" || r.vote === "paired_no") no++;
    else if (r.vote === "abstain" || r.vote === "not_voting" || r.vote === "present") abstain++;
  }
  return { yes, no, abstain, total: rows.length, caption: breakdownCaption(rows), classes: breakdownClasses(rows) };
}

// ── The issue bars ───────────────────────────────────────────────────────────

/** The issue bars count only votes on passage (roll_class 'final'). Unclassed rows count for nothing. */
export function passageVotes<T extends OfficialVoteRow>(rows: T[]): T[] {
  return rows.filter((r) => r.roll_class === "final");
}

/** The issue bars' caption; null when the rows carry no class or no order (no bars are drawn). */
export function issueCaption(rows: OfficialVoteRow[]): string | null {
  if (!classed(rows) || !ordered(rows)) return null;
  return `On passage votes among the last ${n(rows.length)}`;
}

// ── One vote row ─────────────────────────────────────────────────────────────

export type VoteRowLine = {
  /** The proposal's title, else the roll's question, else "Recorded vote". */
  title: string;
  /** "<question> · <chamber>" under the title; the question is left out when it IS the title. */
  detail: string | null;
  /** "to advance" / "procedural" for a roll that is not a final vote; null for final or unknown. */
  classWord: string | null;
};

export function voteRowLine(v: {
  title?: string | null;
  vote_question?: string | null;
  chamber?: string | null;
  roll_class?: string | null;
}): VoteRowLine {
  const title = v.title?.trim() || null;
  const question = v.vote_question?.trim() || null;
  const chamber = v.chamber?.trim() || null;
  const detail = [title ? question : null, chamber].filter(Boolean).join(" · ");
  const c = voteClass(v.roll_class);
  return {
    title: title ?? question ?? "Recorded vote",
    detail: detail || null,
    classWord: c === "advance" ? "to advance" : c === "other" ? "procedural" : null,
  };
}

// ── FIX-1482 (cc-355): the whole record, paged and filtered ──────────────────
//
// public.official_votes_page (20261203000000) reads one official's votes in the
// page's order, 50 a call, or under a filter at most 500 examined a call. The
// route /api/officials/[id]/votes validates with parseVotesQuery and forwards.
// Everything here is pure so both the route and the tab use one definition.

/** How they voted, as the filter and the badge name it (V3, V10). */
export type CastFilter = "yea" | "nay" | "present" | "not_voting";
export const CAST_FILTERS: readonly CastFilter[] = ["yea", "nay", "present", "not_voting"];
export const CAST_LABELS: Record<CastFilter, string> = {
  yea: "Yea",
  nay: "Nay",
  present: "Present",
  not_voting: "Not voting",
};

/** The stored casts each filter value covers: the function's own grouping (V3). */
const CAST_OF: Record<string, CastFilter> = {
  yes: "yea",
  paired_yes: "yea",
  no: "nay",
  paired_no: "nay",
  present: "present",
  not_voting: "not_voting",
  abstain: "not_voting",
};

/** The filter a stored cast falls under; null for a value the schema does not allow. */
export function castKind(vote: string): CastFilter | null {
  return CAST_OF[vote] ?? null;
}

/** The badge's word: Yea, Nay, Present or Not voting. Never "ABS". */
export function castWord(vote: string): string {
  const k = castKind(vote);
  return k ? CAST_LABELS[k] : vote;
}

/** Kind of vote: the roll class, worded as the breakdown words it. */
export type VoteKind = "final" | "advance" | "other";
export const VOTE_KINDS: readonly VoteKind[] = ["final", "advance", "other"];
export const KIND_LABELS: Record<VoteKind, string> = {
  final: "On passage",
  advance: "To advance",
  other: "Procedural",
};

export type Chamber = "House" | "Senate";
export const CHAMBERS: readonly Chamber[] = ["House", "Senate"];

export type VotesFilters = {
  congress: number | null;
  cast: CastFilter | null;
  kind: VoteKind | null;
  chamber: Chamber | null;
};
export const NO_FILTERS: VotesFilters = { congress: null, cast: null, kind: null, chamber: null };

export const isFiltered = (f: VotesFilters) =>
  f.congress !== null || f.cast !== null || f.kind !== null || f.chamber !== null;

// ── The cursor (V2) ──────────────────────────────────────────────────────────

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_RE = new RegExp(`^${UUID}$`);
/** <voted_at, UTC>Z_<roll number or -1>_<vote id>: the key of the last vote examined. */
const CURSOR_RE = new RegExp(
  `^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.\\d{1,6})?Z_(-1|0|[1-9]\\d{0,17})_(${UUID})$`,
);

/** The cursor if it has the shape the function writes, else null. */
export function parseCursor(s: string | null | undefined): string | null {
  if (typeof s !== "string") return null;
  const m = CURSOR_RE.exec(s);
  if (!m) return null;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number) as [number, number, number, number, number, number];
  const t = new Date(Date.UTC(y, mo - 1, d, h, mi, se));
  // A real instant: no Feb 30, no hour 25.
  if (
    t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d ||
    t.getUTCHours() !== h || t.getUTCMinutes() !== mi || t.getUTCSeconds() !== se
  ) {
    return null;
  }
  return s;
}

/** The roll's trailing number, or -1: the function's second sort key. */
export function rollNumber(rollCallId: string | null | undefined): string {
  const m = /([0-9]+)$/.exec(rollCallId ?? "");
  return m ? m[1]!.replace(/^0+(?=\d)/, "") : "-1";
}

/**
 * The cursor for a row the client already holds (the page's 100th): the same
 * key the function writes. voted_at keeps its own digits when it is UTC (the
 * page's rows carry "+00:00"); any other offset goes through Date.
 */
export function cursorOf(row: { id: string; voted_at?: string | null; roll_call_id?: string | null }): string | null {
  if (!row.voted_at || !UUID_RE.test(row.id)) return null;
  const utc = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?)(?:Z|\+00(?::?00)?)$/.exec(row.voted_at);
  let at: string;
  if (utc) {
    at = `${utc[1]}T${utc[2]}Z`;
  } else {
    const t = new Date(row.voted_at);
    if (Number.isNaN(t.getTime())) return null;
    at = t.toISOString();
  }
  return parseCursor(`${at}_${rollNumber(row.roll_call_id)}_${row.id}`);
}

// ── The route's parameters (V7) ──────────────────────────────────────────────

export type VotesQuery = VotesFilters & { id: string; after: string | null; span: boolean };

const QUERY_KEYS = ["after", "congress", "cast", "kind", "chamber", "span"] as const;

/**
 * Every parameter validated; anything else is a refusal the route answers with
 * a 400 before any database call. Unknown or repeated keys are refused too, so
 * a query string cannot mint uncached variants of one answer.
 */
export function parseVotesQuery(
  id: string,
  params: URLSearchParams,
): { ok: true; query: VotesQuery } | { ok: false; error: string } {
  if (!UUID_RE.test(id)) return { ok: false, error: "id must be a uuid" };
  const seen = new Set<string>();
  for (const k of params.keys()) {
    if (!(QUERY_KEYS as readonly string[]).includes(k)) return { ok: false, error: `unknown parameter: ${k}` };
    if (seen.has(k)) return { ok: false, error: `repeated parameter: ${k}` };
    seen.add(k);
  }
  const q: VotesQuery = { id, after: null, span: false, ...NO_FILTERS };
  const after = params.get("after");
  if (after !== null) {
    q.after = parseCursor(after);
    if (q.after === null) return { ok: false, error: "after is not a cursor" };
  }
  const congress = params.get("congress");
  if (congress !== null) {
    if (!/^[1-9][0-9]{0,2}$/.test(congress)) return { ok: false, error: "congress must be a number from 1 to 999" };
    q.congress = Number(congress);
  }
  const cast = params.get("cast");
  if (cast !== null) {
    if (!(CAST_FILTERS as readonly string[]).includes(cast)) return { ok: false, error: `cast must be one of ${CAST_FILTERS.join(", ")}` };
    q.cast = cast as CastFilter;
  }
  const kind = params.get("kind");
  if (kind !== null) {
    if (!(VOTE_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `kind must be one of ${VOTE_KINDS.join(", ")}` };
    q.kind = kind as VoteKind;
  }
  const chamber = params.get("chamber");
  if (chamber !== null) {
    if (!(CHAMBERS as readonly string[]).includes(chamber)) return { ok: false, error: `chamber must be one of ${CHAMBERS.join(", ")}` };
    q.chamber = chamber as Chamber;
  }
  const span = params.get("span");
  if (span !== null) {
    if (span !== "1") return { ok: false, error: "span must be 1" };
    q.span = true;
  }
  return { ok: true, query: q };
}

/** The route's query string, keys always in one order so one answer has one URL. */
export function votesQueryString(q: Omit<VotesQuery, "id">): string {
  const p = new URLSearchParams();
  if (q.after) p.set("after", q.after);
  if (q.congress !== null) p.set("congress", String(q.congress));
  if (q.cast) p.set("cast", q.cast);
  if (q.kind) p.set("kind", q.kind);
  if (q.chamber) p.set("chamber", q.chamber);
  if (q.span) p.set("span", "1");
  return p.toString();
}

// ── The controls (V9) ────────────────────────────────────────────────────────

export type VotesSpan = {
  oldest: { voted_at: string; chamber: string } | null;
  newest: { voted_at: string; chamber: string } | null;
};

/** "Jan 3 of an odd year opens a Congress" — prod's vote_rolls agree on every roll (cc-355 read 5). */
export function congressOf(votedAt: string): number | null {
  const t = new Date(votedAt);
  if (Number.isNaN(t.getTime())) return null;
  const y = t.getUTCFullYear() - (t.getUTCMonth() === 0 && t.getUTCDate() < 3 ? 1 : 0);
  return Math.floor((y - 1789) / 2) + 1;
}

export function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${s}`;
}

const federal = (c: string | null | undefined): c is Chamber => c === "House" || c === "Senate";

/** One option per Congress from the newest vote's to the oldest's; none unless both are House or Senate rolls. */
export function congressOptions(span: VotesSpan | null): Array<{ value: number; label: string }> {
  if (!span?.oldest || !span.newest) return [];
  if (!federal(span.oldest.chamber) || !federal(span.newest.chamber)) return [];
  const lo = congressOf(span.oldest.voted_at);
  const hi = congressOf(span.newest.voted_at);
  if (lo === null || hi === null || hi < lo) return [];
  const out: Array<{ value: number; label: string }> = [];
  for (let c = hi; c >= lo; c--) {
    const start = 1787 + 2 * c;
    out.push({ value: c, label: `${ordinal(c)} Congress (${start}–${String(start + 1).slice(2)})` });
  }
  return out;
}

/** The chamber control is drawn only when the oldest and the newest vote sit in different chambers. */
export function showChamberControl(span: VotesSpan | null): boolean {
  return !!span?.oldest && !!span.newest && federal(span.oldest.chamber) && federal(span.newest.chamber) &&
    span.oldest.chamber !== span.newest.chamber;
}

// ── The line above the list (V8) ─────────────────────────────────────────────

/** "Jan 3, 2021" from a date or an instant, read in UTC (the votes' dates are 00:00Z). */
export function voteDate(d: string | null | undefined): string | null {
  if (!d) return null;
  const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00Z` : d);
  if (Number.isNaN(t.getTime())) return null;
  return t.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/**
 * The one line that says what the list shows:
 *   - "Showing 125 of 2,583 votes on record"
 *   - under a filter, "37 matching, searched back to Mar 4, 2024"
 *   - at the end, "· the oldest vote stored here is Jan 3, 2021" — or, when a
 *     Congress filter ended the search, "searched all of the 117th Congress".
 */
export function votesShownLine(o: {
  shown: number;
  total: number;
  filters: VotesFilters;
  atEnd: boolean;
  /** The date of the last vote examined (unfiltered: the last row's). */
  through: string | null;
}): string {
  const through = voteDate(o.through);
  if (!isFiltered(o.filters)) {
    const head = `Showing ${n(o.shown)} of ${n(o.total)} ${o.total === 1 ? "vote" : "votes"} on record`;
    return o.atEnd && through ? `${head} · the oldest vote stored here is ${through}` : head;
  }
  const head = `${n(o.shown)} matching`;
  if (o.atEnd && o.filters.congress !== null) return `${head}, searched all of the ${ordinal(o.filters.congress)} Congress`;
  if (o.atEnd) return through ? `${head} · the oldest vote stored here is ${through}` : head;
  return through ? `${head}, searched back to ${through}` : head;
}

// ── One row of the tab's list ────────────────────────────────────────────────

export type TabVote = {
  id: string;
  vote: string;
  title: string;
  proposalId?: string;
  date?: string;
  rollCallId?: string;
  voteQuestion: string | null;
  chamber: string | null;
  rollClass: string | null;
};

/** A row as get_official_page's recent_votes and official_votes_page's rows both carry it. */
export type RawVote = {
  id: string;
  vote: string;
  voted_at?: string | null;
  roll_call_id?: string | null;
  vote_question?: string | null;
  chamber?: string | null;
  roll_class?: string | null;
  proposals?: { id?: string | null; title?: string | null } | null;
};

export function tabVote(v: RawVote): TabVote {
  return {
    id: v.id,
    vote: v.vote,
    title: v.proposals?.title ?? "",
    proposalId: v.proposals?.id ?? undefined,
    date: v.voted_at ?? undefined,
    rollCallId: v.roll_call_id ?? undefined,
    voteQuestion: v.vote_question ?? null,
    chamber: v.chamber ?? null,
    rollClass: v.roll_class ?? null,
  };
}

/** The tab's cursor for a row it holds. */
export const tabVoteCursor = (v: TabVote) => cursorOf({ id: v.id, voted_at: v.date, roll_call_id: v.rollCallId });
