/**
 * FIX-1464 (cc-344 F1–F8, cc-349 R3′) — former members of the 117th–119th
 * Congresses get their `officials` rows, mostly by PROMOTING their own FEC
 * candidate stub.
 *
 * The plan is `../pipelines/congress/former-members.ts` (pure): the set and the
 * six classes. This file is its I/O: the two feed GETs, the reads, the
 * manifest, the writes, the sync row.
 *
 * DRY RUN (the default). Two GETs (`legislators-historical.json`,
 * `legislators-current.json`) through the tree's `fetchFeedWith` and floors;
 * reads of `officials` on the database it is connected to; then a TSV manifest
 * (`--out`, one row a member) whose `# format:` line names this build's format
 * and whose `# db:` line names that database, and the class counts. Writes
 * nothing — no row, no sync row, no session claim. `--cross-check` also pages
 * Congress.gov's `/member/congress/119` (members.ts' fetch) and lists every
 * 119th member with no row who is in neither file's set (`not_in_feed`: a
 * departure after the files' date). Report-only. `--with-cycle-donations`
 * fills `current_cycle_donations`: each adopt stub's donation rows of cycle
 * CYCLE_DONATIONS_FLOOR or later. It decides nothing and is the heaviest read,
 * so it is off by default and the header says the column is empty (cc-349 E3).
 *
 * APPLY (`--apply --manifest <tsv>`). Only `adopt` and `insert` rows, each in
 * its own transaction, each re-checked by its own guard:
 *   adopt   UPDATE … WHERE id = $id AND tier = 'candidate'
 *             AND NOT (source_ids ? 'congress_gov')
 *             AND source_ids->>'fec_candidate_id' = $expected_live
 *             AND no other row carries the bioguide
 *           F4, on every adopt (R3′): source_ids || {congress_gov} (a merge),
 *           website_url, term dates, tier 'former', is_active false,
 *           role_title, the chamber's body, the state's jurisdiction,
 *           district_name, party, the dataset's name. metadata keeps every key
 *           and gains PROVENANCE_KEY. The FEC id slots are never touched.
 *   insert  INSERT … WHERE no row carries the bioguide AND no row claims one of
 *           the member's ids (F6)
 *   adopt_after_release (cc-415 F4, FIX-1480's shape) — in ONE transaction:
 *           RELEASE_SQL takes the id off the named row's prior ids (guarded:
 *           that row still carries the manifest's bioguide and live id, the
 *           live id is another, the id is among its prior ids; nothing else
 *           on it moves); then the adopt above; then, `release_to` `adopted`,
 *           APPEND_PRIOR_SQL puts the id on the adopted row's prior ids; then
 *           the id's claimants are read and must be exactly the one row the
 *           manifest names — else the whole transaction rolls back, refused.
 *           The dry run prints what hangs on the releasing row under the id:
 *           the store keys no row by a CAND_ID except `external_source_refs`
 *           (counted), and a money row keeps none, so the row's money is
 *           printed in all and the part under the id is said to be untold.
 * then the `external_source_refs` row `officials.ts` writes for a member, and
 * the primary-source refresh for the row, in the same transaction. Zero rows
 * written is a refusal: counted and named, never retried — except a row that
 * already carries THIS bioguide, which is `already_applied` (a resumed run).
 * The run is refused whole when the manifest's `# format:` is not this build's
 * (run the dry run again), its `# db:` names another database, or the file is
 * missing — and refused before the claim below (cc-350 L8). The apply
 * takes the FIX-950 supervised-session claim for its whole run, as
 * merge-same-person-official-dupes.ts does, and writes one sync row
 * (`officials_former_members`).
 *
 * VERIFY (`--verify --manifest <tsv>`). The read-backs, read-only, under the
 * same format and database refusal: the House bioguide map has no collision,
 * and every applied adopt and insert is `former` and inactive, carries its
 * bioguide on one row (an adopt's on its stub), and keeps `fec_candidate_id`
 * equal to `expected_live` (cc-349 E5); every sibling an adopt names reads
 * the `updated_at` the dry run recorded (cc-415 F1).
 *
 * FORMAT 3 (cc-415 F5). R2′: an adopt of one of two or more stubs names the
 * others in `siblings` (id, live id, `updated_at`), and writes the adopted row
 * only. F2: a stub that carries a `plum_id` is adopted only on a `same_person`
 * line of `../pipelines/congress/former-members-reviewed.tsv`; the adopt's
 * UPDATE asserts the `plum_id` it read (`expected_plum`), the header records
 * the list's line count and sha256 (`# reviewed:`), and `--apply` refuses a
 * manifest whose list is not the one on disk (so a dry run's `--reviewed
 * <scratch>` is never appliable). F3: the dry run prints PLUM's own name,
 * title and agency for every claimant that carries a `plum_id`, read from
 * OpenSanctions' file by the id (`--no-plum-facts` skips the read), and the
 * manifest carries them (`plum_facts`, `# plum_dataset:`).
 *
 * FORMAT 4 (cc-426 H4). An adopt whose stub is held on its role alone (Billy
 * Long's: `Candidate for Senator` on an H id) carries `role_fix`
 * (`<role as read>|<candidate role of the live id's office>`). In the member's
 * one transaction, before the adopt, ROLE_LINE_SQL sets the corrected role,
 * guarded on the row id, `tier = 'candidate'`, no `congress_gov`, the
 * manifest's live id and `expected_plum`, and the role the dry run read. Zero
 * rows: the transaction rolls back and the member is refused by name — a role
 * that alone moved is `role_moved`. The adopt then runs as it is, so the
 * corrected role is on the row only between the two statements, and the
 * provenance gains `role_fix: {from, to}` (its `stub_role_title`, read by the
 * adopt's own UPDATE, is the corrected role). `--verify` reads a `role_fix`
 * row's provenance for the pair. The dry run prints, for each role line, the
 * row's role, its live id, and the feed's ids for the member with each one's
 * claimants. H5: under a `plum_id` the PLUM file no longer holds, the line to
 * complete carries `<the appointee's own official page>` for the evidence URL.
 *
 * Nothing here vacuums, rebuilds or refreshes a derived layer (F8); each has a
 * scheduled owner (cc-344 read 4). A second dry run lists none of the members
 * an apply wrote.
 *
 * Run (docs/OPERATIONS.md §Former members' rows):
 *   pnpm --filter @civitics/data data:former-members -- --out <tsv> [--cross-check] [--with-cycle-donations] [--reviewed <tsv>] [--no-plum-facts]
 *   pnpm --filter @civitics/data data:former-members -- --apply --manifest <tsv>
 *   pnpm --filter @civitics/data data:former-members -- --verify --manifest <tsv>
 *   pnpm --filter @civitics/data data:former-members:prod -- …   (adds --allow-prod)
 * `--only <bioguide,…>` and `--limit <n>` bound either mode.
 */

import * as fs from "fs";
import * as path from "path";
import { Client } from "pg";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { refreshPrimarySourceOn } from "../lib/direct-pg-upsert";
import { runUnderProdSession } from "../lib/prod-session";
import { STATE_DATA } from "../jurisdictions/us-states";
import { readManifest, type Manifest, type ManifestRow } from "./remediation-manifest";
import { authoritativeClaims } from "../pipelines/fec-bulk/claims";
import { startSync, completeSync, failSync } from "../pipelines/sync-log";
import {
  CURRENT_FLOOR,
  fetchFeedWith,
  HISTORICAL_FLOOR,
  LEGISLATORS_CURRENT_URL,
  LEGISLATORS_HISTORICAL_URL,
  type FeedOf,
} from "../pipelines/congress/legislator-ids-report";
import { sittingCongress } from "../pipelines/congress/congress-clock";
import { fetchCongressApi, mapParty, type CongressMemberListResponse } from "../pipelines/congress/members";
import { buildBioguideMap } from "../pipelines/congress/votes-maps";
import {
  ADOPT_CLASSES,
  APPLIED_CLASSES,
  buildNameIndex,
  classCounts,
  districtName,
  FORMER_CLASSES,
  formerMemberSet,
  lastTerm,
  memberUrl,
  nameCollisionClass,
  parseLegislatorTerms,
  planFormerMembers,
  type ClaimRow,
  type FeedMember,
  type FormerClass,
  type NameRow,
  type PlanEntry,
  type RoleFix,
} from "../pipelines/congress/former-members";
import {
  FORMER_REVIEWED_FILE_NAME,
  parseFormerReviewedList,
  renderReviewedIdentity,
  reviewedIdentity,
  reviewedShaOf,
  type FormerReviewedLine,
  type ReviewedIdentity,
} from "../pipelines/congress/former-members-reviewed";
import {
  parsePlumDataset,
  plumFactFor,
  PLUM_FTM_URL,
  PLUM_INDEX_URL,
  renderPlumFact,
  type PlumDataset,
  type PlumIndex,
} from "../pipelines/congress/former-members-plum";

export const PIPELINE = "officials_former_members";
/** The one `metadata` key a written row gains. */
export const PROVENANCE_KEY = "former_member_promotion";
/**
 * The manifest's `# format:` value. `--apply` and `--verify` refuse any other,
 * and a manifest with none: cc-344's build wrote no format line, and its adopt
 * rows could carry F5's `current_cycle`, which this build no longer reads
 * (cc-349 E4). Format 2's rows carry no `siblings` or `expected_plum`, and its
 * `adopt` meant one stub (cc-415 F5). Format 3's rows carry no `role_fix`, so
 * its Long row would be held where format 4's adopts with a role line (cc-426 H4b).
 */
export const MANIFEST_FORMAT = "former-members/4";
/** cc-415 F2 — the committed reviewed list. `--apply` reads this file, never another. */
export const REVIEWED_FILE = path.join(__dirname, "..", "pipelines", "congress", FORMER_REVIEWED_FILE_NAME);
const PLUM_USER_AGENT = "Civitics/1.0 (civic data platform; contact@civitics.com)";
/** `--with-cycle-donations` counts an adopt stub's donation rows of this cycle or later. */
export const CYCLE_DONATIONS_FLOOR = 2026;
const TX_STATEMENT_TIMEOUT = "30s";
const READ_STATEMENT_TIMEOUT = "120s";

// ---------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------

export interface CliArgs {
  mode: "dry-run" | "apply" | "verify";
  manifest: string | null;
  out: string;
  allowProd: boolean;
  crossCheck: boolean;
  /** Dry run only: fill `current_cycle_donations` (E3). */
  withCycleDonations: boolean;
  /** Dry run only (cc-415 F2): the reviewed list to read; REVIEWED_FILE by default. */
  reviewed: string;
  /** Dry run only (cc-415 F3): read PLUM's facts when a claimant carries a `plum_id`. On by default. */
  plumFacts: boolean;
  limit: number | null;
  only: string[] | null;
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
  if (apply && argv.includes("--dry-run")) return { error: "--apply and --dry-run are two modes; pick one" };
  if (apply && verify) return { error: "--apply and --verify are two modes; pick one" };
  const manifest = value("--manifest");
  if (manifest === null) return { error: "--manifest needs a path" };
  if ((apply || verify) && manifest === undefined) {
    return { error: `${apply ? "--apply" : "--verify"} needs --manifest <tsv>: the apply writes only what a reviewed dry run listed` };
  }
  const out = value("--out");
  if (out === null) return { error: "--out needs a path" };
  const limitRaw = value("--limit");
  if (limitRaw === null) return { error: "--limit needs a number" };
  const limit = limitRaw === undefined ? null : Number(limitRaw);
  if (limit !== null && (!Number.isInteger(limit) || limit < 1)) return { error: `--limit ${limitRaw} is not a positive integer` };
  const onlyRaw = value("--only");
  if (onlyRaw === null) return { error: "--only needs a comma-separated list of bioguides" };
  const only = onlyRaw === undefined ? null : onlyRaw.split(",").map((s) => s.trim()).filter(Boolean);
  const reviewed = value("--reviewed");
  if (reviewed === null) return { error: "--reviewed needs a path" };
  if (reviewed !== undefined && (apply || verify)) {
    return { error: `--reviewed is the dry run's: ${apply ? "--apply" : "--verify"} reads the committed list (${FORMER_REVIEWED_FILE_NAME}) only` };
  }
  if (argv.includes("--plum-facts") && argv.includes("--no-plum-facts")) return { error: "--plum-facts and --no-plum-facts; pick one" };
  return {
    mode: apply ? "apply" : verify ? "verify" : "dry-run",
    manifest: manifest ?? null,
    out: out ?? "former-members-manifest.tsv",
    allowProd: argv.includes("--allow-prod"),
    crossCheck: argv.includes("--cross-check"),
    withCycleDonations: argv.includes("--with-cycle-donations"),
    reviewed: reviewed ?? REVIEWED_FILE,
    plumFacts: !argv.includes("--no-plum-facts"),
    limit,
    only,
  };
}

/** cc-415 F2 — a reviewed list read from disk: its lines and what a manifest records of it. A malformed list throws. */
export function readReviewedFile(file: string): { lines: FormerReviewedLine[]; identity: ReviewedIdentity } {
  const text = fs.readFileSync(file, "utf8");
  const lines = parseFormerReviewedList(text, path.basename(file));
  return { lines, identity: reviewedIdentity(text, path.basename(file), lines) };
}

/** `user@host:port/database` of a DSN — the password never. What a manifest's `# db:` names. */
export function dbIdentity(dsn: string): string {
  const u = new URL(dsn);
  return `${decodeURIComponent(u.username)}@${u.hostname}:${u.port || "5432"}${u.pathname}`;
}

export function isLocalIdentity(identity: string): boolean {
  return /@(127\.0\.0\.1|localhost):/.test(identity);
}

// ---------------------------------------------------------------------------
// The manifest
// ---------------------------------------------------------------------------

export const MANIFEST_COLUMNS = [
  "bioguide", "class", "name", "first_name", "last_name", "chamber", "role_title", "state",
  "district_name", "party", "term_start", "term_end", "official_id", "expected_live", "expected_plum", "role_fix", "siblings",
  "release", "release_bioguide", "release_live", "release_to",
  "fec_election_yr", "fec_cycle", "current_cycle_donations", "fec_ids", "claimants", "plum_facts", "name_collision", "reason",
] as const;

export interface ManifestHeader {
  db: string;
  built_at: string;
  historical_last_modified: string | null;
  historical_etag: string | null;
  current_last_modified: string | null;
  current_etag: string | null;
  /** cc-415 F2: `renderReviewedIdentity` of the list the plan read. */
  reviewed: string;
  /** cc-415 F3: the PLUM dataset's version and dates, or why it was not read. */
  plum_dataset: string;
}

const clean = (s: string | null | undefined): string => (s ?? "").replace(/[\t\r\n]+/g, " ");

/** A sibling as the `siblings` cell carries it: `id|live|updated_at`, comma-joined. */
export function renderSiblings(e: Pick<PlanEntry, "siblings">): string {
  return e.siblings.map((s) => `${s.id}|${s.live ?? ""}|${s.updated_at ?? ""}`).join(",");
}

export function parseSiblings(cell: string | undefined): Array<{ id: string; live: string | null; updated_at: string | null }> {
  return (cell ?? "").split(",").filter(Boolean).map((part) => {
    const [id, live, updated_at] = part.split("|");
    return { id: id ?? "", live: live || null, updated_at: updated_at || null };
  });
}

/** cc-426 H4b — the `role_fix` cell: `<from>|<to>`, or empty. */
export function renderRoleFix(fix: RoleFix | null): string {
  return fix ? `${fix.from}|${fix.to}` : "";
}

/** A manifest row's role line, or null when the cell is empty. A cell that is not exactly two non-empty roles throws. */
export function roleFixOf(row: ManifestRow): RoleFix | null {
  const cell = row["role_fix"] ?? "";
  if (cell === "") return null;
  const parts = cell.split("|");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`${row["bioguide"] ?? "?"}: role_fix '${cell}' is not '<from>|<to>'`);
  }
  return { from: parts[0], to: parts[1] };
}

/** The manifest's text: `# key: value` header lines, then the TSV. */
export function renderManifest(
  header: ManifestHeader,
  plan: readonly PlanEntry[],
  members: ReadonlyMap<string, FeedMember>,
  collisions: ReadonlyMap<string, string>,
  /**
   * adopt stub id → its donation rows of cycle CYCLE_DONATIONS_FLOOR or later,
   * or null when `--with-cycle-donations` was not passed (the column is empty).
   */
  cycleDonations: ReadonlyMap<string, number> | null = null,
  /** cc-415 F3 — bioguide → the `plum_facts` cell (each `plum_id` claimant's PLUM line). */
  plumFacts: ReadonlyMap<string, string> = new Map(),
): string {
  const counts = classCounts(plan);
  const lines = [
    "# FIX-1464 former members' officials rows — scripts/promote-former-members.ts (cc-344, cc-349, cc-415)",
    `# format: ${MANIFEST_FORMAT}`,
    ...Object.entries(header).map(([k, v]) => `# ${k}: ${v ?? ""}`),
    `# counts: ${FORMER_CLASSES.map((c) => `${c}=${counts[c]}`).join(" ")}`,
    cycleDonations === null
      ? "# current_cycle_donations: not read — the column is empty; --with-cycle-donations fills it"
      : `# current_cycle_donations: each adopt stub's donation rows of cycle ${CYCLE_DONATIONS_FLOOR} or later (--with-cycle-donations)`,
    "# --apply writes adopt_after_release, adopt and insert rows only; every hold is listed, never written. Every adopt becomes the member's former row; an adopt's siblings are never written; an adopt_after_release first removes the release's id from the named row's prior ids, in the same transaction; an adopt with a role_fix first sets the stub's role to the candidate role of its live id's office, guarded on the role it was read with, in the same transaction.",
    MANIFEST_COLUMNS.join("\t"),
  ];
  for (const e of plan) {
    const m = members.get(e.bioguide)!;
    const t = lastTerm(m);
    const cells: Record<(typeof MANIFEST_COLUMNS)[number], string> = {
      bioguide: e.bioguide,
      class: e.cls,
      name: m.full,
      first_name: m.first ?? "",
      last_name: m.last ?? "",
      chamber: e.chamber,
      role_title: e.chamber === "Senate" ? "Senator" : "Representative",
      state: e.state,
      district_name: districtName(t) ?? "",
      party: t.party ? mapParty(t.party) : "",
      term_start: e.term_start,
      term_end: e.term_end,
      official_id: e.official_id ?? "",
      expected_live: e.expected_live ?? "",
      expected_plum: e.expected_plum ?? "",
      role_fix: renderRoleFix(e.role_fix),
      siblings: renderSiblings(e),
      release: e.release ? `${e.release.official_id}:${e.release.fec_id}` : "",
      release_bioguide: e.release?.bioguide ?? "",
      release_live: e.release?.live ?? "",
      release_to: e.release?.to ?? "",
      fec_election_yr: e.fec_election_yr === null ? "" : String(e.fec_election_yr),
      fec_cycle: e.fec_cycle === null ? "" : String(e.fec_cycle),
      current_cycle_donations: cycleDonations !== null && e.official_id ? String(cycleDonations.get(e.official_id) ?? 0) : "",
      fec_ids: e.fec.join(","),
      claimants: e.claimants
        .map((c) => `${c.id}|${c.tier ?? ""}|${c.live ?? ""}|${c.fec_election_yr ?? ""}|${c.fec_cycle ?? ""}${c.holds_last_chamber_id ? "|last_chamber" : ""}${c.plum_id ? "|plum" : ""}`)
        .join(","),
      plum_facts: plumFacts.get(e.bioguide) ?? "",
      name_collision: collisions.get(e.bioguide) ?? "",
      reason: e.reason,
    };
    lines.push(MANIFEST_COLUMNS.map((c) => clean(cells[c])).join("\t"));
  }
  return lines.join("\n") + "\n";
}

/** A `# key: value` line of a manifest's header, or null. */
export function manifestComment(m: Pick<Manifest, "comments">, key: string): string | null {
  for (const line of m.comments) {
    const hit = new RegExp(`^#\\s*${key}:\\s*(.*)$`).exec(line);
    if (hit) return hit[1]!.trim();
  }
  return null;
}

/**
 * F7 — refuse a manifest of another format or none (E4), one built on another
 * database, or one missing the columns the apply reads. Returns the refusal,
 * or null.
 */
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

/**
 * cc-415 F2 — `--apply`'s refusal of a manifest built from a reviewed list
 * other than the committed one (`committedSha`, the sha256 of REVIEWED_FILE
 * now): a dry run's `--reviewed <scratch>`, or a list changed since. Returns
 * the refusal, or null.
 */
export function reviewedRefusal(m: Pick<Manifest, "path" | "comments">, committedSha: string): string | null {
  const recorded = manifestComment(m, "reviewed");
  const sha = reviewedShaOf(recorded);
  if (!sha) return `manifest ${m.path} records no reviewed list ('# reviewed:' with a sha256); run the dry run again`;
  if (sha !== committedSha) {
    return `manifest ${m.path} was built from the reviewed list '${recorded}'; the committed ${FORMER_REVIEWED_FILE_NAME} reads sha256=${committedSha} — ` +
      "an adopt of a plum_id stub is applied only from the committed list: run the dry run again";
  }
  return null;
}

/** The rows a run touches: `--only`, then `--limit`, in manifest order. */
export function boundRows<T extends { bioguide: string }>(rows: readonly T[], only: string[] | null, limit: number | null): T[] {
  const picked = only ? rows.filter((r) => only.includes(r.bioguide)) : [...rows];
  return limit === null ? picked : picked.slice(0, limit);
}

// ---------------------------------------------------------------------------
// The writes (F4, F6)
// ---------------------------------------------------------------------------

/**
 * F4, every adopt (R3′): the stub becomes the member's row, `former` and
 * inactive. cc-415 F2: the WHERE asserts the `plum_id` the dry run read ($16,
 * null for none), so a stub plum-book linked after the dry run is refused,
 * never adopted unreviewed.
 */
export const ADOPT_FORMER_SQL = `
UPDATE public.officials o
   SET source_ids        = o.source_ids || jsonb_build_object('congress_gov', $2::text),
       website_url       = $3,
       term_start        = $4::date,
       term_end          = $5::date,
       tier              = 'former',
       is_active         = false,
       role_title        = $6,
       governing_body_id = $7::uuid,
       jurisdiction_id   = $8::uuid,
       district_name     = $9,
       party             = COALESCE($10::public.party, o.party),
       full_name         = $11,
       first_name        = $12,
       last_name         = $13,
       metadata          = COALESCE(o.metadata, '{}'::jsonb)
                           || jsonb_build_object('${PROVENANCE_KEY}',
                                $14::jsonb || jsonb_build_object('stub_role_title', o.role_title))
 WHERE o.id = $1::uuid
   AND o.tier = 'candidate'
   AND NOT (o.source_ids ? 'congress_gov')
   AND o.source_ids->>'fec_candidate_id' = $15
   AND (o.source_ids->>'plum_id') IS NOT DISTINCT FROM $16::text
   AND NOT EXISTS (SELECT 1 FROM public.officials x WHERE x.source_ids->>'congress_gov' = $2::text)
RETURNING o.id::text AS id`;

/**
 * cc-426 H4a — the role line, run before the adopt in the same transaction:
 * the stub's role ($2) becomes the candidate role of its live id's office,
 * guarded on the row id, `tier = 'candidate'`, no `congress_gov`, the
 * manifest's live id ($3) and `expected_plum` ($4), and the role the dry run
 * read ($5). Nothing else on the row moves.
 */
export const ROLE_LINE_SQL = `
UPDATE public.officials o
   SET role_title = $2
 WHERE o.id = $1::uuid
   AND o.tier = 'candidate'
   AND NOT (o.source_ids ? 'congress_gov')
   AND o.source_ids->>'fec_candidate_id' = $3
   AND (o.source_ids->>'plum_id') IS NOT DISTINCT FROM $4::text
   AND o.role_title = $5
RETURNING o.id::text AS id`;

/** F6: one row, guarded by a re-read that no row carries the bioguide or claims one of the member's ids. */
export const INSERT_SQL = `
INSERT INTO public.officials
  (full_name, first_name, last_name, role_title, governing_body_id, jurisdiction_id, party,
   district_name, term_start, term_end, is_active, tier, is_verified, website_url, source_ids, metadata)
SELECT $2, $3, $4, $5, $6::uuid, $7::uuid, $8::public.party, $9, $10::date, $11::date,
       false, 'former', false, $12, jsonb_build_object('congress_gov', $1::text),
       jsonb_build_object('${PROVENANCE_KEY}', $13::jsonb)
 WHERE NOT EXISTS (SELECT 1 FROM public.officials x WHERE x.source_ids->>'congress_gov' = $1::text)
   AND NOT EXISTS (
     SELECT 1 FROM public.officials x
      WHERE x.source_ids->>'fec_candidate_id' = ANY ($14::text[])
         OR (jsonb_typeof(x.source_ids->'prior_fec_candidate_ids') = 'array'
             AND x.source_ids->'prior_fec_candidate_ids' ?| $14::text[]))
RETURNING id::text AS id`;

/**
 * cc-415 F4 — the release: the id ($2) comes off the named row's prior ids,
 * guarded by a re-read that the row still carries the bioguide ($3) and the
 * live id ($4) the dry run read, that the live id is another, and that the id
 * is among its prior ids. The live id and every other key are untouched; an
 * emptied array is dropped, as the readers never write an empty one.
 */
export const RELEASE_SQL = `
UPDATE public.officials o
   SET source_ids = CASE
         WHEN (o.source_ids->'prior_fec_candidate_ids') - $2::text = '[]'::jsonb
           THEN o.source_ids - 'prior_fec_candidate_ids'
         ELSE jsonb_set(o.source_ids, '{prior_fec_candidate_ids}', (o.source_ids->'prior_fec_candidate_ids') - $2::text)
       END
 WHERE o.id = $1::uuid
   AND o.source_ids->>'congress_gov' = $3::text
   AND o.source_ids->>'fec_candidate_id' IS NOT DISTINCT FROM $4::text
   AND o.source_ids->>'fec_candidate_id' IS DISTINCT FROM $2::text
   AND jsonb_typeof(o.source_ids->'prior_fec_candidate_ids') = 'array'
   AND o.source_ids->'prior_fec_candidate_ids' ? $2::text
RETURNING o.id::text AS id`;

/** cc-415 F4 — the released id ($2) becomes a prior id of the adopted row ($1, carrying the bioguide $3), appended once. */
export const APPEND_PRIOR_SQL = `
UPDATE public.officials o
   SET source_ids = o.source_ids || jsonb_build_object('prior_fec_candidate_ids',
         COALESCE(CASE WHEN jsonb_typeof(o.source_ids->'prior_fec_candidate_ids') = 'array'
                       THEN o.source_ids->'prior_fec_candidate_ids' END, '[]'::jsonb) || to_jsonb($2::text))
 WHERE o.id = $1::uuid
   AND o.source_ids->>'congress_gov' = $3::text
   AND o.source_ids->>'fec_candidate_id' IS DISTINCT FROM $2::text
   AND NOT COALESCE(jsonb_typeof(o.source_ids->'prior_fec_candidate_ids') = 'array'
                    AND o.source_ids->'prior_fec_candidate_ids' ? $2::text, false)
RETURNING o.id::text AS id`;

/** The rows that authoritatively claim an id ($1): live or prior, minus a row that retired it (`authoritativeClaims` in SQL). */
export const CLAIMANTS_OF_SQL = `
SELECT o.id::text AS id FROM public.officials o
 WHERE (o.source_ids->>'fec_candidate_id' = $1::text
        OR (jsonb_typeof(o.source_ids->'prior_fec_candidate_ids') = 'array' AND o.source_ids->'prior_fec_candidate_ids' ? $1::text))
   AND NOT COALESCE(jsonb_typeof(o.source_ids->'merged_fec_candidate_ids') = 'array'
                    AND o.source_ids->'merged_fec_candidate_ids' ? $1::text, false)
   AND o.source_ids->>'merged_fec_candidate_id' IS DISTINCT FROM $1::text
 ORDER BY o.id`;

/** A manifest row's release: the row and the id (`<official id>:<fec id>`), its bioguide and live id, where the id goes. */
export function releaseOf(row: ManifestRow): { official_id: string; fec_id: string; bioguide: string; live: string | null; to: string } | null {
  const cell = row["release"] ?? "";
  const i = cell.lastIndexOf(":");
  if (i <= 0) return null;
  return {
    official_id: cell.slice(0, i), fec_id: cell.slice(i + 1), bioguide: row["release_bioguide"] ?? "",
    live: orNull(row["release_live"]), to: row["release_to"] ?? "",
  };
}

/** The one row that must claim the released id after the transaction. */
export function releaseKeeper(row: ManifestRow): string | null {
  const r = releaseOf(row);
  if (!r) return null;
  if (r.to === "adopted") return row["official_id"] ?? null;
  return r.to.startsWith("kept:") ? r.to.slice(5) : null;
}

/** The `external_source_refs` row `officials.ts` writes for a member (FIX-403), on the same conflict key. */
export const XSR_SQL = `
INSERT INTO public.external_source_refs (source, external_id, entity_type, entity_id, source_url, last_seen_at, metadata)
VALUES ('congress_gov', $1, 'official', $2::uuid, $3, now(), '{}'::jsonb)
ON CONFLICT (source, external_id) DO UPDATE
   SET entity_type = EXCLUDED.entity_type, entity_id = EXCLUDED.entity_id,
       source_url = EXCLUDED.source_url, last_seen_at = EXCLUDED.last_seen_at, metadata = EXCLUDED.metadata`;

export interface TxControl {
  begin(c: Client): Promise<void>;
  commit(c: Client): Promise<void>;
  rollback(c: Client): Promise<void>;
}

export const REAL_TX: TxControl = {
  begin: async (c) => { await c.query("BEGIN"); },
  commit: async (c) => { await c.query("COMMIT"); },
  rollback: async (c) => { await c.query("ROLLBACK"); },
};

/** The database's ids the writes need, resolved the way `officials.ts`' seed resolves them, read-only. */
export interface WriteContext {
  houseId: string;
  senateId: string;
  federalId: string;
  /** State abbreviation → jurisdiction id. */
  stateIds: Map<string, string>;
  /** The provenance's fixed part. */
  provenance: { fix: "FIX-1464"; at: string; feed_last_modified: string | null; manifest: string };
}

export async function loadWriteContext(c: Client, provenance: WriteContext["provenance"]): Promise<WriteContext> {
  const gb = (await c.query<{ id: string; name: string; type: string }>(
    `SELECT id::text, name, type FROM public.governing_bodies
      WHERE (name, type) IN (('United States Senate', 'legislature_upper'), ('United States House of Representatives', 'legislature_lower'))`,
  )).rows;
  const one = (name: string): string => {
    const hits = gb.filter((g) => g.name === name);
    if (hits.length !== 1) throw new Error(`expected one governing body '${name}', found ${hits.length}`);
    return hits[0]!.id;
  };
  const fed = (await c.query<{ id: string }>(`SELECT id::text FROM public.jurisdictions WHERE fips_code = '00' AND type = 'country'`)).rows;
  if (fed.length !== 1) throw new Error(`expected one federal jurisdiction (fips 00, country), found ${fed.length}`);
  const kids = (await c.query<{ id: string; fips_code: string; type: string }>(
    `SELECT id::text, fips_code, type FROM public.jurisdictions WHERE parent_id = $1::uuid`, [fed[0]!.id],
  )).rows;
  const stateIds = new Map<string, string>();
  for (const s of STATE_DATA) {
    const hits = kids.filter((k) => k.fips_code === s.fips && k.type === s.type);
    if (hits.length === 1) stateIds.set(s.abbr, hits[0]!.id);
  }
  return {
    houseId: one("United States House of Representatives"),
    senateId: one("United States Senate"),
    federalId: fed[0]!.id,
    stateIds,
    provenance,
  };
}

export type Outcome =
  | { kind: "adopted"; id: string; released?: { from: string; fec_id: string; to: string }; role_fix?: RoleFix }
  | { kind: "inserted"; id: string }
  | { kind: "already_applied"; id: string }
  | { kind: "refused"; reason: string };

const orNull = (s: string | undefined): string | null => (s && s.length > 0 ? s : null);

/** cc-415 F4 — why the release wrote nothing: a resumed run, or the named row moved. */
async function diagnoseRelease(c: Client, row: ManifestRow, rel: NonNullable<ReturnType<typeof releaseOf>>): Promise<Outcome> {
  const id = row["official_id"]!;
  const own = (await c.query<{ bioguide: string | null }>(
    `SELECT source_ids->>'congress_gov' AS bioguide FROM public.officials WHERE id = $1::uuid`, [id],
  )).rows[0];
  if (own?.bioguide === row["bioguide"]) return { kind: "already_applied", id };
  const cur = (await c.query<{ bioguide: string | null; live: string | null; prior: unknown }>(
    `SELECT source_ids->>'congress_gov' AS bioguide, source_ids->>'fec_candidate_id' AS live,
            source_ids->'prior_fec_candidate_ids' AS prior
       FROM public.officials WHERE id = $1::uuid`, [rel.official_id],
  )).rows[0];
  if (!cur) return { kind: "refused", reason: `release_row_gone ${rel.official_id}` };
  if (cur.bioguide !== rel.bioguide) return { kind: "refused", reason: `release_bioguide_moved ${cur.bioguide ?? "(none)"}` };
  if (cur.live !== rel.live) return { kind: "refused", reason: `release_live_moved ${cur.live ?? "(none)"}` };
  if (!(Array.isArray(cur.prior) && cur.prior.includes(rel.fec_id))) return { kind: "refused", reason: `release_id_not_prior ${rel.fec_id}` };
  return { kind: "refused", reason: "release_guard_miss" };
}

/** Why a guarded write wrote nothing: re-read the target. */
async function diagnose(c: Client, row: ManifestRow): Promise<Outcome> {
  const bioguide = row["bioguide"]!;
  const holders = (await c.query<{ id: string }>(
    `SELECT id::text FROM public.officials WHERE source_ids->>'congress_gov' = $1 ORDER BY id`, [bioguide],
  )).rows;
  if (row["class"] === "insert") {
    if (holders.length > 0) return { kind: "already_applied", id: holders[0]!.id };
    return { kind: "refused", reason: "claimant_appeared: a row now claims one of the member's ids" };
  }
  const id = row["official_id"]!;
  const cur = (await c.query<{ tier: string; bioguide: string | null; live: string | null; plum: string | null; role: string | null }>(
    `SELECT tier, source_ids->>'congress_gov' AS bioguide, source_ids->>'fec_candidate_id' AS live, source_ids->>'plum_id' AS plum,
            role_title AS role
       FROM public.officials WHERE id = $1::uuid`, [id],
  )).rows[0];
  if (!cur) return { kind: "refused", reason: "row_gone" };
  if (cur.bioguide === bioguide) return { kind: "already_applied", id };
  if (cur.bioguide) return { kind: "refused", reason: `carries_bioguide ${cur.bioguide}` };
  if (cur.tier !== "candidate") return { kind: "refused", reason: `tier_changed ${cur.tier}` };
  if (cur.live !== row["expected_live"]) return { kind: "refused", reason: `live_id_moved ${cur.live ?? "(none)"}` };
  if ((cur.plum ?? "") !== (row["expected_plum"] ?? "")) return { kind: "refused", reason: `plum_id_moved ${cur.plum ?? "(none)"}` };
  // cc-426 H4a — the role line's own guard: the role the dry run read.
  const fix = roleFixOf(row);
  if (fix && cur.role !== fix.from) return { kind: "refused", reason: `role_moved ${cur.role ?? "(none)"}` };
  if (holders.length > 0) return { kind: "refused", reason: `bioguide_elsewhere ${holders[0]!.id}` };
  return { kind: "refused", reason: "guard_miss" };
}

/**
 * One member, one transaction. The write, its xsr row, its primary-source
 * refresh — or nothing. cc-415 F4: an `adopt_after_release` runs the release
 * first, then the adopt, then (release_to `adopted`) the id onto the adopted
 * row's prior ids, then reads the id's claimants: exactly the one the manifest
 * names, or the whole transaction rolls back and is refused. cc-426 H4a: an
 * adopt with a `role_fix` runs the role line (ROLE_LINE_SQL) just before the
 * adopt; zero rows rolls the transaction back and is refused by name.
 */
export async function applyEntry(c: Client, row: ManifestRow, ctx: WriteContext, tx: TxControl = REAL_TX): Promise<Outcome> {
  const cls = row["class"] as FormerClass;
  const bioguide = row["bioguide"]!;
  const url = memberUrl(bioguide);
  const rel = cls === "adopt_after_release" ? releaseOf(row) : null;
  if (cls === "adopt_after_release" && (!rel || !releaseKeeper(row))) {
    throw new Error(`applyEntry: ${bioguide} is adopt_after_release with no well-formed release (release '${row["release"] ?? ""}', release_to '${row["release_to"] ?? ""}')`);
  }
  const roleFix = roleFixOf(row);
  if (roleFix && !ADOPT_CLASSES.has(cls)) throw new Error(`applyEntry: ${bioguide} is ${cls} and carries a role_fix; only an adopt does`);
  const released = rel ? { from: rel.official_id, fec_id: rel.fec_id, to: rel.to } : undefined;
  const provenance = JSON.stringify({
    ...ctx.provenance, mode: cls === "insert" ? "insert" : cls, ...(released ? { released } : {}), ...(roleFix ? { role_fix: roleFix } : {}),
  });
  const body = row["chamber"] === "Senate" ? ctx.senateId : ctx.houseId;
  const jurisdiction = ctx.stateIds.get(row["state"] ?? "") ?? ctx.federalId;

  await tx.begin(c);
  try {
    await c.query(`SET LOCAL statement_timeout = '${TX_STATEMENT_TIMEOUT}'`);
    let written: string | null = null;
    if (rel) {
      const r = await c.query<{ id: string }>(RELEASE_SQL, [rel.official_id, rel.fec_id, rel.bioguide, rel.live]);
      if (!r.rows[0]) {
        await tx.rollback(c);
        return diagnoseRelease(c, row, rel);
      }
    }
    if (roleFix) {
      const r = await c.query<{ id: string }>(ROLE_LINE_SQL, [
        row["official_id"], roleFix.to, row["expected_live"], orNull(row["expected_plum"]), roleFix.from,
      ]);
      if (!r.rows[0]) {
        await tx.rollback(c);
        return diagnose(c, row);
      }
    }
    if (cls === "adopt" || cls === "adopt_after_release") {
      const r = await c.query<{ id: string }>(ADOPT_FORMER_SQL, [
        row["official_id"], bioguide, url, row["term_start"], row["term_end"], row["role_title"], body, jurisdiction,
        orNull(row["district_name"]), orNull(row["party"]), row["name"], orNull(row["first_name"]), orNull(row["last_name"]),
        provenance, row["expected_live"], orNull(row["expected_plum"]),
      ]);
      written = r.rows[0]?.id ?? null;
    } else if (cls === "insert") {
      const fec = (row["fec_ids"] ?? "").split(",").filter(Boolean);
      const r = await c.query<{ id: string }>(INSERT_SQL, [
        bioguide, row["name"], orNull(row["first_name"]), orNull(row["last_name"]), row["role_title"], body, jurisdiction,
        orNull(row["party"]), orNull(row["district_name"]), row["term_start"], row["term_end"], url, provenance, fec,
      ]);
      written = r.rows[0]?.id ?? null;
    } else {
      throw new Error(`applyEntry: class ${cls} is never written`);
    }
    if (written === null) {
      await tx.rollback(c);
      return diagnose(c, row);
    }
    if (rel) {
      if (rel.to === "adopted") {
        const a = await c.query<{ id: string }>(APPEND_PRIOR_SQL, [written, rel.fec_id, bioguide]);
        if (!a.rows[0]) {
          await tx.rollback(c);
          return { kind: "refused", reason: `release_append_miss ${rel.fec_id} on ${written}` };
        }
      }
      const claimants = (await c.query<{ id: string }>(CLAIMANTS_OF_SQL, [rel.fec_id])).rows.map((x) => x.id);
      const keeper = releaseKeeper(row)!;
      if (claimants.length !== 1 || claimants[0] !== keeper) {
        await tx.rollback(c);
        return { kind: "refused", reason: `release_claimants ${rel.fec_id}: ${claimants.join(",") || "(none)"}, not ${keeper} alone` };
      }
    }
    await c.query(XSR_SQL, [bioguide, written, url]);
    await refreshPrimarySourceOn(c, "official", [written]);
    await tx.commit(c);
    if (cls === "insert") return { kind: "inserted", id: written };
    return { kind: "adopted", id: written, ...(released ? { released } : {}), ...(roleFix ? { role_fix: roleFix } : {}) };
  } catch (err) {
    await tx.rollback(c).catch(() => undefined);
    throw err;
  }
}

export interface ApplyResult {
  considered: number;
  held_listed: number;
  adopted: number;
  inserted: number;
  already_applied: number;
  refused: number;
  refused_named: Array<{ bioguide: string; reason: string }>;
  /** cc-415 F4 — each adopt that released an id first. */
  released_named: Array<{ bioguide: string; from: string; fec_id: string; to: string }>;
  /** cc-426 H4a — each adopt that ran a role line first. */
  role_fixed_named: Array<{ bioguide: string; official_id: string; from: string; to: string }>;
  wall_ms: number;
}

export async function applyManifest(opts: {
  client: Client;
  rows: readonly ManifestRow[];
  ctx: WriteContext;
  tx?: TxControl;
  log?: (line: string) => void;
}): Promise<ApplyResult> {
  const log = opts.log ?? ((l: string) => console.info(l));
  const t0 = Date.now();
  const out: ApplyResult = {
    considered: opts.rows.length, held_listed: 0, adopted: 0, inserted: 0,
    already_applied: 0, refused: 0, refused_named: [], released_named: [], role_fixed_named: [], wall_ms: 0,
  };
  for (const row of opts.rows) {
    if (!APPLIED_CLASSES.has(row["class"] as FormerClass)) { out.held_listed++; continue; }
    const o = await applyEntry(opts.client, row, opts.ctx, opts.tx);
    const who = `${row["bioguide"]} ${row["name"]}`;
    if (o.kind === "adopted") {
      out.adopted++;
      if (o.released) {
        out.released_named.push({ bioguide: row["bioguide"]!, ...o.released });
        log(`  release ${o.released.fec_id} from ${o.released.from} → ${o.released.to}`);
      }
      if (o.role_fix) {
        out.role_fixed_named.push({ bioguide: row["bioguide"]!, official_id: o.id, ...o.role_fix });
        log(`  role    ${o.id} '${o.role_fix.from}' → '${o.role_fix.to}'`);
      }
      log(`  adopt   ${who} → ${o.id}`);
    } else if (o.kind === "inserted") {
      out.inserted++;
      log(`  insert  ${who} → ${o.id}`);
    } else if (o.kind === "already_applied") {
      out.already_applied++;
      log(`  already ${who} — ${o.id} carries the bioguide`);
    } else {
      out.refused++;
      out.refused_named.push({ bioguide: row["bioguide"]!, reason: o.reason });
      log(`  REFUSED ${who} — ${o.reason}`);
    }
  }
  out.wall_ms = Date.now() - t0;
  return out;
}

// ---------------------------------------------------------------------------
// The reads
// ---------------------------------------------------------------------------

/** `updated_at` as text in UTC to the microsecond: what a sibling's read records and `--verify` compares (cc-415 F1). */
export const UPDATED_AT_TEXT = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

async function readBioguideRows(c: Client): Promise<Array<{ id: string; bioguide: string; tier: string }>> {
  return (await c.query<{ id: string; bioguide: string; tier: string }>(
    `SELECT id::text, source_ids->>'congress_gov' AS bioguide, tier FROM public.officials WHERE source_ids ? 'congress_gov'`,
  )).rows;
}

/** Every row that may claim one of `ids` (live, or a prior array at all); `authoritativeClaims` decides in the planner. */
async function readClaimRows(c: Client, ids: string[]): Promise<ClaimRow[]> {
  const rows = (await c.query<{ id: string; tier: string | null; role_title: string | null; is_synthetic: boolean | null; source_ids: Record<string, unknown> | null; yr: string | null; cyc: string | null; updated_at: string | null }>(
    `SELECT id::text, tier, role_title, is_synthetic, source_ids,
            metadata->>'fec_election_yr' AS yr, metadata->>'cycle' AS cyc, ${UPDATED_AT_TEXT} AS updated_at
       FROM public.officials
      WHERE source_ids->>'fec_candidate_id' = ANY ($1::text[])
         OR (jsonb_typeof(source_ids->'prior_fec_candidate_ids') = 'array'
             AND source_ids->'prior_fec_candidate_ids' ?| $1::text[])`,
    [ids],
  )).rows;
  const year = (v: string | null): number | null => (v !== null && /^\d{4}$/.test(v.trim()) ? Number(v.trim()) : null);
  return rows.map((r) => ({
    id: r.id, tier: r.tier, role_title: r.role_title, is_synthetic: r.is_synthetic, source_ids: r.source_ids,
    fec_election_yr: year(r.yr), fec_cycle: year(r.cyc), updated_at: r.updated_at,
  }));
}

async function readNameRows(c: Client): Promise<NameRow[]> {
  return (await c.query<NameRow>(
    `SELECT id::text, full_name, first_name, last_name, tier, is_active,
            source_ids ? 'congress_gov' AS bioguide, source_ids ? 'plum_id' AS plum_id, metadata->>'source' AS source
       FROM public.officials`,
  )).rows;
}

/**
 * E3 — each adopt stub's donation rows of cycle CYCLE_DONATIONS_FLOOR or later:
 * an index scan over every donation row the stubs hold (about 387k on the
 * clone), the dry run's heaviest read. It decides nothing, so it runs only
 * under `--with-cycle-donations`.
 */
export const CYCLE_DONATIONS_SQL = `
SELECT to_id::text AS id, count(*)::int AS n FROM public.financial_relationships
 WHERE to_type = 'official' AND relationship_type = 'donation' AND cycle_year >= $2 AND to_id = ANY ($1::uuid[])
 GROUP BY 1`;

/** cc-415 F4 — the releasing row's money rows by type, with their cycles: context for the release, never a decision. */
export const RELEASE_MONEY_SQL = `
SELECT relationship_type::text AS t, count(*)::int AS n, min(cycle_year) AS lo, max(cycle_year) AS hi
  FROM public.financial_relationships
 WHERE to_type = 'official' AND to_id = $1::uuid
 GROUP BY 1 ORDER BY 1`;

/** F2 — `/member/congress/119`, paged through members.ts' fetch. */
async function fetchCongressMembers(apiKey: string, congress: number): Promise<Array<{ bioguideId: string; name: string }>> {
  const out: Array<{ bioguideId: string; name: string }> = [];
  let next: string | undefined = `/member/congress/${congress}?limit=250`;
  while (next) {
    const page: CongressMemberListResponse = await fetchCongressApi<CongressMemberListResponse>(next, apiKey);
    for (const m of page.members ?? []) out.push({ bioguideId: m.bioguideId, name: m.name });
    next = page.pagination?.next;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The modes
// ---------------------------------------------------------------------------

function connect(): { client: Client; identity: string } {
  const dsn = buildDbUrl();
  return { client: new Client({ connectionString: dsn }), identity: dbIdentity(dsn) };
}

export interface DryRunDeps {
  /** The two feeds, historical then current. The default is the two GETs. */
  feeds?: () => Promise<[FeedOf<FeedMember>, FeedOf<FeedMember>]>;
  /** cc-415 F3 — the PLUM dataset. The default is the two OpenSanctions GETs. */
  plum?: () => Promise<PlumDataset>;
  log?: (line: string) => void;
}

/** cc-415 F3 — OpenSanctions' `us_plum_book` index and entities, the files plum-book reads. */
export async function fetchPlumDataset(): Promise<PlumDataset> {
  const headers = { "User-Agent": PLUM_USER_AGENT };
  const [idx, ftm] = await Promise.all([fetch(PLUM_INDEX_URL, { headers }), fetch(PLUM_FTM_URL, { headers })]);
  if (!ftm.ok) throw new Error(`${PLUM_FTM_URL}: HTTP ${ftm.status}`);
  const index = idx.ok ? ((await idx.json()) as PlumIndex) : null;
  return parsePlumDataset(await ftm.text(), index);
}

/**
 * cc-426 H5 (Craig's ruling 2 of 2026-12-15) — the evidence cell of the line
 * to complete under a `plum_id` the PLUM file no longer holds. It has spaces,
 * so the line cannot parse until the page is found and named.
 */
export const PLUM_NOT_FOUND_EVIDENCE = "<the appointee's own official page>";

/**
 * cc-426 H4c — for a role line: each id the feed lists for the member and the
 * rows that claim it (`authoritativeClaims`), from the rows the dry run read.
 */
export function feedIdClaimantLines(m: Pick<FeedMember, "fec">, rows: readonly ClaimRow[]): string[] {
  return [...m.fec].sort().map((id) => {
    const who = rows
      .filter((r) => authoritativeClaims({ source_ids: (r.source_ids ?? {}) as Record<string, string> }).includes(id))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((r) => `${r.id} (${r.tier ?? "?"}, '${r.role_title ?? ""}', live ${(r.source_ids?.["fec_candidate_id"] as string | undefined) ?? "-"})`);
    return `feed id ${id}: ${who.length > 0 ? `claimed by ${who.join("; ")}` : "no row claims it"}`;
  });
}

/**
 * cc-415 F3 — PLUM's facts for every claimant of the plan that carries a
 * `plum_id`: the lines to print and, per member, the `plum_facts` cell.
 * Also the reviewed line each pair would need, with its verdict and note left
 * for the reviewer (as printed it does not parse, so it cannot be pasted
 * unread).
 */
export function plumFactLines(
  plan: readonly PlanEntry[],
  ds: PlumDataset,
): { lines: string[]; cells: Map<string, string> } {
  const lines: string[] = [];
  const cells = new Map<string, string>();
  for (const e of plan) {
    const withPlum = e.claimants.filter((c) => c.plum_id);
    if (withPlum.length === 0) continue;
    lines.push(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${e.cls}`);
    const parts: string[] = [];
    for (const c of withPlum) {
      const role = e.official_id === c.id ? "the stub to adopt" : e.siblings.some((s) => s.id === c.id) ? "a sibling, not written" : "a claimant";
      const pf = plumFactFor(c.plum_id!, ds);
      const fact = renderPlumFact(pf, ds);
      lines.push(`      ${c.id} live ${c.live ?? "-"} (${role}): ${fact}`);
      // The pair a verdict decides: the stub the member would be adopted on.
      const decides = e.official_id === c.id || (e.cls === "hold_not_stub" && e.claimants.length === 1) ||
        (e.cls === "hold_multi" && c.holds_last_chamber_id);
      if (decides) {
        // cc-426 H5 — a plum_id the file no longer holds: the evidence is the appointee's own official page, to be found.
        const evidence = pf.found ? `https://www.opensanctions.org/entities/${c.plum_id}/` : PLUM_NOT_FOUND_EVIDENCE;
        lines.push(`        line: <verdict>\t${e.bioguide}\t${c.live ?? "<fec>"}\t${c.plum_id}\t${evidence}\t<YYYY-MM-DD>\t<note>`);
      }
      parts.push(`${c.id} ${c.live ?? "-"}: ${fact}`);
    }
    cells.set(e.bioguide, parts.join(" | "));
  }
  return { lines, cells };
}

/** The two congress-legislators GETs, through the tree's fetch and floors. */
function fetchBothFeeds(): Promise<[FeedOf<FeedMember>, FeedOf<FeedMember>]> {
  return Promise.all([
    fetchFeedWith(LEGISLATORS_HISTORICAL_URL, HISTORICAL_FLOOR, parseLegislatorTerms),
    fetchFeedWith(LEGISLATORS_CURRENT_URL, CURRENT_FLOOR, parseLegislatorTerms),
  ]);
}

/** The dry run. Writes the manifest file and nothing else; returns the exit code. */
export async function runDryRun(args: CliArgs, c: Client, identity: string, deps: DryRunDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.info(l));
  const [historical, current] = await (deps.feeds ?? fetchBothFeeds)();
  const describe = (f: FeedOf<FeedMember>): string =>
    `${f.listings.length} listings, Last-Modified ${f.ref.last_modified ?? "?"}, etag ${f.ref.etag ?? "?"}`;
  log(`  historical: ${describe(historical)}`);
  log(`  current:    ${describe(current)}`);
  let reviewed: ReturnType<typeof readReviewedFile>;
  try {
    reviewed = readReviewedFile(args.reviewed);
  } catch (err) {
    log(`✗ REFUSED — the reviewed list: ${err instanceof Error ? err.message : String(err)}. Nothing was written.`);
    return 1;
  }
  log(`  reviewed list: ${renderReviewedIdentity(reviewed.identity)}${path.resolve(args.reviewed) === path.resolve(REVIEWED_FILE) ? "" : " (--reviewed; a manifest built from it is never appliable)"}`);

  await c.query(`SET statement_timeout = '${READ_STATEMENT_TIMEOUT}'`);
  const bioguideRows = await readBioguideRows(c);
  const perBioguide = new Map<string, number>();
  for (const r of bioguideRows) perBioguide.set(r.bioguide, (perBioguide.get(r.bioguide) ?? 0) + 1);
  const twice = [...perBioguide].filter(([, n]) => n > 1).map(([b]) => b);
  const candidateBioguide = bioguideRows.filter((r) => r.tier === "candidate").map((r) => `${r.bioguide} ${r.id}`);
  log(
    `  bioguide-keyed rows: ${bioguideRows.length}; bioguides on two or more rows: ${twice.length}` +
      `${twice.length ? ` (${twice.join(", ")})` : ""}; candidate-tier rows with one: ${candidateBioguide.length}` +
      `${candidateBioguide.length ? ` (${candidateBioguide.join(", ")})` : ""}`,
  );
  const withRows = new Set(perBioguide.keys());

  // A bioguide the CURRENT file lists is a sitting member, officials.ts' to write;
  // never this script's, even if the historical file listed it too.
  const sitting = new Set(current.listings.map((l) => l.bioguide));
  const historicalOnly = historical.listings.filter((l) => !sitting.has(l.bioguide));
  if (historicalOnly.length !== historical.listings.length) {
    log(`  ${historical.listings.length - historicalOnly.length} historical listing(s) also in the current file — left out`);
  }
  const all = formerMemberSet(historicalOnly, withRows);
  const set = boundRows(all, args.only, args.limit);
  const currentNoRow = current.listings.filter((l) => !withRows.has(l.bioguide));
  log(
    `  the set: ${all.length} historical members with a term ending after 2021-01-03 and no bioguide-keyed row` +
      (set.length !== all.length ? ` (this run: ${set.length})` : ""),
  );
  if (currentNoRow.length > 0) {
    log(
      `  current members with no row (officials.ts' to insert, not this script's): ${currentNoRow.length} — ` +
        currentNoRow.map((l) => `${l.bioguide} ${l.full}`).join(", "),
    );
  }

  const ids = [...new Set(set.flatMap((m) => m.fec))].sort();
  const claimRows = await readClaimRows(c, ids);
  const plan = planFormerMembers(set, [...historical.listings, ...current.listings], claimRows, reviewed.lines);

  const nameIdx = buildNameIndex(await readNameRows(c));
  const members = new Map(set.map((m) => [m.bioguide, m]));
  const collisions = new Map<string, string>();
  for (const e of plan) {
    // Every written row takes the dataset's name.
    const m = members.get(e.bioguide)!;
    collisions.set(e.bioguide, nameCollisionClass({ full: m.full, first: m.first, last: m.last }, e.official_id, nameIdx));
  }

  const xsr = (await c.query<{ external_id: string; entity_type: string; entity_id: string }>(
    `SELECT external_id, entity_type, entity_id::text FROM public.external_source_refs
      WHERE source = 'congress_gov' AND external_id = ANY ($1::text[])`, [set.map((m) => m.bioguide)],
  )).rows;
  if (xsr.length > 0) {
    log(`  congress_gov xsr rows already present for ${xsr.length} member(s) of the set (the apply re-points them):`);
    for (const x of xsr) log(`    ${x.external_id} → ${x.entity_type} ${x.entity_id}`);
  }

  const counts = classCounts(plan);
  log(`\n  classes: ${FORMER_CLASSES.map((k) => `${k} ${counts[k]}`).join(" · ")}`);
  // E3 — who has recent money, when asked. Every adopt becomes former either
  // way (R3′), so the count is listed for the reviewer and never a class.
  let cycleDonations: Map<string, number> | null = null;
  if (args.withCycleDonations) {
    const adoptIds = plan.filter((e) => e.cls === "adopt" && e.official_id).map((e) => e.official_id!);
    cycleDonations = new Map(
      (await c.query<{ id: string; n: number }>(CYCLE_DONATIONS_SQL, [adoptIds, CYCLE_DONATIONS_FLOOR]))
        .rows.map((r) => [r.id, r.n] as [string, number]),
    );
    const counted = cycleDonations;
    const withMoney = plan.filter((e) => e.cls === "adopt" && (counted.get(e.official_id!) ?? 0) > 0)
      .sort((a, b) => counted.get(b.official_id!)! - counted.get(a.official_id!)!);
    log(`  --with-cycle-donations: adopts whose stub holds ${CYCLE_DONATIONS_FLOOR}+ donation rows: ${withMoney.length}`);
    for (const e of withMoney) log(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${counted.get(e.official_id!)} row(s), stub yr ${e.fec_election_yr ?? "-"} cycle ${e.fec_cycle ?? "-"}`);
  } else {
    log("  current_cycle_donations: not read (--with-cycle-donations reads it); the column is empty");
  }
  for (const k of FORMER_CLASSES.filter((x) => x.startsWith("hold_"))) {
    const held = plan.filter((e) => e.cls === k);
    if (held.length === 0) continue;
    log(`  ${k}: ${held.length}`);
    for (const e of held) log(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${e.reason}`);
  }
  const inserts = plan.filter((e) => e.cls === "insert");
  log(`  insert: ${inserts.length}`);
  for (const e of inserts) log(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${e.reason}`);
  const withSiblings = plan.filter((e) => e.siblings.length > 0);
  log(`  adopt of one of two or more stubs (R2′; the siblings are not written, the person linker joins them): ${withSiblings.length}`);
  for (const e of withSiblings) log(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${e.reason}`);
  // cc-415 F4 — each release, and what hangs on the releasing row under its id.
  const releases = plan.filter((e) => e.release);
  log(`  adopt_after_release (FIX-1480's shape: an id comes off another member's row first): ${releases.length}`);
  for (const e of releases) {
    const rel = e.release!;
    log(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${e.reason}`);
    const xsr = (await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.external_source_refs WHERE external_id = $1`, [rel.fec_id],
    )).rows[0]?.n ?? 0;
    const money = (await c.query<{ t: string; n: number; lo: number | null; hi: number | null }>(RELEASE_MONEY_SQL, [rel.official_id])).rows;
    log(`      rows keyed by ${rel.fec_id} in the store: external_source_refs ${xsr}; a money row keeps no CAND_ID ` +
      "(financial_relationships.metadata: source, donor_fingerprint / fec_committee_id, tx_count, aggregated)");
    log(`      ${rel.official_id}'s money in all: ${money.length ? money.map((x) => `${x.t} ${x.n} (cycles ${x.lo ?? "?"}–${x.hi ?? "?"})`).join(", ") : "none"} — the part that came in under ${rel.fec_id} cannot be told from the rest`);
  }
  // cc-426 H4c — each role line: the row's role, its live id, the feed's ids for the member and each one's claimants.
  const roleLines = plan.filter((e) => e.role_fix);
  log(`  role line (H4: a stub held on its role alone; the apply sets the candidate role of its live id's office, then adopts): ${roleLines.length}`);
  for (const e of roleLines) {
    log(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${e.official_id} role '${e.role_fix!.from}' → '${e.role_fix!.to}', live ${e.expected_live ?? "-"}, ${e.cls}`);
    for (const l of feedIdClaimantLines(members.get(e.bioguide)!, claimRows)) log(`      ${l}`);
  }
  const plumAdopts = plan.filter((e) => e.expected_plum);
  if (plumAdopts.length > 0) {
    log(`  adopt of a plum_id stub on a same_person line (F2): ${plumAdopts.length}`);
    for (const e of plumAdopts) log(`    ${e.bioguide} ${e.name} — ${e.official_id} ${e.expected_live} ${e.expected_plum}`);
  }
  const lis = set.filter((m) => lastTerm(m).type === "sen");
  log(`  id.lis on the set's senators: ${lis.filter((m) => m.lis).length} of ${lis.length}`);

  // cc-415 F3 — PLUM's own facts for every claimant that carries a plum_id.
  const plumCount = plan.reduce((n, e) => n + e.claimants.filter((c) => c.plum_id).length, 0);
  let plumCells = new Map<string, string>();
  let plumHeader = "not read — no claimant carries a plum_id";
  if (plumCount > 0 && !args.plumFacts) {
    plumHeader = "not read (--no-plum-facts)";
    log(`  PLUM facts: ${plumCount} claimant(s) carry a plum_id; not read (--no-plum-facts)`);
  } else if (plumCount > 0) {
    try {
      const ds = await (deps.plum ?? fetchPlumDataset)();
      plumHeader = `us_plum_book version ${ds.version ?? "?"}, last_change ${ds.last_change ?? "?"}, updated_at ${ds.updated_at ?? "?"}`;
      const f = plumFactLines(plan, ds);
      plumCells = f.cells;
      log(`\n  PLUM facts — ${plumHeader}; ${plumCount} claimant(s) carry a plum_id:`);
      for (const l of f.lines) log(l);
    } catch (err) {
      plumHeader = `read failed: ${err instanceof Error ? err.message : String(err)}`;
      log(`  ✗ PLUM facts: the dataset could not be read (${plumHeader}); ${plumCount} claimant(s) carry a plum_id and NO fact is printed`);
    }
  }

  if (args.crossCheck) {
    const key = process.env["CONGRESS_API_KEY"];
    if (!key) {
      log("  --cross-check: CONGRESS_API_KEY is not set — skipped; the run carries on.");
    } else {
      const listed = new Set([...historical.listings, ...current.listings].map((l) => l.bioguide));
      const sitting = sittingCongress(new Date());
      const roster = await fetchCongressMembers(key, sitting);
      const notInFeed = roster.filter((r) => !withRows.has(r.bioguideId) && !listed.has(r.bioguideId));
      log(`  --cross-check: /member/congress/${sitting} lists ${roster.length}; not_in_feed (no row, in neither file): ${notInFeed.length}`);
      for (const r of notInFeed) log(`    not_in_feed ${r.bioguideId} ${r.name}`);
    }
  }

  const header: ManifestHeader = {
    db: identity,
    built_at: new Date().toISOString(),
    historical_last_modified: historical.ref.last_modified,
    historical_etag: historical.ref.etag,
    current_last_modified: current.ref.last_modified,
    current_etag: current.ref.etag,
    reviewed: renderReviewedIdentity(reviewed.identity),
    plum_dataset: plumHeader,
  };
  fs.writeFileSync(args.out, renderManifest(header, plan, members, collisions, cycleDonations, plumCells), "utf8");
  log(`\n  manifest: ${path.resolve(args.out)} (${plan.length} rows; nothing was written to the database)`);
  return 0;
}

/** The apply. A refusal of the manifest reads and writes nothing; returns the exit code. */
export async function runApply(args: CliArgs, c: Client, identity: string): Promise<number> {
  const m = readManifest(args.manifest!);
  const refusal = manifestRefusal(m, identity) ?? committedReviewedRefusal(m);
  if (refusal) {
    console.error(`✗ REFUSED — ${refusal}. Nothing was written.`);
    return 1;
  }
  const rows = boundRows(m.rows as Array<ManifestRow & { bioguide: string }>, args.only, args.limit);
  const ctx = await loadWriteContext(c, {
    fix: "FIX-1464",
    at: new Date().toISOString(),
    feed_last_modified: manifestComment(m, "historical_last_modified"),
    manifest: path.basename(m.path),
  });
  const logId = await startSync(PIPELINE);
  try {
    const r = await applyManifest({ client: c, rows, ctx });
    const counts = Object.fromEntries(FORMER_CLASSES.map((k) => [k, m.rows.filter((x) => x["class"] === k).length]));
    console.info(
      `\n  applied: adopt ${r.adopted} (role lines ${r.role_fixed_named.length}), insert ${r.inserted}; ` +
        `already ${r.already_applied}; refused ${r.refused}; holds listed ${r.held_listed}; ${r.wall_ms} ms`,
    );
    await completeSync(logId, {
      inserted: r.inserted,
      updated: r.adopted,
      failed: r.refused,
      estimatedMb: 0,
      metadata: {
        db: identity,
        manifest: path.basename(m.path),
        manifest_format: MANIFEST_FORMAT,
        manifest_built_at: manifestComment(m, "built_at"),
        feed_last_modified: manifestComment(m, "historical_last_modified"),
        counts_by_class: counts,
        bounded: { only: args.only, limit: args.limit, considered: r.considered },
        applied: { adopt: r.adopted, insert: r.inserted },
        already_applied: r.already_applied,
        refused: r.refused,
        refused_named: r.refused_named,
        released_named: r.released_named,
        role_fixed_named: r.role_fixed_named,
        wall_ms: r.wall_ms,
      },
    });
    return 0;
  } catch (err) {
    await failSync(logId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

/** What `--verify` reads back for one applied manifest row: the rows that carry its bioguide. */
export interface ReadBackRow {
  id: string;
  tier: string;
  is_active: boolean;
  live: string | null;
}

/**
 * E5 — one rule for every applied adopt and insert: its bioguide on exactly one
 * row (an adopt's on its stub), that row `former` and inactive, and its
 * `fec_candidate_id` the manifest's `expected_live` (empty for an insert, which
 * carries none). Returns the failures, empty when the row holds.
 */
export function readBackFailures(r: ManifestRow, got: readonly ReadBackRow[]): string[] {
  const b = r["bioguide"];
  if (got.length === 0) return [`${b}: no row carries it (not applied?)`];
  if (got.length > 1) return [`${b}: ${got.length} rows carry it`];
  const g = got[0]!;
  const out: string[] = [];
  if (ADOPT_CLASSES.has(r["class"] as FormerClass) && g.id !== r["official_id"]) out.push(`${b}: carried by ${g.id}, not the stub ${r["official_id"]}`);
  const expected = r["expected_live"] || null;
  if (g.live !== expected) out.push(`${b}: fec_candidate_id ${g.live ?? "(none)"} ≠ ${expected ?? "(none)"}`);
  if (g.tier !== "former" || g.is_active) out.push(`${b}: ${g.tier}/${g.is_active ? "active" : "inactive"}, not former/inactive`);
  return out;
}

/**
 * cc-415 F1 — every sibling an applied adopt names reads the `updated_at` the
 * dry run recorded: the apply wrote the adopted row only. `now` maps a sibling
 * id to its `updated_at` as `UPDATED_AT_TEXT` prints it (absent: the row is
 * gone). Returns the failures, empty when every sibling holds.
 */
export function siblingFailures(r: ManifestRow, now: ReadonlyMap<string, string | null>): string[] {
  const out: string[] = [];
  for (const s of parseSiblings(r["siblings"])) {
    if (!now.has(s.id)) out.push(`${r["bioguide"]}: sibling ${s.id} is gone`);
    else if (now.get(s.id) !== s.updated_at) out.push(`${r["bioguide"]}: sibling ${s.id} updated_at moved ${s.updated_at ?? "(none)"} → ${now.get(s.id) ?? "(none)"}`);
  }
  return out;
}

/** cc-415 F4 — the releasing row as `--verify` reads it back. */
export interface ReleaseReadBack {
  /** Null: the row is gone. */
  row: { bioguide: string | null; live: string | null; source_ids: Record<string, unknown> | null } | null;
  /** The rows that claim the released id now (`CLAIMANTS_OF_SQL`). */
  claimants: string[];
}

/**
 * cc-415 F4 — an applied release reads back: the releasing row still carries
 * its bioguide and live id and no longer claims the id, and the id has exactly
 * the one claimant the manifest named. Returns the failures, empty when it holds.
 */
export function releaseFailures(r: ManifestRow, got: ReleaseReadBack): string[] {
  const rel = releaseOf(r);
  if (!rel) return [];
  const b = r["bioguide"];
  const out: string[] = [];
  if (!got.row) out.push(`${b}: the releasing row ${rel.official_id} is gone`);
  else {
    if (got.row.bioguide !== rel.bioguide) out.push(`${b}: the releasing row carries ${got.row.bioguide ?? "(none)"}, not ${rel.bioguide}`);
    if (got.row.live !== rel.live) out.push(`${b}: the releasing row's live id ${got.row.live ?? "(none)"} ≠ ${rel.live ?? "(none)"}`);
    if (authoritativeClaims({ source_ids: (got.row.source_ids ?? {}) as Record<string, string> }).includes(rel.fec_id)) {
      out.push(`${b}: the releasing row ${rel.official_id} still claims ${rel.fec_id}`);
    }
  }
  const keeper = releaseKeeper(r);
  if (got.claimants.length !== 1 || got.claimants[0] !== keeper) {
    out.push(`${b}: ${rel.fec_id} is claimed by ${got.claimants.join(", ") || "no row"}, not ${keeper ?? "(none)"} alone`);
  }
  return out;
}

/** cc-426 H4b — a role-line row as `--verify` reads it back: the adopted row's role and its provenance's `role_fix`. */
export interface RoleFixReadBack {
  role_title: string | null;
  role_fix: unknown;
}

/**
 * cc-426 H4b — an applied adopt with a `role_fix` reads back the pair in its
 * provenance and the adopt's role (the manifest's `role_title`). Returns the
 * failures, empty when it holds; a row with no `role_fix` reads nothing.
 */
export function roleFixFailures(r: ManifestRow, got: RoleFixReadBack | null): string[] {
  const fix = roleFixOf(r);
  if (!fix) return [];
  const b = r["bioguide"];
  if (!got) return [`${b}: no row to read the role line's provenance from`];
  const out: string[] = [];
  const p = got.role_fix as { from?: unknown; to?: unknown } | null;
  if (!p || p.from !== fix.from || p.to !== fix.to) {
    out.push(`${b}: provenance role_fix ${JSON.stringify(got.role_fix ?? null)} ≠ ${JSON.stringify(fix)}`);
  }
  if (got.role_title !== r["role_title"]) out.push(`${b}: role_title '${got.role_title ?? ""}' ≠ '${r["role_title"] ?? ""}'`);
  return out;
}

/** The read-backs, read-only; returns the exit code. */
export async function runVerify(args: CliArgs, c: Client, identity: string): Promise<number> {
  const m = readManifest(args.manifest!);
  const refusal = manifestRefusal(m, identity);
  if (refusal) {
    console.error(`✗ REFUSED — ${refusal}.`);
    return 1;
  }
  const rows = boundRows(m.rows as Array<ManifestRow & { bioguide: string }>, args.only, args.limit)
    .filter((r) => APPLIED_CLASSES.has(r["class"] as FormerClass));
  const failures: string[] = [];
  const all = (await c.query<{ id: string; source_ids: Record<string, string> | null }>(
    `SELECT id::text, source_ids FROM public.officials WHERE source_ids ? 'congress_gov'`,
  )).rows;
  const map = buildBioguideMap(all);
  if (map.collisions.length > 0) failures.push(`bioguide map: ${map.collisions.length} collision(s) — ${map.collisions.map((x) => x.key).join(", ")}`);
  let checked = 0;
  let siblings = 0;
  let releases = 0;
  let roleLines = 0;
  for (const r of rows) {
    const got = (await c.query<ReadBackRow>(
      `SELECT id::text, tier, is_active, source_ids->>'fec_candidate_id' AS live
         FROM public.officials WHERE source_ids->>'congress_gov' = $1`, [r["bioguide"]],
    )).rows;
    if (got.length === 1) checked++;
    failures.push(...readBackFailures(r, got));
    const sibIds = parseSiblings(r["siblings"]).map((s) => s.id);
    if (sibIds.length > 0) {
      const now = new Map((await c.query<{ id: string; updated_at: string | null }>(
        `SELECT id::text, ${UPDATED_AT_TEXT} AS updated_at FROM public.officials WHERE id = ANY ($1::uuid[])`, [sibIds],
      )).rows.map((x) => [x.id, x.updated_at] as [string, string | null]));
      siblings += sibIds.length;
      failures.push(...siblingFailures(r, now));
    }
    const rel = releaseOf(r);
    if (rel) {
      const row = (await c.query<{ bioguide: string | null; live: string | null; source_ids: Record<string, unknown> | null }>(
        `SELECT source_ids->>'congress_gov' AS bioguide, source_ids->>'fec_candidate_id' AS live, source_ids
           FROM public.officials WHERE id = $1::uuid`, [rel.official_id],
      )).rows[0] ?? null;
      const claimants = (await c.query<{ id: string }>(CLAIMANTS_OF_SQL, [rel.fec_id])).rows.map((x) => x.id);
      releases++;
      failures.push(...releaseFailures(r, { row, claimants }));
    }
    if (roleFixOf(r)) {
      const got = (await c.query<RoleFixReadBack>(
        `SELECT role_title, metadata->'${PROVENANCE_KEY}'->'role_fix' AS role_fix
           FROM public.officials WHERE source_ids->>'congress_gov' = $1`, [r["bioguide"]],
      )).rows;
      roleLines++;
      failures.push(...roleFixFailures(r, got.length === 1 ? got[0]! : null));
    }
  }
  console.info(
    `  verify: ${checked} of ${rows.length} applied rows read back; ${siblings} sibling(s) read; ${releases} release(s) read; ${roleLines} role line(s) read; ` +
      `bioguide map ${map.map.size} entries, ${map.collisions.length} collisions`,
  );
  if (failures.length > 0) {
    console.error(`✗ ${failures.length} read-back failure(s):`);
    for (const f of failures) console.error(`    ${f}`);
    return 1;
  }
  console.info("  ✓ every read-back holds");
  return 0;
}

async function main(args: CliArgs): Promise<void> {
  const { client, identity } = connect();
  console.info(`# FIX-1464 — former members' officials rows (${args.mode})`);
  console.info(`  db: ${identity}`);
  await client.connect();
  try {
    const code = args.mode === "dry-run" ? await runDryRun(args, client, identity)
      : args.mode === "apply" ? await runApply(args, client, identity)
      : await runVerify(args, client, identity);
    if (code !== 0) process.exitCode = code;
  } finally {
    await client.end();
  }
}

/**
 * cc-350 L8 — the apply's refusals that need no database: a missing file, a
 * manifest of another format or none, one built on another database (and
 * `manifestRefusal`'s missing columns). Returns the refusal, or null.
 */
export function applyPreflight(args: CliArgs, identity: string): string | null {
  if (!args.manifest || !fs.existsSync(args.manifest)) return `manifest ${args.manifest ?? "(none)"} does not exist`;
  let m: Manifest;
  try {
    m = readManifest(args.manifest);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return manifestRefusal(m, identity) ?? committedReviewedRefusal(m);
}

/** cc-415 F2 — `reviewedRefusal` against the committed list as it reads now; a malformed list is a refusal too. */
export function committedReviewedRefusal(m: Pick<Manifest, "path" | "comments">, file = REVIEWED_FILE): string | null {
  let sha: string;
  try {
    sha = readReviewedFile(file).identity.sha256;
  } catch (err) {
    return `the reviewed list: ${err instanceof Error ? err.message : String(err)}`;
  }
  return reviewedRefusal(m, sha);
}

export interface CliDeps {
  /** The FIX-950 claim around the apply. The default is `runUnderProdSession`. */
  claim?: (run: () => Promise<void>) => Promise<void>;
  /** The mode, past the refusals. The default connects and runs it. */
  main?: (args: CliArgs) => Promise<void>;
}

/**
 * The CLI after its arguments parse. A refused `--apply` returns 1 BEFORE the
 * claim (cc-349 found the claim taken and released first); `runApply` keeps its
 * own refusal for a caller that reaches it directly. Returns the exit code.
 */
export async function runCli(args: CliArgs, identity: string, deps: CliDeps = {}): Promise<number> {
  if (args.mode === "apply") {
    const refusal = applyPreflight(args, identity);
    if (refusal) {
      console.error(`✗ REFUSED — ${refusal}. Nothing was written.`);
      return 1;
    }
  }
  const run = (): Promise<void> => (deps.main ?? main)(args);
  // FIX-950 — the apply holds the supervised-session claim for its whole run;
  // the dry run and the verify write nothing and claim nothing (rule 141).
  const claim = deps.claim ?? ((r: () => Promise<void>) => runUnderProdSession({ script: "promote-former-members", expectedMinutes: 15 }, r));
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
    console.error(`✗ ${identity} is not the local clone; pass --allow-prod (data:former-members:prod) to run against it.`);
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
