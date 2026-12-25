/**
 * What an agency-leadership run writes, decided before anything is written
 * (cc-459). Pure functions over what the run gathered: each returns the rows
 * and edges whose stored values differ from what they should read, so a second
 * run over the same answers returns nothing.
 *
 * Each pass ends only its own source's edges (FIX-1529). A Wikidata edge ends
 * when its person is not the head `headOf` names; a confirmed nominee's ends on
 * a later confirmation of another person to the head's title, or on the end the
 * PLUM Book records of the same post (cc-469), whichever is earlier. The
 * nominations pass writes no Wikidata edge and takes no Wikidata head's row.
 */

import {
  bareTitle, byNewestStart, headOf, inForce, officeStatements, officeTitle, personName, recent, samePerson, standing, titleIsHeads,
  type Confirmation, type Evidence, type HeadVerdict, type Office, type Statement,
} from "./rule";

/** `officials.metadata.source` of a row the Wikidata pass inserted. */
export const OWN_SOURCE = "wikidata_agency_leadership";
/** The one Wikidata property about who runs an organization: "chairperson". */
export const HEAD_PROP = "P488";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface StoredOfficial {
  id: string; full_name: string; role_title: string; is_active: boolean;
  term_start: string | null; term_end: string | null;
  qid: string | null; source: string | null;
}
export interface EdgeValues {
  evidence_source: string; strength: number;
  occurred_at: string | null; ended_at: string | null;
  metadata: Record<string, unknown>;
}
/** One official → agency appointment edge; the table holds one a pair, whatever its source. */
export interface StoredEdge extends EdgeValues { id: string; from_id: string; to_id: string }

type RowValues = Pick<StoredOfficial, "full_name" | "role_title" | "is_active" | "term_start" | "term_end">;
export type Pass = "wikidata" | "nominations";

export interface RowWrite {
  pass: Pass; agency: string; name: string;
  /** null: the row is inserted, and `qid` names it until it has an id. */
  id: string | null; qid: string | null;
  before: Partial<RowValues> | null;
  /** The changed columns only; every column on an insert. */
  after: Partial<RowValues>;
}
/** Which of the four ends an ended Wikidata edge took. */
export type EndFrom = "office statement" | "agency statement" | "next holder" | "unknown";
export interface EdgeWrite {
  pass: Pass; agency: string; name: string;
  /** null: the edge is inserted. */
  id: string | null;
  /** null: the row this run inserts for `qid`. */
  from_id: string | null; qid: string | null; to_id: string;
  before: EdgeValues | null; after: EdgeValues;
  why: string;
}
export interface Writes { rows: RowWrite[]; edges: EdgeWrite[] }

export const edgeKey = (from: string, to: string): string => `${from}|${to}`;

/** Key order does not make two jsonb values different. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v === null || typeof v !== "object") return v;
  return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canonical(x)]));
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const valuesOf = ({ evidence_source, strength, occurred_at, ended_at, metadata }: EdgeValues): EdgeValues =>
  ({ evidence_source, strength, occurred_at, ended_at, metadata });

// ---------------------------------------------------------------------------
// The Wikidata pass
// ---------------------------------------------------------------------------

export interface HeadsInput {
  today: string;
  /** The agencies Wikidata answered for. */
  evidence: Evidence[];
  /** The ids of those it did not: their rows and edges are left as they are. */
  failed: Set<string>;
  /** Every officials row carrying a wikidata_id, by that id. */
  officials: Map<string, StoredOfficial>;
  /** Every 'wikidata' appointment edge whose position_property is P488. */
  headEdges: StoredEdge[];
  /** The appointment edges, of any source, of the officials above, by edgeKey. */
  held: Map<string, StoredEdge>;
  /** The Senate's confirmations as stored before the run. */
  confirmations: Confirmation[];
}

export interface HeadLine { agency: string; current: string | null; judged: string | null; fails: string[] }
export interface HeadsPlan extends Writes {
  heads: HeadLine[];
  /** Statements naming a person with no name in either label: not written. */
  unnamed: string[];
  /** Edges another source holds for a person the pass read: left alone. */
  heldByOther: string[];
  /** Agencies with no statement to read. */
  empty: string[];
}

/** One person at one agency, as Wikidata has it. */
interface Claim {
  ev: Evidence; qid: string; name: string; statement: Statement; current: boolean;
  title: string; start: string | null; end: string | null;
  ended: { on: string | null; from: EndFrom } | null;
}

const labelOf = (ev: Evidence): string => ev.agency.acronym ?? ev.agency.name;

/** The first of the four ends that is known: the office's, the agency's, the next holder's start, or none. */
function endOf(ev: Evidence, s: Statement, office: Statement | null): NonNullable<Claim["ended"]> {
  if (office !== null && office.end !== null) return { on: office.end, from: "office statement" };
  if (s.end !== null) return { on: s.end, from: "agency statement" };
  const start = office?.start ?? s.start;
  if (start !== null) {
    const offices = office?.office ? [office.office] : standing(ev.offices).map((o) => o.qid);
    const next = (xs: Statement[]) => xs.flatMap((x) => (x.qid !== s.qid && x.start !== null && x.start > start ? [x.start] : [])).sort()[0];
    const on = next(standing(ev.holders).filter((h) => h.office === null || offices.includes(h.office)))
      ?? next(standing(ev.page).filter((p) => p.prop === HEAD_PROP));
    if (on !== undefined) return { on, from: "next holder" };
  }
  return { on: null, from: "unknown" };
}

function claimOf(ev: Evidence, s: Statement, name: string, current: boolean, today: string): Claim {
  const own = officeStatements(ev, s.qid);
  const office = (current ? own.find((o) => inForce(o, today)) : own[0]) ?? null;
  // A current head's two statements are both in force: they have served since the earlier one (cc-461).
  const start = office === null ? s.start
    : current && s.start !== null && (office.start === null || s.start < office.start) ? s.start : office.start;
  const named = office === null ? undefined : standing(ev.offices).find((o) => office.office === null || o.qid === office.office);
  return {
    ev, qid: s.qid, name, statement: s, current,
    title: (named && officeTitle(named)) ?? `Head of ${labelOf(ev)}`,
    start,
    end: current ? null : office === null ? s.end : office.end,
    ended: current ? null : endOf(ev, s, office),
  };
}

const UNKNOWN_END = { is_current: false, end_date: null, end_known: false, is_head: true };

/**
 * The sweep: an agency's open Wikidata edges whose statement the run did not
 * read (removed, or withdrawn by its rank) end on the run's day, their real end
 * unknown. Called once an agency, over this source's P488 edges only.
 */
export function closeStaleConnections(ev: Evidence, unread: StoredEdge[], nameOf: (e: StoredEdge) => string, today: string): EdgeWrite[] {
  return unread.filter((e) => e.ended_at === null).map((e) => ({
    pass: "wikidata", agency: labelOf(ev), name: nameOf(e), id: e.id, from_id: e.from_id, qid: null, to_id: e.to_id,
    before: valuesOf(e),
    after: { ...valuesOf(e), strength: 0.5, ended_at: today, metadata: { ...e.metadata, ...UNKNOWN_END } },
    why: "Wikidata no longer states it; end unknown",
  }));
}

/**
 * What the office's own statement says of a former head whose agency statement
 * the run no longer reads (cc-470): the title and both dates, or null when that
 * person has no statement for the office Wikidata has not withdrawn, or one
 * still in force.
 */
function officeClaim(ev: Evidence, qid: string | null, name: string, today: string): Claim | null {
  const own = qid === null ? [] : officeStatements(ev, qid);
  const [newest] = own;
  return newest === undefined || own.some((s) => inForce(s, today)) ? null : claimOf(ev, newest, name, false, today);
}

/** An edge the agency's page no longer states, with that title and those dates; its other values are kept. */
function officeEnd(e: StoredEdge, c: Claim): EdgeWrite | null {
  const metadata: Record<string, unknown> = {
    ...e.metadata, start_date: c.start, end_date: c.end, position_title: c.title, is_current: false, is_head: true,
  };
  delete metadata["end_known"];
  delete metadata["end_inferred"];
  const after = { ...valuesOf(e), strength: e.ended_at === null ? 0.5 : e.strength, occurred_at: c.start, ended_at: c.end, metadata };
  return same(valuesOf(e), after) ? null : {
    pass: "wikidata", agency: labelOf(c.ev), name: c.name, id: e.id, from_id: e.from_id, qid: null, to_id: e.to_id,
    before: valuesOf(e), after, why: "Wikidata no longer states it; end: office statement",
  };
}

export function decideHeads(g: HeadsInput): HeadsPlan {
  const plan: HeadsPlan = { rows: [], edges: [], heads: [], unnamed: [], heldByOther: [], empty: [] };
  const claims = new Map<string, Claim[]>();
  const statedAt = (ev: Evidence) => standing(ev.page).filter((s) => s.prop === HEAD_PROP);
  const readAnywhere = new Set(g.evidence.flatMap((ev) => statedAt(ev).map((s) => s.qid)));
  const byId = new Map([...g.officials.values()].map((o) => [o.id, o]));
  const qidOfEdge = (e: StoredEdge): string | null =>
    typeof e.metadata["wikidata_source"] === "string" ? e.metadata["wikidata_source"] : byId.get(e.from_id)?.qid ?? null;
  const nameOfEdge = (e: StoredEdge): string => byId.get(e.from_id)?.full_name ?? e.from_id;
  /** Rows holding a P488 edge whose statement the run did not read. */
  const unread = new Map<string, string>();
  /** What the office says of those people, by row. */
  const former = new Map<string, Claim[]>();

  for (const ev of g.evidence) {
    const at = labelOf(ev);
    const verdict: HeadVerdict = headOf(ev, g.confirmations, g.today);
    const stated = statedAt(ev).sort(byNewestStart);
    const read = new Set(stated.map((s) => s.qid));
    const kept = stated.filter((s) => recent(s, g.today));
    if (kept.length === 0) plan.empty.push(ev.agency.id);
    plan.heads.push({
      agency: at, current: verdict.current && verdict.top ? personName(verdict.top) : null,
      judged: verdict.top === null ? null : personName(verdict.top) ?? verdict.top.qid, fails: verdict.fails,
    });

    const seen = new Set<string>();
    for (const s of kept) {
      if (seen.has(s.qid)) continue;
      seen.add(s.qid);
      const name = personName(s);
      if (name === null) { plan.unnamed.push(`${at} ${s.qid}`); continue; }
      const claim = claimOf(ev, s, name, verdict.current && verdict.top?.qid === s.qid, g.today);
      claims.set(s.qid, [...(claims.get(s.qid) ?? []), claim]);
    }

    const gone: StoredEdge[] = [];
    for (const e of g.headEdges.filter((x) => x.to_id === ev.agency.id && !read.has(qidOfEdge(x) ?? ""))) {
      unread.set(e.from_id, at);
      const row = byId.get(e.from_id);
      const mine = row?.source === OWN_SOURCE && !readAnywhere.has(row.qid ?? "") ? officeClaim(ev, row.qid, row.full_name, g.today) : null;
      if (mine === null) { gone.push(e); continue; }
      former.set(e.from_id, [...(former.get(e.from_id) ?? []), mine]);
      const write = officeEnd(e, mine);
      if (write) plan.edges.push(write);
    }
    plan.edges.push(...closeStaleConnections(ev, gone, nameOfEdge, g.today));
    // One that already reads ended keeps its end; it is marked a head's, and an end nobody recorded is said to be unknown.
    for (const e of gone.filter((x) => x.ended_at !== null)) {
      const known = typeof e.metadata["end_date"] === "string";
      const after = { ...valuesOf(e), metadata: { ...e.metadata, ...(known ? { is_current: false, is_head: true } : UNKNOWN_END) } };
      if (!same(valuesOf(e), after)) {
        plan.edges.push({ pass: "wikidata", agency: at, name: nameOfEdge(e), id: e.id, from_id: e.from_id, qid: null, to_id: e.to_id,
          before: valuesOf(e), after, why: "Wikidata no longer states it; already ended" });
      }
    }
  }

  const atFailed = new Set(g.headEdges.filter((e) => g.failed.has(e.to_id)).map((e) => e.from_id));

  for (const [qid, mine] of claims) {
    const stored = g.officials.get(qid) ?? null;
    const lead = mine.find((c) => c.current) ?? [...mine].sort((a, b) => byNewestStart(a.statement, b.statement))[0];
    if (lead === undefined) continue;
    const at = labelOf(lead.ev);
    const want = { role_title: lead.title, is_active: lead.current, term_start: lead.start, term_end: lead.end };
    if (stored === null) {
      plan.rows.push({ pass: "wikidata", agency: at, name: lead.name, id: null, qid, before: null, after: { full_name: lead.name, ...want } });
    } else if (stored.source === OWN_SOURCE && !atFailed.has(stored.id)) {
      const row = rowDiff(stored, /^Q\d+$/.test(stored.full_name) ? { full_name: lead.name, ...want } : want);
      if (row) plan.rows.push({ pass: "wikidata", agency: at, name: lead.name, id: stored.id, qid, ...row });
    }
    for (const c of mine) edgeFor(plan, g, c, stored);
  }

  for (const [id, at] of unread) {
    const row = byId.get(id);
    if (!row || row.source !== OWN_SOURCE || atFailed.has(id) || (row.qid !== null && readAnywhere.has(row.qid))) continue;
    const [office] = [...(former.get(id) ?? [])].sort((a, b) => byNewestStart(a.statement, b.statement));
    const diff = rowDiff(row, { is_active: false, ...(office ? { role_title: office.title, term_start: office.start, term_end: office.end } : {}) });
    if (diff) plan.rows.push({ pass: "wikidata", agency: at, name: row.full_name, id, qid: row.qid, ...diff });
  }
  return plan;
}

function rowDiff(stored: StoredOfficial, want: Partial<RowValues>): { before: Partial<RowValues>; after: Partial<RowValues> } | null {
  const changed = (Object.keys(want) as Array<keyof RowValues>).filter((k) => stored[k] !== want[k]);
  if (changed.length === 0) return null;
  const pick = (from: Partial<RowValues>) => Object.fromEntries(changed.map((k) => [k, from[k]])) as Partial<RowValues>;
  return { before: pick(stored), after: pick(want) };
}

function edgeFor(plan: HeadsPlan, g: HeadsInput, c: Claim, official: StoredOfficial | null): void {
  const at = labelOf(c.ev);
  const stored = official === null ? null : g.held.get(edgeKey(official.id, c.ev.agency.id)) ?? null;
  if (stored !== null && stored.evidence_source !== "wikidata") {
    // One edge a pair: a confirmation's is never this pass's, and another source's is taken only to open it for the head.
    if (!c.current || stored.evidence_source === "congress_nominations") {
      plan.heldByOther.push(`${at} ${c.name} (${stored.evidence_source})`);
      return;
    }
  }
  const after: EdgeValues = {
    evidence_source: "wikidata", strength: c.current ? 1 : 0.5, occurred_at: c.start,
    ended_at: c.ended === null ? null : c.ended.on ?? stored?.ended_at ?? g.today,
    metadata: {
      start_date: c.start, end_date: c.ended?.on ?? null, position_title: c.title, position_property: HEAD_PROP,
      is_current: c.current, is_head: true, wikidata_source: c.qid,
      ...(c.ended?.from === "next holder" ? { end_inferred: true } : {}),
      ...(c.ended?.from === "unknown" ? { end_known: false } : {}),
    },
  };
  if (stored !== null && same(valuesOf(stored), after)) return;
  plan.edges.push({
    pass: "wikidata", agency: at, name: c.name, id: stored?.id ?? null, from_id: official?.id ?? null, qid: c.qid, to_id: c.ev.agency.id,
    before: stored === null ? null : valuesOf(stored), after, why: c.ended === null ? "the head" : `end: ${c.ended.from}`,
  });
}

// ---------------------------------------------------------------------------
// The nominations pass
// ---------------------------------------------------------------------------

/** A confirmed nominee with the officials row the run resolved it to. */
export interface ResolvedNominee {
  official_id: string; agency_id: string; name: string; nominationId: string; confirmedDate: string; positionTitle: string;
}
/** An officials row as the nominations pass reads it, with the nomination id the run leaves on it. */
export type NomineeRow = Pick<StoredOfficial, "id" | "full_name" | "role_title" | "is_active" | "source"> & {
  nominationId: string | null;
  /** It carries a `source_ids.congress_gov`: its `is_active` is the congress pipelines'. */
  member: boolean;
  /** It carries a `metadata.merged_into`. */
  merged: boolean;
};
export interface NomineesInput {
  today: string;
  nominees: ResolvedNominee[];
  /** Every stored 'congress_nominations' edge, with its official's name. */
  stored: Array<StoredEdge & { name: string | null }>;
  /** The appointment edges, of any source and at any agency, of the officials below, by edgeKey. */
  held: Map<string, StoredEdge>;
  /** What the Wikidata pass writes this run: a dry run has not written it. */
  headWrites: EdgeWrite[];
  /** The officials rows of every nominee above and of every edge above. */
  officials: Map<string, NomineeRow>;
  /** The offices of each agency Wikidata answered for; an agency not here is not written. */
  agencies: Map<string, { label: string; offices: Office[] }>;
  /** False when the paging stopped early: then nothing is ended. */
  complete: boolean;
}
export interface NomineesPlan extends Writes {
  /** Who a later confirmation ended, on which day, and by whom. */
  overruled: string[];
  /** Whose confirmation PLUM's own end ended. */
  endedByPlum: PlumLine[];
  /** Whose PLUM record reads ended and does not end the confirmation, and why. */
  plumEndsNotTaken: Array<PlumLine & { why: PlumEndNotTaken }>;
  /** Confirmations whose pair already has a Wikidata edge: that edge is the other pass's, and is not written. */
  heldByWikidata: string[];
}
export const noNominees = (): NomineesPlan => ({ rows: [], edges: [], overruled: [], endedByPlum: [], plumEndsNotTaken: [], heldByWikidata: [] });

/** The day a confirmation's edge carries as its end, whoever gave it; null for an open one and for one a sweep left behind (FIX-1529: those carry no end_date). */
const endGiven = (e: StoredEdge): string | null => {
  const day = e.metadata["end_date"];
  return e.evidence_source === "congress_nominations" && e.metadata["is_current"] === false && typeof day === "string" ? day : null;
};

// The table keeps one edge a pair, so a confirmation is written over PLUM's edge
// of the same pair. PLUM's record of it is kept in the confirmation's metadata,
// under `plum_book`, and carried from run to run (FIX-1541, cc-469).

const PLUM_FIELDS = ["position_title", "start_date", "end_date", "is_current", "source_date", "appointment_type", "plum_person_id", "plum_position_id"] as const;
export type PlumRecord = Record<(typeof PLUM_FIELDS)[number] | "ended_at", unknown>;

/** PLUM's record of a pair, from PLUM's own edge: those fields of its metadata, and its `ended_at` column. */
export const plumRecord = (e: Pick<EdgeValues, "ended_at" | "metadata">): PlumRecord =>
  ({ ...Object.fromEntries(PLUM_FIELDS.map((k) => [k, e.metadata[k] ?? null])), ended_at: e.ended_at }) as PlumRecord;

/** The record to keep beside a pair's confirmation: made from PLUM's edge, carried from a confirmation's, else none. */
function plumBeside(stored: StoredEdge | null): PlumRecord | null {
  if (stored?.evidence_source === "plum_book") return plumRecord(stored);
  const kept = stored?.evidence_source === "congress_nominations" ? stored.metadata["plum_book"] : null;
  return typeof kept === "object" ? (kept as PlumRecord | null) : null;
}

export interface PlumLine {
  agency: string; name: string; confirmed_title: string; plum_title: unknown;
  plum_start: unknown; plum_end: unknown; confirmed: string;
}
/** `not_reached`: PLUM carries the end of a term still being served as a day to come. */
export type PlumEndNotTaken = "no_end_day" | "no_start" | "began_before_confirmation" | "not_after_confirmation" | "not_reached";
export const PLUM_ENDS_NOT_TAKEN: readonly PlumEndNotTaken[] = ["no_end_day", "no_start", "began_before_confirmation", "not_after_confirmation", "not_reached"];

const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/**
 * The day PLUM's record ends a confirmation of day `on`; or why the end it
 * records is not one; or null when it records none. An occupancy that began
 * before the confirmation is an earlier post, and its end says nothing of this one.
 */
function plumEnd(p: PlumRecord | null, on: string, today: string): { day: string } | { why: PlumEndNotTaken } | null {
  if (p === null || (p.end_date === null && p.ended_at === null && p.is_current !== false)) return null;
  if (!isDay(p.end_date)) return { why: "no_end_day" };
  if (!isDay(p.start_date)) return { why: "no_start" };
  if (p.start_date < on) return { why: "began_before_confirmation" };
  if (p.end_date <= on) return { why: "not_after_confirmation" };
  return p.end_date > today ? { why: "not_reached" } : { day: p.end_date };
}

/** A row whose `is_active` this pass keeps: a nominee's, made by this pass or by the PLUM Book import, no member's, not merged away. */
const isHeld = (r: NomineeRow): boolean =>
  r.nominationId !== null && (r.source === "congress_nominations" || r.source === "plum_book") && !r.member && !r.merged;

export function decideNominees(g: NomineesInput): NomineesPlan {
  const plan = noNominees();
  const labelAt = (agencyId: string) => g.agencies.get(agencyId)?.label ?? agencyId;
  const headTitle = (agencyId: string, title: string | null) => titleIsHeads(title, g.agencies.get(agencyId)?.offices ?? []);

  // One edge a pair, so one confirmation a pair: the latest, then the head's title, then the higher nomination id.
  const chosen = new Map<string, ResolvedNominee>();
  const rank = (n: ResolvedNominee) => `${n.confirmedDate}|${headTitle(n.agency_id, n.positionTitle) ? 1 : 0}|${n.nominationId}`;
  for (const n of g.nominees) {
    if (!g.agencies.has(n.agency_id)) continue;
    const key = edgeKey(n.official_id, n.agency_id), prior = chosen.get(key);
    if (!prior || rank(n) > rank(prior)) chosen.set(key, n);
  }

  interface Holding { key: string; official_id: string; agency_id: string; name: string; on: string; title: string; stored: StoredEdge | null; nominee: ResolvedNominee | null }
  const holdings: Holding[] = [...chosen].map(([key, n]) => ({
    key, official_id: n.official_id, agency_id: n.agency_id, name: n.name, on: n.confirmedDate, title: n.positionTitle,
    stored: g.held.get(key) ?? null, nominee: n,
  }));
  for (const e of g.stored) {
    const key = edgeKey(e.from_id, e.to_id), title = e.metadata["position_title"];
    if (chosen.has(key) || !g.agencies.has(e.to_id) || e.occurred_at === null || typeof title !== "string") continue;
    if (!headTitle(e.to_id, title) && plumBeside(e) === null) continue; // nothing could end it
    holdings.push({ key, official_id: e.from_id, agency_id: e.to_id, name: e.name ?? "", on: e.occurred_at, title, stored: e, nominee: null });
  }

  const heads = holdings.filter((h) => headTitle(h.agency_id, h.title));
  /** One write a row, whatever it changes. */
  const change = (id: string, agency: string, name: string, before: Partial<RowValues>, after: Partial<RowValues>) => {
    const planned = plan.rows.find((r) => r.id === id);
    if (planned) { planned.before = { ...planned.before, ...before }; planned.after = { ...planned.after, ...after }; return; }
    plan.rows.push({ pass: "nominations", agency, name, id, qid: null, before, after });
  };
  for (const h of holdings) {
    const isHead = heads.includes(h), label = labelAt(h.agency_id);
    // A role this pass wrote from the same title while titles kept their full stop, or their comma.
    const row = g.officials.get(h.official_id);
    if (h.nominee !== null && row?.source === "congress_nominations" && row.role_title !== h.title && bareTitle(row.role_title) === h.title) change(row.id, label, h.name, { role_title: row.role_title }, { role_title: h.title });
    if (h.stored?.evidence_source === "wikidata") {
      plan.heldByWikidata.push(`${label} ${h.name}, confirmed ${h.on}`);
      continue;
    }
    const plum = plumBeside(h.stored), read = plumEnd(plum, h.on, g.today);
    const plumDay = read !== null && "day" in read ? read.day : null;
    const line: PlumLine = {
      agency: label, name: h.name, confirmed_title: h.title, plum_title: plum?.position_title ?? null,
      plum_start: plum?.start_date ?? null, plum_end: plum?.end_date ?? null, confirmed: h.on,
    };
    if (read !== null && "why" in read) plan.plumEndsNotTaken.push({ ...line, why: read.why });
    // With the paging incomplete no later confirmation is known, so an end already given stands, unless PLUM's is no later.
    const given = g.complete || h.stored === null ? null : endGiven(h.stored);
    if (given !== null && (plumDay === null || plumDay > given)) continue;
    const later = !g.complete || !isHead ? undefined
      : heads.filter((x) => x.agency_id === h.agency_id && x.on > h.on && x.name !== "" && samePerson(x.name, h.name) === "other")
        .sort((a, b) => a.on.localeCompare(b.on))[0];
    const byPlum = plumDay !== null && (later === undefined || plumDay <= later.on);
    const end = byPlum ? plumDay : later?.on ?? null;
    const base: EdgeValues = h.nominee === null && h.stored !== null ? valuesOf(h.stored) : {
      evidence_source: "congress_nominations", strength: 1, occurred_at: h.on, ended_at: null,
      metadata: {
        start_date: h.on, end_date: null, position_title: h.title, position_property: "congress_confirmed",
        is_current: true, congress_nomination_id: h.nominee?.nominationId, ...(plum === null ? {} : { plum_book: plum }),
      },
    };
    const after: EdgeValues = {
      ...base,
      ...(end === null ? {} : { ended_at: end }),
      metadata: { ...base.metadata, ...(isHead ? { is_head: true } : {}), ...(end === null ? {} : { is_current: false, end_date: end }) },
    };
    if (byPlum) after.metadata["end_source"] = "plum_book";
    else if (end !== null) delete after.metadata["end_source"];
    if (byPlum) plan.endedByPlum.push(line);
    if (later) plan.overruled.push(`${label} ${h.name}, confirmed ${h.on}, ended ${later.on} by ${later.name}`);
    if (h.stored !== null && same(valuesOf(h.stored), after)) continue;
    plan.edges.push({
      pass: "nominations", agency: label, name: h.name, id: h.stored?.id ?? null, from_id: h.official_id, qid: null, to_id: h.agency_id,
      before: h.stored === null ? null : valuesOf(h.stored), after, why: byPlum ? "PLUM Book's own end" : later ? `a later confirmation: ${later.name}` : "confirmed",
    });
  }

  // A row this pass keeps is active while it holds an open appointment, of any
  // source and at any agency, as the run leaves them; and inactive with none.
  const written = [...g.headWrites, ...plan.edges].flatMap((e) => (e.from_id === null ? [] : [{ ...e, from_id: e.from_id }]));
  const left = new Map([...g.held.values()].map((e) => [edgeKey(e.from_id, e.to_id), { from_id: e.from_id, open: e.ended_at === null }]));
  for (const e of written) left.set(edgeKey(e.from_id, e.to_id), { from_id: e.from_id, open: e.after.ended_at === null });
  const serving = new Set([...left.values()].flatMap((e) => (e.open ? [e.from_id] : [])));
  /** Each row the run resolved a nominee to, or changed an edge of, with an agency to print. */
  const touched = new Map([...written.map((e) => [e.from_id, e.agency] as const), ...[...chosen.values()].map((n) => [n.official_id, labelAt(n.agency_id)] as const)]);
  for (const [id, agency] of touched) {
    const row = g.officials.get(id), is_active = serving.has(id);
    if (row && isHeld(row) && row.is_active !== is_active) change(id, agency, row.full_name, { is_active: row.is_active }, { is_active });
  }
  return plan;
}

// ---------------------------------------------------------------------------
// The counts
// ---------------------------------------------------------------------------

export interface EdgeCounts { open: number; end: number; reopen: number; restate: number }

/** `open` a new open edge; `end` one that was open, or is inserted ended; `reopen` one that was ended; `restate` the rest. */
export function countEdges(edges: EdgeWrite[], pass: Pass): EdgeCounts {
  const c: EdgeCounts = { open: 0, end: 0, reopen: 0, restate: 0 };
  for (const e of edges) {
    if (e.pass !== pass) continue;
    const was = e.before === null ? null : e.before.ended_at === null ? "open" : "ended";
    const is = e.after.ended_at === null ? "open" : "ended";
    if (was === is) c.restate++;
    else if (is === "ended") c.end++;
    else if (was === null) c.open++;
    else c.reopen++;
  }
  return c;
}

export function countRows(rows: RowWrite[]) {
  const n = (f: (r: RowWrite) => boolean) => rows.filter(f).length;
  return {
    insert: n((r) => r.before === null),
    update: n((r) => r.before !== null),
    activate: n((r) => r.before?.is_active === false),
    deactivate: n((r) => r.before?.is_active === true),
    rename: n((r) => r.before?.full_name !== undefined),
  };
}
