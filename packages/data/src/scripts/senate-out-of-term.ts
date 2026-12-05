/**
 * FIX-1486 (cc-367 D5–D11) — Senate votes stored outside their member's Senate
 * terms, both ways: a census, a manifest, and one guarded repair.
 *
 * WHY. Until FIX-948 the nightly and the re-read walker resolved a Senate cast
 * by `lastname:STATE` over the senators sitting at the run, with no date. Two
 * senators share Graham / SC: Lindsey Graham (G000359, S293) left 2026-07-11,
 * Darline Graham (G000608, S441) was seated 2026-07-14. The July nightlies put
 * her casts on his row; the 2026-11-14 gap pass put his 2025 casts on hers, and
 * the vote-rolls walker (by LIS id) then added his own beside them.
 *
 * DRY RUN (the default). Two GETs (the congress-legislators feeds, as the
 * Senate key reads them); the Senate (roll, official) pairs from `vote_rolls`'
 * Senate rows through `votes_roll_call_id_official_id_key` (a nested loop the
 * planner may not flatten into a scan of `votes`); `officials` for those ids
 * and for the bioguide map; each out-of-term row and its right member's row on
 * the roll, by the same key. Then D5–D7 and the manifest (`--out`). Writes
 * nothing and claims nothing.
 *
 *   D5  out of term: the feeds list no Senate term for the official's bioguide
 *       containing the roll's `vote_rolls.vote_date`, ends inclusive. Exactly
 *       one day outside a term is `edge`. No bioguide, or no Senate term in the
 *       feeds, is `hold_not_a_senator`.
 *   D6  the right member: the feed member with a Senate term containing the
 *       date, the same state and the same `senateNameKey` as the row's
 *       official — the member's key read from their `officials.last_name`
 *       (what the name map keyed), the feed's `name.last` only when they have
 *       no row (cc-367: the feed's is "Graham Nordone" for Darline Graham).
 *       Exactly one, or `hold_no_right_member`.
 *   D7  R, the right member's row (the bioguide map): none → `hold_no_row`;
 *       R holds the roll with the same vote → `delete` (the wrong row); with
 *       another vote → `hold_casts_differ`; not at all → `move`.
 *
 * APPLY (`--apply --manifest <tsv>`, D9). Refused before the FIX-950 claim when
 * the file is missing, of another format, from another database, lacking a
 * column, or (off the local clone) not committed unedited. Then, under the
 * claim, ONE transaction: `SET LOCAL statement_timeout = '60s'`; every manifest
 * row locked `FOR UPDATE` and re-read (same id, official, roll and vote); for a
 * `delete`, R's row still holds the same vote; for a `move`, R still holds no
 * row. A miss is a named refusal and the whole transaction rolls back. Then the
 * DELETE and the UPDATE, each counted against the manifest. `votes` only: the
 * two FIX-1422 triggers queue each old pair for the vote arm. Holds and `edge`
 * rows are never written.
 *
 * VERIFY (`--verify --manifest <tsv>`). Read-only: no `delete` row exists;
 * every `move` row sits on R with its vote; no manifest roll holds both the
 * wrong and the right official, nor two rows for one official; a fresh plan
 * holds no `delete` or `move`.
 *
 * The inverse of a move is the same UPDATE with the ids swapped; of a delete,
 *   INSERT INTO public.votes SELECT * FROM jsonb_populate_record(NULL::public.votes, '<row_json>'::jsonb);
 *
 * Run (docs/OPERATIONS.md §The vote-rolls walker, "Out-of-term rows"):
 *   pnpm --filter @civitics/data data:senate-out-of-term -- --out <tsv>
 *   pnpm --filter @civitics/data data:senate-out-of-term -- --apply --manifest <tsv>
 *   pnpm --filter @civitics/data data:senate-out-of-term -- --verify --manifest <tsv>
 *   pnpm exec tsx --env-file=<primary>\.env.local.prod src/scripts/senate-out-of-term.ts --allow-prod …   (prod)
 */

import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { Client } from "pg";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { runUnderProdSession } from "../lib/prod-session";
import { readManifest, type Manifest, type ManifestRow } from "./remediation-manifest";
import { dbIdentity, isLocalIdentity, manifestComment, REAL_TX, type TxControl } from "./promote-former-members";
import type { FeedMember } from "../pipelines/congress/former-members";
import { loadSenateKeyFeeds, SENATE_KEY_TIMEOUT_MS, type SenateKeyFeeds } from "../pipelines/congress/senate-key";
import { buildBioguideMap, senateNameKey, type BioguideRow } from "../pipelines/congress/votes-maps";

export const MANIFEST_FORMAT = "senate-out-of-term/1";
export const CLASSES = [
  "delete", "move", "edge", "hold_not_a_senator", "hold_no_right_member", "hold_no_row", "hold_casts_differ",
] as const;
export type OutClass = (typeof CLASSES)[number];
export const WRITE_CLASSES: readonly OutClass[] = ["delete", "move"];
const TX_STATEMENT_TIMEOUT = "60s";
const READ_STATEMENT_TIMEOUT = "120s";

// ---------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------

export interface CliArgs {
  mode: "dry-run" | "apply" | "verify";
  manifest: string | null;
  out: string;
  allowProd: boolean;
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
  if (apply && verify) return { error: "--apply and --verify are two modes; pick one" };
  if (apply && argv.includes("--dry-run")) return { error: "--apply and --dry-run are two modes; pick one" };
  const manifest = value("--manifest");
  if (manifest === null) return { error: "--manifest needs a path" };
  if ((apply || verify) && manifest === undefined) {
    return { error: `${apply ? "--apply" : "--verify"} needs --manifest <tsv>: the apply writes only what a reviewed dry run listed` };
  }
  const out = value("--out");
  if (out === null) return { error: "--out needs a path" };
  return {
    mode: apply ? "apply" : verify ? "verify" : "dry-run",
    manifest: manifest ?? null,
    out: out ?? "senate-out-of-term-manifest.tsv",
    allowProd: argv.includes("--allow-prod"),
  };
}

// ---------------------------------------------------------------------------
// The plan — pure (D5–D7)
// ---------------------------------------------------------------------------

export interface Pair {
  roll_call_id: string;
  /** `vote_rolls.vote_date`, YYYY-MM-DD. */
  vote_date: string;
  official_id: string;
}

export interface OfficialInfo {
  id: string;
  full_name: string | null;
  last_name: string | null;
  /** Jurisdiction short_name ("SC"). */
  state: string | null;
  bioguide: string | null;
  tier: string | null;
  term_start: string | null;
}

export interface SenateTerm {
  start: string;
  end: string;
  state: string;
}

export interface FeedSenator {
  bioguide: string;
  lis: string | null;
  full: string;
  last: string | null;
  terms: SenateTerm[];
}

/** A stored `votes` row, whole, as `to_jsonb` gives it. */
export type VoteRow = Record<string, unknown> & { id: string; official_id: string; roll_call_id: string; vote: string };

/** Every feed member's Senate terms, by bioguide (a member with none is absent). */
export function feedSenators(current: readonly FeedMember[], historical: readonly FeedMember[]): Map<string, FeedSenator> {
  const out = new Map<string, FeedSenator>();
  for (const m of [...current, ...historical]) {
    const terms = m.terms.filter((t) => t.type === "sen").map((t) => ({ start: t.start, end: t.end, state: t.state }));
    if (terms.length === 0) continue;
    const was = out.get(m.bioguide);
    if (was) was.terms.push(...terms);
    else out.set(m.bioguide, { bioguide: m.bioguide, lis: m.lis, full: m.full, last: m.last, terms });
  }
  return out;
}

/** YYYY-MM-DD ± days. */
export function shiftDate(d: string, days: number): string {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

export const termContains = (t: SenateTerm, d: string): boolean => t.start <= d && d <= t.end;

/** D5 — `in` a term (ends inclusive), `edge` (exactly one day outside one), or `out`. */
export function termFit(terms: readonly SenateTerm[], d: string): "in" | "edge" | "out" {
  if (terms.some((t) => termContains(t, d))) return "in";
  if (terms.some((t) => shiftDate(t.start, -1) === d || shiftDate(t.end, 1) === d)) return "edge";
  return "out";
}

export interface PlanEntry {
  cls: OutClass;
  roll_call_id: string;
  vote_date: string;
  wrong: OfficialInfo;
  row: VoteRow | null;
  right: { official_id: string | null; name: string; bioguide: string; lis: string | null } | null;
  right_row: VoteRow | null;
  reason: string;
}

export interface PlanInput {
  pairs: readonly Pair[];
  officials: ReadonlyMap<string, OfficialInfo>;
  senators: ReadonlyMap<string, FeedSenator>;
  /** bioguide → official id (`buildBioguideMap`, first by id). */
  bioguideToOfficial: ReadonlyMap<string, string>;
  /** official id → `officials.last_name`, for the bioguide map's rows: the name the name map keyed. */
  lastNameOf: ReadonlyMap<string, string | null>;
  /** `roll|official` → the stored row, for every out-of-term pair and its right member. */
  rows: ReadonlyMap<string, VoteRow>;
}

export const rowKey = (roll: string, official: string): string => `${roll}|${official}`;

/**
 * D6's key for a feed member in a state: `senateNameKey` of the member's
 * `officials.last_name` — the name the name map keyed the wrong row by — and of
 * the feed's `name.last` only when the member has no row. (cc-367: the feed
 * lists Darline Graham's last name as "Graham Nordone"; her row and the roll
 * files say "Graham".)
 */
export function memberNameKey(s: FeedSenator, state: string, input: Pick<PlanInput, "bioguideToOfficial" | "lastNameOf">): string {
  const id = input.bioguideToOfficial.get(s.bioguide);
  const rowLast = id ? input.lastNameOf.get(id) : undefined;
  return senateNameKey(rowLast || s.last, state);
}

/** D5–D6: the pairs that are not in term, with their right member where D6 finds exactly one. Needs no rows. */
export function outOfTerm(input: Omit<PlanInput, "rows">): Array<Omit<PlanEntry, "row" | "right_row"> & { rightOfficial: string | null }> {
  const out: Array<Omit<PlanEntry, "row" | "right_row"> & { rightOfficial: string | null }> = [];
  const byName = new Map<string, FeedSenator[]>();
  for (const s of input.senators.values()) {
    for (const st of new Set(s.terms.map((t) => t.state))) {
      const k = memberNameKey(s, st, input);
      if (k) (byName.get(k) ?? byName.set(k, []).get(k)!).push(s);
    }
  }
  for (const p of input.pairs) {
    const w = input.officials.get(p.official_id) ?? {
      id: p.official_id, full_name: null, last_name: null, state: null, bioguide: null, tier: null, term_start: null,
    };
    const base = { roll_call_id: p.roll_call_id, vote_date: p.vote_date, wrong: w, right: null, rightOfficial: null };
    const own = w.bioguide ? input.senators.get(w.bioguide) : undefined;
    if (!w.bioguide || !own) {
      out.push({ ...base, cls: "hold_not_a_senator", reason: w.bioguide ? `the feeds list no Senate term for ${w.bioguide}` : "the official carries no bioguide" });
      continue;
    }
    const fit = termFit(own.terms, p.vote_date);
    if (fit === "in") continue;
    if (fit === "edge") {
      out.push({ ...base, cls: "edge", reason: `one day outside a Senate term of ${w.bioguide}` });
      continue;
    }
    const key = senateNameKey(w.last_name, w.state);
    const matches = (byName.get(key) ?? []).filter(
      (s) => s.bioguide !== w.bioguide && s.terms.some((t) => t.state === w.state && termContains(t, p.vote_date)),
    );
    if (matches.length !== 1) {
      out.push({ ...base, cls: "hold_no_right_member", reason: `${matches.length} feed members hold ${key || "(no name key)"} on ${p.vote_date}${matches.length ? `: ${matches.map((m) => m.bioguide).join(", ")}` : ""}` });
      continue;
    }
    const m = matches[0]!;
    const right = { official_id: input.bioguideToOfficial.get(m.bioguide) ?? null, name: m.full, bioguide: m.bioguide, lis: m.lis };
    if (!right.official_id) {
      out.push({ ...base, cls: "hold_no_row", right, reason: `no officials row carries ${m.bioguide}` });
      continue;
    }
    // A provisional class; planOutOfTerm decides delete / move / hold_casts_differ from the rows.
    out.push({ ...base, cls: "move", right, rightOfficial: right.official_id, reason: "" });
  }
  return out;
}

/** D5–D7: the whole plan. */
export function planOutOfTerm(input: PlanInput): PlanEntry[] {
  const pre = outOfTerm(input);
  const entries: PlanEntry[] = pre.map(({ rightOfficial, ...e }) => {
    const row = input.rows.get(rowKey(e.roll_call_id, e.wrong.id)) ?? null;
    if (!rightOfficial) return { ...e, row, right_row: null };
    const rightRow = input.rows.get(rowKey(e.roll_call_id, rightOfficial)) ?? null;
    if (!row) return { ...e, cls: "hold_casts_differ", row, right_row: rightRow, reason: "the wrong row was not read back" };
    if (!rightRow) return { ...e, cls: "move", row, right_row: null, reason: `${e.right!.name} holds no row on the roll` };
    return rightRow.vote === row.vote
      ? { ...e, cls: "delete", row, right_row: rightRow, reason: `${e.right!.name} holds the roll with the same vote (${row.vote})` }
      : { ...e, cls: "hold_casts_differ", row, right_row: rightRow, reason: `stored ${row.vote} on the wrong row, ${rightRow.vote} on ${e.right!.name}'s` };
  });
  // Two wrong rows on one roll moving to one right member would collide on the unique key: both hold.
  const moves = new Map<string, PlanEntry[]>();
  for (const e of entries) {
    if (e.cls !== "move") continue;
    const k = rowKey(e.roll_call_id, e.right!.official_id!);
    (moves.get(k) ?? moves.set(k, []).get(k)!).push(e);
  }
  for (const group of moves.values()) {
    if (group.length < 2) continue;
    for (const e of group) {
      e.cls = "hold_no_right_member";
      e.reason = `${group.length} rows on the roll would move to ${e.right!.name}`;
    }
  }
  return entries.sort((a, b) =>
    CLASSES.indexOf(a.cls) - CLASSES.indexOf(b.cls) ||
    a.wrong.id.localeCompare(b.wrong.id) ||
    a.vote_date.localeCompare(b.vote_date) ||
    a.roll_call_id.localeCompare(b.roll_call_id));
}

export function classCounts(entries: readonly { cls: OutClass }[]): Record<OutClass, number> {
  const c = Object.fromEntries(CLASSES.map((k) => [k, 0])) as Record<OutClass, number>;
  for (const e of entries) c[e.cls] += 1;
  return c;
}

// ---------------------------------------------------------------------------
// The manifest (D8)
// ---------------------------------------------------------------------------

export const MANIFEST_COLUMNS = [
  "class", "roll_call_id", "vote_date", "vote_id", "official_id", "official_name", "official_bioguide",
  "official_tier", "official_term_start", "vote", "created_at", "right_official_id", "right_name",
  "right_bioguide", "right_lis", "right_vote_id", "right_vote", "reason", "row_json",
] as const;

export interface ManifestHeader {
  db: string;
  built_at: string;
  current_last_modified: string | null;
  historical_last_modified: string | null;
  senate_rolls: number;
  senate_rolls_dated_by_votes: number;
  pairs: number;
  officials: number;
}

const clean = (s: string | null | undefined): string => (s ?? "").replace(/[\t\r\n]+/g, " ");

export function renderManifest(header: ManifestHeader, entries: readonly PlanEntry[]): string {
  const counts = classCounts(entries);
  const lines = [
    "# FIX-1486 Senate votes outside their member's Senate terms — packages/data/src/scripts/senate-out-of-term.ts (cc-367)",
    `# format: ${MANIFEST_FORMAT}`,
    ...Object.entries(header).map(([k, v]) => `# ${k}: ${v ?? ""}`),
    `# counts: ${CLASSES.map((c) => `${c}=${counts[c]}`).join(" ")}`,
    "# --apply deletes the delete rows and moves the move rows to right_official_id, in one transaction; edge and hold rows are listed, never written.",
    "# row_json is the votes row whole: a deleted row goes back with INSERT INTO public.votes SELECT * FROM jsonb_populate_record(NULL::public.votes, row_json::jsonb).",
    MANIFEST_COLUMNS.join("\t"),
  ];
  for (const e of entries) {
    const cells: Record<(typeof MANIFEST_COLUMNS)[number], string> = {
      class: e.cls,
      roll_call_id: e.roll_call_id,
      vote_date: e.vote_date,
      vote_id: e.row?.id ?? "",
      official_id: e.wrong.id,
      official_name: e.wrong.full_name ?? "",
      official_bioguide: e.wrong.bioguide ?? "",
      official_tier: e.wrong.tier ?? "",
      official_term_start: e.wrong.term_start ?? "",
      vote: e.row?.vote ?? "",
      created_at: e.row ? String(e.row["created_at"] ?? "") : "",
      right_official_id: e.right?.official_id ?? "",
      right_name: e.right?.name ?? "",
      right_bioguide: e.right?.bioguide ?? "",
      right_lis: e.right?.lis ?? "",
      right_vote_id: e.right_row?.id ?? "",
      right_vote: e.right_row?.vote ?? "",
      reason: e.reason,
      row_json: e.row ? JSON.stringify(e.row) : "",
    };
    lines.push(MANIFEST_COLUMNS.map((c) => clean(cells[c])).join("\t"));
  }
  return lines.join("\n") + "\n";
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

/** D8 — off the local clone, the manifest is committed and unedited. Returns the refusal, or null. */
export function gitRefusal(file: string): string | null {
  const dir = path.dirname(path.resolve(file));
  const base = path.basename(file);
  try {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", base], { cwd: dir, stdio: "pipe" });
  } catch {
    return `manifest ${file} is not committed (git ls-files does not list it)`;
  }
  try {
    execFileSync("git", ["diff", "--quiet", "HEAD", "--", base], { cwd: dir, stdio: "pipe" });
  } catch {
    return `manifest ${file} differs from HEAD's (git diff --quiet HEAD failed)`;
  }
  return null;
}

/** The refusals that need no database: the file, its format, its database, and off the clone its commit. */
export function manifestPreflight(
  args: Pick<CliArgs, "manifest">,
  identity: string,
  git: (file: string) => string | null = gitRefusal,
): { manifest: Manifest } | { refusal: string } {
  if (!args.manifest || !fs.existsSync(args.manifest)) return { refusal: `manifest ${args.manifest ?? "(none)"} does not exist` };
  let m: Manifest;
  try {
    m = readManifest(args.manifest);
  } catch (err) {
    return { refusal: err instanceof Error ? err.message : String(err) };
  }
  const refusal = manifestRefusal(m, identity) ?? (isLocalIdentity(identity) ? null : git(args.manifest));
  return refusal ? { refusal } : { manifest: m };
}

export const writeRows = (m: Pick<Manifest, "rows">): ManifestRow[] =>
  m.rows.filter((r) => (WRITE_CLASSES as readonly string[]).includes(r["class"] ?? ""));

// ---------------------------------------------------------------------------
// The reads
// ---------------------------------------------------------------------------

/**
 * The Senate (roll, official) pairs. OFFSET 0 keeps the LATERAL from being
 * pulled up into a join the planner could hash over a scan of `votes`: each
 * Senate roll is one probe of `votes_roll_call_id_official_id_key`.
 */
export const PAIRS_SQL = `
SELECT vr.roll_call_id, vr.vote_date::text AS vote_date, v.official_id::text AS official_id
  FROM public.vote_rolls vr
 CROSS JOIN LATERAL (
       SELECT x.official_id FROM public.votes x WHERE x.roll_call_id = vr.roll_call_id OFFSET 0
 ) v
 WHERE vr.chamber = 'Senate'`;

/** A Senate roll with no vote_date takes its first stored vote's day, Eastern (cc-367 read 7's STOP row). */
export const UNDATED_SQL = `
SELECT roll_call_id, (min(voted_at) AT TIME ZONE 'America/New_York')::date::text AS vote_date
  FROM public.votes WHERE roll_call_id = ANY($1::text[]) GROUP BY roll_call_id`;

export const OFFICIALS_SQL = `
SELECT o.id::text, o.full_name, o.last_name, j.short_name AS state, o.source_ids->>'congress_gov' AS bioguide,
       o.tier, o.term_start::text AS term_start
  FROM public.officials o LEFT JOIN public.jurisdictions j ON j.id = o.jurisdiction_id
 WHERE o.id = ANY($1::uuid[])`;

export const BIOGUIDE_ROWS_SQL = `SELECT id::text AS id, source_ids, last_name FROM public.officials WHERE source_ids ? 'congress_gov' ORDER BY id`;

/** Rows by (roll, official), through the unique key. */
export const ROWS_SQL = `
SELECT to_jsonb(v) AS row
  FROM unnest($1::text[], $2::uuid[]) AS k(roll_call_id, official_id)
  JOIN public.votes v ON v.roll_call_id = k.roll_call_id AND v.official_id = k.official_id`;

export interface Census {
  entries: PlanEntry[];
  header: Omit<ManifestHeader, "db" | "built_at">;
  wall_ms: number;
}

export type FeedsLoader = (signal: AbortSignal) => Promise<SenateKeyFeeds>;

export async function buildCensus(c: Client, loadFeeds: FeedsLoader, log: (l: string) => void): Promise<Census> {
  const t0 = Date.now();
  const feeds = await loadFeeds(AbortSignal.timeout(SENATE_KEY_TIMEOUT_MS));
  log(`  feeds: current ${feeds.current.listings.length} (Last-Modified ${feeds.current.ref.last_modified ?? "?"}), ` +
    `historical ${feeds.historical.listings.length} (Last-Modified ${feeds.historical.ref.last_modified ?? "?"})`);
  const senators = feedSenators(feeds.current.listings, feeds.historical.listings);

  const p0 = Date.now();
  const raw = (await c.query<{ roll_call_id: string; vote_date: string | null; official_id: string }>(PAIRS_SQL)).rows;
  const undatedRolls = [...new Set(raw.filter((r) => !r.vote_date).map((r) => r.roll_call_id))];
  const dated = new Map<string, string>();
  if (undatedRolls.length > 0) {
    for (const r of (await c.query<{ roll_call_id: string; vote_date: string }>(UNDATED_SQL, [undatedRolls])).rows) dated.set(r.roll_call_id, r.vote_date);
  }
  const pairs: Pair[] = raw.map((r) => ({ roll_call_id: r.roll_call_id, official_id: r.official_id, vote_date: r.vote_date ?? dated.get(r.roll_call_id) ?? "" }));
  const rolls = new Set(pairs.map((p) => p.roll_call_id)).size;
  log(`  pairs: ${pairs.length} Senate (roll, official) pairs on ${rolls} rolls (${Date.now() - p0} ms); ${undatedRolls.length} roll(s) dated by votes.voted_at`);

  const ids = [...new Set(pairs.map((p) => p.official_id))];
  const officials = new Map<string, OfficialInfo>();
  for (const o of (await c.query<OfficialInfo>(OFFICIALS_SQL, [ids])).rows) officials.set(o.id, o);
  const bioRows = (await c.query<BioguideRow & { last_name: string | null }>(BIOGUIDE_ROWS_SQL)).rows;
  const bioguide = buildBioguideMap(bioRows);
  const lastNameOf = new Map(bioRows.map((r) => [r.id, r.last_name]));
  log(`  officials: ${ids.length} with a Senate vote; bioguide map ${bioguide.map.size} (${bioguide.collisions.length} collision(s))`);

  const pre = outOfTerm({ pairs, officials, senators, bioguideToOfficial: bioguide.map, lastNameOf });
  const want: Array<[string, string]> = [];
  for (const e of pre) {
    want.push([e.roll_call_id, e.wrong.id]);
    if (e.rightOfficial) want.push([e.roll_call_id, e.rightOfficial]);
  }
  const rows = new Map<string, VoteRow>();
  if (want.length > 0) {
    const res = await c.query<{ row: VoteRow }>(ROWS_SQL, [want.map((w) => w[0]), want.map((w) => w[1])]);
    for (const { row } of res.rows) rows.set(rowKey(row.roll_call_id, row.official_id), row);
  }
  const entries = planOutOfTerm({ pairs, officials, senators, bioguideToOfficial: bioguide.map, lastNameOf, rows });
  return {
    entries,
    header: {
      current_last_modified: feeds.current.ref.last_modified,
      historical_last_modified: feeds.historical.ref.last_modified,
      senate_rolls: rolls,
      senate_rolls_dated_by_votes: undatedRolls.length,
      pairs: pairs.length,
      officials: ids.length,
    },
    wall_ms: Date.now() - t0,
  };
}

/** The card's lines: every (wrong, right) pair by class, with its rows, dates and the instants they were written. */
export function pairLines(entries: readonly PlanEntry[]): string[] {
  const groups = new Map<string, PlanEntry[]>();
  for (const e of entries) {
    const k = `${e.cls}|${e.wrong.id}|${e.right?.official_id ?? e.right?.bioguide ?? ""}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(e);
  }
  const lines: string[] = [];
  for (const g of groups.values()) {
    const e = g[0]!;
    const dates = g.map((x) => x.vote_date).sort();
    const written = g.map((x) => String(x.row?.["created_at"] ?? "")).filter(Boolean).sort();
    lines.push(
      `  ${e.cls.padEnd(21)} ${String(g.length).padStart(4)} row(s): ${e.wrong.full_name ?? "?"} (${e.wrong.bioguide ?? "no bioguide"}, ${e.wrong.id.slice(0, 8)}, ${e.wrong.state ?? "?"})` +
        `${e.right ? ` → ${e.right.name} (${e.right.bioguide}${e.right.lis ? ` ${e.right.lis}` : ""}${e.right.official_id ? `, ${e.right.official_id.slice(0, 8)}` : ", no row"})` : ""}` +
        ` · vote_date ${dates[0]} → ${dates[dates.length - 1]}` +
        `${written.length ? ` · written ${written[0]} → ${written[written.length - 1]}` : ""}`,
    );
  }
  return lines;
}

export interface DryRunDeps {
  loadFeeds?: FeedsLoader;
  log?: (l: string) => void;
  now?: () => Date;
}

export async function runDryRun(args: CliArgs, c: Client, identity: string, deps: DryRunDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.info(l));
  await c.query(`SET statement_timeout = '${READ_STATEMENT_TIMEOUT}'`);
  const census = await buildCensus(c, deps.loadFeeds ?? loadSenateKeyFeeds, log);
  const header: ManifestHeader = { db: identity, built_at: (deps.now?.() ?? new Date()).toISOString(), ...census.header };
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, renderManifest(header, census.entries));
  const counts = classCounts(census.entries);
  log(`\n  counts: ${CLASSES.map((k) => `${k}=${counts[k]}`).join(" ")}`);
  for (const l of pairLines(census.entries)) log(l);
  log(`\n  manifest: ${args.out} (${census.entries.length} row(s)) · wall ${census.wall_ms} ms`);
  return 0;
}

// ---------------------------------------------------------------------------
// The apply (D9)
// ---------------------------------------------------------------------------

export const LOCK_ROWS_SQL = `
SELECT id::text, official_id::text, roll_call_id, vote FROM public.votes WHERE id = ANY($1::uuid[]) FOR UPDATE`;

export const LOCK_RIGHT_SQL = `
SELECT v.id::text, v.official_id::text, v.roll_call_id, v.vote
  FROM unnest($1::text[], $2::uuid[]) AS k(roll_call_id, official_id)
  JOIN public.votes v ON v.roll_call_id = k.roll_call_id AND v.official_id = k.official_id
   FOR UPDATE OF v`;

export const DELETE_SQL = `DELETE FROM public.votes WHERE id = ANY($1::uuid[]) RETURNING id::text`;

export const MOVE_SQL = `
UPDATE public.votes v SET official_id = m.r
  FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS m(id, w, r)
 WHERE v.id = m.id AND v.official_id = m.w
RETURNING v.id::text`;

interface Locked { id: string; official_id: string; roll_call_id: string; vote: string }

/** D9 — every guard miss, named. Pure. */
export function guardRefusals(rows: readonly ManifestRow[], locked: readonly Locked[], rights: readonly Locked[]): string[] {
  const byId = new Map(locked.map((r) => [r.id, r]));
  const right = new Map(rights.map((r) => [rowKey(r.roll_call_id, r.official_id), r]));
  const out: string[] = [];
  for (const m of rows) {
    const id = m["vote_id"] ?? "";
    const roll = m["roll_call_id"] ?? "";
    const r = byId.get(id);
    if (!r) {
      out.push(`${m["class"]} ${id} (${roll}): the row is gone`);
      continue;
    }
    const diffs: string[] = [];
    if (r.official_id !== m["official_id"]) diffs.push(`official ${m["official_id"]} → ${r.official_id}`);
    if (r.roll_call_id !== roll) diffs.push(`roll ${roll} → ${r.roll_call_id}`);
    if (r.vote !== m["vote"]) diffs.push(`vote ${m["vote"]} → ${r.vote}`);
    if (diffs.length > 0) {
      out.push(`${m["class"]} ${id} (${roll}): the row changed (${diffs.join("; ")})`);
      continue;
    }
    const held = right.get(rowKey(roll, m["right_official_id"] ?? ""));
    if (m["class"] === "delete") {
      if (!held) out.push(`delete ${id} (${roll}): ${m["right_name"]}'s row on the roll is gone`);
      else if (held.vote !== m["right_vote"] || held.vote !== m["vote"]) out.push(`delete ${id} (${roll}): ${m["right_name"]}'s row now holds ${held.vote}, the manifest ${m["right_vote"]}`);
    } else if (m["class"] === "move") {
      if (held) out.push(`move ${id} (${roll}): ${m["right_name"]} now holds a row on the roll (${held.id}, ${held.vote})`);
    } else {
      out.push(`${m["class"]} ${id} (${roll}): not a write class`);
    }
  }
  return out;
}

export interface ApplyResult {
  deleted: number;
  moved: number;
  refusals: string[];
  wall_ms: number;
}

/** D9 — one transaction. A refusal or a count that misses the manifest rolls it all back. */
export async function applyManifest(c: Pick<Client, "query">, rows: readonly ManifestRow[], tx: TxControl = REAL_TX): Promise<ApplyResult> {
  const t0 = Date.now();
  const del = rows.filter((r) => r["class"] === "delete");
  const mov = rows.filter((r) => r["class"] === "move");
  await tx.begin(c as Client);
  try {
    await c.query(`SET LOCAL statement_timeout = '${TX_STATEMENT_TIMEOUT}'`);
    const locked = (await c.query<Locked>(LOCK_ROWS_SQL, [rows.map((r) => r["vote_id"])])).rows;
    const rights = (await c.query<Locked>(LOCK_RIGHT_SQL, [rows.map((r) => r["roll_call_id"]), rows.map((r) => r["right_official_id"])])).rows;
    const refusals = guardRefusals(rows, locked, rights);
    if (refusals.length > 0) {
      await tx.rollback(c as Client);
      return { deleted: 0, moved: 0, refusals, wall_ms: Date.now() - t0 };
    }
    const deleted = del.length > 0 ? ((await c.query(DELETE_SQL, [del.map((r) => r["vote_id"])])).rowCount ?? 0) : 0;
    const moved = mov.length > 0
      ? ((await c.query(MOVE_SQL, [mov.map((r) => r["vote_id"]), mov.map((r) => r["official_id"]), mov.map((r) => r["right_official_id"])])).rowCount ?? 0)
      : 0;
    if (deleted !== del.length || moved !== mov.length) {
      await tx.rollback(c as Client);
      return { deleted: 0, moved: 0, refusals: [`counts: deleted ${deleted} of ${del.length}, moved ${moved} of ${mov.length} — rolled back`], wall_ms: Date.now() - t0 };
    }
    await tx.commit(c as Client);
    return { deleted, moved, refusals: [], wall_ms: Date.now() - t0 };
  } catch (err) {
    await tx.rollback(c as Client).catch(() => undefined);
    throw err;
  }
}

export async function runApply(args: CliArgs, c: Client, identity: string): Promise<number> {
  const pre = manifestPreflight(args, identity);
  if ("refusal" in pre) {
    console.error(`✗ REFUSED — ${pre.refusal}. Nothing was written.`);
    return 1;
  }
  const rows = writeRows(pre.manifest);
  const counts = classCounts(rows.map((r) => ({ cls: r["class"] as OutClass })));
  console.info(`  manifest: ${path.basename(pre.manifest.path)} · ${manifestComment(pre.manifest, "counts")} · writing delete=${counts.delete} move=${counts.move}`);
  if (rows.length === 0) {
    console.info("  nothing to write.");
    return 0;
  }
  const r = await applyManifest(c, rows);
  if (r.refusals.length > 0) {
    console.error(`✗ REFUSED — ${r.refusals.length} guard miss(es); the transaction rolled back, nothing was written:`);
    for (const l of r.refusals) console.error(`    ${l}`);
    return 1;
  }
  console.info(`  applied: deleted ${r.deleted}, moved ${r.moved} · one transaction · ${r.wall_ms} ms · committed ${new Date().toISOString()}`);
  return 0;
}

// ---------------------------------------------------------------------------
// The verify
// ---------------------------------------------------------------------------

export const VERIFY_IDS_SQL = `SELECT id::text, official_id::text, roll_call_id, vote FROM public.votes WHERE id = ANY($1::uuid[])`;
export const HELD_PAIRS_SQL = `
SELECT v.id::text, v.official_id::text, v.roll_call_id, v.vote
  FROM unnest($1::text[], $2::uuid[]) AS k(roll_call_id, official_id)
  JOIN public.votes v ON v.roll_call_id = k.roll_call_id AND v.official_id = k.official_id`;
export const VERIFY_DOUBLES_SQL = `
SELECT roll_call_id, official_id::text, count(*)::int AS n
  FROM public.votes WHERE roll_call_id = ANY($1::text[])
 GROUP BY 1, 2 HAVING count(*) > 1`;

/** Read-back failures for the manifest's write rows. Pure. */
export function readBackFailures(rows: readonly ManifestRow[], byId: ReadonlyMap<string, Locked>, pairsHeld: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const m of rows) {
    const id = m["vote_id"] ?? "";
    const roll = m["roll_call_id"] ?? "";
    const r = byId.get(id);
    if (m["class"] === "delete" && r) out.push(`delete ${id} (${roll}): still stored on ${r.official_id}`);
    if (m["class"] === "move") {
      if (!r) out.push(`move ${id} (${roll}): the row is gone`);
      else if (r.official_id !== m["right_official_id"] || r.vote !== m["vote"]) {
        out.push(`move ${id} (${roll}): on ${r.official_id} with ${r.vote}, expected ${m["right_official_id"]} with ${m["vote"]}`);
      }
    }
    if (pairsHeld.has(rowKey(roll, m["official_id"] ?? "")) && pairsHeld.has(rowKey(roll, m["right_official_id"] ?? ""))) {
      out.push(`${m["class"]} ${id} (${roll}): the roll holds both ${m["official_name"]} and ${m["right_name"]}`);
    }
  }
  return out;
}

export async function runVerify(args: CliArgs, c: Client, identity: string, deps: DryRunDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.info(l));
  const pre = manifestPreflight(args, identity, () => null);
  if ("refusal" in pre) {
    console.error(`✗ REFUSED — ${pre.refusal}.`);
    return 1;
  }
  await c.query(`SET statement_timeout = '${READ_STATEMENT_TIMEOUT}'`);
  const rows = writeRows(pre.manifest);
  const byId = new Map((await c.query<Locked>(VERIFY_IDS_SQL, [rows.map((r) => r["vote_id"])])).rows.map((r) => [r.id, r]));
  const pairs = (await c.query<Locked>(HELD_PAIRS_SQL, [
    [...rows.map((r) => r["roll_call_id"]), ...rows.map((r) => r["roll_call_id"])],
    [...rows.map((r) => r["official_id"]), ...rows.map((r) => r["right_official_id"])],
  ])).rows;
  const held = new Set(pairs.map((p) => rowKey(p.roll_call_id, p.official_id)));
  const failures = readBackFailures(rows, byId, held);
  const rolls = [...new Set(pre.manifest.rows.map((r) => r["roll_call_id"] ?? ""))];
  for (const d of (await c.query<{ roll_call_id: string; official_id: string; n: number }>(VERIFY_DOUBLES_SQL, [rolls])).rows) {
    failures.push(`${d.roll_call_id}: ${d.n} rows for ${d.official_id}`);
  }
  const census = await buildCensus(c, deps.loadFeeds ?? loadSenateKeyFeeds, log);
  const fresh = classCounts(census.entries);
  const before = manifestComment(pre.manifest, "counts");
  log(`  fresh plan: ${CLASSES.map((k) => `${k}=${fresh[k]}`).join(" ")} (the manifest: ${before})`);
  if (fresh.delete > 0 || fresh.move > 0) failures.push(`a fresh plan holds delete=${fresh.delete} move=${fresh.move}`);
  log(`  read back: ${rows.length} write row(s) · ${rolls.length} roll(s) · ${failures.length} failure(s)`);
  for (const f of failures) log(`    ✗ ${f}`);
  if (failures.length === 0) log("  ✓ verify holds");
  return failures.length === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main(args: CliArgs): Promise<void> {
  const dsn = buildDbUrl();
  const identity = dbIdentity(dsn);
  const client = new Client({ connectionString: dsn, application_name: "senate_out_of_term" });
  console.info(`# FIX-1486 — Senate votes outside their member's Senate terms (${args.mode})`);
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

export interface CliDeps {
  /** The FIX-950 claim around the apply. The default is `runUnderProdSession`. */
  claim?: (run: () => Promise<void>) => Promise<void>;
  main?: (args: CliArgs) => Promise<void>;
  git?: (file: string) => string | null;
}

/** The CLI after its arguments parse: a refused `--apply` returns 1 before the claim. Returns the exit code. */
export async function runCli(args: CliArgs, identity: string, deps: CliDeps = {}): Promise<number> {
  if (args.mode === "apply") {
    const pre = manifestPreflight(args, identity, deps.git ?? gitRefusal);
    if ("refusal" in pre) {
      console.error(`✗ REFUSED — ${pre.refusal}. Nothing was written.`);
      return 1;
    }
  }
  const run = (): Promise<void> => (deps.main ?? main)(args);
  // FIX-950 — the apply holds the supervised-session claim for its whole run;
  // the dry run and the verify write nothing and claim nothing.
  const claim = deps.claim ?? ((r: () => Promise<void>) => runUnderProdSession({ script: "senate-out-of-term", expectedMinutes: 2 }, r));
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
    console.error(`✗ ${identity} is not the local clone; pass --allow-prod to run against it.`);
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
