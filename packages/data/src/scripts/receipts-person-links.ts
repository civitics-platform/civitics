/**
 * FIX-1475 ruling Z2 (cc-365) — the weekly receipts' person-links read: the
 * linker's dry run, in-process, so a drifted or dissolved person is seen within
 * a week. Craig's Z2 (2026-12-02): the linker gets no scheduled write; it runs
 * by hand after each manifest change, and the weekly receipts file prints what
 * a dry run would write today.
 *
 * This file is the pure half: what the plan would write (drift), the holds
 * against the newest committed manifest, and the newest manifest's path. The
 * planner, the feeds, their floors and the SQL are the linker's own
 * (`./link-official-persons.ts`, `../pipelines/congress/person-links.ts`),
 * imported, never copied.
 *
 * cc-377 (Item 3): the plan reads the reviewed list (K3) and the feeds'
 * Wikidata ids (K4) as the linker's dry run does — the same file, parsed the
 * same way, so a malformed list is this section's one error line. Until the
 * list is applied on a database, its links print as drift there, as any
 * planned and unapplied link does. The counts carry the six evidence kinds,
 * the reviewed lines' outcomes and K4's `wikidata_not_own`; a person whose
 * page row is `primary_reviewed` is read by its seed key (`primaryFailures`).
 */

import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { Client } from "pg";
import {
  EVIDENCE_KINDS,
  isRetiredLinkRef,
  LINK_CLASSES,
  linkClassCounts,
  personCount,
  primaryFailures,
  WRITTEN_CLASSES,
  type LinkClass,
  type PersonPlan,
  type PlanEntry,
  type PrimaryFailure,
} from "../pipelines/congress/person-links";
import {
  buildPlan,
  fetchFeeds,
  LINKS_SQL,
  loadReviewedList,
  REVIEWED_FILE,
  PEOPLE_SQL,
  REDIRECTS_SQL,
  ROWS_SQL,
  TABLES_SQL,
  type Feeds,
  type PlanRead,
} from "./link-official-persons";
import type { QueryRecord } from "./receipts-format";
import { manifestComment } from "./promote-former-members";
import { readManifest, type Manifest, type ManifestRow } from "./remediation-manifest";

/** Drift rows, new holds and gone holds are each listed up to this many; the rest are counted. */
export const PERSON_LINKS_LIST_MAX = 20;

/** `docs/audits/*-person-links-manifest*.tsv` — the linker's committed manifests (cc-354, cc-361). */
export const PERSON_LINKS_MANIFEST_RE = /^.+-person-links-manifest.*\.tsv$/;

/** A row the linker would write today: `primary`, `link` or `dissolve`. */
export interface DriftRow {
  /** The bioguide (or, for a dissolve whose primary carries none, its row id). */
  person_key: string;
  cls: LinkClass;
  official_id: string;
  tier: string | null;
  role_title: string | null;
  evidence_kind: string | null;
  reason: string;
}

/** One hold, as the plan or a manifest lists it. A hold is the same hold when all three keys match. */
export interface HoldRow {
  person_key: string;
  cls: string;
  official_id: string;
  reason: string;
}

/** Every row the plan would write, in the plan's order: the count, and the first PERSON_LINKS_LIST_MAX. */
export function driftRows(plan: Pick<PersonPlan, "entries">, max = PERSON_LINKS_LIST_MAX): { total: number; rows: DriftRow[] } {
  const written = plan.entries.filter((e) => WRITTEN_CLASSES.has(e.cls));
  return {
    total: written.length,
    rows: written.slice(0, max).map((e: PlanEntry) => ({
      person_key: e.person_key,
      cls: e.cls,
      official_id: e.official_id,
      tier: e.tier,
      role_title: e.role_title,
      evidence_kind: e.evidence_kind,
      reason: e.reason,
    })),
  };
}

/** The plan's holds, in the plan's order. */
export function planHolds(plan: Pick<PersonPlan, "entries">): HoldRow[] {
  return plan.entries
    .filter((e) => e.cls.startsWith("hold_"))
    .map((e) => ({ person_key: e.person_key, cls: e.cls, official_id: e.official_id, reason: e.reason }));
}

/** A manifest's holds, in its order. */
export function manifestHolds(rows: readonly ManifestRow[]): HoldRow[] {
  return rows
    .filter((r) => (r["class"] ?? "").startsWith("hold_"))
    .map((r) => ({ person_key: r["person_key"] ?? "", cls: r["class"] ?? "", official_id: r["official_id"] ?? "", reason: r["reason"] ?? "" }));
}

const holdKey = (h: HoldRow): string => `${h.person_key}\t${h.cls}\t${h.official_id}`;

/**
 * The plan's holds that the manifest does not list (`new`), and the manifest's
 * that the plan no longer has (`gone`), each counted and listed up to `max`. A
 * hold whose class or person moved is one of each.
 */
export function holdDiff(
  plan: readonly HoldRow[],
  manifest: readonly HoldRow[],
  max = PERSON_LINKS_LIST_MAX,
): { new_total: number; gone_total: number; new: HoldRow[]; gone: HoldRow[] } {
  const inManifest = new Set(manifest.map(holdKey));
  const inPlan = new Set(plan.map(holdKey));
  const fresh = plan.filter((h) => !inManifest.has(holdKey(h)));
  const gone = manifest.filter((h) => !inPlan.has(holdKey(h)));
  return { new_total: fresh.length, gone_total: gone.length, new: fresh.slice(0, max), gone: gone.slice(0, max) };
}

/** The newest `*-person-links-manifest*.tsv` in `dir` BY NAME (the names lead with the date), or null. */
export function newestManifest(dir: string): string | null {
  if (!existsSync(dir)) return null;
  const names = readdirSync(dir).filter((f) => PERSON_LINKS_MANIFEST_RE.test(f)).sort();
  const last = names.at(-1);
  return last === undefined ? null : join(dir, last);
}

/** `user@host:port/db` (the manifest's `# db:` line) → `host:port`, the receipts' own `target_host` shape. */
export function manifestDbHost(db: string | null): string | null {
  if (!db) return null;
  const m = /@([^/]+)/.exec(db);
  return m ? m[1]! : null;
}

// ---------------------------------------------------------------------------
// The section's data (cc-365 D5, D6): the JSON twin's `person_links` key
// ---------------------------------------------------------------------------

/** The bound on the three feed GETs together (both attempts of each). A hung GET costs the section, never the file. */
export const PERSON_LINKS_FEEDS_TIMEOUT_MS = 60_000;

export interface PersonLinksFeed {
  file: string;
  entries: number;
  last_modified: string | null;
  etag: string | null;
}

/** The read, the plan and the diffs: what §12 prints and the JSON carries. */
export interface PersonLinksRead {
  feeds: PersonLinksFeed[];
  read: {
    /** Distinct `id.fec` the two legislators files list. */
    listed_ids: number;
    /** `officials` rows the planner read (a bioguide, a seed, or a live, prior or retired claim on a listed id). */
    rows: number;
    redirects: number;
    /** Whether `people` and `official_person_links` exist on the database read. */
    tables: boolean;
    people: number;
    links: number;
    links_by_kind: Record<string, number>;
    /** `feed_fec_id` links whose ref ends ` retired` (K1r, cc-361). */
    retired_links: number;
  };
  plan: {
    counts: Record<LinkClass, number>;
    already_linked: number;
    single_row: number;
    mixed_claims: number;
    /** K3 (cc-377): the list's lines by verdict, and the `link` lines' outcomes. */
    reviewed: { lines: Record<string, number>; outcomes: Record<string, number> };
    /** K4 (cc-377): links planned, own-key listings with no bioguide row, and the `Q`s that decide nothing. */
    wikidata: { links: number; no_primary: number; not_own: number };
  };
  /** Every row the linker would write today (`primary`, `link`, `dissolve`). Expected 0. */
  drift: { total: number; rows: DriftRow[] };
  holds: {
    total: number;
    by_class: Array<{ cls: LinkClass; rows: number; keys: number }>;
    /** Against the newest committed manifest; null when there is none (the holds print without a diff). */
    diff: {
      manifest: string;
      manifest_db_host: string | null;
      manifest_built_at: string | null;
      new_total: number;
      gone_total: number;
      new: HoldRow[];
      gone: HoldRow[];
    } | null;
  };
  /** People whose primary the apply would refuse today. Expected none. */
  primaries: { people: number; failures_total: number; failures: PrimaryFailure[] };
  timing: { feeds_ms: number; plan_ms: number; statements: number };
  /** The planner's statements on the receipts' connection, each timed. */
  queries: QueryRecord[];
}

/** D3: the read threw. The section is this one line; the rest of the file is whole. */
export interface PersonLinksFailed {
  error: string;
  elapsed_ms: number;
}

export type PersonLinksReceipt = PersonLinksRead | PersonLinksFailed;

export function isPersonLinksFailed(r: PersonLinksReceipt): r is PersonLinksFailed {
  return "error" in r;
}

/** K3's lines by verdict, and the `link` lines' outcomes (`link`, `already_linked`, a hold class, `earlier_key`). */
export function reviewedCounts(plan: Pick<PersonPlan, "reviewed">): { lines: Record<string, number>; outcomes: Record<string, number> } {
  const lines: Record<string, number> = { link: 0, never: 0, hold: 0 };
  const outcomes: Record<string, number> = {};
  for (const o of plan.reviewed) {
    lines[o.verdict] = (lines[o.verdict] ?? 0) + 1;
    if (o.verdict === "link") outcomes[o.outcome] = (outcomes[o.outcome] ?? 0) + 1;
  }
  return { lines, outcomes };
}

/** Pure: the plan and what it read → the section's data. */
export function personLinksReceipt(input: {
  feeds: Feeds;
  plan: PersonPlan;
  tables: boolean;
  read: PlanRead;
  manifest: Pick<Manifest, "path" | "rows" | "comments"> | null;
  queries: QueryRecord[];
  feeds_ms: number;
  plan_ms: number;
}): PersonLinksRead {
  const { feeds, plan, read } = input;
  const counts = linkClassCounts(plan.entries);
  const kinds: Record<string, number> = Object.fromEntries(EVIDENCE_KINDS.map((k) => [k, 0]));
  for (const l of read.links) kinds[l.evidence_kind] = (kinds[l.evidence_kind] ?? 0) + 1;
  const holdClasses = LINK_CLASSES.filter((c) => c.startsWith("hold_"));
  const held = planHolds(plan);
  const failures = primaryFailures(read.people, read.links, read.rows);
  const feed = (f: Feeds[keyof Feeds]): PersonLinksFeed => ({
    file: basename(f.ref.url),
    entries: f.listings.length,
    last_modified: f.ref.last_modified,
    etag: f.ref.etag,
  });
  return {
    feeds: [feed(feeds.current), feed(feeds.historical), feed(feeds.executive)],
    read: {
      listed_ids: read.listed_ids,
      rows: read.rows.length,
      redirects: read.redirects.length,
      tables: input.tables,
      people: read.people.length,
      links: read.links.length,
      links_by_kind: kinds,
      retired_links: read.links.filter(isRetiredLinkRef).length,
    },
    plan: {
      counts,
      already_linked: plan.already_linked,
      single_row: plan.single_row,
      mixed_claims: plan.mixed_claims,
      reviewed: reviewedCounts(plan),
      wikidata: {
        links: plan.entries.filter((e) => e.cls === "link" && e.evidence_kind === "feed_wikidata_id").length,
        no_primary: plan.wikidata_no_primary,
        not_own: plan.wikidata_not_own.length,
      },
    },
    drift: driftRows(plan),
    holds: {
      total: held.length,
      by_class: holdClasses
        .filter((c) => counts[c] > 0)
        .map((c) => ({ cls: c, rows: counts[c], keys: personCount(plan.entries, c) })),
      diff: input.manifest === null
        ? null
        : {
            manifest: basename(input.manifest.path),
            manifest_db_host: manifestDbHost(manifestComment(input.manifest, "db")),
            manifest_built_at: manifestComment(input.manifest, "built_at"),
            ...holdDiff(held, manifestHolds(input.manifest.rows)),
          },
    },
    primaries: { people: read.people.length, failures_total: failures.length, failures: failures.slice(0, PERSON_LINKS_LIST_MAX) },
    timing: { feeds_ms: input.feeds_ms, plan_ms: input.plan_ms, statements: input.queries.length },
    queries: input.queries,
  };
}

const QUERY_KEYS: ReadonlyArray<[string, string]> = [
  [ROWS_SQL, "person_links_rows"],
  [REDIRECTS_SQL, "person_links_redirects"],
  [TABLES_SQL, "person_links_tables"],
  [PEOPLE_SQL, "person_links_people"],
  [LINKS_SQL, "person_links_links"],
];

function queryKey(sql: string): string {
  if (/^\s*SET statement_timeout\b/.test(sql)) return "person_links_set_timeout";
  return QUERY_KEYS.find(([s]) => s === sql)?.[1] ?? "person_links_other";
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** `client`, with every statement timed and recorded as the receipts' Reader records its own. */
function timedClient(client: Client): { client: Client; queries: QueryRecord[] } {
  const queries: QueryRecord[] = [];
  const wrapped = {
    query: async (sql: string, params?: unknown[]) => {
      const t0 = Date.now();
      try {
        const res = await client.query(sql, params as never[]);
        queries.push({ key: queryKey(sql), sql, elapsed_ms: Date.now() - t0, error: null });
        return res;
      } catch (err) {
        queries.push({ key: queryKey(sql), sql, elapsed_ms: Date.now() - t0, error: message(err) });
        throw err;
      }
    },
  };
  return { client: wrapped as unknown as Client, queries };
}

export interface GatherOptions {
  /**
   * The receipts' own per-statement cap. `buildPlan` sets its own
   * (`READ_STATEMENT_TIMEOUT`) on the connection; this is set back after it,
   * on success and on a throw alike (D4).
   */
  restoreStatementTimeout: string;
  /** Where the committed manifests live (`docs/audits`). */
  auditsDir: string;
  /** The reviewed list (K3). The default is the linker's own, REVIEWED_FILE. */
  reviewedFile?: string;
  /** The three GETs. The default is the linker's own `fetchFeeds`. */
  feeds?: (signal: AbortSignal) => Promise<Feeds>;
  feedsTimeoutMs?: number;
  log?: (line: string) => void;
}

/**
 * D1–D4: the linker's dry run on the receipts' own read-only connection — the
 * three GETs, `buildPlan`, the newest manifest — summarised. Writes nothing
 * and claims nothing (`buildPlan` issues SET and SELECT only, under the
 * session's `default_transaction_read_only = on`). Never throws: any failure
 * (a GET, a floor, a timeout, absent tables, an unreadable manifest) is the
 * section's one error line.
 */
export async function gatherPersonLinks(client: Client, opts: GatherOptions): Promise<PersonLinksReceipt> {
  const t0 = Date.now();
  try {
    // The list first, as the linker's CLI reads it: a malformed line is the section's error, before a GET or a read.
    const list = loadReviewedList(opts.reviewedFile ?? REVIEWED_FILE);
    if ("refusal" in list) throw new Error(list.refusal);
    const feeds = await (opts.feeds ?? fetchFeeds)(AbortSignal.timeout(opts.feedsTimeoutMs ?? PERSON_LINKS_FEEDS_TIMEOUT_MS));
    const t1 = Date.now();
    const timed = timedClient(client);
    let built: Awaited<ReturnType<typeof buildPlan>> | undefined;
    let restoreErr: unknown = null;
    try {
      built = await buildPlan(timed.client, feeds, opts.log ?? (() => undefined), list.lines);
    } finally {
      try {
        await client.query(`SET statement_timeout = '${opts.restoreStatementTimeout}'`);
      } catch (err) {
        restoreErr = err;
      }
    }
    if (restoreErr !== null) throw new Error(`statement_timeout not set back to ${opts.restoreStatementTimeout}: ${message(restoreErr)}`);
    const t2 = Date.now();
    if (!built.tables) throw new Error("people / official_person_links are absent on this database");
    const path = newestManifest(opts.auditsDir);
    return personLinksReceipt({
      feeds,
      plan: built.plan,
      tables: built.tables,
      read: built.read,
      manifest: path === null ? null : readManifest(path),
      queries: timed.queries,
      feeds_ms: t1 - t0,
      plan_ms: t2 - t1,
    });
  } catch (err) {
    return { error: message(err), elapsed_ms: Date.now() - t0 };
  }
}
