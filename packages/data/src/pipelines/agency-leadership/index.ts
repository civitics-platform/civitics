/**
 * Agency leadership pipeline: who heads each federal agency, and whom the
 * Senate has confirmed there. Runs in the nightly's weekly block.
 *
 * Pass 1, Wikidata: for each agency, its chairperson statements (P488), the
 *   office it names (P2388) and that office's holders on their own pages (P39).
 *   `headOf` (rule.ts) says who, if anyone, heads the agency now.
 * Pass 2, Congress.gov: the sitting Congress's confirmed civilian nominations,
 *   its whole list. A nominee's edge stays open until another person is
 *   confirmed to the head's title at that agency.
 *
 * Both gather, decide (plan.ts), then write only what differs from what is
 * stored. Each pass ends only its own source's edges (FIX-1529).
 *
 * THE SWITCH. The run writes only when `pipeline_state` `agency_leadership_apply`
 * reads {"enabled": true}. Otherwise it is dry: it reads and decides everything,
 * writes only its own data_sync_log row, and that row carries
 * `metadata.dry_run` and `metadata.plan`. OPERATIONS §Who heads an agency.
 *
 *   tsx src/pipelines/agency-leadership/index.ts [--dry-run] [--plan <file>]
 */

import { writeFileSync } from "node:fs";
import { createAdminClient, rowsOrThrow, selectAllKeyset, afterKey } from "@civitics/db";
import { resolveByKey, resolveByName, type LookupResult } from "../../lib/lookup-outcome";
import { completeSync, failSync, startSync, type PipelineResult } from "../sync-log";
import { sleep } from "../utils";
import {
  HEAD_PROP, countEdges, countRows, decideHeads, decideNominees, edgeKey,
  type EdgeWrite, type HeadsPlan, type NomineesPlan, type ResolvedNominee, type StoredEdge, type StoredOfficial, type Writes,
} from "./plan";
import { evidenceFrom, normalizeName, standing, type Confirmation, type Evidence } from "./rule";
import { WikidataAsker, type Asked } from "./wikidata";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

interface AgencyRow {
  id: string;
  name: string;
  acronym: string | null;
  short_name: string | null;
  wikidata_id: string;
}

/** `pipeline_state` key: {"enabled": true} lets the run write; no row, or any other value, is a dry run. */
export const APPLY_SWITCH_KEY = "agency_leadership_apply";

// ---------------------------------------------------------------------------
// Congress.gov nominations
// ---------------------------------------------------------------------------

/**
 * A nominee's name and post, from "First Last, of State, to be Title[, vice
 * Predecessor]". A suffix can stand behind a comma of its own ("Robert F.
 * Kennedy, Jr., of California"): the name is kept without it. A title's
 * trailing full stop is dropped.
 */
export function parseNomineeDescription(description: string): { name: string; positionTitle: string } | null {
  const nameMatch = description.match(/^([^,]+)(?:,\s*(Jr\.?|Sr\.?|II|III|IV))?,\s+of\s+/);
  if (!nameMatch) return null;
  const name = [nameMatch[1].trim(), nameMatch[2]].filter(Boolean).join(" ");

  const posMatch = description.match(/\bto be\s+(.+?)(?:,\s+vice\s+|$)/i);
  if (!posMatch) return null;
  const positionTitle = posMatch[1]
    .trim()
    .replace(/,$/, "")
    .replace(/\s+for\s+a\s+term.*$/i, "")
    .replace(/\.$/, "")
    .trim();

  return { name, positionTitle };
}

export interface NomineeInput {
  name: string;
  nominationId: string;
  positionTitle: string;
}

export interface NominationCounts {
  inserted: number;
  failed: number;
  duplicates: number;
  ambiguous_name: number;
}

/**
 * FIX-1436: find or create a confirmed nominee's officials row. `null` means
 * nothing was resolved and nothing was written for this nominee: its lookup
 * failed (counted `failed`), or its insert did, or there is no federal
 * jurisdiction to insert under.
 *
 *   1. By `source_ids->>congress_nomination_id`, every match: the oldest wins,
 *      the rest are counted `duplicates` and left for a supervised cleanup.
 *   2. Else by `ilike full_name` (case-insensitive equality, FIX-325): one
 *      match is adopted and gets the nomination id, as before. Two or more is
 *      not a match: nothing is adopted, `ambiguous_name` is counted, and the
 *      nomination-keyed row is inserted as before.
 *   3. Else insert.
 *
 * A lookup error at 1 or 2 writes nothing — it used to read as "not found" and
 * insert.
 */
export async function resolveNominee(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  nominee: NomineeInput,
  federalJurisdictionId: string | null,
  counts: NominationCounts,
): Promise<string | null> {
  const { name, nominationId, positionTitle } = nominee;

  const byKey = resolveByKey(
    (await db
      .from("officials")
      .select("id, created_at")
      .filter("source_ids->>congress_nomination_id", "eq", nominationId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })) as LookupResult<{ id: string; created_at: string | null }>,
  );
  if (byKey.kind === "failed") {
    console.error(`  nominee ${nominationId} (${name}): lookup by nomination id failed: ${byKey.error} — skipped, no insert and no update`);
    counts.failed++;
    return null;
  }
  if (byKey.kind === "found") {
    if (byKey.duplicates.length > 0) {
      counts.duplicates += byKey.duplicates.length;
      console.warn(
        `  nominee ${nominationId} (${name}): ${byKey.duplicates.length + 1} rows carry this nomination id — using the oldest ${byKey.row.id}; duplicate(s) ${byKey.duplicates.join(", ")} left for cleanup`,
      );
    }
    return byKey.row.id;
  }

  const byName = resolveByName(
    (await db
      .from("officials")
      .select("id, created_at, source_ids")
      .ilike("full_name", name)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })) as LookupResult<{
      id: string;
      created_at: string | null;
      source_ids: Record<string, unknown> | null;
    }>,
  );
  if (byName.kind === "failed") {
    console.error(`  nominee ${nominationId} (${name}): lookup by name failed: ${byName.error} — skipped, no insert and no update`);
    counts.failed++;
    return null;
  }
  if (byName.kind === "found") {
    const officialId = byName.row.id;
    const updatedSourceIds = { ...(byName.row.source_ids ?? {}), congress_nomination_id: nominationId };
    await db
      .from("officials")
      .update({ source_ids: updatedSourceIds, is_active: true, updated_at: new Date().toISOString() })
      .eq("id", officialId);
    return officialId;
  }
  if (byName.ambiguous.length > 1) {
    counts.ambiguous_name++;
    console.warn(
      `  nominee ${nominationId} (${name}): name matches ${byName.ambiguous.length} officials rows (${byName.ambiguous.join(", ")}) — none adopted; inserting the nomination-keyed row`,
    );
  }

  if (!federalJurisdictionId) return null;
  const { data: inserted, error: insErr } = await db
    .from("officials")
    .insert({
      full_name: name,
      role_title: positionTitle,
      is_active: true,
      jurisdiction_id: federalJurisdictionId,
      source_ids: { congress_nomination_id: nominationId },
      metadata: { source: "congress_nominations" },
    })
    .select("id")
    .single();
  if (insErr || !inserted?.id) {
    counts.failed++;
    return null;
  }
  counts.inserted++;
  return inserted.id as string;
}

type Nominee = NomineeInput & { confirmedDate: string };

/** What the fetch leaves out, in the order it asks. */
export interface Dropped {
  /** Listed twice. The list has no fixed order inside one update time, so a page edge there repeats one item and skips another. */
  repeated: number;
  foreign_congress: number; not_civilian: number; privileged: number; not_confirmed: number; not_our_agency: number; unparsed: number;
}

export interface Confirmed {
  byAgency: Map<string, Nominee[]>;
  congresses: number[];
  /** How many nominations Congress.gov says the lists hold. */
  listed: number;
  scanned: number;
  dropped: Dropped;
  /** null when the paging ran to its end; else why it stopped, and then nothing is ended. */
  stopped: string | null;
}

/** The Congress sitting on a day: the 119th from 2025-01-03, one more from 3 January of each odd year. */
export function congressOn(day: string): number {
  const year = Number(day.slice(0, 4));
  const since = year % 2 === 0 ? year - 1 : day.slice(5) < "01-03" ? year - 2 : year;
  return (since - 1787) / 2;
}

const BOTH_FOR_DAYS = 60;

/** The Congress of the run's day and, for its first 60 days, the one before it: the last confirmations of a Congress are read too. */
export function congressesToRead(today: string): number[] {
  const congress = congressOn(today);
  const days = (Date.parse(today) - Date.parse(`${1787 + 2 * congress}-01-03`)) / 86_400_000;
  return days < BOTH_FOR_DAYS ? [congress, congress - 1] : [congress];
}

/** The fields read of an item of /v3/nomination/<congress>. `isPrivileged` is documented but served on no item (cc-461). */
interface ListedNomination {
  congress?: number; number?: number; partNumber?: string; description?: string; organization?: string; receivedDate?: string;
  nominationType?: { isCivilian?: boolean }; isPrivileged?: boolean; latestAction?: { actionDate?: string; text?: string };
}

const PAGE_SIZE = 250;

/**
 * The confirmed civilian nominations at `agencies`, from each Congress's whole
 * list. The Congress goes in the path: `/v3/nomination?congress=119` ignores the
 * parameter and lists every Congress (FIX-1531). A nomination's id is made of
 * its own `congress`, so the 120th's PN11 is not the 119th's.
 */
export async function fetchConfirmed(
  agencies: AgencyRow[],
  apiKey: string,
  today: string,
  get: (url: string) => Promise<Pick<Response, "ok" | "status" | "json">> = (url) => fetch(url, { headers: { accept: "application/json" } }),
  pause: (ms: number) => Promise<unknown> = sleep,
): Promise<Confirmed> {
  const congresses = congressesToRead(today);
  console.info(`\n  Pass 2: Congress.gov nominations (Congress ${congresses.join(" and ")})`);

  // Agency lookup by normalized name
  const agencyByNormName = new Map<string, AgencyRow>();
  for (const agency of agencies) {
    agencyByNormName.set(normalizeName(agency.name), agency);
    if (agency.acronym) agencyByNormName.set(normalizeName(agency.acronym), agency);
    if (agency.short_name) agencyByNormName.set(normalizeName(agency.short_name), agency);
  }

  const out: Confirmed = {
    byAgency: new Map(), congresses, listed: 0, scanned: 0, stopped: null,
    dropped: { repeated: 0, foreign_congress: 0, not_civilian: 0, privileged: 0, not_confirmed: 0, not_our_agency: 0, unparsed: 0 },
  };
  const seen = new Set<string>();

  const keep = (n: ListedNomination, congress: number): keyof Dropped | null => {
    if (n.congress !== congress) return "foreign_congress";
    const nominationId = `${n.congress}-${n.number}-${n.partNumber ?? "00"}`;
    if (seen.has(nominationId)) return "repeated";
    seen.add(nominationId);
    if (!n.nominationType?.isCivilian) return "not_civilian";
    if (n.isPrivileged) return "privileged";
    if (!(n.latestAction?.text ?? "").toLowerCase().includes("confirmed")) return "not_confirmed";
    const agency = agencyByNormName.get(normalizeName(n.organization ?? ""));
    if (!agency) return "not_our_agency";
    const parsed = parseNomineeDescription(n.description ?? "");
    if (!parsed) return "unparsed";
    const list = out.byAgency.get(agency.id) ?? [];
    list.push({
      name: parsed.name, nominationId, positionTitle: parsed.positionTitle.slice(0, 200),
      confirmedDate: n.latestAction?.actionDate ?? n.receivedDate ?? today,
    });
    out.byAgency.set(agency.id, list);
    return null;
  };

  for (const congress of congresses) {
    for (let offset = 0, more = true; more; offset += PAGE_SIZE) {
      let page: ListedNomination[];
      let count: number | null;
      try {
        const resp = await get(`https://api.congress.gov/v3/nomination/${congress}?format=json&limit=${PAGE_SIZE}&offset=${offset}&api_key=${apiKey}`);
        if (!resp.ok) {
          out.stopped = `HTTP ${resp.status} at offset ${offset} of Congress ${congress}`;
          console.warn(`  Congress.gov: ${out.stopped} — stopping`);
          break;
        }
        const body = (await resp.json()) as { nominations?: ListedNomination[]; pagination?: { count?: number } };
        page = body.nominations ?? [];
        count = body.pagination?.count ?? null;
      } catch (err) {
        // The key is in the URL, so only the error's name and offset are kept.
        out.stopped = `${err instanceof Error ? err.name : "error"} at offset ${offset} of Congress ${congress}`;
        console.warn("  Congress.gov fetch error:", err instanceof Error ? err.message : err);
        break;
      }
      if (offset === 0) out.listed += count ?? 0;
      out.scanned += page.length;
      for (const n of page) {
        const why = keep(n, congress);
        if (why !== null) out.dropped[why]++;
      }
      more = page.length === PAGE_SIZE && (count === null || offset + PAGE_SIZE < count);
      await pause(300);
    }
    if (out.stopped !== null) break;
  }

  console.info(`  Congress.gov: ${out.scanned} of ${out.listed} nominations scanned → confirmed matches for ${out.byAgency.size} agencies; left out: ${JSON.stringify(out.dropped)}`);
  return out;
}

// ---------------------------------------------------------------------------
// Reading the store
// ---------------------------------------------------------------------------

const EDGE_COLUMNS = "id, from_id, to_id, evidence_source, strength, occurred_at, ended_at, metadata";
const asEdge = (r: Record<string, unknown>): StoredEdge => ({
  ...(r as unknown as StoredEdge), strength: Number(r["strength"]), metadata: (r["metadata"] ?? {}) as Record<string, unknown>,
});

/** Every official → agency appointment edge of one source. */
async function edgesOf(db: Db, source: "wikidata" | "congress_nominations", property?: string): Promise<StoredEdge[]> {
  const rows = await selectAllKeyset<Record<string, unknown>, string>(
    `agency-leadership ${source} edges`,
    (after, limit) => {
      const q = db.from("entity_connections").select(EDGE_COLUMNS)
        .eq("evidence_source", source).eq("connection_type", "appointment")
        .eq("from_type", "official").eq("to_type", "agency");
      return afterKey((property ? q.eq("metadata->>position_property", property) : q).order("id").limit(limit), "id", after);
    },
    { key: (r) => r["id"] as string },
  );
  return rows.map(asEdge);
}

const ID_CHUNK = 100;
async function byIds<T>(ids: string[], label: string, read: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  const real = [...new Set(ids)].filter((id) => !id.startsWith(PLANNED));
  for (let i = 0; i < real.length; i += ID_CHUNK) out.push(...rowsOrThrow(await read(real.slice(i, i + ID_CHUNK)), label));
  return out;
}

/** The appointment edges those officials hold, whatever their source: the table keeps one a pair. */
async function edgesHeldBy(db: Db, ids: string[]): Promise<Map<string, StoredEdge>> {
  const rows = await byIds<Record<string, unknown>>(ids, "agency-leadership held edges", (chunk) =>
    db.from("entity_connections").select(EDGE_COLUMNS)
      .in("from_id", chunk).eq("connection_type", "appointment").eq("from_type", "official").eq("to_type", "agency"));
  return new Map(rows.map(asEdge).map((e) => [edgeKey(e.from_id, e.to_id), e]));
}

type NamedRow = Pick<StoredOfficial, "id" | "full_name" | "role_title" | "is_active" | "source"> & { nominationId: string | null };
async function officialsByIds(db: Db, ids: string[]): Promise<Map<string, NamedRow>> {
  const rows = await byIds<{ id: string; full_name: string; role_title: string; is_active: boolean; metadata: { source?: string } | null; source_ids: { congress_nomination_id?: string } | null }>(
    ids, "agency-leadership officials by id", (chunk) => db.from("officials").select("id, full_name, role_title, is_active, metadata, source_ids").in("id", chunk));
  return new Map(rows.map((r) => [r.id, {
    id: r.id, full_name: r.full_name, role_title: r.role_title, is_active: r.is_active, source: r.metadata?.source ?? null, nominationId: r.source_ids?.congress_nomination_id ?? null,
  }]));
}

/** FIX-545: a failed preload would re-insert every leader, so this read throws rather than come back short. */
async function officialsByQid(db: Db): Promise<Map<string, StoredOfficial>> {
  const rows = await selectAllKeyset<Record<string, unknown>, string>(
    "agency-leadership wikidata officials preload",
    (after, limit) => afterKey(db
      .from("officials")
      .select("id, full_name, role_title, is_active, term_start, term_end, source_ids, metadata")
      .not("source_ids->>wikidata_id", "is", null)
      .order("id")
      .limit(limit), "id", after),
    { key: (r) => r["id"] as string },
  );
  const out = new Map<string, StoredOfficial>();
  for (const { source_ids, metadata, ...r } of rows) {
    const qid = (source_ids as Record<string, string> | null)?.["wikidata_id"];
    if (qid) out.set(qid, { ...(r as unknown as StoredOfficial), qid, source: (metadata as { source?: string } | null)?.source ?? null });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

/** A nominee's row not yet inserted has no id; until then it goes by this prefix. */
const PLANNED = "planned:";

interface Written { rows_inserted: number; rows_updated: number; edges_inserted: number; edges_updated: number; failed: number }

/** `made` maps a Q id, or a planned nominee's id, to the row this run inserted for it. */
async function writeAll(db: Db, w: Writes, federalJurisdictionId: string | null, done: Written, made = new Map<string, string>()): Promise<void> {
  const real = (id: string): string | undefined => (id.startsWith(PLANNED) ? made.get(id) : id);
  for (const r of w.rows) {
    if (r.id !== null) {
      const id = real(r.id);
      if (id === undefined) continue; // its insert failed, and that was counted
      const { error } = await db.from("officials").update({ ...r.after, updated_at: new Date().toISOString() }).eq("id", id);
      if (error) { console.warn(`  ${r.name}: update failed: ${error.message}`); done.failed++; } else done.rows_updated++;
      continue;
    }
    if (!federalJurisdictionId || r.qid === null) continue;
    const { data, error } = await db.from("officials")
      .insert({ ...r.after, jurisdiction_id: federalJurisdictionId, source_ids: { wikidata_id: r.qid }, metadata: { source: "wikidata_agency_leadership" } })
      .select("id")
      .single();
    if (!error && data?.id) { made.set(r.qid, data.id as string); done.rows_inserted++; continue; }
    // Case-insensitive recovery lookup — same FIX-325 hardening as resolveNominee's.
    const { data: found } = await db.from("officials").select("id").ilike("full_name", r.name).maybeSingle();
    if (found?.id) made.set(r.qid, found.id as string);
    else { console.warn(`  ${r.name}: insert failed: ${error?.message}`); done.failed++; }
  }
  for (const e of w.edges) {
    const from = e.from_id !== null ? real(e.from_id) : e.qid === null ? undefined : made.get(e.qid);
    if (from === undefined) continue; // its row was not inserted, and that was counted above
    const values = { ...e.after, derived_at: new Date().toISOString() };
    const { error } = e.id !== null
      ? await db.from("entity_connections").update(values).eq("id", e.id)
      : await db.from("entity_connections")
        .insert({ from_type: "official", from_id: from, to_type: "agency", to_id: e.to_id, connection_type: "appointment", ...values });
    if (error) { console.warn(`  ${e.name}→${e.agency}: edge write failed: ${error.message}`); done.failed++; }
    else if (e.id !== null) done.edges_updated++;
    else done.edges_inserted++;
  }
}

interface PlannedRow { id: string; created_at: string; full_name: string; source_ids: Record<string, unknown>; values: Record<string, unknown> }
export interface PlannedNominees { inserts: PlannedRow[]; adopts: Array<{ id: string; source_ids: Record<string, unknown>; values: Record<string, unknown> }> }

/** Insert the planned rows and adopt the matched ones. Each adoption is one write a row, whatever the nominations. */
async function writeNominees(db: Db, planned: PlannedNominees, done: Written, made: Map<string, string>): Promise<void> {
  for (const p of planned.inserts) {
    const { data, error } = await db.from("officials").insert({ ...p.values, source_ids: p.source_ids }).select("id").single();
    if (error || !data?.id) { console.warn(`  ${p.full_name}: insert failed: ${error?.message}`); done.failed++; continue; }
    made.set(p.id, data.id as string);
    done.rows_inserted++;
  }
  for (const a of planned.adopts) {
    const { error } = await db.from("officials").update(a.values).eq("id", a.id);
    if (error) { console.warn(`  ${a.id}: adoption failed: ${error.message}`); done.failed++; } else done.rows_updated++;
  }
}

/**
 * A row stores one nomination id, so a person confirmed twice matched by key
 * for one nomination and by name for the other, and every run each adopted the
 * row from the other (6 rows on the clone, cc-459). A row that already carries
 * one of this run's ids keeps it; otherwise the last adoption stands, as before.
 */
function settleAdoptions(planned: PlannedNominees, resolved: ResolvedNominee[], stored: Map<string, NamedRow>): void {
  const last = new Map(planned.adopts.map((a) => [a.id, a]));
  for (const id of last.keys()) {
    const has = stored.get(id)?.nominationId;
    if (has && resolved.some((n) => n.official_id === id && n.nominationId === has)) last.delete(id);
  }
  planned.adopts = [...last.values()];
}

/**
 * The client `resolveNominee` is given: its lookups reach the store, its writes
 * are kept in `planned` and seen by the lookups after them, so two nominations
 * of one new person plan one row. A dry run stops there; a real one then
 * writes the plan.
 */
export function recordingClient(db: Db, planned: PlannedNominees): Db {
  return {
    from: (table: string) => ({
      select: (columns: string) => {
        let q = db.from(table).select(columns);
        let extra: PlannedRow[] = [];
        const self = {
          filter: (column: string, op: string, value: string) => {
            q = q.filter(column, op, value);
            const has = (r: { source_ids: Record<string, unknown> }) => r.source_ids["congress_nomination_id"] === value;
            extra = [...planned.inserts.filter(has), ...planned.adopts.filter(has).map((a) => ({ ...a, created_at: "", full_name: "" }))];
            return self;
          },
          ilike: (column: string, value: string) => {
            q = q.ilike(column, value);
            extra = planned.inserts.filter((r) => r.full_name.toLowerCase() === value.toLowerCase());
            return self;
          },
          order: (column: string, how: { ascending: boolean }) => { q = q.order(column, how); return self; },
          then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => q.then(
            (res: { data: Array<{ id: string }> | null; error: unknown }) => {
              const ids = new Set((res.data ?? []).map((r) => r.id));
              return ok(res.error ? res : { ...res, data: [...(res.data ?? []), ...extra.filter((r) => !ids.has(r.id))] });
            }, bad),
        };
        return self;
      },
      update: (values: { source_ids: Record<string, unknown> }) => ({
        eq: async (_column: string, id: string) => {
          const own = planned.inserts.find((r) => r.id === id);
          if (own) own.source_ids = values.source_ids;
          else planned.adopts.push({ id, source_ids: values.source_ids, values });
          return { error: null };
        },
      }),
      insert: (values: { full_name: string; source_ids: Record<string, unknown> }) => ({
        select: () => ({
          single: async () => {
            const id = `${PLANNED}${String(values.source_ids["congress_nomination_id"])}`;
            planned.inserts.push({ id, created_at: new Date().toISOString(), full_name: values.full_name, source_ids: values.source_ids, values });
            return { data: { id }, error: null };
          },
        }),
      }),
    }),
  };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/** The two sources, so a test can answer for them. */
export interface Sources {
  askHeads: (qids: string[]) => Promise<Asked>;
  /** null when CONGRESS_API_KEY is not set: the pass is skipped, as before. */
  confirmed: ((agencies: AgencyRow[], today: string) => Promise<Confirmed>) | null;
}

function liveSources(): Sources {
  const apiKey = process.env["CONGRESS_API_KEY"];
  return {
    askHeads: async (qids) => { const a = new WikidataAsker(); await a.askHeads(qids, [HEAD_PROP]); return a; },
    confirmed: apiKey ? (agencies, today) => fetchConfirmed(agencies, apiKey, today) : null,
  };
}

export interface LeadershipPlan {
  dry_run: boolean; today: string; counts: Record<string, unknown>;
  heads: HeadsPlan["heads"]; notes: Record<string, unknown>;
  nominee_rows: PlannedNominees; rows: Writes["rows"]; edges: Writes["edges"];
}

/** Gather, decide, and write when `apply`. Its result's metadata is the sync row's. */
export async function runLeadership(
  db: Db,
  opts: { apply: boolean; today: string },
  sources: Sources,
): Promise<{ result: PipelineResult; plan: LeadershipPlan }> {
  const { apply, today } = opts;

  const { data: agencyData, error: agErr } = await db
    .from("agencies")
    .select("id, name, acronym, short_name, wikidata_id")
    .eq("agency_type", "federal")
    .not("wikidata_id", "is", null);
  if (agErr) throw new Error(agErr.message);
  const agencies = (agencyData ?? []) as AgencyRow[];
  const label = (a: { acronym: string | null; name: string }): string => a.acronym ?? a.name;
  console.info(`  ${agencies.length} federal agencies with wikidata_id`);

  const { data: jurData } = await db.from("jurisdictions").select("id").eq("fips_code", "00").maybeSingle();
  const federalJurisdictionId = (jurData?.id as string | undefined) ?? null;
  if (!federalJurisdictionId) {
    console.warn("  WARNING: federal jurisdiction (fips_code=00) not found — official inserts will be skipped");
  }

  // ── What is stored, before anything is written ────────────────────────────
  const officials = await officialsByQid(db);
  const headEdges = await edgesOf(db, "wikidata", HEAD_PROP);
  const confirmedEdges = await edgesOf(db, "congress_nominations");
  const held = await edgesHeldBy(db, [...officials.values()].map((o) => o.id));
  const confirmedRows = await officialsByIds(db, confirmedEdges.map((e) => e.from_id));
  const confirmations: Confirmation[] = confirmedEdges.map((e) => ({
    agency_id: e.to_id, name: confirmedRows.get(e.from_id)?.full_name ?? null, occurred_at: e.occurred_at,
    position_title: typeof e.metadata["position_title"] === "string" ? e.metadata["position_title"] : null,
  }));
  console.info(`  ${officials.size} officials with wikidata_id; ${headEdges.length} head edges and ${confirmedEdges.length} confirmation edges stored`);

  // ── Pass 1: Wikidata ──────────────────────────────────────────────────────
  console.info("\n  Pass 1: Wikidata (the agency's page, its office, the office's holders)");
  const asked = await sources.askHeads(agencies.map((a) => a.wikidata_id));
  const all = evidenceFrom({ agencies }, asked.requests);
  const answered = (ev: Evidence) => ev.page !== null && ev.offices !== null && ev.holders !== null;
  const evidence = all.filter(answered);
  const failed = all.filter((ev) => !answered(ev)).map((ev) => ev.agency);
  for (const a of failed) console.warn(`  ${label(a)}: Wikidata did not answer — its rows and edges are left as they are`);

  // An empty answer over every agency is a bad answer, not 46 people leaving office: the sweep would end them all.
  for (const part of ["page", "offices", "holders"] as const) {
    if (headEdges.length > 0 && evidence.length > 0 && evidence.every((ev) => ev[part]?.length === 0)) {
      throw new Error(`Wikidata answered with no ${part} at any of ${evidence.length} agencies — nothing is decided`);
    }
  }

  const heads = decideHeads({ today, evidence, failed: new Set(failed.map((a) => a.id)), officials, headEdges, held, confirmations });
  for (const h of heads.heads) {
    if (h.judged !== null) console.info(`  ${h.agency}: ${h.current ?? `nobody (${h.judged}: ${h.fails.join(", ")})`}`);
  }
  const done: Written = { rows_inserted: 0, rows_updated: 0, edges_inserted: 0, edges_updated: 0, failed: failed.length };
  if (apply) {
    await writeAll(db, heads, federalJurisdictionId, done);
    if (federalJurisdictionId) {
      for (const a of agencies.filter((x) => heads.empty.includes(x.id))) {
        await db.rpc("enqueue_enrichment", {
          p_entity_id: a.id,
          p_entity_type: "agency",
          p_task_type: "summary",
          p_context: { name: a.name, acronym: a.acronym, wikidata_id: a.wikidata_id },
        });
      }
    }
  }

  // ── Pass 2: Congress.gov nominations ──────────────────────────────────────
  const counts: NominationCounts = { inserted: 0, failed: 0, duplicates: 0, ambiguous_name: 0 };
  const planned: PlannedNominees = { inserts: [], adopts: [] };
  let nominees: NomineesPlan = { rows: [], edges: [], overruled: [] };
  let paging: Record<string, unknown> = { skipped: "CONGRESS_API_KEY not set" };
  if (sources.confirmed === null) {
    console.info("\n  Pass 2: Congress.gov nominations — SKIPPED (CONGRESS_API_KEY not set)");
  } else {
    const confirmed = await sources.confirmed(agencies, today);
    const complete = confirmed.stopped === null;
    paging = {
      congresses: confirmed.congresses, listed: confirmed.listed, scanned: confirmed.scanned, left_out: confirmed.dropped, complete, ...(complete ? {} : { stopped: confirmed.stopped, later_confirmations_applied: false }),
    };
    if (!complete) console.warn(`  Congress.gov: ${confirmed.stopped} — the nominees read are written, and no confirmation ends another this run`);

    const known = new Map(evidence.map((ev) => [ev.agency.id, { label: label(ev.agency), offices: standing(ev.offices) }]));
    const client = recordingClient(db, planned);
    const resolved: ResolvedNominee[] = [];
    for (const [agencyId, list] of confirmed.byAgency) {
      if (!known.has(agencyId)) continue; // no offices read, so no head's title to compare: next run
      for (const nominee of list) {
        const officialId = await resolveNominee(client, nominee, federalJurisdictionId, counts);
        if (officialId) resolved.push({ ...nominee, official_id: officialId, agency_id: agencyId });
      }
    }

    const ids = resolved.map((n) => n.official_id);
    const rows = await officialsByIds(db, [...ids, ...confirmedEdges.map((e) => e.from_id)]);
    settleAdoptions(planned, resolved, rows);
    for (const p of planned.inserts) rows.set(p.id, { id: p.id, full_name: p.full_name, role_title: String(p.values["role_title"]), is_active: true, source: "congress_nominations", nominationId: null });
    for (const a of planned.adopts) { const r = rows.get(a.id); if (r) r.is_active = true; }
    nominees = decideNominees({
      nominees: resolved, agencies: known, complete, officials: rows, held: await edgesHeldBy(db, ids),
      stored: confirmedEdges.map((e) => ({ ...e, name: rows.get(e.from_id)?.full_name ?? null })),
    });
    for (const o of nominees.overruled) console.info(`  ${o}`);
    if (apply) {
      const made = new Map<string, string>();
      await writeNominees(db, planned, done, made);
      await writeAll(db, nominees, federalJurisdictionId, done, made);
    }
    console.info(
      `  Congress.gov nominations: inserted=${planned.inserts.length} adopted=${planned.adopts.length} failed=${counts.failed} duplicates=${counts.duplicates} ambiguous_name=${counts.ambiguous_name}`,
    );
  }

  // ── What the run says of itself ───────────────────────────────────────────
  const rows = [...heads.rows, ...nominees.rows];
  const edges: EdgeWrite[] = [...heads.edges, ...nominees.edges];
  const planCounts = {
    rows: countRows(rows),
    edges: { wikidata: countEdges(edges, "wikidata"), nominations: countEdges(edges, "nominations") },
    nominee_rows_to_insert: planned.inserts.length, nominee_rows_to_adopt: planned.adopts.length, agencies_with_no_statement: heads.empty.length,
  };
  const notes = {
    current_heads: Object.fromEntries(heads.heads.flatMap((h) => (h.current === null ? [] : [[h.agency, h.current]]))),
    agencies_failed: failed.map(label), unnamed: heads.unnamed, held_by_other_source: heads.heldByOther,
    ended_by_confirmation: nominees.overruled,
  };
  const result: PipelineResult = {
    inserted: apply ? done.rows_inserted : 0,
    updated: apply ? done.rows_updated + done.edges_inserted + done.edges_updated : 0,
    failed: done.failed + counts.failed,
    estimatedMb: 0,
    metadata: {
      dry_run: !apply, plan: planCounts, ...notes,
      congress_nominations: { ...counts, ...(apply ? {} : { inserted: 0 }), ...paging },
      ...(apply ? { written: { ...done, failed: undefined } } : {}),
    },
  };
  return { result, plan: { dry_run: !apply, today, counts: planCounts, heads: heads.heads, notes, nominee_rows: planned, rows, edges } };
}

/** Fails closed: a switch that cannot be read is off. */
export async function applySwitch(db: Db): Promise<{ on: boolean; why: string }> {
  const { data, error } = await db.from("pipeline_state").select("value").eq("key", APPLY_SWITCH_KEY).maybeSingle();
  if (error) return { on: false, why: `pipeline_state.${APPLY_SWITCH_KEY} could not be read: ${error.message}` };
  const on = (data?.value as { enabled?: unknown } | null | undefined)?.enabled === true;
  return { on, why: `pipeline_state.${APPLY_SWITCH_KEY} is ${data ? (on ? "on" : "not enabled") : "absent"}` };
}

export async function runAgencyLeadershipPipeline(opts: { dryRun?: boolean; planFile?: string } = {}): Promise<PipelineResult> {
  console.info("\n=== Agency leadership pipeline ===");

  const logId = await startSync("agency_leadership");
  const db = createAdminClient() as Db;
  try {
    const { on, why } = await applySwitch(db);
    const apply = on && opts.dryRun !== true;
    console.info(`  ${apply ? "APPLY" : "DRY RUN"}: ${opts.dryRun ? "--dry-run" : why}`);

    const { result, plan } = await runLeadership(db, { apply, today: new Date().toISOString().slice(0, 10) }, liveSources());
    if (opts.planFile) writeFileSync(opts.planFile, JSON.stringify(plan, null, 1) + "\n");

    await completeSync(logId, result);
    console.info(`  plan: ${JSON.stringify(plan.counts)}`);
    console.info(`\n  ✓ Done${apply ? "" : " (dry: nothing written)"}. Inserted: ${result.inserted}, updated: ${result.updated}, failed: ${result.failed}`);
    return result;
  } catch (err) {
    await failSync(logId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--plan");
  const planFile = at < 0 ? undefined : argv[at + 1];
  if (at >= 0 && !planFile) {
    console.error("--plan needs a file");
    process.exit(2);
  }
  runAgencyLeadershipPipeline({ dryRun: argv.includes("--dry-run"), planFile })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
