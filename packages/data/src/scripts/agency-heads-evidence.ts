/**
 * cc-457 (FIX-1527) — who heads each agency, asked three ways and scored.
 *
 *   tsx src/scripts/agency-heads-evidence.ts --store <file> --out <dir>
 *        [--from <evidence.json>] [--names <file>]
 *
 *   --store  scripts/read-agency-leadership-evidence.sql's row, as printed
 *   --out    where <UTC day>-agency-heads-evidence.md and .json are written
 *   --from   score the bindings an earlier run saved; Wikidata is not asked
 *   --names  the officials rows that match an office holder's name, a jsonb
 *            row {rows: [{norm, id, full_name, role_title, is_active, source}]}
 *
 * It opens no database connection and writes nothing but the two files. It
 * repairs nothing and chooses no rule: Craig rules on the table it prints.
 *
 * Wikidata is asked one request at a time, 1.2 s or more apart, with the
 * pipeline's User-Agent. A miss (429, 5xx, a network error) waits its
 * Retry-After, 120 s at most, and is asked once more; a second miss on a batch
 * asks its agencies one by one, and a second miss on one agency skips it by
 * name.
 *
 * The rules (R0 to R4, O1) are pure functions of the bindings and the store's
 * nomination edges. None reads is_active.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fetchAgencyLeaders } from "../pipelines/agency-leadership/index";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Term = { value: string; "xml:lang"?: string };
export type Binding = Record<string, Term | undefined>;

export interface StoreAgency { id: string; acronym: string | null; name: string; wikidata_id: string }
export interface StoreEdge {
  agency: string | null; agency_id: string; occurred_at: string | null; ended_at: string | null;
  is_current: boolean | null; strength: number | null; position_property: string | null; derived_at: string | null;
}
export interface StoreHead {
  id: string; full_name: string; role_title: string | null; is_active: boolean; updated_at: string;
  qid: string | null; linked: boolean; person_page: string | null; edges: StoreEdge[];
}
export interface StoreNomination {
  agency: string | null; agency_id: string; official_id: string; name: string | null;
  position_title: string | null; occurred_at: string | null; ended_at: string | null;
  is_current: boolean | null; strength: number | null; derived_at: string | null;
}
interface EdgeCounts {
  edges: number; open: number; is_current_true: number; is_current_true_and_ended: number;
  ended_days: Array<{ day: string; n: number }>;
}
interface RunRow {
  started_at: string; completed_at: string | null; status: string;
  rows_inserted: number | null; rows_updated: number | null; rows_failed: number | null; error_message: string | null;
}
export interface Store {
  read_at: string; agencies: StoreAgency[]; heads: StoreHead[]; nominations: StoreNomination[];
  edge_counts: Record<string, EdgeCounts>; runs: RunRow[];
}

type Kind = "pass" | "page" | "office" | "holders" | "properties" | "item";
export interface WikidataRequest {
  kind: Kind;
  /** the agencies' Q ids the request asked about; empty for properties and item */
  agencies: string[];
  at: string; ms: number; bindings: Binding[];
}
export interface Skip { kind: Kind; agency: string; why: string }

/** One statement naming a person: on the agency's page (P488 …) or on the person's own (P39). */
export interface Statement {
  prop: string; qid: string;
  /** English label, or null. The label service prints the Q id when there is none; that reads null here. */
  label: string | null;
  /** The label Wikidata keeps for every language ("mul"), or null. Printed, never scored. */
  mulLabel: string | null;
  human: boolean | null; start: string | null; startPrecision: number | null; end: string | null; rank: string | null;
}
export interface Office { qid: string; label: string | null; rank: string | null }
export interface Evidence {
  agency: StoreAgency;
  /** B1, in the order it returned; null when the pass's question was skipped. */
  pass: Statement[] | null;
  page: Statement[] | null;
  offices: Office[] | null;
  /** B4, prop "P39"; empty when the agency names no office. */
  holders: Statement[] | null;
}
export interface NameRow { norm: string; id: string; full_name: string; role_title: string | null; is_active: boolean; source: string | null }

// ---------------------------------------------------------------------------
// The pipeline's own helpers. Decision A allows one edit to its file, so these
// two are copied; the test pins both texts to the pipeline's.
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
const qidOf = (t: Term | undefined): string => (t?.value ?? "").replace(ENTITY, "");

function statementOf(b: Binding, prop: string): Statement {
  const qid = qidOf(b.person);
  const label = b.personLabel?.value ?? null;
  return {
    prop, qid,
    label: label === null || label === qid || label.startsWith(ENTITY) ? null : label,
    mulLabel: b.personMul?.value ?? null,
    human: b.human === undefined ? null : b.human.value === "true",
    start: parseDate(b.start?.value),
    startPrecision: b.startPrec === undefined ? null : Number(b.startPrec.value),
    end: parseDate(b.end?.value),
    rank: b.rank === undefined ? null : b.rank.value.replace(/^.*#/, "").replace(/Rank$/, "").toLowerCase(),
  };
}

export function evidenceFrom(store: Store, requests: WikidataRequest[]): Evidence[] {
  return store.agencies.map((agency) => {
    const q = agency.wikidata_id;
    const asked = (kind: Kind) => requests.filter((r) => r.kind === kind && r.agencies.includes(q));
    const rows = (kind: Kind): Binding[] | null => {
      const rs = asked(kind);
      if (rs.length === 0) return null;
      return rs.flatMap((r) => r.bindings).filter((b) => b.agency === undefined || qidOf(b.agency) === q);
    };
    const offices = rows("office")?.map((b): Office => ({
      qid: qidOf(b.office), label: b.officeLabel?.value ?? null,
      rank: b.rank === undefined ? null : b.rank.value.replace(/^.*#/, "").replace(/Rank$/, "").toLowerCase(),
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
// The rules
// ---------------------------------------------------------------------------

const NO_START = "1900-01-01";
const open = (end: string | null, today: string): boolean => end === null || end >= today;

/** The pass's own filter: a statement is dropped only on an end date over 15 years old. */
function recent(s: Statement, today: string): boolean {
  return s.end === null || Number(s.end.slice(0, 4)) >= Number(today.slice(0, 4)) - 15;
}

/** Newest-starting first; ties keep the order given (Array.prototype.sort is stable). */
function byNewestStart(a: Statement, b: Statement): number {
  return (b.start ?? NO_START).localeCompare(a.start ?? NO_START);
}

/** R0, today's rule: the statement the pass would mark current, or null. */
export function r0Pick(ev: Evidence, today: string): Statement | null {
  const top = (ev.pass ?? []).filter((s) => s.prop === "P488" && recent(s, today)).sort(byNewestStart)[0];
  return top !== undefined && open(top.end, today) ? top : null;
}

/** O1, the office page's own answer: the newest-starting P39 statement with a start and no past end. */
export function o1Holder(ev: Evidence, today: string): Statement | null {
  return (ev.holders ?? []).filter((s) => s.start !== null && open(s.end, today)).sort(byNewestStart)[0] ?? null;
}

export type SamePerson = "same" | "other" | "same_last_name";

/** D: equality of normalizeName; the same last word with unequal names is not decided here. */
export function samePerson(a: string, b: string): SamePerson {
  if (normalizeName(a) === normalizeName(b)) return "same";
  const last = (s: string) => normalizeName(s.trim().split(/\s+/).at(-1) ?? "");
  return last(a) !== "" && last(a) === last(b) ? "same_last_name" : "other";
}

const HEAD_TITLES = /^(secretary of|attorney general|administrator of|chair|director of|commissioner of)/i;

/** E's list: every confirmed title that begins like a head's, so one T missed is visible. */
export function looksLikeHead(title: string | null): boolean {
  return HEAD_TITLES.test((title ?? "").trim());
}

/** E, the hypothesis T: the title equals the English label of an office the agency names. */
export function titleIsHeads(title: string | null, offices: Office[]): boolean {
  const t = (title ?? "").trim().replace(/\.$/, "").trim().toLowerCase();
  if (t === "") return false;
  return offices.some((o) => o.label !== null && o.label.trim().toLowerCase().replace(/^united states /, "") === t);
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
  confirmed: Array<StoreNomination & { headTitle: boolean; person: SamePerson | null }>;
  o1: Statement | null;
  /** null when there is no pick, or a binding the rule reads was skipped */
  rules: Record<"R0" | "R1" | "R2a" | "R2b" | "R3" | "R4", Verdict | null>;
}

export function score(ev: Evidence, nominations: StoreNomination[], today: string): Scored {
  const pick = r0Pick(ev, today);
  const offices = ev.offices ?? [];
  const human = pick === null ? null : ev.page?.find((s) => s.qid === pick.qid)?.human ?? null;
  const holds = pick === null ? [] : (ev.holders ?? []).filter((s) => s.qid === pick.qid);
  const confirmed = nominations.filter((n) => n.agency_id === ev.agency.id).map((n) => ({
    ...n,
    headTitle: titleIsHeads(n.position_title, offices),
    person: pick === null || n.name === null ? null : samePerson(n.name, pick.label ?? pick.qid),
  }));

  const rules: Scored["rules"] = { R0: null, R1: null, R2a: null, R2b: null, R3: null, R4: null };
  if (pick !== null) {
    rules.R0 = both(true);
    if (ev.page !== null) {
      const r1 = pick.start !== null && pick.label !== null && human === true;
      rules.R1 = both(r1);
      if (ev.offices !== null) {
        const against = confirmed.filter((n) =>
          n.headTitle && pick.start !== null && n.occurred_at !== null && n.occurred_at > pick.start);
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

// ---------------------------------------------------------------------------
// G: R0 beside prod's rows
// ---------------------------------------------------------------------------

const isHead = (h: StoreHead): boolean => /^Head of /.test(h.role_title ?? "");
const label = (a: StoreAgency): string => a.acronym ?? a.name;

export interface Reproduction {
  activeQids: string[]; pickQids: string[];
  /** Q ids active in the store and not picked, and the other way round */
  onlyStore: string[]; onlyR0: string[];
  skipped: string[];
}

export function reproduction(store: Store, scored: Scored[]): Reproduction {
  const active = [...new Set(store.heads.filter((h) => h.is_active && isHead(h)).map((h) => h.qid ?? h.id))];
  const picks = [...new Set(scored.flatMap((s) => (s.pick === null ? [] : [s.pick.qid])))];
  return {
    activeQids: active, pickQids: picks,
    onlyStore: active.filter((q) => !picks.includes(q)),
    onlyR0: picks.filter((q) => !active.includes(q)),
    skipped: scored.filter((s) => s.evidence.pass === null).map((s) => label(s.evidence.agency)),
  };
}

// ---------------------------------------------------------------------------
// Asking Wikidata (C)
// ---------------------------------------------------------------------------

const ENDPOINT = "https://query.wikidata.org/sparql";
const USER_AGENT = "Civitics/1.0 (civic data platform; contact@civitics.com)";
const GAP_MS = 1200;
const RETRY_CAP_S = 120;
const REQUEST_TIMEOUT_MS = 70_000;
const BATCH = 12;
const PAGE_PROPS = ["P488", "P1037", "P457", "P3764", "P6774", "P7628"];
const NAMED_PROPS = ["P488", "P457", "P3764", "P6774", "P7628", "P1037", "P2388", "P39"];
const ASKED_ITEM = "Q109146906";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What the last response said, so a miss inside fetchAgencyLeaders (which keeps only the status) has its Retry-After. */
let lastResponse: { status: number; retryAfter: string | null } | null = null;

function watchFetch(): void {
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    lastResponse = null;
    const resp = await real(input, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    lastResponse = { status: resp.status, retryAfter: resp.headers.get("retry-after") };
    return resp;
  };
}

function retryWaitMs(): number {
  const raw = lastResponse?.retryAfter ?? null;
  if (raw === null) return 5_000;
  const secs = /^\d+$/.test(raw) ? Number(raw) : (Date.parse(raw) - Date.now()) / 1000;
  return Math.min(Math.max(Number.isFinite(secs) ? secs : 5, 1), RETRY_CAP_S) * 1000;
}

async function sparql(query: string): Promise<Binding[]> {
  const qs = new URLSearchParams({ query, format: "json" });
  const resp = await fetch(`${ENDPOINT}?${qs.toString()}`, {
    headers: { accept: "application/sparql-results+json", "User-Agent": USER_AGENT },
  });
  if (!resp.ok) throw new Error(`Wikidata SPARQL ${resp.status}`);
  const body = (await resp.json()) as { results?: { bindings?: Binding[] } };
  return body.results?.bindings ?? [];
}

const wd = (qids: string[]): string => qids.map((q) => `wd:${q}`).join(" ");
const LABELS = `
  OPTIONAL { ?person rdfs:label ?personLabel FILTER(LANG(?personLabel) = "en") }
  OPTIONAL { ?person rdfs:label ?personMul FILTER(LANG(?personMul) = "mul") }`;
const DATES = `
  OPTIONAL { ?stmt pq:P580 ?start }
  OPTIONAL { ?stmt pqv:P580/wikibase:timePrecision ?startPrec }
  OPTIONAL { ?stmt pq:P582 ?end }`;

const pageQuery = (agencies: string[]): string => `
SELECT ?agency ?prop ?stmt ?person ?personLabel ?personMul ?human ?start ?startPrec ?end ?rank WHERE {
  VALUES ?agency { ${wd(agencies)} }
  VALUES (?prop ?p ?ps) { ${PAGE_PROPS.map((p) => `("${p}" p:${p} ps:${p})`).join(" ")} }
  ?agency ?p ?stmt .
  ?stmt ?ps ?person ; wikibase:rank ?rank .${LABELS}${DATES}
  BIND(EXISTS { ?person wdt:P31 wd:Q5 } AS ?human)
}
ORDER BY ?agency ?prop DESC(?start) ?stmt`.trim();

const officeQuery = (agencies: string[]): string => `
SELECT ?agency ?office ?officeLabel ?rank WHERE {
  VALUES ?agency { ${wd(agencies)} }
  ?agency p:P2388 ?stmt .
  ?stmt ps:P2388 ?office ; wikibase:rank ?rank .
  OPTIONAL { ?office rdfs:label ?officeLabel FILTER(LANG(?officeLabel) = "en") }
}
ORDER BY ?agency ?office`.trim();

const holdersQuery = (agencies: string[]): string => `
SELECT ?agency ?office ?stmt ?person ?personLabel ?personMul ?start ?startPrec ?end ?rank WHERE {
  VALUES ?agency { ${wd(agencies)} }
  ?agency p:P2388/ps:P2388 ?office .
  ?stmt ps:P39 ?office ; wikibase:rank ?rank .
  ?person p:P39 ?stmt .${LABELS}${DATES}
}
ORDER BY ?agency ?office DESC(?start) ?stmt`.trim();

const propertiesQuery = `
SELECT ?property ?propertyLabel ?propertyDescription WHERE {
  VALUES ?property { ${NAMED_PROPS.map((p) => `wd:${p}`).join(" ")} }
  OPTIONAL { ?property rdfs:label ?propertyLabel FILTER(LANG(?propertyLabel) = "en") }
  OPTIONAL { ?property schema:description ?propertyDescription FILTER(LANG(?propertyDescription) = "en") }
}`.trim();

const itemQuery = `
SELECT ?what ?value ?valueLabel WHERE {
  { wd:${ASKED_ITEM} rdfs:label ?value . BIND("label" AS ?what) }
  UNION { wd:${ASKED_ITEM} schema:description ?value FILTER(LANG(?value) = "en") BIND("description" AS ?what) }
  UNION { wd:${ASKED_ITEM} wdt:P31 ?value . BIND("P31" AS ?what)
          OPTIONAL { ?value rdfs:label ?valueLabel FILTER(LANG(?valueLabel) = "en") } }
  UNION { wd:${ASKED_ITEM} owl:sameAs ?value . BIND("redirects to" AS ?what) }
}`.trim();

async function askWikidata(store: Store): Promise<{ requests: WikidataRequest[]; skipped: Skip[] }> {
  watchFetch();
  const requests: WikidataRequest[] = [];
  const skipped: Skip[] = [];
  let nextAt = 0;

  const once = async (kind: Kind, agencies: string[], run: () => Promise<Binding[]>): Promise<string | null> => {
    const wait = nextAt - Date.now();
    if (wait > 0) await sleep(wait);
    const t0 = Date.now();
    nextAt = t0 + GAP_MS;
    try {
      const bindings = await run();
      requests.push({ kind, agencies, at: new Date(t0).toISOString(), ms: Date.now() - t0, bindings });
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  };

  const ask = async (kind: Kind, agencies: string[], run: () => Promise<Binding[]>): Promise<string | null> => {
    const miss = await once(kind, agencies, run);
    if (miss === null) return null;
    const wait = retryWaitMs();
    console.warn(`  ${kind} ${agencies.join(",")}: ${miss}; once more in ${wait / 1000} s`);
    await sleep(wait);
    return once(kind, agencies, run);
  };

  const askBatches = async (kind: Kind, qids: string[], query: (a: string[]) => string): Promise<void> => {
    for (let i = 0; i < qids.length; i += BATCH) {
      const batch = qids.slice(i, i + BATCH);
      if ((await ask(kind, batch, () => sparql(query(batch)))) === null) continue;
      for (const q of batch) {
        const why = await ask(kind, [q], () => sparql(query([q])));
        if (why !== null) skipped.push({ kind, agency: q, why });
      }
    }
  };

  const qids = [...new Set(store.agencies.map((a) => a.wikidata_id))];
  for (const q of qids) {
    const why = await ask("pass", [q], async () => (await fetchAgencyLeaders(q)) as unknown as Binding[]);
    if (why !== null) skipped.push({ kind: "pass", agency: q, why });
  }
  await askBatches("page", qids, pageQuery);
  await askBatches("office", qids, officeQuery);
  const withOffice = qids.filter((q) =>
    requests.some((r) => r.kind === "office" && r.bindings.some((b) => qidOf(b.agency) === q)));
  await askBatches("holders", withOffice, holdersQuery);
  for (const [kind, query] of [["properties", propertiesQuery], ["item", itemQuery]] as const) {
    const why = await ask(kind, [], () => sparql(query));
    if (why !== null) skipped.push({ kind, agency: "", why });
  }
  return { requests, skipped };
}

// ---------------------------------------------------------------------------
// The audit's text
// ---------------------------------------------------------------------------

const cell = (s: string): string => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() || "–";
const row = (cells: string[]): string => `| ${cells.map(cell).join(" | ")} |`;
const table = (head: string[], rows: string[][]): string[] =>
  [row(head), `|${head.map(() => "---").join("|")}|`, ...rows.map(row)];

function when(s: { start: string | null; startPrecision: number | null }): string {
  if (s.start === null) return "no start";
  if (s.startPrecision === 9) return `${s.start.slice(0, 4)} (year only)`;
  if (s.startPrecision === 10) return `${s.start.slice(0, 7)} (month only)`;
  return s.start;
}
const officeName = (o: Office): string => `${o.label ?? o.qid}${o.rank === "deprecated" ? " (deprecated by Wikidata)" : ""}`;
const nameOf = (s: Statement): string => s.label ?? (s.mulLabel === null ? s.qid : `${s.mulLabel} (${s.qid}, no English label)`);
const keeps = (v: Verdict | null): string =>
  v === null ? "unread" : v.ifSame === v.ifOther ? (v.ifSame ? "yes" : "no") : "yes if the same person, no if another";

const RULES = ["R1", "R2a", "R2b", "R3", "R4"] as const;

interface Audit {
  today: string; store: Store; names: NameRow[] | null; namesReadAt: string | null;
  requests: WikidataRequest[]; skipped: Skip[]; target: string;
}

export function auditText(a: Audit): string {
  const scored = evidenceFrom(a.store, a.requests).map((ev) => score(ev, a.store.nominations, a.today));
  const g = reproduction(a.store, scored);
  const heads = a.store.heads.filter(isHead);
  const active = heads.filter((h) => h.is_active);
  const titled = new Set(heads.map((h) => h.role_title));
  const hasRow = (s: Scored) => titled.has(`Head of ${label(s.evidence.agency)}`);
  const activeAt = (s: Scored) => active.find((h) => h.role_title === `Head of ${label(s.evidence.agency)}`) ?? null;
  const byQid = (q: string) => a.store.heads.find((h) => h.qid === q) ?? null;
  const nameRows = (s: Statement): NameRow[] | null =>
    a.names === null || s.label === null ? null : a.names.filter((r) => r.norm === normalizeName(s.label ?? ""));
  const scoring = g.onlyStore.length + g.onlyR0.length <= 3;

  const line = (s: Scored): string[] => {
    const h = activeAt(s);
    const edge = h?.edges.find((e) => e.agency_id === s.evidence.agency.id) ?? null;
    const isPick = h !== null && s.pick !== null && s.pick.qid === h.qid;
    // The pass reads every rank; the agency page's rank says which statement Wikidata itself has withdrawn.
    const withdrawn = isPick && s.evidence.page?.some((x) =>
      x.prop === "P488" && x.qid === s.pick?.qid && x.start === s.pick.start && x.rank === "deprecated") === true;
    const row0 = h === null ? "none active"
      : `${h.full_name}, ${isPick && s.pick !== null ? when(s.pick) : edge?.occurred_at ?? "no start"}${withdrawn ? " (a statement deprecated by Wikidata)" : ""}`;
    const o1 = s.evidence.offices === null || s.evidence.holders === null ? "unread"
      : s.evidence.offices.length === 0 ? "no office named"
      : s.o1 === null ? "no holder read as serving" : `${nameOf(s.o1)}, ${when(s.o1)}`;
    const conf = s.confirmed.filter((n) => n.headTitle)
      .map((n) => `${n.name}, ${n.occurred_at}${n.person === "same_last_name" ? " (same_last_name)" : ""}`).join("; ");
    const verdicts = !scoring ? RULES.map(() => "not scored")
      : h !== null && !isPick ? RULES.map(() => "not R0's pick")
      : s.pick === null ? RULES.map(() => "–") : RULES.map((r) => keeps(s.rules[r]));
    return [label(s.evidence.agency), h === null && s.pick !== null ? `none active (R0 picks ${nameOf(s.pick)}, ${when(s.pick)})` : row0,
      o1, conf, ...verdicts];
  };

  const COLS = ["agency", `${a.target}'s active head, statement's start`, "O1: the office page's holder, start",
    "confirmed to the head's title", ...RULES];
  const mine = scored.filter(hasRow);
  const others = scored.filter((s) => !hasRow(s) && s.pick !== null);

  const kept = (r: (typeof RULES)[number], way: keyof Verdict): string[] => active.flatMap((h) => {
    const s = scored.find((x) => x.pick?.qid === h.qid && h.role_title === `Head of ${label(x.evidence.agency)}`);
    return s?.rules[r]?.[way] === true ? [h.full_name] : [];
  });
  const keptText = (r: (typeof RULES)[number]): string[] => {
    const same = kept(r, "ifSame"), other = kept(r, "ifOther");
    return same.length === other.length ? [String(same.length), same.join(", ")]
      : [`${same.length} or ${other.length}`, `${same.join(", ")}; the second count leaves out ${same.filter((n) => !other.includes(n)).join(", ")}`];
  };
  const left = (r: (typeof RULES)[number]): string => {
    const n = (way: keyof Verdict) => mine.filter((s) => s.rules[r]?.[way] !== true).length;
    return n("ifSame") === n("ifOther") ? String(n("ifSame")) : `${n("ifSame")} or ${n("ifOther")}`;
  };

  const withOffice = scored.filter((s) => (s.evidence.offices ?? []).length > 0);
  const o1s = scored.filter((s) => s.o1 !== null);
  const o1NoQid = o1s.filter((s) => s.o1 !== null && byQid(s.o1.qid) === null);
  const o1NoName = o1s.filter((s) => s.o1 !== null && nameRows(s.o1)?.length === 0);
  const headLike = scored.flatMap((s) => s.confirmed.filter((n) => n.headTitle || looksLikeHead(n.position_title))
    .map((n) => ({ s, n })));
  const matchedAgencies = scored.filter((s) => s.confirmed.some((n) => n.headTitle));

  const out: string[] = [];
  const p = (...lines: string[]) => out.push(...lines, "");
  p(`# Agency heads, the evidence side by side (FIX-1527)`);
  p(`The rows were read on ${a.target} at ${a.store.read_at}; Wikidata was read from ${a.requests[0]?.at ?? "–"} to ${a.requests.at(-1)?.at ?? "–"}, ${a.requests.length} requests. "Today" is ${a.today} (UTC). Nothing was repaired, and this file recommends nothing. Every binding as read is in the .json beside it.`);
  if (a.skipped.length > 0) p(`**Skipped:** ${a.skipped.map((s) => `${s.kind} ${s.agency} (${s.why})`).join("; ")}.`);

  p("## The properties, in Wikidata's words");
  const written = (prop: string) => a.store.heads.filter((h) => h.edges.some((e) => e.position_property === prop)).length;
  p(...table(["property", "English label", "description", "rows it has written"],
    NAMED_PROPS.map((prop) => {
      const b = a.requests.find((r) => r.kind === "properties")?.bindings.find((x) => qidOf(x.property) === prop);
      return [prop, b?.propertyLabel?.value ?? "none", b?.propertyDescription?.value ?? "",
        ["P1037", "P2388", "P39"].includes(prop) ? "not mapped" : String(written(prop))];
    })));

  p(`## R0 beside ${a.target}'s rows`);
  p(`R0 picks ${g.pickQids.length} people; ${g.activeQids.length} \`Head of\` rows read active. Active and not picked: ${g.onlyStore.length}. Picked and not active: ${g.onlyR0.length}.${g.skipped.length > 0 ? ` Not asked: ${g.skipped.join(", ")}.` : ""}${scoring ? "" : " **Over 3 apart, so no rule is scored.**"}`);
  const gRows = [...g.onlyStore.map((q) => ["active, not picked", q]), ...g.onlyR0.map((q) => ["picked, not active", q])].map(([side, q]) => {
    const h = byQid(q as string);
    const at = scored.filter((s) => (s.evidence.pass ?? []).some((x) => x.qid === q));
    return [side as string, `${h?.full_name ?? at[0]?.evidence.pass?.find((x) => x.qid === q)?.label ?? q} (${q})`,
      h === null ? "no row" : `${h.role_title}, ${h.is_active ? "active" : "not active"}`,
      at.map((s) => `${label(s.evidence.agency)}: ${(s.evidence.pass ?? []).filter((x) => x.qid === q)
        .map((x) => `${x.prop} ${x.start ?? "no start"} → ${x.end ?? "no end"}`).join(", ")}`).join("; ")];
  });
  if (gRows.length > 0) p(...table(["difference", "person", "row", "the statements"], gRows));

  p("## The agencies with a `Head of` row");
  p("A rule's cell says whether it keeps the row's active head. `not R0's pick` means the row is active and today's statements no longer pick it.");
  p(...table(COLS, mine.map(line)));
  p("## Other agencies where R0 picks someone");
  p(...(others.length === 0 ? ["None."] : table(COLS, others.map(line))));

  p("## The counts");
  if (scoring) p(...table(["rule", `of ${active.length} active heads, kept`, "who", `of ${mine.length} agencies with a row, left with no head`],
    RULES.map((r) => [r, ...keptText(r), left(r)])));
  p(...table(["count", "n", "which"], [
    ["agencies asked", String(scored.length), ""],
    ["name an office (P2388)", String(withOffice.length), withOffice.map((s) => label(s.evidence.agency)).join(", ")],
    ["the office page names a serving holder (O1)", String(o1s.length), o1s.map((s) => label(s.evidence.agency)).join(", ")],
    ["of those, no officials row by Q id", String(o1NoQid.length), o1NoQid.map((s) => `${label(s.evidence.agency)} ${s.o1 === null ? "" : nameOf(s.o1)}`).join(", ")],
    ["of those, no officials row by name", a.names === null ? "unread" : String(o1NoName.length), o1NoName.map((s) => `${label(s.evidence.agency)} ${s.o1 === null ? "" : nameOf(s.o1)}`).join(", ")],
    ["T matched a confirmed title", String(matchedAgencies.length), matchedAgencies.map((s) => label(s.evidence.agency)).join(", ")],
  ]));

  p("### The office page's holders and their rows");
  p(...table(["agency", "office", "holder, start", "row by Q id", "rows by name"], o1s.map((s) => {
    const o = s.o1 as Statement;
    const q = byQid(o.qid), n = nameRows(o);
    return [label(s.evidence.agency), (s.evidence.offices ?? []).map(officeName).join("; "),
      `${nameOf(o)}, ${when(o)}`, q === null ? "none" : `${q.role_title}, ${q.is_active ? "active" : "not active"}`,
      n === null ? "unread" : `${n.length}${n.length === 0 ? "" : `: ${n.map((r) => `${r.role_title ?? "no title"} (${r.source ?? "no source"}, ${r.is_active ? "active" : "not active"})`).join("; ")}`}`];
  })));

  p("### Confirmed titles that begin like a head's");
  p("T compares the title with the English label of the office the agency names.");
  p(...table(["agency", "nominee", "title", "confirmed", "T", "the office's label"], headLike.map(({ s, n }) =>
    [label(s.evidence.agency), n.name ?? "", n.position_title ?? "", n.occurred_at ?? "", n.headTitle ? "match" : "no",
      (s.evidence.offices ?? []).map(officeName).join("; ")])));

  p(`## ${ASKED_ITEM}`);
  const item = a.requests.find((r) => r.kind === "item")?.bindings ?? [];
  p(...(item.length === 0 ? ["Wikidata returned nothing for it: no label, no description, no P31, no redirect."]
    : table(["what", "value"], item.map((b) => [`${b.what?.value ?? ""}${b.value?.["xml:lang"] === undefined ? "" : ` (${b.value["xml:lang"]})`}`,
      b.valueLabel === undefined ? qidOf(b.value) : `${b.valueLabel.value} (${qidOf(b.value)})`]))));
  const itemStatements = scored.flatMap((s) => [...(s.evidence.page ?? []), ...(s.evidence.holders ?? [])]
    .filter((x) => x.qid === ASKED_ITEM).map((x) => `${label(s.evidence.agency)} ${x.prop}: ${when(x)} → ${x.end ?? "no end"}, rank ${x.rank}, ${x.human === null ? "human not asked" : x.human ? "a human" : "not a human"}`));
  p(itemStatements.length === 0 ? "No agency's page names it." : `The statements that name it: ${itemStatements.join("; ")}.`);

  p(`## The appointment edges on ${a.target}`);
  p(...table(["source", "edges", "open", "is_current true", "true and ended", "the five commonest ended_at days"],
    Object.entries(a.store.edge_counts).map(([src, c]) => [src, String(c.edges), String(c.open), String(c.is_current_true),
      String(c.is_current_true_and_ended), c.ended_days.map((d) => `${d.day} (${d.n})`).join(", ")])));
  const ended = active.flatMap((h) => h.edges.filter((e) => h.role_title === `Head of ${e.agency}` && e.ended_at !== null).map((e) => ({ h, e })));
  const lastRun = a.store.runs[0]?.started_at.slice(0, 10) ?? null;
  p(`Of the ${active.length} active heads, ${ended.length} have an edge that reads ended: ${ended.map(({ h, e }) => `${h.full_name} ${e.ended_at}`).join(", ") || "none"}. The last run started ${a.store.runs[0]?.started_at ?? "–"}; ${ended.filter(({ e }) => e.ended_at === lastRun).length} of them end on that day.`);

  p("## The Deputy Head rows (FIX-1491)");
  const deputies = a.store.heads.filter((h) => /^Deputy Head of /.test(h.role_title ?? ""));
  p(`${deputies.length} rows, ${deputies.filter((h) => h.is_active).length} active.`);
  return out.join("\n").trimEnd() + "\n";
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/** db-query prints a SET line, or a banner, before the row. */
export function rowOf<T>(text: string): T {
  const at = text.indexOf("{");
  if (at < 0) throw new Error("no jsonb row in the file");
  return JSON.parse(text.slice(at)) as T;
}

/** Pretty at the top, one line a binding: every binding is kept, and the file stays readable in a diff. */
export function evidenceJson(a: Audit): string {
  const requests = a.requests.map(({ bindings, ...r }) =>
    `    ${JSON.stringify(r).slice(0, -1)},"bindings":[${bindings.length === 0 ? "" : `\n${bindings.map((b) => `      ${JSON.stringify(b)}`).join(",\n")}\n    `}]}`);
  const lines = <T>(xs: T[]): string => (xs.length === 0 ? "[]" : `[\n${xs.map((x) => `      ${JSON.stringify(x)}`).join(",\n")}\n    ]`);
  const { agencies, heads, nominations, ...rest } = a.store;
  const store = `{\n    "agencies": ${lines(agencies)},\n    "heads": ${lines(heads)},\n    "nominations": ${lines(nominations)},\n    ${Object.entries(rest).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n    ")}\n  }`;
  return `{\n  "today": ${JSON.stringify(a.today)},\n  "target": ${JSON.stringify(a.target)},\n  "store": ${store},\n  "names_read_at": ${JSON.stringify(a.namesReadAt)},\n  "names": ${a.names === null ? "null" : lines(a.names)},\n  "skipped": ${JSON.stringify(a.skipped)},\n  "requests": [\n${requests.join(",\n")}\n  ]\n}\n`;
}

function argValue(argv: string[], name: string): string | null {
  const i = argv.indexOf(name);
  return i < 0 ? null : argv[i + 1] ?? null;
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const storeFile = argValue(argv, "--store"), outDir = argValue(argv, "--out");
  const from = argValue(argv, "--from"), namesFile = argValue(argv, "--names");
  if (storeFile === null || outDir === null) {
    console.error("Usage: tsx src/scripts/agency-heads-evidence.ts --store <file> --out <dir> [--from <evidence.json>] [--names <file>] [--target <name>]");
    process.exit(2);
  }
  const store = rowOf<Store>(readFileSync(storeFile, "utf8"));
  const saved = from === null ? null : rowOf<Audit>(readFileSync(from, "utf8"));
  const names = namesFile === null ? null : rowOf<{ read_at: string; rows: NameRow[] }>(readFileSync(namesFile, "utf8"));
  const { requests, skipped } = saved ?? (await askWikidata(store));
  const today = saved?.today ?? new Date().toISOString().slice(0, 10);
  const audit: Audit = {
    today, store, names: names?.rows ?? null, namesReadAt: names?.read_at ?? null, requests, skipped,
    target: argValue(argv, "--target") ?? "prod",
  };

  mkdirSync(outDir, { recursive: true });
  const base = join(outDir, `${today}-agency-heads-evidence`);
  writeFileSync(`${base}.json`, evidenceJson(audit));
  const missing = new Set(skipped.map((s) => s.agency));
  const text = auditText(audit);
  writeFileSync(`${base}.md`, text);
  console.info(text);
  const scored = evidenceFrom(store, requests).map((ev) => score(ev, store.nominations, today));
  console.info(`O1's holders, for the name read: ${JSON.stringify([...new Set(scored.flatMap((s) => (s.o1?.label ? [normalizeName(s.o1.label)] : [])))])}`);
  console.info(`wrote ${base}.md and .json; ${requests.length} requests, ${missing.size} skipped`);
  if (missing.size > 5) {
    console.error("More than 5 agencies skipped: the Wikidata half is not whole.");
    process.exit(1);
  }
}

if (require.main === module) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
