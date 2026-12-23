/**
 * Asking Wikidata who heads an agency (cc-457's questions, shared with the
 * pipeline by cc-459): the agency's page, the office it names (P2388) and the
 * office's holders on their own pages (P39).
 *
 * One request at a time, 1.2 s or more apart. A miss (429, 5xx, a network
 * error, 70 s with no answer) waits its Retry-After, 120 s at most, and is
 * asked once more. A second miss on a batch asks its agencies one by one, and a
 * second miss on one agency skips that agency by name. Three agencies skipped
 * in a row means Wikidata is not answering: the rest are skipped unasked.
 */

import { sleep } from "../utils";
import { qidOf, type Binding, type Kind, type WikidataRequest } from "./rule";

const ENDPOINT = "https://query.wikidata.org/sparql";
const USER_AGENT = "Civitics/1.0 (civic data platform; contact@civitics.com)";
const GAP_MS = 1200;
const RETRY_CAP_S = 120;
const REQUEST_TIMEOUT_MS = 70_000;
const BATCH = 12;
const GIVE_UP_AFTER = 3;

export interface Skip { kind: Kind; agency: string; why: string }

class Miss extends Error {
  constructor(message: string, readonly retryAfter: string | null) { super(message); }
}

export async function sparql(query: string): Promise<Binding[]> {
  const qs = new URLSearchParams({ query, format: "json" });
  const resp = await fetch(`${ENDPOINT}?${qs.toString()}`, {
    headers: { accept: "application/sparql-results+json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!resp.ok) throw new Miss(`Wikidata SPARQL ${resp.status}`, resp.headers.get("retry-after"));
  const body = (await resp.json()) as { results?: { bindings?: Binding[] } };
  return body.results?.bindings ?? [];
}

function retryWaitMs(raw: string | null): number {
  if (raw === null) return 5_000;
  const secs = /^\d+$/.test(raw) ? Number(raw) : (Date.parse(raw) - Date.now()) / 1000;
  return Math.min(Math.max(Number.isFinite(secs) ? secs : 5, 1), RETRY_CAP_S) * 1000;
}

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

const wd = (qids: string[]): string => qids.map((q) => `wd:${q}`).join(" ");
const LABELS = `
  OPTIONAL { ?person rdfs:label ?personLabel FILTER(LANG(?personLabel) = "en") }
  OPTIONAL { ?person rdfs:label ?personMul FILTER(LANG(?personMul) = "mul") }`;
const DATES = `
  OPTIONAL { ?stmt pq:P580 ?start }
  OPTIONAL { ?stmt pqv:P580/wikibase:timePrecision ?startPrec }
  OPTIONAL { ?stmt pq:P582 ?end }`;

/** The agency's own page. Rank is asked, so the reader can drop what Wikidata has withdrawn. */
export const pageQuery = (agencies: string[], props: string[]): string => `
SELECT ?agency ?prop ?stmt ?person ?personLabel ?personMul ?human ?start ?startPrec ?end ?rank WHERE {
  VALUES ?agency { ${wd(agencies)} }
  VALUES (?prop ?p ?ps) { ${props.map((p) => `("${p}" p:${p} ps:${p})`).join(" ")} }
  ?agency ?p ?stmt .
  ?stmt ?ps ?person ; wikibase:rank ?rank .${LABELS}${DATES}
  BIND(EXISTS { ?person wdt:P31 wd:Q5 } AS ?human)
}
ORDER BY ?agency ?prop DESC(?start) ?stmt`.trim();

export const officeQuery = (agencies: string[]): string => `
SELECT ?agency ?office ?officeLabel ?rank WHERE {
  VALUES ?agency { ${wd(agencies)} }
  ?agency p:P2388 ?stmt .
  ?stmt ps:P2388 ?office ; wikibase:rank ?rank .
  OPTIONAL { ?office rdfs:label ?officeLabel FILTER(LANG(?officeLabel) = "en") }
}
ORDER BY ?agency ?office`.trim();

export const holdersQuery = (agencies: string[]): string => `
SELECT ?agency ?office ?stmt ?person ?personLabel ?personMul ?start ?startPrec ?end ?rank WHERE {
  VALUES ?agency { ${wd(agencies)} }
  ?agency p:P2388/ps:P2388 ?office .
  ?stmt ps:P39 ?office ; wikibase:rank ?rank .
  ?person p:P39 ?stmt .${LABELS}${DATES}
}
ORDER BY ?agency ?office DESC(?start) ?stmt`.trim();

// ---------------------------------------------------------------------------
// The asker
// ---------------------------------------------------------------------------

export interface Asked { requests: WikidataRequest[]; skipped: Skip[] }

export class WikidataAsker implements Asked {
  readonly requests: WikidataRequest[] = [];
  readonly skipped: Skip[] = [];
  private nextAt = 0;
  private missedInARow = 0;

  /** `run` and `pause` are the network and the clock; a test passes its own. */
  constructor(
    private readonly run: (query: string) => Promise<Binding[]> = sparql,
    private readonly pause: (ms: number) => Promise<unknown> = sleep,
  ) {}

  private async once(kind: Kind, agencies: string[], query: string): Promise<{ why: string; wait: number } | null> {
    const wait = this.nextAt - Date.now();
    if (wait > 0) await this.pause(wait);
    const t0 = Date.now();
    this.nextAt = t0 + GAP_MS;
    try {
      const bindings = await this.run(query);
      this.requests.push({ kind, agencies, at: new Date(t0).toISOString(), ms: Date.now() - t0, bindings });
      return null;
    } catch (err) {
      return { why: err instanceof Error ? err.message : String(err), wait: retryWaitMs(err instanceof Miss ? err.retryAfter : null) };
    }
  }

  /** null when it answered, else why it did not. */
  async ask(kind: Kind, agencies: string[], query: string): Promise<string | null> {
    const miss = await this.once(kind, agencies, query);
    if (miss === null) return null;
    console.warn(`  ${kind} ${agencies.join(",")}: ${miss.why}; once more in ${miss.wait / 1000} s`);
    await this.pause(miss.wait);
    return (await this.once(kind, agencies, query))?.why ?? null;
  }

  async askBatches(kind: Kind, qids: string[], query: (agencies: string[]) => string): Promise<void> {
    const down = () => this.missedInARow >= GIVE_UP_AFTER;
    for (let i = 0; i < qids.length; i += BATCH) {
      const batch = qids.slice(i, i + BATCH);
      if (!down() && (await this.ask(kind, batch, query(batch))) === null) continue;
      for (const q of batch) {
        const why = down() ? `not asked: ${GIVE_UP_AFTER} agencies in a row went unanswered` : await this.ask(kind, [q], query([q]));
        if (why === null) { this.missedInARow = 0; continue; }
        if (!down()) this.missedInARow++;
        this.skipped.push({ kind, agency: q, why });
      }
    }
  }

  /** The three questions `headOf` reads, over every agency; the holders only where an office is named. */
  async askHeads(qids: string[], props: string[]): Promise<void> {
    await this.askBatches("page", qids, (a) => pageQuery(a, props));
    await this.askBatches("office", qids, officeQuery);
    const named = qids.filter((q) =>
      this.requests.some((r) => r.kind === "office" && r.bindings.some((b) => qidOf(b.agency) === q)));
    await this.askBatches("holders", named, holdersQuery);
  }
}
