/**
 * FIX-1464 (cc-344 F1–F8) — former members of the 117th–119th Congresses get
 * their `officials` rows, mostly by PROMOTING their own FEC candidate stub.
 *
 * The plan is `../pipelines/congress/former-members.ts` (pure): the set, the
 * six classes, the F5 mark. This file is its I/O: the two feed GETs, the reads,
 * the manifest, the writes, the sync row.
 *
 * DRY RUN (the default). Two GETs (`legislators-historical.json`,
 * `legislators-current.json`) through the tree's `fetchFeedWith` and floors;
 * reads of `officials` on the database it is connected to; then a TSV manifest
 * (`--out`, one row a member) whose `# db:` line names that database, and the
 * class counts. Writes nothing — no row, no sync row, no session claim.
 * `--cross-check` also pages Congress.gov's `/member/congress/119` (members.ts'
 * fetch) and lists every 119th member with no row who is in neither file's set
 * (`not_in_feed`: a departure after the files' date). Report-only.
 *
 * APPLY (`--apply --manifest <tsv>`). Only `adopt` and `insert` rows, each in
 * its own transaction, each re-checked by its own guard:
 *   adopt   UPDATE … WHERE id = $id AND tier = 'candidate'
 *             AND NOT (source_ids ? 'congress_gov')
 *             AND source_ids->>'fec_candidate_id' = $expected_live
 *             AND no other row carries the bioguide
 *           F4: source_ids || {congress_gov} (a merge), website_url, term
 *           dates; and, unless the row is current-cycle (F5): tier 'former',
 *           is_active false, role_title, the chamber's body, the state's
 *           jurisdiction, district_name, party, the dataset's name. F5 rows
 *           gain only the bioguide and website_url. metadata keeps every key
 *           and gains PROVENANCE_KEY. The FEC id slots are never touched.
 *   insert  INSERT … WHERE no row carries the bioguide AND no row claims one of
 *           the member's ids (F6)
 * then the `external_source_refs` row `officials.ts` writes for a member, and
 * the primary-source refresh for the row, in the same transaction. Zero rows
 * written is a refusal: counted and named, never retried — except a row that
 * already carries THIS bioguide, which is `already_applied` (a resumed run).
 * The run is refused whole when the manifest's `# db:` names another database.
 * The apply takes the FIX-950 supervised-session claim for its whole run, as
 * merge-same-person-official-dupes.ts does, and writes one sync row
 * (`officials_former_members`).
 *
 * VERIFY (`--verify --manifest <tsv>`). The read-backs, read-only: no bioguide
 * on two rows; every applied adopt's `fec_candidate_id` still its expected
 * live id; every F5 row still `candidate`; every former row `former` and
 * inactive; the House bioguide map has no collision.
 *
 * Nothing here vacuums, rebuilds or refreshes a derived layer (F8); each has a
 * scheduled owner (cc-344 read 4). A second dry run lists none of the members
 * an apply wrote.
 *
 * Run (docs/OPERATIONS.md §Former members' rows):
 *   pnpm --filter @civitics/data data:former-members -- --out <tsv> [--cross-check]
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
import { startSync, completeSync, failSync } from "../pipelines/sync-log";
import {
  CURRENT_FLOOR,
  fetchFeedWith,
  HISTORICAL_FLOOR,
  LEGISLATORS_CURRENT_URL,
  LEGISLATORS_HISTORICAL_URL,
  type FeedOf,
} from "../pipelines/congress/legislator-ids-report";
import { fetchCongressApi, mapParty, type CongressMemberListResponse } from "../pipelines/congress/members";
import { buildBioguideMap } from "../pipelines/congress/votes-maps";
import { selectPromotionPairs, type CandidateInput, type ElectedInput } from "../pipelines/congress/promote-candidates";
import type { Listing } from "../pipelines/congress/legislator-ids";
import {
  APPLIED_CLASSES,
  buildNameIndex,
  CURRENT_CYCLE_FLOOR,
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
} from "../pipelines/congress/former-members";

export const PIPELINE = "officials_former_members";
/** The one `metadata` key a written row gains. */
export const PROVENANCE_KEY = "former_member_promotion";
const TX_STATEMENT_TIMEOUT = "30s";
const READ_STATEMENT_TIMEOUT = "120s";
const SITTING = 119;

// ---------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------

export interface CliArgs {
  mode: "dry-run" | "apply" | "verify";
  manifest: string | null;
  out: string;
  allowProd: boolean;
  crossCheck: boolean;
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
  return {
    mode: apply ? "apply" : verify ? "verify" : "dry-run",
    manifest: manifest ?? null,
    out: out ?? "former-members-manifest.tsv",
    allowProd: argv.includes("--allow-prod"),
    crossCheck: argv.includes("--cross-check"),
    limit,
    only,
  };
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
  "district_name", "party", "term_start", "term_end", "official_id", "expected_live",
  "current_cycle", "fec_election_yr", "fec_cycle", "current_cycle_donations", "fec_ids", "claimants", "name_collision", "reason",
] as const;

export interface ManifestHeader {
  db: string;
  built_at: string;
  historical_last_modified: string | null;
  historical_etag: string | null;
  current_last_modified: string | null;
  current_etag: string | null;
}

const clean = (s: string | null | undefined): string => (s ?? "").replace(/[\t\r\n]+/g, " ");

/** The manifest's text: `# key: value` header lines, then the TSV. */
export function renderManifest(
  header: ManifestHeader,
  plan: readonly PlanEntry[],
  members: ReadonlyMap<string, FeedMember>,
  collisions: ReadonlyMap<string, string>,
  /** adopt stub id → its donation rows of cycle CURRENT_CYCLE_FLOOR or later. */
  currentDonations: ReadonlyMap<string, number> = new Map(),
): string {
  const counts = classCounts(plan);
  const lines = [
    "# FIX-1464 former members' officials rows — scripts/promote-former-members.ts (cc-344)",
    ...Object.entries(header).map(([k, v]) => `# ${k}: ${v ?? ""}`),
    `# counts: ${FORMER_CLASSES.map((c) => `${c}=${counts[c]}`).join(" ")}`,
    `# current_cycle: ${plan.filter((e) => e.current_cycle).length}`,
    "# --apply writes adopt and insert rows only; every hold is listed, never written.",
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
      current_cycle: e.current_cycle ? "yes" : "",
      fec_election_yr: e.fec_election_yr === null ? "" : String(e.fec_election_yr),
      fec_cycle: e.fec_cycle === null ? "" : String(e.fec_cycle),
      current_cycle_donations: e.official_id ? String(currentDonations.get(e.official_id) ?? 0) : "",
      fec_ids: e.fec.join(","),
      claimants: e.claimants
        .map((c) => `${c.id}|${c.tier ?? ""}|${c.live ?? ""}|${c.fec_election_yr ?? ""}|${c.fec_cycle ?? ""}${c.holds_last_chamber_id ? "|last_chamber" : ""}`)
        .join(","),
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
 * F7 — refuse a manifest built on another database, or one missing the
 * columns the apply reads. Returns the refusal, or null.
 */
export function manifestRefusal(m: Manifest, connected: string): string | null {
  const built = manifestComment(m, "db");
  if (!built) return `manifest ${m.path} has no '# db:' line; it was not built by this script`;
  if (built !== connected) return `manifest ${m.path} was built on ${built}; this run is connected to ${connected}`;
  const missing = MANIFEST_COLUMNS.filter((c) => !m.header.includes(c));
  if (missing.length > 0) return `manifest ${m.path} lacks column(s) ${missing.join(", ")}`;
  return null;
}

/** The rows a run touches: `--only`, then `--limit`, in manifest order. */
export function boundRows<T extends { bioguide: string }>(rows: readonly T[], only: string[] | null, limit: number | null): T[] {
  const picked = only ? rows.filter((r) => only.includes(r.bioguide)) : [...rows];
  return limit === null ? picked : picked.slice(0, limit);
}

// ---------------------------------------------------------------------------
// The writes (F4, F5, F6)
// ---------------------------------------------------------------------------

/** F4 for a member who is not a current-cycle candidate: the row becomes the member's, `former`. */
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
   AND NOT EXISTS (SELECT 1 FROM public.officials x WHERE x.source_ids->>'congress_gov' = $2::text)
RETURNING o.id::text AS id`;

/** F5: a current-cycle candidate gains only the bioguide, website_url and the provenance key. */
export const ADOPT_CURRENT_CYCLE_SQL = `
UPDATE public.officials o
   SET source_ids  = o.source_ids || jsonb_build_object('congress_gov', $2::text),
       website_url = $3,
       metadata    = COALESCE(o.metadata, '{}'::jsonb)
                     || jsonb_build_object('${PROVENANCE_KEY}',
                          $4::jsonb || jsonb_build_object('stub_role_title', o.role_title))
 WHERE o.id = $1::uuid
   AND o.tier = 'candidate'
   AND NOT (o.source_ids ? 'congress_gov')
   AND o.source_ids->>'fec_candidate_id' = $5
   AND NOT EXISTS (SELECT 1 FROM public.officials x WHERE x.source_ids->>'congress_gov' = $2::text)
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
  | { kind: "adopted"; id: string; current_cycle: boolean }
  | { kind: "inserted"; id: string }
  | { kind: "already_applied"; id: string }
  | { kind: "refused"; reason: string };

const orNull = (s: string | undefined): string | null => (s && s.length > 0 ? s : null);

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
  const cur = (await c.query<{ tier: string; bioguide: string | null; live: string | null }>(
    `SELECT tier, source_ids->>'congress_gov' AS bioguide, source_ids->>'fec_candidate_id' AS live
       FROM public.officials WHERE id = $1::uuid`, [id],
  )).rows[0];
  if (!cur) return { kind: "refused", reason: "row_gone" };
  if (cur.bioguide === bioguide) return { kind: "already_applied", id };
  if (cur.bioguide) return { kind: "refused", reason: `carries_bioguide ${cur.bioguide}` };
  if (cur.tier !== "candidate") return { kind: "refused", reason: `tier_changed ${cur.tier}` };
  if (cur.live !== row["expected_live"]) return { kind: "refused", reason: `live_id_moved ${cur.live ?? "(none)"}` };
  if (holders.length > 0) return { kind: "refused", reason: `bioguide_elsewhere ${holders[0]!.id}` };
  return { kind: "refused", reason: "guard_miss" };
}

/** One member, one transaction. The write, its xsr row, its primary-source refresh — or nothing. */
export async function applyEntry(c: Client, row: ManifestRow, ctx: WriteContext, tx: TxControl = REAL_TX): Promise<Outcome> {
  const cls = row["class"] as FormerClass;
  const bioguide = row["bioguide"]!;
  const url = memberUrl(bioguide);
  const currentCycle = row["current_cycle"] === "yes";
  const provenance = JSON.stringify({
    ...ctx.provenance,
    mode: cls === "insert" ? "insert" : currentCycle ? "adopt_current_cycle" : "adopt",
  });
  const body = row["chamber"] === "Senate" ? ctx.senateId : ctx.houseId;
  const jurisdiction = ctx.stateIds.get(row["state"] ?? "") ?? ctx.federalId;

  await tx.begin(c);
  try {
    await c.query(`SET LOCAL statement_timeout = '${TX_STATEMENT_TIMEOUT}'`);
    let written: string | null = null;
    if (cls === "adopt" && currentCycle) {
      const r = await c.query<{ id: string }>(ADOPT_CURRENT_CYCLE_SQL, [row["official_id"], bioguide, url, provenance, row["expected_live"]]);
      written = r.rows[0]?.id ?? null;
    } else if (cls === "adopt") {
      const r = await c.query<{ id: string }>(ADOPT_FORMER_SQL, [
        row["official_id"], bioguide, url, row["term_start"], row["term_end"], row["role_title"], body, jurisdiction,
        orNull(row["district_name"]), orNull(row["party"]), row["name"], orNull(row["first_name"]), orNull(row["last_name"]),
        provenance, row["expected_live"],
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
    await c.query(XSR_SQL, [bioguide, written, url]);
    await refreshPrimarySourceOn(c, "official", [written]);
    await tx.commit(c);
    return cls === "insert" ? { kind: "inserted", id: written } : { kind: "adopted", id: written, current_cycle: currentCycle };
  } catch (err) {
    await tx.rollback(c).catch(() => undefined);
    throw err;
  }
}

export interface ApplyResult {
  considered: number;
  held_listed: number;
  adopted: number;
  adopted_current_cycle: number;
  inserted: number;
  already_applied: number;
  refused: number;
  refused_named: Array<{ bioguide: string; reason: string }>;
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
    considered: opts.rows.length, held_listed: 0, adopted: 0, adopted_current_cycle: 0, inserted: 0,
    already_applied: 0, refused: 0, refused_named: [], wall_ms: 0,
  };
  for (const row of opts.rows) {
    if (!APPLIED_CLASSES.has(row["class"] as FormerClass)) { out.held_listed++; continue; }
    const o = await applyEntry(opts.client, row, opts.ctx, opts.tx);
    const who = `${row["bioguide"]} ${row["name"]}`;
    if (o.kind === "adopted") {
      if (o.current_cycle) out.adopted_current_cycle++; else out.adopted++;
      log(`  adopt${o.current_cycle ? " (current cycle)" : ""}  ${who} → ${o.id}`);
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

async function readBioguideRows(c: Client): Promise<Array<{ id: string; bioguide: string; tier: string }>> {
  return (await c.query<{ id: string; bioguide: string; tier: string }>(
    `SELECT id::text, source_ids->>'congress_gov' AS bioguide, tier FROM public.officials WHERE source_ids ? 'congress_gov'`,
  )).rows;
}

/** Every row that may claim one of `ids` (live, or a prior array at all); `authoritativeClaims` decides in the planner. */
async function readClaimRows(c: Client, ids: string[]): Promise<ClaimRow[]> {
  const rows = (await c.query<{ id: string; tier: string | null; role_title: string | null; is_synthetic: boolean | null; source_ids: Record<string, unknown> | null; yr: string | null; cyc: string | null }>(
    `SELECT id::text, tier, role_title, is_synthetic, source_ids,
            metadata->>'fec_election_yr' AS yr, metadata->>'cycle' AS cyc
       FROM public.officials
      WHERE source_ids->>'fec_candidate_id' = ANY ($1::text[])
         OR (jsonb_typeof(source_ids->'prior_fec_candidate_ids') = 'array'
             AND source_ids->'prior_fec_candidate_ids' ?| $1::text[])`,
    [ids],
  )).rows;
  const year = (v: string | null): number | null => (v !== null && /^\d{4}$/.test(v.trim()) ? Number(v.trim()) : null);
  return rows.map((r) => ({
    id: r.id, tier: r.tier, role_title: r.role_title, is_synthetic: r.is_synthetic, source_ids: r.source_ids,
    fec_election_yr: year(r.yr), fec_cycle: year(r.cyc),
  }));
}

async function readNameRows(c: Client): Promise<NameRow[]> {
  return (await c.query<NameRow>(
    `SELECT id::text, full_name, first_name, last_name, tier, is_active,
            source_ids ? 'congress_gov' AS bioguide, source_ids ? 'plum_id' AS plum_id
       FROM public.officials`,
  )).rows;
}

/**
 * The candidate ids promotion pairs today: `loadPromotionInputs`' two
 * populations, read over pg, through the tree's `selectPromotionPairs` with the
 * dataset key's listing (both passes). An F5 adopt keeps every input the
 * candidate side reads, so today's pairing is its pairing after the write.
 */
async function readPromotionPairedStubs(c: Client, current: readonly FeedMember[]): Promise<Set<string>> {
  const elected = (await c.query<{ id: string; full_name: string; role_title: string; fec: string | null; bioguide: string; short_name: string | null }>(
    `SELECT o.id::text, o.full_name, o.role_title, o.source_ids->>'fec_candidate_id' AS fec,
            o.source_ids->>'congress_gov' AS bioguide, j.short_name
       FROM public.officials o LEFT JOIN public.jurisdictions j ON j.id = o.jurisdiction_id
      WHERE o.source_ids->>'congress_gov' IS NOT NULL AND o.is_active`,
  )).rows.map((r): ElectedInput => ({
    id: r.id, full_name: r.full_name, role_title: r.role_title, state_short: r.short_name,
    fec_candidate_id: r.fec, bioguide: r.bioguide,
  }));
  const candidates = (await c.query<{ id: string; full_name: string; role_title: string; state: string | null; fec: string }>(
    `SELECT id::text, full_name, role_title, metadata->>'state' AS state, source_ids->>'fec_candidate_id' AS fec
       FROM public.officials
      WHERE tier = 'candidate' AND source_ids->>'fec_candidate_id' IS NOT NULL`,
  )).rows.map((r): CandidateInput => ({
    id: r.id, full_name: r.full_name, role_title: r.role_title, state: r.state ? r.state.toUpperCase() : null, fec_candidate_id: r.fec,
  }));
  const listing = new Map<string, Listing>(current.map((m) => {
    const t = lastTerm(m);
    return [m.bioguide, { bioguide: m.bioguide, name: m.full, fec: m.fec, currentType: t.type, state: t.state, district: t.district }];
  }));
  return new Set(selectPromotionPairs(elected, candidates, listing).pairs.map((p) => p.candidateId));
}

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

async function dryRun(args: CliArgs, c: Client, identity: string): Promise<void> {
  const [historical, current] = await Promise.all([
    fetchFeedWith(LEGISLATORS_HISTORICAL_URL, HISTORICAL_FLOOR, parseLegislatorTerms),
    fetchFeedWith(LEGISLATORS_CURRENT_URL, CURRENT_FLOOR, parseLegislatorTerms),
  ]);
  const describe = (f: FeedOf<FeedMember>): string =>
    `${f.listings.length} listings, Last-Modified ${f.ref.last_modified ?? "?"}, etag ${f.ref.etag ?? "?"}`;
  console.info(`  historical: ${describe(historical)}`);
  console.info(`  current:    ${describe(current)}`);

  await c.query(`SET statement_timeout = '${READ_STATEMENT_TIMEOUT}'`);
  const bioguideRows = await readBioguideRows(c);
  const perBioguide = new Map<string, number>();
  for (const r of bioguideRows) perBioguide.set(r.bioguide, (perBioguide.get(r.bioguide) ?? 0) + 1);
  const twice = [...perBioguide].filter(([, n]) => n > 1).map(([b]) => b);
  const candidateBioguide = bioguideRows.filter((r) => r.tier === "candidate").map((r) => `${r.bioguide} ${r.id}`);
  console.info(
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
    console.info(`  ${historical.listings.length - historicalOnly.length} historical listing(s) also in the current file — left out`);
  }
  const all = formerMemberSet(historicalOnly, withRows);
  const set = boundRows(all, args.only, args.limit);
  const currentNoRow = current.listings.filter((l) => !withRows.has(l.bioguide));
  console.info(
    `  the set: ${all.length} historical members with a term ending after 2021-01-03 and no bioguide-keyed row` +
      (set.length !== all.length ? ` (this run: ${set.length})` : ""),
  );
  if (currentNoRow.length > 0) {
    console.info(
      `  current members with no row (officials.ts' to insert, not this script's): ${currentNoRow.length} — ` +
        currentNoRow.map((l) => `${l.bioguide} ${l.full}`).join(", "),
    );
  }

  const ids = [...new Set(set.flatMap((m) => m.fec))].sort();
  const claimRows = await readClaimRows(c, ids);
  const paired = await readPromotionPairedStubs(c, current.listings);
  const plan = planFormerMembers(set, [...historical.listings, ...current.listings], claimRows, paired);

  const nameRows = await readNameRows(c);
  const nameIdx = buildNameIndex(nameRows);
  const nameById = new Map(nameRows.map((r) => [r.id, r]));
  const members = new Map(set.map((m) => [m.bioguide, m]));
  const collisions = new Map<string, string>();
  for (const e of plan) {
    const m = members.get(e.bioguide)!;
    // An F5 row keeps the stub's name; every other written row takes the dataset's.
    const stub = e.current_cycle && e.official_id ? nameById.get(e.official_id) : undefined;
    const name = stub
      ? { full: stub.full_name, first: stub.first_name, last: stub.last_name }
      : { full: m.full, first: m.first, last: m.last };
    collisions.set(e.bioguide, nameCollisionClass(name, e.official_id, nameIdx));
  }

  const xsr = (await c.query<{ external_id: string; entity_type: string; entity_id: string }>(
    `SELECT external_id, entity_type, entity_id::text FROM public.external_source_refs
      WHERE source = 'congress_gov' AND external_id = ANY ($1::text[])`, [set.map((m) => m.bioguide)],
  )).rows;
  if (xsr.length > 0) {
    console.info(`  congress_gov xsr rows already present for ${xsr.length} member(s) of the set (the apply re-points them):`);
    for (const x of xsr) console.info(`    ${x.external_id} → ${x.entity_type} ${x.entity_id}`);
  }

  const counts = classCounts(plan);
  console.info(`\n  classes: ${FORMER_CLASSES.map((k) => `${k} ${counts[k]}`).join(" · ")}`);
  const f5 = plan.filter((e) => e.current_cycle);
  console.info(`  F5 — current-cycle adopts (keep candidate / active): ${f5.length}`);
  for (const e of f5) console.info(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — stub ${e.official_id} ${e.expected_live} yr ${e.fec_election_yr} cycle ${e.fec_cycle}`);
  // R3's case the stub's metadata cannot show: the cn stage writes fec_election_yr
  // and cycle at mint only, so a member re-running under the same CAND_ID still
  // reads its old cycle. The money is the one stored sign; listed, never a class.
  const adoptIds = plan.filter((e) => e.cls === "adopt" && e.official_id).map((e) => e.official_id!);
  const currentDonations = new Map(
    (await c.query<{ id: string; n: number }>(
      `SELECT to_id::text AS id, count(*)::int AS n FROM public.financial_relationships
        WHERE to_type = 'official' AND relationship_type = 'donation' AND cycle_year >= $2 AND to_id = ANY ($1::uuid[])
        GROUP BY 1`, [adoptIds, CURRENT_CYCLE_FLOOR],
    )).rows.map((r) => [r.id, r.n] as [string, number]),
  );
  const withMoney = plan.filter((e) => e.cls === "adopt" && !e.current_cycle && (currentDonations.get(e.official_id!) ?? 0) > 0)
    .sort((a, b) => currentDonations.get(b.official_id!)! - currentDonations.get(a.official_id!)!);
  console.info(`  former adopts whose stub holds ${CURRENT_CYCLE_FLOOR}+ donation rows (R3's case the metadata cannot show): ${withMoney.length}`);
  for (const e of withMoney) console.info(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${currentDonations.get(e.official_id!)} row(s), stub yr ${e.fec_election_yr ?? "-"} cycle ${e.fec_cycle ?? "-"}`);
  const yearOnly = plan.filter((e) => e.cls === "adopt" && !e.current_cycle && e.fec_election_yr !== null && e.fec_election_yr >= CURRENT_CYCLE_FLOOR);
  console.info(`  adopts whose stub reads fec_election_yr >= ${CURRENT_CYCLE_FLOOR} from an older cycle's file (not F5, adopted former): ${yearOnly.length}`);
  for (const e of yearOnly) console.info(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — yr ${e.fec_election_yr}, cycle ${e.fec_cycle ?? "-"}`);
  for (const k of FORMER_CLASSES.filter((x) => x.startsWith("hold_"))) {
    const held = plan.filter((e) => e.cls === k);
    if (held.length === 0) continue;
    console.info(`  ${k}: ${held.length}`);
    for (const e of held) console.info(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${e.reason}`);
  }
  const inserts = plan.filter((e) => e.cls === "insert");
  console.info(`  insert: ${inserts.length}`);
  for (const e of inserts) console.info(`    ${e.bioguide} ${e.name} (${e.chamber}, ${e.state}) — ${e.reason}`);
  const lis = set.filter((m) => lastTerm(m).type === "sen");
  console.info(`  id.lis on the set's senators: ${lis.filter((m) => m.lis).length} of ${lis.length}`);

  if (args.crossCheck) {
    const key = process.env["CONGRESS_API_KEY"];
    if (!key) {
      console.info("  --cross-check: CONGRESS_API_KEY is not set — skipped; the run carries on.");
    } else {
      const listed = new Set([...historical.listings, ...current.listings].map((l) => l.bioguide));
      const roster = await fetchCongressMembers(key, SITTING);
      const notInFeed = roster.filter((r) => !withRows.has(r.bioguideId) && !listed.has(r.bioguideId));
      console.info(`  --cross-check: /member/congress/${SITTING} lists ${roster.length}; not_in_feed (no row, in neither file): ${notInFeed.length}`);
      for (const r of notInFeed) console.info(`    not_in_feed ${r.bioguideId} ${r.name}`);
    }
  }

  const header: ManifestHeader = {
    db: identity,
    built_at: new Date().toISOString(),
    historical_last_modified: historical.ref.last_modified,
    historical_etag: historical.ref.etag,
    current_last_modified: current.ref.last_modified,
    current_etag: current.ref.etag,
  };
  fs.writeFileSync(args.out, renderManifest(header, plan, members, collisions, currentDonations), "utf8");
  console.info(`\n  manifest: ${path.resolve(args.out)} (${plan.length} rows; nothing was written to the database)`);
}

async function apply(args: CliArgs, c: Client, identity: string): Promise<void> {
  const m = readManifest(args.manifest!);
  const refusal = manifestRefusal(m, identity);
  if (refusal) {
    console.error(`✗ REFUSED — ${refusal}. Nothing was written.`);
    process.exitCode = 1;
    return;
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
      `\n  applied: adopt ${r.adopted}, adopt (current cycle) ${r.adopted_current_cycle}, insert ${r.inserted}; ` +
        `already ${r.already_applied}; refused ${r.refused}; holds listed ${r.held_listed}; ${r.wall_ms} ms`,
    );
    await completeSync(logId, {
      inserted: r.inserted,
      updated: r.adopted + r.adopted_current_cycle,
      failed: r.refused,
      estimatedMb: 0,
      metadata: {
        db: identity,
        manifest: path.basename(m.path),
        manifest_built_at: manifestComment(m, "built_at"),
        feed_last_modified: manifestComment(m, "historical_last_modified"),
        counts_by_class: counts,
        bounded: { only: args.only, limit: args.limit, considered: r.considered },
        applied: { adopt: r.adopted, adopt_current_cycle: r.adopted_current_cycle, insert: r.inserted },
        already_applied: r.already_applied,
        refused: r.refused,
        refused_named: r.refused_named,
        wall_ms: r.wall_ms,
      },
    });
  } catch (err) {
    await failSync(logId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

async function verify(args: CliArgs, c: Client, identity: string): Promise<void> {
  const m = readManifest(args.manifest!);
  const refusal = manifestRefusal(m, identity);
  if (refusal) {
    console.error(`✗ REFUSED — ${refusal}.`);
    process.exitCode = 1;
    return;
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
  for (const r of rows) {
    const got = (await c.query<{ id: string; tier: string; is_active: boolean; live: string | null }>(
      `SELECT id::text, tier, is_active, source_ids->>'fec_candidate_id' AS live
         FROM public.officials WHERE source_ids->>'congress_gov' = $1`, [r["bioguide"]],
    )).rows;
    if (got.length === 0) { failures.push(`${r["bioguide"]}: no row carries it (not applied?)`); continue; }
    if (got.length > 1) { failures.push(`${r["bioguide"]}: ${got.length} rows carry it`); continue; }
    const g = got[0]!;
    checked++;
    if (r["class"] === "adopt") {
      if (g.id !== r["official_id"]) failures.push(`${r["bioguide"]}: carried by ${g.id}, not the stub ${r["official_id"]}`);
      if (g.live !== r["expected_live"]) failures.push(`${r["bioguide"]}: fec_candidate_id ${g.live ?? "(none)"} ≠ ${r["expected_live"]}`);
    }
    const f5 = r["current_cycle"] === "yes";
    if (f5 && g.tier !== "candidate") failures.push(`${r["bioguide"]}: F5 row is ${g.tier}, not candidate`);
    if (!f5 && (g.tier !== "former" || g.is_active)) failures.push(`${r["bioguide"]}: ${g.tier}/${g.is_active ? "active" : "inactive"}, not former/inactive`);
  }
  console.info(`  verify: ${checked} of ${rows.length} applied rows read back; bioguide map ${map.map.size} entries, ${map.collisions.length} collisions`);
  if (failures.length > 0) {
    console.error(`✗ ${failures.length} read-back failure(s):`);
    for (const f of failures) console.error(`    ${f}`);
    process.exitCode = 1;
  } else {
    console.info("  ✓ every read-back holds");
  }
}

async function main(args: CliArgs): Promise<void> {
  const { client, identity } = connect();
  console.info(`# FIX-1464 — former members' officials rows (${args.mode})`);
  console.info(`  db: ${identity}`);
  await client.connect();
  try {
    if (args.mode === "dry-run") await dryRun(args, client, identity);
    else if (args.mode === "apply") await apply(args, client, identity);
    else await verify(args, client, identity);
  } finally {
    await client.end();
  }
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
  const run = (): Promise<void> => main(parsed);
  // FIX-950 — the apply holds the supervised-session claim for its whole run;
  // the dry run and the verify write nothing and claim nothing (rule 141).
  const done = parsed.mode === "apply"
    ? runUnderProdSession({ script: "promote-former-members", expectedMinutes: 15 }, run)
    : run();
  done.catch((err) => {
    console.error("Fatal:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
