/**
 * Legistar Web API client.
 *
 *   https://webapi.legistar.com/v1/{Client}/{Endpoint}
 *
 * One request at a time, 150 ms apart, 1,000 rows a page. A request the feed
 * refuses, or does not answer, waits 30 s and is asked once more; three refusals
 * in a row, over any requests, end the city's run (cc-518). A caller may bound
 * the requests and the minutes: at the bound the client throws BudgetSpent
 * before it asks.
 */

import { sleep } from "../utils";

const BASE_URL  = "https://webapi.legistar.com/v1";
const PAGE_SIZE = 1000;
const POLITE_MS = 150;
const RETRY_MS  = 30_000;
/** A scheduled run waits on this API (cc-508): one that hangs must not hold the nightly. */
const TIMEOUT_MS = 60_000;
export const REFUSALS_IN_A_ROW = 3;

import type {
  LegistarBody,
  LegistarMatter,
  LegistarEvent,
  LegistarEventItem,
  LegistarVote,
  LegistarOfficeRecord,
} from "./types";

export type MatterState = Pick<LegistarMatter, "MatterId"> & { MatterStatusName: string | null };

/** How much a run may ask. `until` is a Date.now() instant. */
export interface FeedBudget { requests: number; until: number }

/** The run's bound is reached: nothing more is asked. */
export class BudgetSpent extends Error {}
/** The feed refused a request twice, or three in a row. */
export class FeedRefused extends Error {}

/** What the client asks of outside itself, so a test can answer for it. */
export interface Outside { fetch: (url: string, init: { signal: AbortSignal }) => Promise<Response>; sleep: (ms: number) => Promise<void> }

export class LegistarClient {
  requests = 0;
  refusals = 0;
  /** Milliseconds spent waiting after a refusal. */
  waited = 0;
  private inARow = 0;

  constructor(
    private readonly clientName: string,
    private readonly budget?: FeedBudget,
    private readonly outside: Outside = { fetch: (url, init) => fetch(url, init), sleep },
  ) {}

  /** The feed answers nothing any more: the city's run is over. */
  get refusing(): boolean { return this.inARow >= REFUSALS_IN_A_ROW; }

  fetchBodies(): Promise<LegistarBody[]> {
    return this.fetchAll<LegistarBody>("Bodies");
  }

  /** Person ↔ body rows with term dates: the membership signal (council-rule.ts). */
  fetchOfficeRecords(): Promise<LegistarOfficeRecord[]> {
    return this.fetchAll<LegistarOfficeRecord>("OfficeRecords");
  }

  /**
   * Every matter changed on or after `since`. By id, so a matter changed while
   * we page only joins the set: a page can repeat a row and never skip one.
   */
  async fetchMatters(since?: string): Promise<LegistarMatter[]> {
    const all = await this.fetchAll<LegistarMatter>("Matters", { $orderby: "MatterId", ...(since ? { $filter: `MatterLastModifiedUtc ge datetime'${since}'` } : {}) });
    return [...new Map(all.map((m) => [m.MatterId, m])).values()];
  }

  /** Every matter's number and state, and nothing else of it: 1,000 are 50 KB, where whole ones are 1.5 MB (cc-521). */
  async fetchMatterStates(): Promise<MatterState[]> {
    const all = await this.fetchAll<MatterState>("Matters", { $orderby: "MatterId", $select: "MatterId,MatterStatusName" });
    return [...new Map(all.map((m) => [m.MatterId, m])).values()];
  }

  /** The day of the newest bill introduced by `day`; null when the city has none. One request. */
  async newestBillDay(day: string): Promise<string | null> {
    const [m] = await this.get<LegistarMatter[]>(this.url("Matters", { $top: "1", $orderby: "MatterIntroDate desc", $filter: `MatterIntroDate le datetime'${day}'` }));
    return m?.MatterIntroDate?.slice(0, 10) ?? null;
  }

  /** Meetings from `day` (YYYY-MM-DD) on, those still ahead among them, oldest first. */
  async fetchEvents(day: string): Promise<LegistarEvent[]> {
    const all = await this.fetchAll<LegistarEvent>("Events", { $orderby: "EventId", $filter: `EventDate ge datetime'${day}'` });
    return [...new Map(all.map((e) => [e.EventId, e])).values()].sort((a, b) => a.EventDate.localeCompare(b.EventDate) || a.EventId - b.EventId);
  }

  /** One meeting's items. `EventItems?$filter=EventItemEventId eq …` is refused with a 403 (cc-518). */
  fetchEventItems(eventId: number): Promise<LegistarEventItem[]> {
    return this.fetchAll<LegistarEventItem>(`Events/${eventId}/EventItems`);
  }

  fetchVotes(eventItemId: number): Promise<LegistarVote[]> {
    return this.fetchAll<LegistarVote>(`EventItems/${eventItemId}/Votes`);
  }

  private url(endpoint: string, params: Record<string, string>): string {
    return `${BASE_URL}/${this.clientName}/${endpoint}?${new URLSearchParams(params)}`;
  }

  private async fetchAll<T>(endpoint: string, params: Record<string, string> = {}): Promise<T[]> {
    const results: T[] = [];
    for (;;) {
      const page = await this.get<T[]>(this.url(endpoint, { $top: String(PAGE_SIZE), $skip: String(results.length), ...params }));
      results.push(...page);
      if (page.length < PAGE_SIZE) return results;
    }
  }

  private async get<T>(url: string): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      if (this.budget && this.requests >= this.budget.requests) throw new BudgetSpent(`the run's ${this.budget.requests} requests are spent`);
      if (this.budget && Date.now() >= this.budget.until) throw new BudgetSpent("the run's minutes are spent");
      if (this.requests++ > 0) await this.outside.sleep(POLITE_MS);
      try {
        const res = await this.outside.fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
        // A 404 too: read as "nothing here", it hid for months that the items' address was wrong (cc-518).
        if (!res.ok) throw new Error(`HTTP ${res.status} — ${url}`);
        const data = (await res.json()) as T;
        this.inARow = 0;
        return data;
      } catch (err) {
        this.refusals++;
        this.inARow++;
        const message = (err as Error).message;
        if (this.refusing) throw new FeedRefused(`${REFUSALS_IN_A_ROW} refusals in a row, the last: ${message}`);
        if (attempt === 2) throw new FeedRefused(message);
        console.warn(`    Legistar refused (attempt ${attempt}): ${message}; asking again in 30s`);
        this.waited += RETRY_MS;
        await this.outside.sleep(RETRY_MS);
      }
    }
  }
}
