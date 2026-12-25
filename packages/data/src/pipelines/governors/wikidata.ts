/**
 * Asking Wikidata who holds each state's governorship (FIX-1551): four
 * questions, each over every jurisdiction at once. The states and their
 * governor's office (P1313), the office's holders on their own pages (P39), the
 * state's page (P6), and the party, family name and ids of whoever is asked for.
 *
 * The asking itself is agency-leadership's: one request at a time, 1.2 s apart,
 * a miss waited out and asked once more. A question that misses twice is asked
 * again ten at a time, and a ten that misses twice is named and left; two tens
 * in a row means Wikidata is not answering, and the rest are not asked.
 */

import { parseDate, qidOf, type Binding, type Kind } from "../agency-leadership/rule";
import { WikidataAsker } from "../agency-leadership/wikidata";
import { holderOf, type Holder } from "./rule";

const TEN = 10;
const GIVE_UP_AFTER = 2;

const quoted = (isos: readonly string[]): string => isos.map((s) => `"US-${s}"`).join(" ");
const wd = (qids: readonly string[]): string => qids.map((q) => `wd:${q}`).join(" ");
const PERSON = `
  OPTIONAL { ?person rdfs:label ?personLabel FILTER(LANG(?personLabel) = "en") }
  OPTIONAL { ?person rdfs:label ?personMul FILTER(LANG(?personMul) = "mul") }
  OPTIONAL { ?stmt pq:P580 ?start }
  OPTIONAL { ?stmt pqv:P580/wikibase:timePrecision ?startPrec }
  OPTIONAL { ?stmt pq:P582 ?end }
  OPTIONAL { ?stmt pqv:P582/wikibase:timePrecision ?endPrec }`;

export const officesQuery = (states: readonly string[]): string => `
SELECT ?iso ?office ?rank WHERE {
  VALUES ?iso { ${quoted(states)} }
  ?state wdt:P300 ?iso ; p:P1313 ?stmt .
  ?stmt ps:P1313 ?office ; wikibase:rank ?rank .
}
ORDER BY ?iso ?office`.trim();

export const holdersQuery = (offices: readonly string[]): string => `
SELECT ?office ?stmt ?person ?personLabel ?personMul ?start ?startPrec ?end ?endPrec ?rank WHERE {
  VALUES ?office { ${wd(offices)} }
  ?stmt ps:P39 ?office ; wikibase:rank ?rank .
  ?person p:P39 ?stmt .${PERSON}
}
ORDER BY ?office DESC(?start) ?stmt`.trim();

export const pagesQuery = (states: readonly string[]): string => `
SELECT ?iso ?stmt ?person ?personLabel ?personMul ?start ?startPrec ?end ?endPrec ?rank WHERE {
  VALUES ?iso { ${quoted(states)} }
  ?state wdt:P300 ?iso ; p:P6 ?stmt .
  ?stmt ps:P6 ?person ; wikibase:rank ?rank .${PERSON}
}
ORDER BY ?iso DESC(?start) ?stmt`.trim();

/** A label asked of an item that is not there is asked of every item: it stands inside the branch that has one. */
const LABEL = `OPTIONAL { ?item rdfs:label ?value FILTER(LANG(?value) = "en") } OPTIONAL { ?item rdfs:label ?valueMul FILTER(LANG(?valueMul) = "mul") }`;

/** One row a fact: a party (P102) or a family name (P734) with its rank, a Congress bioguide (P1157) or an FEC candidate id (P1839). */
export const peopleQuery = (people: readonly string[]): string => `
SELECT ?person ?what ?value ?valueMul ?end ?rank WHERE {
  VALUES ?person { ${wd(people)} }
  { ?person p:P102 ?stmt . ?stmt ps:P102 ?item ; wikibase:rank ?rank . ${LABEL} OPTIONAL { ?stmt pq:P582 ?end } BIND("party" AS ?what) }
  UNION { ?person p:P734 ?stmt . ?stmt ps:P734 ?item ; wikibase:rank ?rank . ${LABEL} BIND("family" AS ?what) }
  UNION { ?person wdt:P1157 ?value BIND("bioguide" AS ?what) }
  UNION { ?person wdt:P1839 ?value BIND("fec" AS ?what) }
}
ORDER BY ?person ?what ?value`.trim();

// ---------------------------------------------------------------------------
// The answers
// ---------------------------------------------------------------------------

/** `ended`: an end is stated, its day known (`end`) or not. */
export interface Fact { value: string; rank: string | null; end: string | null; ended: boolean }
export interface Person { parties: Fact[]; families: Fact[]; bioguides: string[]; fecs: string[] }

export interface StateAnswer {
  /** Null when the state's office or its holders went unanswered, or Wikidata names none: nothing is decided. */
  holders: Holder[] | null;
  /** Why `holders` is null. */
  why: string | null;
  /** Null when the question went unanswered: the check is not made. */
  page: Holder[] | null;
}

/** What a run needs of Wikidata, so a test can answer for it. */
export interface GovernorSource {
  states(states: readonly string[]): Promise<Map<string, StateAnswer>>;
  /** A person the question went unanswered for is not in the map. */
  people(qids: readonly string[]): Promise<Map<string, Person>>;
  /** Requests sent, a retry counted. */
  readonly asked: number;
}

const isoOf = (b: Binding): string => (b["iso"]?.value ?? "").replace(/^US-/, "");
const standing = (b: Binding): boolean => !(b["rank"]?.value ?? "").endsWith("#DeprecatedRank");

export class WikidataGovernors implements GovernorSource {
  private sent = 0;
  private readonly asker: WikidataAsker;

  /** `run` is the network and `pause` the clock; a test passes its own. */
  constructor(run: (query: string) => Promise<Binding[]>, pause?: (ms: number) => Promise<unknown>) {
    this.asker = new WikidataAsker((q) => { this.sent++; return run(q); }, pause);
  }

  get asked(): number { return this.sent; }

  /** One question over every key. Returns its rows, and the keys it went unanswered for. */
  private async ask(kind: Kind, keys: readonly string[], query: (keys: readonly string[]) => string): Promise<{ rows: Binding[]; unanswered: Set<string> }> {
    const rows: Binding[] = [], unanswered = new Set<string>();
    if (keys.length === 0) return { rows, unanswered };
    const one = async (some: readonly string[]): Promise<boolean> => {
      if ((await this.asker.ask(kind, [...some], query(some))) !== null) return false;
      rows.push(...(this.asker.requests.at(-1)?.bindings ?? []));
      return true;
    };
    if (await one(keys)) return { rows, unanswered };
    let missed = 0;
    for (let i = 0; i < keys.length; i += TEN) {
      const ten = keys.slice(i, i + TEN);
      if (missed < GIVE_UP_AFTER && (await one(ten))) { missed = 0; continue; }
      missed++;
      for (const k of ten) unanswered.add(k);
    }
    return { rows, unanswered };
  }

  async states(states: readonly string[]): Promise<Map<string, StateAnswer>> {
    const offices = await this.ask("office", states, officesQuery);
    const officesOf = new Map<string, string[]>();
    for (const b of offices.rows.filter(standing)) officesOf.set(isoOf(b), [...(officesOf.get(isoOf(b)) ?? []), qidOf(b["office"])]);

    const holders = await this.ask("holders", [...new Set([...officesOf.values()].flat())], holdersQuery);
    const holdersOf = new Map<string, Holder[]>();
    for (const b of holders.rows) holdersOf.set(qidOf(b["office"]), [...(holdersOf.get(qidOf(b["office"])) ?? []), holderOf(b)]);

    // Not answering at all: the page is not worth two more waits.
    const pages = await this.ask("page", offices.unanswered.size === states.length ? [] : states, pagesQuery);
    const pageOf = new Map<string, Holder[]>();
    for (const b of pages.rows) pageOf.set(isoOf(b), [...(pageOf.get(isoOf(b)) ?? []), holderOf(b)]);

    return new Map(states.map((s): [string, StateAnswer] => {
      const its = officesOf.get(s) ?? [], held = its.flatMap((o) => holdersOf.get(o) ?? []);
      const why = offices.unanswered.has(s) || its.some((o) => holders.unanswered.has(o)) ? "Wikidata did not answer"
        : its.length === 0 ? "Wikidata names no governor's office"
        : held.length === 0 ? "Wikidata's office has no holder at all"
        : null;
      return [s, { holders: why === null ? held : null, why, page: pages.unanswered.has(s) ? null : pageOf.get(s) ?? [] }];
    }));
  }

  async people(qids: readonly string[]): Promise<Map<string, Person>> {
    const { rows, unanswered } = await this.ask("item", qids, peopleQuery);
    const out = new Map(qids.filter((q) => !unanswered.has(q)).map((q): [string, Person] => [q, { parties: [], families: [], bioguides: [], fecs: [] }]));
    for (const b of rows.filter(standing)) {
      const person = out.get(qidOf(b["person"])), what = b["what"]?.value, value = b["value"]?.value ?? b["valueMul"]?.value;
      if (person === undefined || value === undefined) continue;
      const fact = (): Fact => ({ value, rank: b["rank"]?.value.replace(/^.*#/, "").replace(/Rank$/, "").toLowerCase() ?? null, end: parseDate(b["end"]?.value), ended: b["end"] !== undefined });
      if (what === "party") person.parties.push(fact());
      else if (what === "family") person.families.push(fact());
      else if (what === "bioguide") person.bioguides.push(value);
      else if (what === "fec") person.fecs.push(value);
    }
    return out;
  }
}
