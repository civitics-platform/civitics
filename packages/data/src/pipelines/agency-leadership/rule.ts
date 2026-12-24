/**
 * Who heads an agency: Wikidata's bindings read as evidence, and the rule over
 * it (FIX-1527, cc-459). Pure functions: no network, no database.
 *
 * Two readers share them. The pipeline (index.ts) asks `headOf`, the rule Craig
 * ratified on 2026-12-22. The audit (src/scripts/agency-heads-evidence.ts)
 * scores six candidate rules with `score`; `headOf` is its R2b and R3 together,
 * read a little more strictly: see `headOf`.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Term = { value: string; "xml:lang"?: string };
export type Binding = Record<string, Term | undefined>;

export type Kind = "pass" | "page" | "office" | "holders" | "properties" | "item";
export interface WikidataRequest {
  kind: Kind;
  /** the agencies' Q ids the request asked about; empty for properties and item */
  agencies: string[];
  at: string; ms: number; bindings: Binding[];
}

export interface StoreAgency { id: string; acronym: string | null; name: string; wikidata_id: string }
export interface StoreNomination {
  agency: string | null; agency_id: string; official_id: string; name: string | null;
  position_title: string | null; occurred_at: string | null; ended_at: string | null;
  is_current: boolean | null; strength: number | null; derived_at: string | null;
}
/** What the rule reads of a stored confirmation. */
export type Confirmation = Pick<StoreNomination, "agency_id" | "name" | "position_title" | "occurred_at">;

/** One statement naming a person: on the agency's page (P488 …) or on the person's own (P39). */
export interface Statement {
  prop: string; qid: string;
  /** The office a P39 statement is for (its Q id); null on the agency's page. */
  office: string | null;
  /** English label, or null. The label service prints the Q id when there is none; that reads null here. */
  label: string | null;
  /** The label Wikidata keeps for every language ("mul"), or null. */
  mulLabel: string | null;
  human: boolean | null; start: string | null; startPrecision: number | null; end: string | null; rank: string | null;
}
export interface Office { qid: string; label: string | null; rank: string | null }
export interface Evidence {
  agency: StoreAgency;
  /** The audit's own first question, in the order it returned; null when it was not asked. */
  pass: Statement[] | null;
  page: Statement[] | null;
  offices: Office[] | null;
  /** P39 statements; empty when the agency names no office. */
  holders: Statement[] | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function parseDate(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const d = new Date(raw);
    if (isNaN(d.getTime())) return null;
    return d.toISOString().slice(0, 10);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Bindings → evidence
// ---------------------------------------------------------------------------

const ENTITY = "http://www.wikidata.org/entity/";
export const qidOf = (t: Term | undefined): string => (t?.value ?? "").replace(ENTITY, "");
const rankOf = (t: Term | undefined): string | null =>
  t === undefined ? null : t.value.replace(/^.*#/, "").replace(/Rank$/, "").toLowerCase();

function statementOf(b: Binding, prop: string): Statement {
  const qid = qidOf(b.person);
  const label = b.personLabel?.value ?? null;
  return {
    prop, qid,
    office: b.office === undefined ? null : qidOf(b.office),
    label: label === null || label === qid || label.startsWith(ENTITY) ? null : label,
    mulLabel: b.personMul?.value ?? null,
    human: b.human === undefined ? null : b.human.value === "true",
    start: parseDate(b.start?.value),
    startPrecision: b.startPrec === undefined ? null : Number(b.startPrec.value),
    end: parseDate(b.end?.value),
    rank: rankOf(b.rank),
  };
}

export function evidenceFrom(store: { agencies: StoreAgency[] }, requests: WikidataRequest[]): Evidence[] {
  return store.agencies.map((agency) => {
    const q = agency.wikidata_id;
    const asked = (kind: Kind) => requests.filter((r) => r.kind === kind && r.agencies.includes(q));
    const rows = (kind: Kind): Binding[] | null => {
      const rs = asked(kind);
      if (rs.length === 0) return null;
      return rs.flatMap((r) => r.bindings).filter((b) => b.agency === undefined || qidOf(b.agency) === q);
    };
    const offices = rows("office")?.map((b): Office => ({
      qid: qidOf(b.office), label: b.officeLabel?.value ?? null, rank: rankOf(b.rank),
    })) ?? null;
    const holders = offices !== null && offices.length === 0
      ? []
      : rows("holders")?.map((b) => statementOf(b, "P39")) ?? null;
    return {
      agency,
      pass: rows("pass")?.map((b) => statementOf(b, b.posProperty?.value ?? "P488")) ?? null,
      page: rows("page")?.map((b) => statementOf(b, b.prop?.value ?? "")) ?? null,
      offices, holders,
    };
  });
}

// ---------------------------------------------------------------------------
// The parts of the rules
// ---------------------------------------------------------------------------

const NO_START = "1900-01-01";
/** The audit's reading of an end: one dated today is still open. */
const open = (end: string | null, today: string): boolean => end === null || end >= today;
/** The pass's reading, a day stricter: one dated today is over (cc-457's contradiction 5). */
const serving = (end: string | null, today: string): boolean => end === null || end > today;

/** The pass's own filter: a statement is dropped only on an end date over 15 years old. */
export function recent(s: Statement, today: string): boolean {
  return s.end === null || Number(s.end.slice(0, 4)) >= Number(today.slice(0, 4)) - 15;
}

/** Newest-starting first; ties keep the order given (Array.prototype.sort is stable). */
export function byNewestStart(a: Statement, b: Statement): number {
  return (b.start ?? NO_START).localeCompare(a.start ?? NO_START);
}

/** Everything Wikidata has not withdrawn. A rank nobody asked for reads as standing. */
export function standing<T extends { rank: string | null }>(xs: T[] | null): T[] {
  return (xs ?? []).filter((x) => x.rank !== "deprecated");
}

/** The person's name: the English label, else the one Wikidata keeps for every language. */
export const personName = (s: Statement): string | null => s.label ?? s.mulLabel;

export type SamePerson = "same" | "other" | "same_last_name";

/** Equality of normalizeName; the same last word with unequal names is not decided here. */
export function samePerson(a: string, b: string): SamePerson {
  if (normalizeName(a) === normalizeName(b)) return "same";
  const last = (s: string) => normalizeName(s.trim().split(/\s+/).at(-1) ?? "");
  return last(a) !== "" && last(a) === last(b) ? "same_last_name" : "other";
}

const HEAD_TITLES = /^(secretary of|attorney general|administrator of|chair|director of|commissioner of)/i;

/** Every confirmed title that begins like a head's, so one titleIsHeads missed is visible. */
export function looksLikeHead(title: string | null): boolean {
  return HEAD_TITLES.test((title ?? "").trim());
}

/** An office's English name with a leading "United States " removed, or null. */
export function officeTitle(o: Office): string | null {
  return o.label === null ? null : o.label.trim().replace(/^united states /i, "");
}

/** A title without the comma, the full stop or both that a description leaves at its end. */
export const bareTitle = (title: string): string => title.trim().replace(/(?:,\.?|\.,?)$/, "").trim();

/** The title equals the English label of an office the agency names. */
export function titleIsHeads(title: string | null, offices: Office[]): boolean {
  const t = (title ?? "").trim().replace(/\.$/, "").trim().toLowerCase();
  if (t === "") return false;
  return offices.some((o) => officeTitle(o)?.toLowerCase() === t);
}

export type Judged<N> = N & { headTitle: boolean; person: SamePerson | null };

/** An agency's confirmations, each with whether it is to the head's title and whether it names this person. */
export function judge<N extends Confirmation>(all: N[], agencyId: string, offices: Office[], name: string | null): Array<Judged<N>> {
  return all.filter((n) => n.agency_id === agencyId).map((n) => ({
    ...n,
    headTitle: titleIsHeads(n.position_title, offices),
    person: name === null || n.name === null ? null : samePerson(n.name, name),
  }));
}

/** The confirmations to the head's title on a day after `start`. */
export function headsConfirmedAfter<N extends Confirmation>(judged: Array<Judged<N>>, start: string | null): Array<Judged<N>> {
  return judged.filter((n) => n.headTitle && start !== null && n.occurred_at !== null && n.occurred_at > start);
}

// ---------------------------------------------------------------------------
// The rule the pipeline runs (cc-459 decision A)
// ---------------------------------------------------------------------------

export type NotHead =
  | "no start" | "ended" | "no name" | "not a human"
  | "no office named" | "no office statement in force" | "another person confirmed since";

export interface HeadVerdict {
  /** The newest-starting P488 statement Wikidata has not withdrawn; null when there is none. */
  top: Statement | null;
  current: boolean;
  /** Every condition `top` fails, in the rule's order; empty when it is current or there is no `top`. */
  fails: NotHead[];
  overruledBy: Confirmation | null;
}

/** A person's own statements for the offices the agency names, newest-starting first. */
export function officeStatements(ev: Evidence, qid: string): Statement[] {
  const offices = standing(ev.offices).map((o) => o.qid);
  return standing(ev.holders)
    .filter((s) => s.qid === qid && (s.office === null || offices.includes(s.office)))
    .sort(byNewestStart);
}

export const inForce = (s: Statement, today: string): boolean => serving(s.end, today);

/**
 * One person an agency, or nobody. The newest-starting P488 statement is
 * current only when all hold: it has a start; it has no end, or one after
 * today; it names a human with a name; the agency names an office and the
 * person holds a statement for it that is in force; and the store holds no
 * confirmation of another person to the head's title after the start.
 *
 * Against the audit's `score`: a statement or an office Wikidata has withdrawn
 * is not read, a name kept for every language is a name, an end dated today is
 * over, and a pair that shares only its last name is not another person.
 */
export function headOf(ev: Evidence, confirmations: Confirmation[], today: string): HeadVerdict {
  const top = standing(ev.page).filter((s) => s.prop === "P488").sort(byNewestStart)[0] ?? null;
  if (top === null) return { top, current: false, fails: [], overruledBy: null };
  const offices = standing(ev.offices);
  const name = personName(top);
  const overruledBy = headsConfirmedAfter(judge(confirmations, ev.agency.id, offices, name), top.start)
    .find((n) => n.person === "other") ?? null;
  const fails: NotHead[] = [];
  if (top.start === null) fails.push("no start");
  if (!inForce(top, today)) fails.push("ended");
  if (name === null) fails.push("no name");
  if (top.human !== true) fails.push("not a human");
  if (offices.length === 0) fails.push("no office named");
  else if (!officeStatements(ev, top.qid).some((s) => inForce(s, today))) fails.push("no office statement in force");
  if (overruledBy !== null) fails.push("another person confirmed since");
  return { top, current: fails.length === 0, fails, overruledBy };
}

// ---------------------------------------------------------------------------
// The audit's six rules (cc-457)
// ---------------------------------------------------------------------------

/** R0, the rule before cc-459: the statement the pass marked current, or null. */
export function r0Pick(ev: Evidence, today: string): Statement | null {
  const top = (ev.pass ?? []).filter((s) => s.prop === "P488" && recent(s, today)).sort(byNewestStart)[0];
  return top !== undefined && open(top.end, today) ? top : null;
}

/** O1, the office page's own answer: the newest-starting P39 statement with a start and no past end. */
export function o1Holder(ev: Evidence, today: string): Statement | null {
  return (ev.holders ?? []).filter((s) => s.start !== null && open(s.end, today)).sort(byNewestStart)[0] ?? null;
}

/** A verdict printed both ways where it turns on a same_last_name pair. */
export interface Verdict {
  /** reading every same_last_name pair as one person */
  ifSame: boolean;
  /** reading every same_last_name pair as two people */
  ifOther: boolean;
}
const both = (v: boolean): Verdict => ({ ifSame: v, ifOther: v });

export interface Scored {
  evidence: Evidence;
  pick: Statement | null;
  pickHuman: boolean | null;
  /** the person's own P39 statements for the agency's offices */
  pickHolds: Statement[];
  confirmed: Array<Judged<StoreNomination>>;
  o1: Statement | null;
  /** null when there is no pick, or a binding the rule reads was skipped */
  rules: Record<"R0" | "R1" | "R2a" | "R2b" | "R3" | "R4", Verdict | null>;
}

export function score(ev: Evidence, nominations: StoreNomination[], today: string): Scored {
  const pick = r0Pick(ev, today);
  const human = pick === null ? null : ev.page?.find((s) => s.qid === pick.qid)?.human ?? null;
  const holds = pick === null ? [] : (ev.holders ?? []).filter((s) => s.qid === pick.qid);
  const confirmed = judge(nominations, ev.agency.id, ev.offices ?? [], pick === null ? null : pick.label ?? pick.qid);

  const rules: Scored["rules"] = { R0: null, R1: null, R2a: null, R2b: null, R3: null, R4: null };
  if (pick !== null) {
    rules.R0 = both(true);
    if (ev.page !== null) {
      const r1 = pick.start !== null && pick.label !== null && human === true;
      rules.R1 = both(r1);
      if (ev.offices !== null) {
        const against = headsConfirmedAfter(confirmed, pick.start);
        rules.R3 = {
          ifSame: r1 && !against.some((n) => n.person === "other"),
          ifOther: r1 && !against.some((n) => n.person !== "same"),
        };
        if (ev.holders !== null) {
          const serves = holds.some((s) => open(s.end, today));
          rules.R2a = both(r1 && (holds.length === 0 || serves));
          rules.R2b = both(r1 && serves);
          rules.R4 = {
            ifSame: rules.R2a.ifSame && rules.R3.ifSame,
            ifOther: rules.R2a.ifOther && rules.R3.ifOther,
          };
        }
      }
    }
  }
  return { evidence: ev, pick, pickHuman: human, pickHolds: holds, confirmed, o1: o1Holder(ev, today), rules };
}
