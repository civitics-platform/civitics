/**
 * FIX-1475 (cc-350 L5–L7, L9) — link the `officials` rows that are one person.
 *
 * The plan is `../pipelines/congress/person-links.ts` (pure): K1 by the
 * congress-legislators feeds' `id.fec`, K1r by a retired id the member's own
 * row claims (cc-361, ruling R2), K2 by `executive.json`, the hold classes.
 * This file is its I/O: the three feed GETs, the reads, the manifest, the
 * writes, the sync row. The tables are the migration
 * `supabase/migrations/20261202001000_fix1475_people_official_person_links.sql` (cc-354).
 *
 * DRY RUN (the default). Three GETs from the host `legislator-ids-report.ts`
 * reads (`legislators-current.json`, `legislators-historical.json`,
 * `executive.json`); reads of `officials` (one scan: a bioguide, a seed, or a
 * live, prior or retired claim on a listed id), `official_redirects`, `people`
 * and `official_person_links` (an absent table reads as empty, and the log
 * says so); then a TSV manifest (`--out`, one row an `officials` row the plan
 * names) whose `# format:` line names this build's format and whose `# db:`
 * line names the database, and the class counts. Writes nothing and claims
 * nothing.
 *
 * APPLY (`--apply --manifest <tsv>`). One transaction a person: its rows and
 * its primary's locked FOR UPDATE, the `people` row (new, or the one the
 * manifest saw), the primary's link, each sibling's link — each behind
 * `linkGuardFailure`, which re-reads what the manifest saw (for a retired
 * link, against the locked primary too). A link already in place is `already_linked`
 * (a resumed run). A person left with fewer than two links is removed in the
 * same transaction. A `dissolve` row deletes a person still under two links.
 * Every refusal that needs no write — a missing file, another `# format:`,
 * another `# db:` — exits 1 BEFORE the FIX-950 claim (cc-350 L7, as L8 made
 * promote-former-members.ts). The apply then takes the claim for its whole run
 * and writes one sync row (`official_person_links`).
 *
 * VERIFY (`--verify --manifest <tsv>`). Read-only, under the same refusals: the
 * four invariants over every link (`invariantFailures`), and each written
 * manifest row read back.
 *
 * CANDIDATES (`--candidates <tsv>`, L9). Read-only. The pairs a person should
 * look at for the reviewed list: federal executive rows (a `plum_id` or a
 * `congress_nomination_id`) and `Candidate for President` stubs whose name
 * matches a member of Congress since 2001, each with both rows' stable keys.
 * It is matched BY NAME, so it is a list of candidates and never a link; nothing
 * reads it back. cc-377 D5: a pair a reviewed line names (by the member's
 * bioguide and the row's key) and a row a key links now are left out, and
 * both are counted.
 *
 * THE REVIEWED LIST (cc-377 D1). `../pipelines/congress/person-links-reviewed.tsv`
 * (`--reviewed <tsv>` reads another) is read and parsed FIRST, in every mode:
 * a malformed line exits 1 naming the line, before any GET, read or claim.
 * The dry run and the candidates plan with it (K3); the apply and the verify
 * read the manifest, which carries what the list planned.
 *
 * Run (docs/OPERATIONS.md §Person links):
 *   pnpm --filter @civitics/data data:person-links -- --out <tsv>
 *   pnpm --filter @civitics/data data:person-links -- --apply --manifest <tsv>
 *   pnpm --filter @civitics/data data:person-links -- --verify --manifest <tsv>
 *   pnpm --filter @civitics/data data:person-links -- --candidates <tsv>
 *   pnpm --filter @civitics/data data:person-links:prod -- …   (adds --allow-prod)
 * `--only <bioguide,…>` bounds the apply and the verify to those persons.
 */

import * as fs from "fs";
import * as path from "path";
import { Client } from "pg";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { runUnderProdSession } from "../lib/prod-session";
import { readManifest, type Manifest, type ManifestRow } from "./remediation-manifest";
import { startSync, completeSync, failSync } from "../pipelines/sync-log";
import {
  CURRENT_FLOOR,
  fetchFeedWith,
  HISTORICAL_FLOOR,
  LEGISLATORS_CURRENT_URL,
  LEGISLATORS_HISTORICAL_URL,
  type FeedOf,
} from "../pipelines/congress/legislator-ids-report";
import { nameKeys, parseLegislatorTerms, type FeedMember } from "../pipelines/congress/former-members";
import {
  EVIDENCE_KINDS,
  invariantFailures,
  isRetiredLink,
  isRetiredLinkRef,
  LINK_CLASSES,
  linkClassCounts,
  linkGuardFailure,
  parseExecutive,
  parseReviewedList,
  parseSourceKey,
  personCount,
  planPersonLinks,
  REVIEWED_FILE_NAME,
  ReviewedListError,
  rowHoldsKey,
  SOURCE_KEY_FIELD,
  type EvidenceKind,
  type ExecutiveEntry,
  type ExistingLink,
  type ExistingPerson,
  type LiveRow,
  type PersonPlan,
  type PersonRow,
  type Redirect,
  type ReviewedLine,
  type SourceKeyKind,
  type VerifyLink,
} from "../pipelines/congress/person-links";
import { dbIdentity, isLocalIdentity, manifestComment, REAL_TX, type TxControl } from "./promote-former-members";

export const PIPELINE = "official_person_links";
/**
 * The manifest's `# format:` value; `--apply` and `--verify` refuse any other.
 * 2 (cc-361): the `retired` column and `hold_retired_unheld` in `# counts:`.
 * 3 (cc-377): the `row_key` and `source` columns (K3, K4 and a reviewed page
 * row re-read them, D8), the two reviewed hold classes, the `# reviewed …` and
 * `# wikidata_…` lines.
 */
export const MANIFEST_FORMAT = "person-links/3";
/** 2 (cc-377): `named_by_list` and `linked_by_keys` in `# counts:`. */
export const CANDIDATES_FORMAT = "person-link-candidates/2";
/** The reviewed list (K3, D1): beside the planner. */
export const REVIEWED_FILE = path.join(__dirname, "..", "pipelines", "congress", REVIEWED_FILE_NAME);
/** The same host as the legislators files. */
export const EXECUTIVE_URL = LEGISLATORS_CURRENT_URL.replace(/legislators-current\.json$/, "executive.json");
/** executive.json is 80 entries (2026-09-24); near zero is a bad fetch. */
export const EXECUTIVE_FLOOR = 60;
/** L9: a member of Congress "since 2001" has a term ending after this day. */
export const CANDIDATES_SINCE = "2001-01-03";
const TX_STATEMENT_TIMEOUT = "30s";
const READ_STATEMENT_TIMEOUT = "120s";

// ---------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------

export interface CliArgs {
  mode: "dry-run" | "apply" | "verify" | "candidates";
  manifest: string | null;
  out: string;
  candidates: string | null;
  allowProd: boolean;
  only: string[] | null;
  /** The reviewed list's path (`--reviewed`); REVIEWED_FILE by default. */
  reviewed: string;
}

export function parseCliArgs(argv: readonly string[]): CliArgs | { error: string } {
  const value = (flag: string): string | null | undefined => {
    const i = argv.indexOf(flag);
    if (i === -1) return undefined;
    const v = argv[i + 1];
    return v && !v.startsWith("--") ? v : null;
  };
  const apply = argv.includes("--apply");
  const verify = argv.includes("--verify");
  const candidates = value("--candidates");
  if (candidates === null) return { error: "--candidates needs a path" };
  if ([apply, verify, candidates !== undefined].filter(Boolean).length > 1) return { error: "--apply, --verify and --candidates are three modes; pick one" };
  if (apply && argv.includes("--dry-run")) return { error: "--apply and --dry-run are two modes; pick one" };
  const manifest = value("--manifest");
  if (manifest === null) return { error: "--manifest needs a path" };
  if ((apply || verify) && manifest === undefined) {
    return { error: `${apply ? "--apply" : "--verify"} needs --manifest <tsv>: the apply writes only what a reviewed dry run listed` };
  }
  const out = value("--out");
  if (out === null) return { error: "--out needs a path" };
  const onlyRaw = value("--only");
  if (onlyRaw === null) return { error: "--only needs a comma-separated list of bioguides" };
  const reviewed = value("--reviewed");
  if (reviewed === null) return { error: "--reviewed needs a path" };
  return {
    mode: apply ? "apply" : verify ? "verify" : candidates !== undefined ? "candidates" : "dry-run",
    manifest: manifest ?? null,
    out: out ?? "person-links-manifest.tsv",
    candidates: candidates ?? null,
    allowProd: argv.includes("--allow-prod"),
    only: onlyRaw === undefined ? null : onlyRaw.split(",").map((s) => s.trim()).filter(Boolean),
    reviewed: reviewed ?? REVIEWED_FILE,
  };
}

/** D1: the reviewed list, parsed, or why it refuses the run. Reads the file and nothing else. */
export function loadReviewedList(file: string): { lines: ReviewedLine[] } | { refusal: string } {
  if (!fs.existsSync(file)) return { refusal: `the reviewed list ${file} does not exist` };
  try {
    return { lines: parseReviewedList(fs.readFileSync(file, "utf8"), path.basename(file)) };
  } catch (err) {
    if (err instanceof ReviewedListError) return { refusal: `the reviewed list is malformed — ${err.message}` };
    throw err;
  }
}

// ---------------------------------------------------------------------------
// The manifest
// ---------------------------------------------------------------------------

export const MANIFEST_COLUMNS = [
  "person_key", "class", "evidence_kind", "evidence_ref", "official_id", "primary_official_id", "person_id",
  "tier", "role_title", "name", "live", "claims", "retired", "seed_id", "term_start", "row_key", "source", "reason",
] as const;

export interface FeedRef {
  url: string;
  etag: string | null;
  last_modified: string | null;
}

export interface ManifestHeader {
  db: string;
  built_at: string;
  current_last_modified: string | null;
  historical_last_modified: string | null;
  executive_last_modified: string | null;
  executive_etag: string | null;
  tables: "present" | "absent";
  /** The reviewed list read (cc-377): its file name and line count. */
  reviewed_list?: string;
}

const clean = (s: string | null | undefined): string => (s ?? "").replace(/[\t\r\n]+/g, " ");

export function renderManifest(header: ManifestHeader, plan: PersonPlan): string {
  const counts = linkClassCounts(plan.entries);
  const lines = [
    "# FIX-1475 person links — scripts/link-official-persons.ts (cc-350)",
    `# format: ${MANIFEST_FORMAT}`,
    ...Object.entries(header).map(([k, v]) => `# ${k}: ${v ?? ""}`),
    `# counts: ${LINK_CLASSES.map((c) => `${c}=${counts[c]}`).join(" ")}`,
    `# already_linked: ${plan.already_linked}`,
    `# single_row: ${plan.single_row}`,
    `# retired_links: ${plan.entries.filter(isRetiredLink).length}`,
    `# mixed_claims: ${plan.mixed_claims}`,
    ...reviewedComments(plan),
    `# wikidata_links: ${plan.entries.filter((e) => e.cls === "link" && e.evidence_kind === "feed_wikidata_id").length}`,
    `# wikidata_no_primary: ${plan.wikidata_no_primary}`,
    `# wikidata_not_own: ${plan.wikidata_not_own.length}`,
    ...plan.wikidata_not_own.map((w) => `# wikidata_not_own ${w.official_id} ${w.key}=${w.q} (listed for ${w.bioguides.join(",")}) source=${w.source ?? "-"} '${clean(w.role_title)}' — ${clean(w.reason)}`),
    "# --apply writes primary, link and dissolve rows only; every hold is listed, never written. Names decide nothing.",
    MANIFEST_COLUMNS.join("\t"),
  ];
  for (const e of plan.entries) {
    const cells: Record<(typeof MANIFEST_COLUMNS)[number], string> = {
      person_key: e.person_key,
      class: e.cls,
      evidence_kind: e.evidence_kind ?? "",
      evidence_ref: e.evidence_ref,
      official_id: e.official_id,
      primary_official_id: e.primary_official_id ?? "",
      person_id: e.person_id ?? "",
      tier: e.tier ?? "",
      role_title: e.role_title ?? "",
      name: e.name,
      live: e.live ?? "",
      claims: e.claims.join(","),
      retired: e.retired.join(","),
      seed_id: e.seed_id ?? "",
      term_start: e.term_start ?? "",
      row_key: e.row_key,
      source: e.source ?? "",
      reason: e.reason,
    };
    lines.push(MANIFEST_COLUMNS.map((c) => clean(cells[c])).join("\t"));
  }
  return lines.join("\n") + "\n";
}

/** K3's lines in the manifest: the verdicts, the outcomes, one line each. */
export function reviewedComments(plan: Pick<PersonPlan, "reviewed">): string[] {
  const verdicts = (v: string) => plan.reviewed.filter((o) => o.verdict === v).length;
  const outcomes = new Map<string, number>();
  for (const o of plan.reviewed.filter((x) => x.verdict === "link")) outcomes.set(o.outcome, (outcomes.get(o.outcome) ?? 0) + 1);
  return [
    `# reviewed_lines: link=${verdicts("link")} never=${verdicts("never")} hold=${verdicts("hold")}`,
    `# reviewed_outcomes: ${[...outcomes].map(([k, n]) => `${k}=${n}`).join(" ") || "(none)"}`,
    ...plan.reviewed.map((o) => `# reviewed line ${o.line}: ${o.verdict} ${o.primary_key} ${o.row_key} → ${o.outcome} ${o.official_ids.join(",") || "(no row)"} — ${clean(o.reason)}`),
  ];
}

/** Another format or none, another database, or missing columns. Returns the refusal, or null. */
export function manifestRefusal(m: Manifest, connected: string): string | null {
  const built = manifestComment(m, "db");
  if (!built) return `manifest ${m.path} has no '# db:' line; it was not built by this script`;
  const format = manifestComment(m, "format");
  if (format !== MANIFEST_FORMAT) {
    return `manifest ${m.path} is ${format ? `format '${format}'` : "of no format (no '# format:' line)"}; ` +
      `this build reads format '${MANIFEST_FORMAT}' only — run the dry run again to build one`;
  }
  if (built !== connected) return `manifest ${m.path} was built on ${built}; this run is connected to ${connected}`;
  const missing = MANIFEST_COLUMNS.filter((c) => !m.header.includes(c));
  if (missing.length > 0) return `manifest ${m.path} lacks column(s) ${missing.join(", ")}`;
  return null;
}

/** The refusals that need no database: the file, its format, its database. */
export function manifestPreflight(args: CliArgs, identity: string): { manifest: Manifest } | { refusal: string } {
  if (!args.manifest || !fs.existsSync(args.manifest)) return { refusal: `manifest ${args.manifest ?? "(none)"} does not exist` };
  let m: Manifest;
  try {
    m = readManifest(args.manifest);
  } catch (err) {
    return { refusal: err instanceof Error ? err.message : String(err) };
  }
  const refusal = manifestRefusal(m, identity);
  return refusal ? { refusal } : { manifest: m };
}

/** The rows a run touches: `--only` persons, in manifest order. */
export function boundRows(rows: readonly ManifestRow[], only: string[] | null): ManifestRow[] {
  return only ? rows.filter((r) => only.includes(r["person_key"] ?? "")) : [...rows];
}

// ---------------------------------------------------------------------------
// The reads
// ---------------------------------------------------------------------------

/**
 * Every row a listing's ids can reach — a live, prior or retired claim, the
 * retired one in either shape (D6, cc-361) — every bioguide row and every seed
 * row. cc-377: and every row holding a listed member's `id.wikidata` (K4, in
 * `wikidata_id` or `plum_id`) or a reviewed line's key (K3: `$1` carries its
 * `fec:` ids, `$2` its `wikidata:`, `$3` its `plum:`, `$4` its `nomination:`),
 * with `metadata->>'source'`. One scan of `officials`: the arms are one WHERE,
 * never a second query.
 */
export const ROWS_SQL = `
SELECT id::text, tier, role_title, full_name, term_start::text AS term_start, source_ids, metadata->>'source' AS source
  FROM public.officials
 WHERE source_ids ? 'congress_gov'
    OR source_ids ? 'official_seed_id'
    OR source_ids->>'fec_candidate_id' = ANY ($1::text[])
    OR (jsonb_typeof(source_ids->'prior_fec_candidate_ids') = 'array'
        AND source_ids->'prior_fec_candidate_ids' ?| $1::text[])
    OR (jsonb_typeof(source_ids->'merged_fec_candidate_ids') = 'array'
        AND source_ids->'merged_fec_candidate_ids' ?| $1::text[])
    OR source_ids->>'merged_fec_candidate_id' = ANY ($1::text[])
    OR (source_ids ? 'wikidata_id' AND source_ids->>'wikidata_id' = ANY ($2::text[]))
    OR (source_ids ? 'plum_id' AND source_ids->>'plum_id' = ANY ($3::text[]))
    OR (source_ids ? 'congress_nomination_id' AND source_ids->>'congress_nomination_id' = ANY ($4::text[]))`;

/** ROWS_SQL's four arrays: the feeds' ids and Wikidata ids, and the reviewed lines' keys. Sorted, distinct. */
export function rowsSqlParams(feeds: Pick<Feeds, "current" | "historical">, reviewed: readonly ReviewedLine[]): [string[], string[], string[], string[]] {
  const members = [...feeds.current.listings, ...feeds.historical.listings];
  const keys = reviewed.flatMap((l) => [l.primary, l.row]);
  const of = (kind: SourceKeyKind) => keys.filter((k) => k.kind === kind).map((k) => k.value);
  const qs = members.map((m) => m.wikidata).filter((q): q is string => typeof q === "string" && /^Q[0-9]+$/.test(q));
  const set = (xs: string[]) => [...new Set(xs)].sort();
  return [
    set([...members.flatMap((m) => m.fec), ...of("fec")]),
    set([...qs, ...of("wikidata")]),
    set([...qs, ...of("plum")]),
    set(of("nomination")),
  ];
}

/** D1's `merged_into` test: the single-hop forwarding table (FIX-1278). */
export const REDIRECTS_SQL = `SELECT old_id::text, new_id::text FROM public.official_redirects`;

export const TABLES_SQL = `SELECT (to_regclass('public.people') IS NOT NULL AND to_regclass('public.official_person_links') IS NOT NULL) AS present`;
export const PEOPLE_SQL = `SELECT id::text, primary_official_id::text FROM public.people`;
/** `evidence_ref` (cc-365): the planner ignores it; the weekly receipt counts retired links and reads each primary's key by it. */
export const LINKS_SQL = `SELECT official_id::text, person_id::text, evidence_kind, evidence_ref FROM public.official_person_links`;

async function tablesPresent(c: Client): Promise<boolean> {
  return (await c.query<{ present: boolean }>(TABLES_SQL)).rows[0]?.present === true;
}

async function readLinkState(c: Client): Promise<{ people: ExistingPerson[]; links: ExistingLink[] }> {
  return {
    people: (await c.query<ExistingPerson>(PEOPLE_SQL)).rows,
    links: (await c.query<ExistingLink>(LINKS_SQL)).rows,
  };
}

export interface Feeds {
  current: FeedOf<FeedMember>;
  historical: FeedOf<FeedMember>;
  executive: FeedOf<ExecutiveEntry>;
}

/**
 * The three GETs, through the tree's fetch and floors. Exported for the weekly
 * receipts' person-links read (cc-365), which passes `signal` to bound them.
 */
export function fetchFeeds(signal?: AbortSignal): Promise<Feeds> {
  return Promise.all([
    fetchFeedWith(LEGISLATORS_CURRENT_URL, CURRENT_FLOOR, parseLegislatorTerms, signal),
    fetchFeedWith(LEGISLATORS_HISTORICAL_URL, HISTORICAL_FLOOR, parseLegislatorTerms, signal),
    fetchFeedWith(EXECUTIVE_URL, EXECUTIVE_FLOOR, parseExecutive, signal),
  ]).then(([current, historical, executive]) => ({ current, historical, executive }));
}

/** What `buildPlan` read, as it read it (cc-365: the weekly receipt counts it and checks the primaries over it). */
export interface PlanRead {
  /** Distinct `id.fec` the two legislators files list. */
  listed_ids: number;
  rows: PersonRow[];
  redirects: Redirect[];
  people: ExistingPerson[];
  links: ExistingLink[];
}

/** The plan on the database `c` is connected to. Reads only. `reviewed`: the list's lines (K3); none plans no K3. */
export async function buildPlan(
  c: Client,
  feeds: Feeds,
  log: (l: string) => void,
  reviewed: readonly ReviewedLine[] = [],
): Promise<{ plan: PersonPlan; tables: boolean; read: PlanRead }> {
  await c.query(`SET statement_timeout = '${READ_STATEMENT_TIMEOUT}'`);
  const ids = [...new Set([...feeds.current.listings, ...feeds.historical.listings].flatMap((m) => m.fec))].sort();
  const rows = (await c.query<PersonRow>(ROWS_SQL, rowsSqlParams(feeds, reviewed))).rows;
  const redirects = (await c.query<Redirect>(REDIRECTS_SQL)).rows;
  const tables = await tablesPresent(c);
  const state: { people: ExistingPerson[]; links: ExistingLink[] } = tables ? await readLinkState(c) : { people: [], links: [] };
  log(`  officials rows read: ${rows.length} (bioguide, seed, a live, prior or retired claim on one of ${ids.length} listed ids, a listed Wikidata id, or a reviewed line's key); official_redirects: ${redirects.length}`);
  log(tables
    ? `  people: ${state.people.length}; official_person_links: ${state.links.length}`
    : "  people / official_person_links: absent on this database — read as empty (the apply and the verify need them)");
  const plan = planPersonLinks({
    feeds: [
      { file: "legislators-current.json", listings: feeds.current.listings },
      { file: "legislators-historical.json", listings: feeds.historical.listings },
    ],
    executive: feeds.executive.listings,
    rows,
    links: state.links,
    people: state.people,
    redirects,
    reviewed,
  });
  return { plan, tables, read: { listed_ids: ids.length, rows, redirects, people: state.people, links: state.links } };
}

// ---------------------------------------------------------------------------
// The modes
// ---------------------------------------------------------------------------

export interface DryRunDeps {
  feeds?: () => Promise<Feeds>;
  log?: (line: string) => void;
  /** The reviewed list's lines (K3); none by default — the CLI passes the file's. */
  reviewed?: readonly ReviewedLine[];
}

/** How many `not_own` rows the dry run names; the manifest names all. */
export const WIKIDATA_NOT_OWN_LOG_MAX = 30;

/** The dry run. Writes the manifest file and nothing else; returns the exit code. */
export async function runDryRun(args: CliArgs, c: Client, identity: string, deps: DryRunDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.info(l));
  const feeds = await (deps.feeds ?? fetchFeeds)();
  for (const [k, f] of Object.entries(feeds) as Array<[string, FeedOf<unknown>]>) {
    log(`  ${k.padEnd(10)} ${f.listings.length} entries, Last-Modified ${f.ref.last_modified ?? "?"}, etag ${f.ref.etag ?? "?"}`);
  }
  const reviewed = deps.reviewed ?? [];
  const { plan, tables } = await buildPlan(c, feeds, log, reviewed);
  const counts = linkClassCounts(plan.entries);
  const kinds = (k: EvidenceKind) => plan.entries.filter((e) => (e.cls === "link" || e.cls === "primary") && e.evidence_kind === k).length;
  log(`\n  people to create: ${plan.entries.filter((e) => e.cls === "primary" && !e.person_id).length}; ` +
    `links to write: ${counts.primary + counts.link} (${EVIDENCE_KINDS.map((k) => `${k} ${kinds(k)}`).join(", ")}); ` +
    `already linked: ${plan.already_linked}; dissolve: ${counts.dissolve}`);
  for (const l of reviewedComments(plan)) log(`  ${l.slice(2)}`);
  const wd = plan.entries.filter((e) => e.evidence_kind === "feed_wikidata_id" && e.cls === "link");
  log(`  K4 wikidata links: ${wd.length}; listings whose own-key row has no bioguide row: ${plan.wikidata_no_primary}; wikidata_not_own: ${plan.wikidata_not_own.length}`);
  for (const e of wd) log(`    ${e.person_key} ← ${e.official_id} ${e.row_key} source ${e.source ?? "-"} '${e.role_title ?? ""}' '${e.name}'`);
  for (const w of plan.wikidata_not_own.slice(0, WIKIDATA_NOT_OWN_LOG_MAX)) {
    log(`    not own: ${w.official_id} ${w.key}=${w.q} (listed for ${w.bioguides.join(",")}) source ${w.source ?? "-"} '${w.role_title ?? ""}' '${w.name}' — ${w.reason}`);
  }
  if (plan.wikidata_not_own.length > WIKIDATA_NOT_OWN_LOG_MAX) log(`    …and ${plan.wikidata_not_own.length - WIKIDATA_NOT_OWN_LOG_MAX} more (the manifest names every one)`);
  log(`  retired links: ${plan.entries.filter(isRetiredLink).length} (feed_fec_id by a retired id the primary claims; the ref ends 'retired')`);
  log(`  classes: ${LINK_CLASSES.map((k) => `${k} ${counts[k]}`).join(" · ")}`);
  log(`  listings with no bioguide row that one row alone claims or retired (nobody to link): ${plan.single_row}`);
  log(`  mixed_claims: ${plan.mixed_claims} (rows with a live or prior claim and a retired id: K1's by the claim, the retired id unread)`);
  for (const k of LINK_CLASSES.filter((x) => x.startsWith("hold_") || x === "dissolve")) {
    const held = plan.entries.filter((e) => e.cls === k);
    if (held.length === 0) continue;
    log(`  ${k}: ${held.length} row(s), ${personCount(plan.entries, k)} person key(s)`);
    for (const e of held) log(`    ${e.person_key} ← ${e.official_id} ${e.tier ?? "-"} '${e.role_title ?? ""}' live ${e.live ?? "-"}${e.retired.length ? ` retired ${e.retired.join(",")}` : ""}${e.seed_id ? ` seed ${e.seed_id}` : ""} — ${e.reason}`);
  }
  const header: ManifestHeader = {
    db: identity,
    built_at: new Date().toISOString(),
    current_last_modified: feeds.current.ref.last_modified,
    historical_last_modified: feeds.historical.ref.last_modified,
    executive_last_modified: feeds.executive.ref.last_modified,
    executive_etag: feeds.executive.ref.etag,
    tables: tables ? "present" : "absent",
    reviewed_list: `${path.basename(args.reviewed)} (${reviewed.length} lines)`,
  };
  fs.writeFileSync(args.out, renderManifest(header, plan), "utf8");
  log(`\n  manifest: ${path.resolve(args.out)} (${plan.entries.length} rows; nothing was written to the database)`);
  return 0;
}

export type LinkOutcome = "linked" | "already_linked" | { refused: string };

export interface PersonOutcome {
  person_key: string;
  person_id: string | null;
  /** created: a new person; existing: links added to one; removed: under two links at the end; refused: nothing written. */
  person: "created" | "existing" | "removed" | "refused";
  reason: string | null;
  /** `retired`: a K1r link (the manifest row claims nothing and retired something). */
  links: Array<{ official_id: string; evidence_kind: string; retired: boolean; outcome: LinkOutcome }>;
}

/** A manifest row that is a retired link (K1r), as `isRetiredLink` reads a plan entry. */
export function isRetiredRow(r: ManifestRow): boolean {
  return r["class"] === "link" && r["evidence_kind"] === "feed_fec_id" && (r["claims"] ?? "") === "" && (r["retired"] ?? "") !== "";
}

const LOCK_SQL = `
SELECT id::text, tier, term_start::text AS term_start, source_ids, metadata->>'source' AS source, full_name
  FROM public.officials WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE`;
const BIOGUIDE_COUNT_SQL = `SELECT count(*)::int AS n FROM public.officials WHERE source_ids->>'congress_gov' = $1`;
/** D8: a reviewed page row's seed is on one row. */
const SEED_COUNT_SQL = `SELECT count(*)::int AS n FROM public.officials WHERE source_ids->>'official_seed_id' = $1`;
/** D4/D8: the rows of a person that carry a bioguide (a `seed:` person holds none). */
const PERSON_BIOGUIDE_SQL = `
SELECT count(*)::int AS n FROM public.official_person_links l JOIN public.officials o ON o.id = l.official_id
 WHERE l.person_id = $1::uuid AND o.source_ids ? 'congress_gov'`;
const PERSON_OF_PRIMARY_SQL = `SELECT id::text FROM public.people WHERE primary_official_id = $1::uuid FOR UPDATE`;
export const INSERT_PERSON_SQL = `INSERT INTO public.people (display_name, primary_official_id) VALUES ($1, $2::uuid) RETURNING id::text`;
export const INSERT_LINK_SQL = `
INSERT INTO public.official_person_links (official_id, person_id, evidence_kind, evidence_ref)
VALUES ($1::uuid, $2::uuid, $3, $4)
ON CONFLICT (official_id) DO NOTHING
RETURNING official_id::text`;
const LINK_OF_SQL = `SELECT person_id::text, evidence_kind FROM public.official_person_links WHERE official_id = $1::uuid`;
const LINK_COUNT_SQL = `SELECT count(*)::int AS n FROM public.official_person_links WHERE person_id = $1::uuid`;
export const DELETE_PERSON_SQL = `DELETE FROM public.people WHERE id = $1::uuid`;
export const DISSOLVE_SQL = `
DELETE FROM public.people p
 WHERE p.id = $1::uuid AND p.primary_official_id = $2::uuid
   AND (SELECT count(*) FROM public.official_person_links l WHERE l.person_id = p.id) < 2
RETURNING p.id::text`;

/**
 * D8: how many `officials` rows hold a source key (D2), as `rowHoldsKey` reads
 * it — `fec:` an authoritative claim (live or prior, not retired in either
 * shape), the rest their one field. `$1` is the key's value.
 */
export function keyHoldersSql(kind: SourceKeyKind): string {
  if (kind === "fec") {
    return `SELECT count(*)::int AS n FROM public.officials
 WHERE (source_ids->>'fec_candidate_id' = $1
        OR COALESCE(jsonb_typeof(source_ids->'prior_fec_candidate_ids') = 'array' AND source_ids->'prior_fec_candidate_ids' ? $1, false))
   AND NOT COALESCE(jsonb_typeof(source_ids->'merged_fec_candidate_ids') = 'array' AND source_ids->'merged_fec_candidate_ids' ? $1, false)
   AND source_ids->>'merged_fec_candidate_id' IS DISTINCT FROM $1`;
  }
  return `SELECT count(*)::int AS n FROM public.officials WHERE source_ids->>'${SOURCE_KEY_FIELD[kind]}' = $1`;
}

/**
 * One person, one transaction: the person row, its primary's link, each sibling's — or nothing.
 *
 * cc-377: a `seed:` person (D4) is keyed on its seed: its page row is linked
 * `primary_reviewed` with the manifest's ref, the seed must be on that row
 * alone, and no row of the person may carry a bioguide. A reviewed link (K3)
 * re-reads its row key under the lock and counts the rows holding it; a
 * Wikidata link (K4) re-reads its `Q`, its key and its source (D8).
 */
export async function applyPerson(c: Client, rows: readonly ManifestRow[], tx: TxControl = REAL_TX): Promise<PersonOutcome> {
  const key = rows[0]!["person_key"]!;
  const primaryId = rows[0]!["primary_official_id"]!;
  const manifestPerson = rows[0]!["person_id"] || null;
  const seed = key.startsWith("seed:") ? key.slice("seed:".length) : null;
  const primaryKind: EvidenceKind = seed !== null ? "primary_reviewed" : "primary_bioguide";
  const primaryRow = rows.find((r) => r["class"] === "primary");
  // A bioguide person's page row is keyed on its bioguide; a seed person's on the reviewed line's ref, which only its primary row carries.
  const primaryRef = primaryRow?.["evidence_ref"] || (seed === null ? key : null);
  const out: PersonOutcome = { person_key: key, person_id: null, person: "refused", reason: null, links: [] };
  const refuse = async (reason: string): Promise<PersonOutcome> => {
    await tx.rollback(c);
    return { ...out, person: "refused", reason, links: [] };
  };
  await tx.begin(c);
  try {
    await c.query(`SET LOCAL statement_timeout = '${TX_STATEMENT_TIMEOUT}'`);
    const live = new Map((await c.query<LiveRow & { full_name: string | null }>(
      LOCK_SQL, [[...new Set([primaryId, ...rows.map((r) => r["official_id"]!)])]],
    )).rows.map((r) => [r.id, r]));
    const primary = live.get(primaryId);
    const pf = linkGuardFailure({ cls: "primary", evidence_kind: primaryKind, person_key: key, claims: "", seed_id: seed ?? "", term_start: "" }, primary);
    if (pf) return refuse(pf);
    const n = (await c.query<{ n: number }>(seed !== null ? SEED_COUNT_SQL : BIOGUIDE_COUNT_SQL, [seed ?? key])).rows[0]!.n;
    if (n !== 1) return refuse(`${key} is on ${n} rows`);

    let person = (await c.query<{ id: string }>(PERSON_OF_PRIMARY_SQL, [primaryId])).rows[0]?.id ?? null;
    if (manifestPerson && person !== manifestPerson) return refuse(person ? `person_moved ${person}` : "person_gone");
    if (seed !== null && person) {
      const nb = (await c.query<{ n: number }>(PERSON_BIOGUIDE_SQL, [person])).rows[0]!.n;
      if (nb > 0) return refuse(`the person of ${key} holds ${nb} row(s) carrying a bioguide`);
    }
    if (primaryRef === null) {
      // The manifest extends a seed person and carries no primary row: its page row must be linked so already.
      const had = person ? (await c.query<{ person_id: string; evidence_kind: string }>(LINK_OF_SQL, [primaryId])).rows[0] : undefined;
      if (!(had?.person_id === person && had?.evidence_kind === primaryKind)) return refuse(`no primary row in the manifest and ${primaryId} is not linked ${primaryKind}`);
    }
    let created = false;
    if (!person) {
      person = (await c.query<{ id: string }>(INSERT_PERSON_SQL, [primary!.full_name || key, primaryId])).rows[0]!.id;
      created = true;
    }
    out.person_id = person;

    const link = async (officialId: string, kind: string, ref: string): Promise<LinkOutcome> => {
      if ((await c.query(INSERT_LINK_SQL, [officialId, person, kind, ref])).rows.length === 1) return "linked";
      const had = (await c.query<{ person_id: string; evidence_kind: string }>(LINK_OF_SQL, [officialId])).rows[0];
      return had?.person_id === person && had.evidence_kind === kind ? "already_linked" : { refused: `linked to person ${had?.person_id ?? "?"} as ${had?.evidence_kind ?? "?"}` };
    };
    const p: LinkOutcome = primaryRef === null ? "already_linked" : await link(primaryId, primaryKind, primaryRef);
    if (typeof p === "object") return refuse(`primary ${p.refused}`);
    out.links.push({ official_id: primaryId, evidence_kind: primaryKind, retired: false, outcome: p });
    for (const r of rows.filter((x) => x["class"] === "link")) {
      // The primary's row is in LOCK_SQL's set, so a retired link's re-read of it (D5) is under the same lock.
      const rowKey = r["row_key"] ?? "";
      let holders: number | undefined;
      if (r["evidence_kind"] === "reviewed") {
        const k = parseSourceKey(rowKey);
        if (!("error" in k)) holders = (await c.query<{ n: number }>(keyHoldersSql(k.kind), [k.value])).rows[0]!.n;
      }
      const g = linkGuardFailure({
        cls: "link", evidence_kind: r["evidence_kind"]!, person_key: key,
        claims: r["claims"] ?? "", retired: r["retired"] ?? "", seed_id: r["seed_id"] ?? "", term_start: r["term_start"] ?? "",
        row_key: rowKey, source: r["source"] ?? "",
      }, live.get(r["official_id"]!), primary, holders);
      const outcome: LinkOutcome = g ? { refused: g } : await link(r["official_id"]!, r["evidence_kind"]!, r["evidence_ref"]!);
      out.links.push({ official_id: r["official_id"]!, evidence_kind: r["evidence_kind"]!, retired: isRetiredRow(r), outcome });
    }
    const total = (await c.query<{ n: number }>(LINK_COUNT_SQL, [person])).rows[0]!.n;
    if (total < 2) {
      await c.query(DELETE_PERSON_SQL, [person]);
      await tx.commit(c);
      return { ...out, person: "removed", reason: `${total} link${total === 1 ? "" : "s"} at the end` };
    }
    await tx.commit(c);
    return { ...out, person: created ? "created" : "existing" };
  } catch (err) {
    await tx.rollback(c).catch(() => undefined);
    throw err;
  }
}

export interface ApplyResult {
  persons: number;
  created: number;
  existing: number;
  removed: number;
  refused_persons: number;
  linked: Record<string, number>;
  /** Of `linked.feed_fec_id`, the retired links (K1r). */
  retired_linked: number;
  already_linked: number;
  refused_links: number;
  dissolved: number;
  refused_dissolve: number;
  held_listed: number;
  refused_named: Array<{ person_key: string; official_id: string | null; reason: string }>;
  wall_ms: number;
}

/** Every person of the manifest's rows, then every dissolve. */
export async function applyPersonLinks(opts: {
  client: Client;
  rows: readonly ManifestRow[];
  tx?: TxControl;
  log?: (line: string) => void;
}): Promise<ApplyResult> {
  const log = opts.log ?? ((l: string) => console.info(l));
  const tx = opts.tx ?? REAL_TX;
  const t0 = Date.now();
  const out: ApplyResult = {
    persons: 0, created: 0, existing: 0, removed: 0, refused_persons: 0, linked: {}, retired_linked: 0, already_linked: 0,
    refused_links: 0, dissolved: 0, refused_dissolve: 0, held_listed: 0, refused_named: [], wall_ms: 0,
  };
  const groups = new Map<string, ManifestRow[]>();
  for (const r of opts.rows) {
    const cls = r["class"];
    if (cls === "primary" || cls === "link") groups.set(r["person_key"]!, [...(groups.get(r["person_key"]!) ?? []), r]);
    else if (cls !== "dissolve") out.held_listed++;
  }
  for (const [key, rows] of groups) {
    out.persons++;
    const o = await applyPerson(opts.client, rows, tx);
    if (o.person === "refused") {
      out.refused_persons++;
      out.refused_named.push({ person_key: key, official_id: null, reason: o.reason! });
      log(`  REFUSED ${key} — ${o.reason}`);
      continue;
    }
    out[o.person]++;
    for (const l of o.links) {
      if (l.outcome === "linked") {
        out.linked[l.evidence_kind] = (out.linked[l.evidence_kind] ?? 0) + 1;
        if (l.retired) out.retired_linked++;
      } else if (l.outcome === "already_linked") out.already_linked++;
      else {
        out.refused_links++;
        out.refused_named.push({ person_key: key, official_id: l.official_id, reason: l.outcome.refused });
        log(`  REFUSED ${key} ← ${l.official_id} — ${l.outcome.refused}`);
      }
    }
    const written = o.links.filter((l) => l.outcome === "linked").length;
    log(`  ${o.person.padEnd(8)} ${key} → person ${o.person_id}; ${written} link(s) written${o.reason ? ` — ${o.reason}` : ""}`);
  }
  for (const r of opts.rows.filter((x) => x["class"] === "dissolve")) {
    await tx.begin(opts.client);
    try {
      const gone = (await opts.client.query(DISSOLVE_SQL, [r["person_id"], r["primary_official_id"]])).rows.length === 1;
      await tx.commit(opts.client);
      if (gone) {
        out.dissolved++;
        log(`  dissolve ${r["person_key"]} — person ${r["person_id"]}`);
      } else {
        out.refused_dissolve++;
        out.refused_named.push({ person_key: r["person_key"]!, official_id: null, reason: "dissolve: the person is gone or holds two links now" });
      }
    } catch (err) {
      await tx.rollback(opts.client).catch(() => undefined);
      throw err;
    }
  }
  out.wall_ms = Date.now() - t0;
  return out;
}

/** The apply. A refused manifest reads and writes nothing; returns the exit code. */
export async function runApply(args: CliArgs, c: Client, identity: string): Promise<number> {
  const pre = manifestPreflight(args, identity);
  if ("refusal" in pre) {
    console.error(`✗ REFUSED — ${pre.refusal}. Nothing was written.`);
    return 1;
  }
  const m = pre.manifest;
  if (!(await tablesPresent(c))) {
    console.error(`✗ REFUSED — people / official_person_links are not on ${identity}. Nothing was written.`);
    return 1;
  }
  const rows = boundRows(m.rows, args.only);
  const logId = await startSync(PIPELINE);
  try {
    const r = await applyPersonLinks({ client: c, rows });
    console.info(
      `\n  applied: people created ${r.created}, extended ${r.existing}, removed ${r.removed}, refused ${r.refused_persons}; ` +
        `links ${JSON.stringify(r.linked)} (retired ${r.retired_linked}); already ${r.already_linked}; refused links ${r.refused_links}; ` +
        `dissolved ${r.dissolved}; holds listed ${r.held_listed}; ${r.wall_ms} ms`,
    );
    await completeSync(logId, {
      inserted: Object.values(r.linked).reduce((a, b) => a + b, 0),
      updated: 0,
      failed: r.refused_persons + r.refused_links + r.refused_dissolve,
      estimatedMb: 0,
      metadata: {
        db: identity,
        manifest: path.basename(m.path),
        manifest_format: MANIFEST_FORMAT,
        manifest_built_at: manifestComment(m, "built_at"),
        feeds_last_modified: {
          current: manifestComment(m, "current_last_modified"),
          historical: manifestComment(m, "historical_last_modified"),
          executive: manifestComment(m, "executive_last_modified"),
        },
        bounded: { only: args.only },
        people: { created: r.created, extended: r.existing, removed: r.removed, refused: r.refused_persons, dissolved: r.dissolved },
        links: r.linked,
        retired_links: r.retired_linked,
        already_linked: r.already_linked,
        refused_named: r.refused_named,
        wall_ms: r.wall_ms,
      },
    });
    return 0;
  } catch (err) {
    await failSync(logId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

export const VERIFY_LINKS_SQL = `
SELECT l.person_id::text, l.official_id::text, l.evidence_kind, l.evidence_ref,
       o.source_ids->>'congress_gov' AS bioguide, p.primary_official_id::text
  FROM public.official_person_links l
  JOIN public.people p ON p.id = l.person_id
  JOIN public.officials o ON o.id = l.official_id`;

/**
 * Why a written manifest row does not read back, or null: linked, to the
 * manifest's primary's person, as its kind, recording its ref — so a retired
 * link reads back as one (its ref ends ` retired`, cc-361).
 */
export function readBackFailure(r: ManifestRow, byOfficial: ReadonlyMap<string, VerifyLink>, people: ReadonlyMap<string, ExistingPerson>): string | null {
  const who = `${r["person_key"]} ${r["class"]} ${r["official_id"]}`;
  if (r["class"] === "dissolve") return people.has(r["person_id"] ?? "") ? `${who}: person ${r["person_id"]} still stands` : null;
  const l = byOfficial.get(r["official_id"] ?? "");
  if (!l) return `${who}: not linked (not applied?)`;
  if (l.primary_official_id !== r["primary_official_id"]) return `${who}: linked to the person of ${l.primary_official_id}`;
  if (l.evidence_kind !== r["evidence_kind"]) return `${who}: linked as ${l.evidence_kind}`;
  if (l.evidence_ref !== undefined && l.evidence_ref !== r["evidence_ref"]) return `${who}: its ref reads '${l.evidence_ref}'`;
  return null;
}

/** The read-backs and the invariants, read-only; returns the exit code. */
export async function runVerify(args: CliArgs, c: Client, identity: string): Promise<number> {
  const pre = manifestPreflight(args, identity);
  if ("refusal" in pre) {
    console.error(`✗ REFUSED — ${pre.refusal}.`);
    return 1;
  }
  if (!(await tablesPresent(c))) {
    console.error(`✗ REFUSED — people / official_person_links are not on ${identity}.`);
    return 1;
  }
  const people = (await c.query<ExistingPerson>(PEOPLE_SQL)).rows;
  const links = (await c.query<VerifyLink>(VERIFY_LINKS_SQL)).rows;
  const failures = invariantFailures(people, links);
  const byOfficial = new Map(links.map((l) => [l.official_id, l]));
  const personById = new Map(people.map((p) => [p.id, p]));
  const written = boundRows(pre.manifest.rows, args.only).filter((r) => ["primary", "link", "dissolve"].includes(r["class"] ?? ""));
  let held = 0;
  for (const r of written) {
    const f = readBackFailure(r, byOfficial, personById);
    if (f) failures.push(f);
    else held++;
  }
  const kinds: Record<string, number> = {};
  for (const l of links) kinds[l.evidence_kind] = (kinds[l.evidence_kind] ?? 0) + 1;
  const retired = links.filter(isRetiredLinkRef).length;
  const retiredRows = written.filter(isRetiredRow).length;
  console.info(`  verify: people ${people.length}; links ${links.length} ${JSON.stringify(kinds)} (retired ${retired}); ` +
    `${held} of ${written.length} written manifest rows read back (${retiredRows} of them retired links)`);
  if (failures.length > 0) {
    console.error(`✗ ${failures.length} failure(s):`);
    for (const f of failures) console.error(`    ${f}`);
    return 1;
  }
  console.info("  ✓ the four invariants hold, and every read-back");
  return 0;
}

// ---------------------------------------------------------------------------
// The reviewed list's input (L9) — candidates, never links
// ---------------------------------------------------------------------------

export const CANDIDATE_COLUMNS = [
  "kind", "match_key", "member_bioguide", "member_name", "member_official_id", "member_fec_ids",
  "row_official_id", "row_name", "row_tier", "row_role_title", "row_fec_id", "row_plum_id", "row_nomination_id", "row_seed_id",
] as const;

export interface CandidateRow {
  id: string;
  full_name: string | null;
  first_name: string | null;
  last_name: string | null;
  tier: string | null;
  role_title: string | null;
  source_ids: Record<string, unknown> | null;
}

export const CANDIDATE_ROWS_SQL = `
SELECT id::text, full_name, first_name, last_name, tier, role_title, source_ids,
       CASE WHEN source_ids ? 'plum_id' OR source_ids ? 'congress_nomination_id' THEN 'executive_row' ELSE 'president_stub' END AS kind
  FROM public.officials
 WHERE NOT (source_ids ? 'congress_gov')
   AND ((source_ids ? 'plum_id' OR source_ids ? 'congress_nomination_id')
        OR (tier = 'candidate' AND role_title = 'Candidate for President'))`;

/**
 * L9 — every executive row and presidential stub whose name keys (former-members'
 * `nameKeys`) meet a member of Congress since CANDIDATES_SINCE. Rows already
 * linked are left out. Pure: the rows in, the TSV lines out.
 */
export function candidatePairs(
  members: readonly FeedMember[],
  bioguideRow: ReadonlyMap<string, string>,
  rows: ReadonlyArray<CandidateRow & { kind: string }>,
  linked: ReadonlySet<string>,
): string[][] {
  const since = members.filter((m) => m.terms.some((t) => t.end > CANDIDATES_SINCE));
  const byKey = new Map<string, FeedMember[]>();
  for (const m of since) {
    for (const k of nameKeys({ full: m.full, first: m.first, last: m.last })) byKey.set(k, [...(byKey.get(k) ?? []), m]);
  }
  const s = (v: unknown): string => (typeof v === "string" ? v : "");
  const out: string[][] = [];
  for (const r of [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (linked.has(r.id)) continue;
    const seen = new Set<string>();
    for (const k of nameKeys({ full: r.full_name, first: r.first_name, last: r.last_name })) {
      for (const m of byKey.get(k) ?? []) {
        if (seen.has(m.bioguide)) continue;
        seen.add(m.bioguide);
        out.push([
          r.kind, k, m.bioguide, m.full, bioguideRow.get(m.bioguide) ?? "", [...m.fec].sort().join(","),
          r.id, r.full_name ?? "", r.tier ?? "", r.role_title ?? "", s(r.source_ids?.["fec_candidate_id"]),
          s(r.source_ids?.["plum_id"]), s(r.source_ids?.["congress_nomination_id"]), s(r.source_ids?.["official_seed_id"]),
        ]);
      }
    }
  }
  return out.sort((a, b) => (a[2]! < b[2]! ? -1 : a[2]! > b[2]! ? 1 : a[6]! < b[6]! ? -1 : 1));
}

/** A candidates pair's two cells D5 reads: the member's bioguide and the row's id. */
const PAIR_MEMBER = CANDIDATE_COLUMNS.indexOf("member_bioguide");
const PAIR_ROW = CANDIDATE_COLUMNS.indexOf("row_official_id");

/**
 * D5: the pairs left after the reviewed list and the keys. A pair a line names
 * (the line's primary is the member's bioguide and the row holds the line's
 * row key, whatever the verdict) is `named`; else a pair whose row a key links
 * now (`linkedNow`: the plan's `link` and `primary` rows) is `keyed`. Pure.
 */
export function filterCandidates(
  pairs: readonly string[][],
  rows: ReadonlyArray<Pick<CandidateRow, "id" | "source_ids">>,
  lines: readonly ReviewedLine[],
  linkedNow: ReadonlySet<string>,
): { pairs: string[][]; named: number; keyed: number } {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: string[][] = [];
  let named = 0;
  let keyed = 0;
  for (const p of pairs) {
    const member = p[PAIR_MEMBER]!;
    const row = byId.get(p[PAIR_ROW]!);
    if (row && lines.some((l) => l.primary.kind === "bioguide" && l.primary.value === member && rowHoldsKey(row, l.row))) named++;
    else if (linkedNow.has(p[PAIR_ROW]!)) keyed++;
    else out.push(p);
  }
  return { pairs: out, named, keyed };
}

/** `--candidates`: read-only; writes the TSV. Returns the exit code. */
export async function runCandidates(args: CliArgs, c: Client, identity: string, deps: DryRunDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.info(l));
  const reviewed = deps.reviewed ?? [];
  const feeds = await (deps.feeds ?? fetchFeeds)();
  // D5: the rows a key links now (K1, K1r, K2, K4 and the list's own links), from the dry run's plan.
  const { plan } = await buildPlan(c, feeds, () => undefined, reviewed);
  const linkedNow = new Set(plan.entries.filter((e) => e.cls === "link" || e.cls === "primary").map((e) => e.official_id));
  await c.query(`SET statement_timeout = '${READ_STATEMENT_TIMEOUT}'`);
  const bio = new Map((await c.query<{ id: string; bioguide: string }>(
    `SELECT id::text, source_ids->>'congress_gov' AS bioguide FROM public.officials WHERE source_ids ? 'congress_gov'`,
  )).rows.map((r) => [r.bioguide, r.id]));
  const linked = new Set((await tablesPresent(c)) ? (await c.query<ExistingLink>(LINKS_SQL)).rows.map((l) => l.official_id) : []);
  const rows = (await c.query<CandidateRow & { kind: string }>(CANDIDATE_ROWS_SQL)).rows;
  const members = new Map<string, FeedMember>();
  for (const m of [...feeds.current.listings, ...feeds.historical.listings]) if (!members.has(m.bioguide)) members.set(m.bioguide, m);
  const all = candidatePairs([...members.values()], bio, rows, linked);
  const { pairs, named, keyed } = filterCandidates(all, rows, reviewed, linkedNow);
  const byKind = (k: string) => pairs.filter((p) => p[0] === k).length;
  const lines = [
    "# FIX-1475 person-link CANDIDATES — scripts/link-official-persons.ts --candidates (cc-350 L9)",
    `# format: ${CANDIDATES_FORMAT}`,
    `# db: ${identity}`,
    `# built_at: ${new Date().toISOString()}`,
    "# A REVIEW LIST, NEVER A LINK: matched by name, so a person reads each pair and decides. Nothing reads this file back.",
    `# counts: executive_row=${byKind("executive_row")} president_stub=${byKind("president_stub")} members=${new Set(pairs.map((p) => p[2])).size} named_by_list=${named} linked_by_keys=${keyed}`,
    `# reviewed_list: ${path.basename(args.reviewed)} (${reviewed.length} lines); a pair a line names, and a row a key links now, are left out (cc-377 D5)`,
    CANDIDATE_COLUMNS.join("\t"),
    ...pairs.map((p) => p.map(clean).join("\t")),
  ];
  fs.writeFileSync(args.candidates!, lines.join("\n") + "\n", "utf8");
  log(`  candidates: ${pairs.length} pair(s) — executive rows ${byKind("executive_row")}, presidential stubs ${byKind("president_stub")}; ` +
    `${rows.length} rows read, ${linked.size} already linked left out; of ${all.length} pairs, ${named} named by the reviewed list and ${keyed} whose row a key links now left out`);
  log(`  ${path.resolve(args.candidates!)} (nothing was written to the database)`);
  return 0;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main(args: CliArgs, reviewed: readonly ReviewedLine[]): Promise<void> {
  const dsn = buildDbUrl();
  const identity = dbIdentity(dsn);
  const client = new Client({ connectionString: dsn });
  console.info(`# FIX-1475 — person links (${args.mode})`);
  console.info(`  db: ${identity}`);
  await client.connect();
  try {
    const code = args.mode === "dry-run" ? await runDryRun(args, client, identity, { reviewed })
      : args.mode === "apply" ? await runApply(args, client, identity)
      : args.mode === "verify" ? await runVerify(args, client, identity)
      : await runCandidates(args, client, identity, { reviewed });
    if (code !== 0) process.exitCode = code;
  } finally {
    await client.end();
  }
}

export interface CliDeps {
  /** The FIX-950 claim around the apply. The default is `runUnderProdSession`. */
  claim?: (run: () => Promise<void>) => Promise<void>;
  /** The mode, past the refusals, with the reviewed list's lines. The default connects and runs it. */
  main?: (args: CliArgs, reviewed: readonly ReviewedLine[]) => Promise<void>;
}

/**
 * The CLI after its arguments parse. A malformed reviewed list (D1) returns 1
 * before anything is read; a refused `--apply` returns 1 before the claim.
 * Returns the exit code.
 */
export async function runCli(args: CliArgs, identity: string, deps: CliDeps = {}): Promise<number> {
  const list = loadReviewedList(args.reviewed);
  if ("refusal" in list) {
    console.error(`✗ REFUSED — ${list.refusal}. Nothing was read, planned or written.`);
    return 1;
  }
  if (args.mode === "apply") {
    const pre = manifestPreflight(args, identity);
    if ("refusal" in pre) {
      console.error(`✗ REFUSED — ${pre.refusal}. Nothing was written.`);
      return 1;
    }
  }
  const run = (): Promise<void> => (deps.main ?? main)(args, list.lines);
  // FIX-950 — the apply holds the supervised-session claim for its whole run;
  // the dry run, the verify and the candidates write nothing and claim nothing.
  const claim = deps.claim ?? ((r: () => Promise<void>) => runUnderProdSession({ script: "link-official-persons", expectedMinutes: 5 }, r));
  await (args.mode === "apply" ? claim(run) : run());
  return 0;
}

if (require.main === module) {
  const parsed = parseCliArgs(process.argv.slice(2));
  if ("error" in parsed) {
    console.error(`✗ ${parsed.error}`);
    process.exit(1);
  }
  const identity = dbIdentity(buildDbUrl());
  if (!isLocalIdentity(identity) && !parsed.allowProd) {
    console.error(`✗ ${identity} is not the local clone; pass --allow-prod (data:person-links:prod) to run against it.`);
    process.exit(1);
  }
  runCli(parsed, identity)
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      console.error("Fatal:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
