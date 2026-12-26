/**
 * OPM PLUM Book pipeline — FIX-215.
 *
 * Source: OpenSanctions us_plum_book dataset (daily mirror of OPM PLUM data).
 * Covers ~9,000 Senate-confirmed, presidential, Schedule C, and senior SES
 * positions across all federal agencies — more complete than Congress.gov
 * nominations (which only covers Senate-confirmed) or Wikidata (sparse).
 *
 * FTM entity schema (NDJSON, one entity per line):
 *   Person     — the appointee (name, plum entity id)
 *   Position   — the position title, agency embedded as last comma-segment
 *   Occupancy  — links Person ↔ Position with status/startDate/endDate
 *
 * Version check: HEAD request on the daily file; if Last-Modified / ETag
 * is unchanged since last run (stored in pipeline_state), the pipeline is
 * a no-op. Pass --force to bypass.
 *
 * It reads, decides (plan.ts, agencies.ts, resolve.ts), then writes only what
 * differs from what is stored. --plan <file> holds every write, with what it
 * replaces. OPERATIONS §Who heads an agency.
 *
 * THE SWITCH. The run writes only while `pipeline_state` `plum_book_apply` reads
 * exactly {"enabled": true}. Otherwise, and with --dry-run whatever the switch
 * says, it stops before the first write: its own data_sync_log row says
 * `dry_run` and carries the plan's counts, and the version in pipeline_state is
 * left alone, so the next run sees the same file as new.
 *
 * Run:
 *   pnpm --filter @civitics/data data:plum-book [--force] [--dry-run] [--plan <file>]
 *   On prod: data:plum-book:prod, under the claim (scripts/plum-book-prod.ts).
 */

import { writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { createAdminClient, rowsOrThrow, selectAllKeyset, afterKey } from "@civitics/db";
import { completeSync, failSync, startSync, type PipelineResult } from "../sync-log";
import { edgesHeldBy } from "../agency-leadership";
import { edgeKey } from "../agency-leadership/plan";
import { isGovernorsSource } from "../../lib/governors-rows";
import { SegmentTally, positionMatcher, type AgencyRecord, type AliasUsed, type UnmatchedSegment } from "./agencies";
import {
  decideEdges, decideRow, keepsRow, leadRecord, newRows, rowValues, wantedEdges,
  type EdgeWrite, type EdgesPlan, type PlacedOccupancy, type PlumOccupancy, type PlumRowValues, type RowDiff, type StoredPlumRow,
} from "./plan";
import { isSittingMember, nameIsEnough, nameKey, plumLinkUpdate, resolvePlumNameMatch } from "./resolve";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

// ---------------------------------------------------------------------------
// FTM types
// ---------------------------------------------------------------------------

export interface FtmEntity {
  id: string;
  schema: string;
  properties: Record<string, string[]>;
}

export interface ParsedEntities {
  persons:     Map<string, FtmEntity>;
  positions:   Map<string, FtmEntity>;
  occupancies: FtmEntity[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const FTM_URL =
  "https://data.opensanctions.org/datasets/latest/us_plum_book/entities.ftm.json";

// Only ingest occupancies that ended on or after this date (plus all current).
// Covers the full Biden + Trump-47 administrations.
const HISTORICAL_CUTOFF = "2021-01-20";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function firstProp(entity: FtmEntity, prop: string): string | null {
  return entity.properties[prop]?.[0] ?? null;
}

// ---------------------------------------------------------------------------
// Version check — uses index.json last_change, not ETag.
// OpenSanctions re-exports daily but last_change only advances when OPM
// actually updates the underlying data (often weeks apart).
// ---------------------------------------------------------------------------

const INDEX_URL =
  "https://data.opensanctions.org/datasets/latest/us_plum_book/index.json";

export interface DatasetIndex {
  last_change?: string;   // ISO datetime when OPM data last changed
  updated_at?:  string;   // ISO datetime of latest export (advances daily)
  version?:     string;   // opaque version string
}

async function fetchDatasetIndex(): Promise<DatasetIndex | null> {
  try {
    const resp = await fetch(INDEX_URL, {
      headers: { "User-Agent": "Civitics/1.0 (civic data platform; contact@civitics.com)" },
    });
    if (!resp.ok) return null;
    return (await resp.json()) as DatasetIndex;
  } catch {
    return null;
  }
}

interface StoredState {
  last_change: string | null;  // OPM data change date (version key)
  export_date: string | null;  // last export date (display only)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getStoredState(db: any): Promise<StoredState> {
  try {
    const { data } = await db
      .from("pipeline_state")
      .select("value")
      .eq("key", "plum_book_state")
      .maybeSingle();
    const v = data?.value as Record<string, string> | null;
    return { last_change: v?.last_change ?? null, export_date: v?.export_date ?? null };
  } catch {
    return { last_change: null, export_date: null };
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function storeState(db: any, idx: DatasetIndex): Promise<void> {
  try {
    await db
      .from("pipeline_state")
      .upsert(
        {
          key: "plum_book_state",
          value: {
            last_change: idx.last_change ?? null,
            export_date: idx.updated_at  ?? null,
          },
          updated_at: new Date().toISOString(),
        },
        { onConflict: "key" }
      );
  } catch {
    // non-fatal
  }
}

// ---------------------------------------------------------------------------
// The switch
// ---------------------------------------------------------------------------

/** `pipeline_state` key: exactly {"enabled": true} lets the run write; no row, or any other value, is a dry run. */
export const APPLY_SWITCH_KEY = "plum_book_apply";

/** Fails closed: a switch that cannot be read is off. */
export async function applySwitch(db: Db): Promise<{ on: boolean; why: string }> {
  const { data, error } = await db.from("pipeline_state").select("value").eq("key", APPLY_SWITCH_KEY).maybeSingle();
  if (error) return { on: false, why: `pipeline_state.${APPLY_SWITCH_KEY} could not be read: ${error.message}` };
  const on = isDeepStrictEqual(data?.value, { enabled: true });
  return { on, why: `pipeline_state.${APPLY_SWITCH_KEY} is ${data ? (on ? "on" : "not enabled") : "absent"}` };
}

// ---------------------------------------------------------------------------
// Download + parse NDJSON
// ---------------------------------------------------------------------------

type PlumFile = ParsedEntities & { bytes: number };

async function downloadAndParse(): Promise<PlumFile> {
  const resp = await fetch(FTM_URL, {
    headers: { "User-Agent": "Civitics/1.0 (civic data platform; contact@civitics.com)" },
  });
  if (!resp.ok) throw new Error(`OpenSanctions HTTP ${resp.status}`);

  const text = await resp.text();
  const bytes = Buffer.byteLength(text, "utf8");

  const persons     = new Map<string, FtmEntity>();
  const positions   = new Map<string, FtmEntity>();
  const occupancies: FtmEntity[] = [];

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entity = JSON.parse(trimmed) as FtmEntity;
      if (entity.schema === "Person")     { persons.set(entity.id, entity);   continue; }
      if (entity.schema === "Position")   { positions.set(entity.id, entity); continue; }
      if (entity.schema === "Occupancy")  { occupancies.push(entity);         continue; }
    } catch {
      // skip malformed lines
    }
  }

  return { persons, positions, occupancies, bytes };
}

// ---------------------------------------------------------------------------
// Stale is_current cleanup (plum_book source only)
// ---------------------------------------------------------------------------

interface OpenEdge { id: string; from_id: string; metadata: Record<string, unknown> | null }

/** The import's own open edges at an agency that this file neither holds open nor ends itself. */
async function staleAt(db: Db, agencyId: string, currentOfficialIds: ReadonlySet<string>, wanted: ReadonlyMap<string, unknown>): Promise<OpenEdge[]> {
  if (currentOfficialIds.size === 0) return [];

  // FIX-545: silent-zero here made a gateway blip read as "no stale
  // connections", skipping the is_current cleanup while the run looked clean.
  // FIX-692 (two parts):
  //  (1) filter on the real current-ness column (ended_at IS NULL), not
  //      metadata->>is_current — ended_at is what this pipeline writes for the
  //      current holder; the metadata JSON was fragile.
  //  (2) exclude the current holders IN MEMORY. The old
  //      `.not("from_id","in",(<list>))` inlined every current official id into
  //      the request URI and overflowed Kong's URI limit (`URI too long`) once
  //      a big agency (e.g. DoD) had a few hundred current holders — surfaced
  //      the moment the name-match preload stopped failing first (FIX-821).
  //  Scope stays evidence_source='plum_book' so we only close our own edges.
  const open = rowsOrThrow(
    await db
      .from("entity_connections")
      .select("id, from_id, metadata")
      .eq("to_type", "agency")
      .eq("to_id", agencyId)
      .eq("from_type", "official")
      .eq("connection_type", "appointment")
      .eq("evidence_source", "plum_book")
      .is("ended_at", null),
    "plum-book stale-connections",
  ) as OpenEdge[];
  return open.filter((c) => !currentOfficialIds.has(c.from_id) && !wanted.has(edgeKey(c.from_id, agencyId)));
}

async function closeStale(db: Db, edge: OpenEdge, today: string): Promise<boolean> {
  const { error } = await db
    .from("entity_connections")
    .update({
      metadata:   { ...(edge.metadata ?? {}), is_current: false },
      ended_at:   today,
      derived_at: new Date().toISOString(),
    })
    .eq("id", edge.id);
  return !error;
}

/** `write` over every item, `width` at a time. */
async function each<T>(items: readonly T[], width: number, write: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => { while (next < items.length) await write(items[next++] as T); };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
}
const WRITES_AT_ONCE = 4;

// ---------------------------------------------------------------------------
// The import
// ---------------------------------------------------------------------------

const ROW_COLUMNS = "id, created_at, full_name, tier, role_title, is_active, term_start, term_end, source_ids, metadata";

/** A row the name match read, with its jurisdiction's abbreviation for the refused list. */
type NamedRow = StoredPlumRow & { jurisdictions?: { short_name: string | null } | null };

/** Before a new person's row has an id, it goes by this and their plum id. */
const NEW = "new:";

/** A stored row to update: its new `plum_id`, its new values, or both in one write. */
interface RowChange { row: StoredPlumRow; agency: string; plumId: string | null; diff: RowDiff | null }

type RowColumns = Partial<PlumRowValues> & { plum_id?: string | null };
export interface ImportPlan {
  dry_run: boolean; today: string; source_date: string; counts: Record<string, unknown>;
  /** `plum_ids` are every id the row stands for; it carries `plum_id`. */
  rows_to_insert: Array<PlumRowValues & { name: string; plum_id: string; plum_ids: string[]; agency: string }>;
  /** The names this run puts on two or more new rows: ids at different agencies are not joined. */
  names_on_two_rows: Array<{ name: string; rows: Array<{ agency: string; plum_ids: string[] }> }>;
  /** Whoever took a row because it is appointed at their agency: one of several of the name, or the only one, of another source. */
  taken_by_appointment: Array<{ name: string; plum_id: string; agency: string; id: string; source: string | null; role_title: string }>;
  /** The only row of the name, of another source and not appointed at their agency: not taken. For the person linker's reader. */
  refused_by_name: Array<{ name: string; plum_id: string; agency: string; post: string; row: { id: string; role_title: string; state: string | null; source: string | null } }>;
  /** Each changed row's changed columns. */
  rows: Array<{ id: string; name: string; agency: string; source: string | null; before: RowColumns; after: RowColumns }>;
  edges_to_insert: EdgeWrite[]; edges: EdgeWrite[];
  /** PLUM's record put beside a confirmation. */
  records: Array<{ id: string; name: string; agency: string; before: unknown; after: unknown }>;
  /** The import's own open edges the sweep ends. */
  stale: Array<{ id: string; official: string; title: unknown }>;
  /** The pairs another source's edge holds, by source. */
  left_alone: EdgesPlan["leftAlone"];
  aliases_used: AliasUsed[]; unmatched_segments: UnmatchedSegment[];
}

/** How many of each value. */
const tally = (values: string[]): Record<string, number> => {
  const n: Record<string, number> = {};
  for (const v of values) n[v] = (n[v] ?? 0) + 1;
  return n;
};

/** Everything after the download, over PLUM's parsed file: read, decide, and when `apply` write what differs. */
export async function runImport(
  db: Db,
  { persons, positions, occupancies }: ParsedEntities,
  opts: { apply: boolean; today: string; index: DatasetIndex | null },
): Promise<{ result: PipelineResult; plan: ImportPlan }> {
  const { apply, today, index } = opts;
  // The day OPM's data last changed is the source_date of every edge written;
  // the run's day when the index could not be read.
  const sourceDate = index?.last_change?.slice(0, 10) ?? today;
  const result: PipelineResult = { inserted: 0, updated: 0, failed: 0, estimatedMb: 0 };

  // ── Load agencies ──────────────────────────────────────────────────────
  const { data: agencyData, error: agErr } = await db
    .from("agencies")
    .select("id, name, acronym, short_name")
    .eq("agency_type", "federal");
  if (agErr) throw new Error(agErr.message);

  const agencies = (agencyData ?? []) as AgencyRecord[];
  const agencyOf = positionMatcher(agencies);
  console.info(`  ${agencies.length} federal agencies in lookup`);

  // ── Federal jurisdiction ───────────────────────────────────────────────
  const { data: jurData } = await db
    .from("jurisdictions")
    .select("id")
    .eq("fips_code", "00")
    .maybeSingle();
  const federalJurisdictionId = jurData?.id as string | null;
  if (!federalJurisdictionId) {
    console.warn("  WARNING: federal jurisdiction (fips_code=00) not found — inserts will be skipped");
  }

  // ── The rows that carry a plum_id, by that id ─────────────────────────
  // FIX-545: this read throws rather than come back short — every person
  // missing from it would be inserted as new.
  const rowOf = new Map<string, StoredPlumRow>();
  const carrying = await selectAllKeyset<StoredPlumRow, string>(
    "plum-book plum_id officials preload",
    (after: string | null, limit: number) => afterKey(db
      .from("officials")
      .select(ROW_COLUMNS)
      .not("source_ids->>plum_id", "is", null)
      .order("id")
      .limit(limit), "id", after),
    { key: (r) => r.id },
  );
  for (const row of carrying) {
    const plumId = row.source_ids?.["plum_id"];
    if (plumId) rowOf.set(plumId, row);
  }
  console.info(`  ${rowOf.size} officials with plum_id already in DB`);

  // ── Filter occupancies ─────────────────────────────────────────────────
  const relevant = occupancies.filter((occ) => {
    if (firstProp(occ, "status") === "current") return true;
    const end = firstProp(occ, "endDate");
    return !!end && end >= HISTORICAL_CUTOFF;
  });
  console.info(`  ${relevant.length.toLocaleString()} relevant occupancies (current + ended ≥ ${HISTORICAL_CUTOFF})`);

  // ── Phase 1: Resolve occupancies in-memory (no DB) ────────────────────
  const resolved: PlumOccupancy[] = [];
  const unmatched = new SegmentTally<UnmatchedSegment>();
  const aliases = new SegmentTally<AliasUsed>();

  for (const occ of relevant) {
    const personId   = firstProp(occ, "holder");
    const positionId = firstProp(occ, "post");
    if (!personId || !positionId) continue;
    const person   = persons.get(personId);
    const position = positions.get(positionId);
    if (!person || !position) continue;
    const positionName = firstProp(position, "name");
    if (!positionName) continue;
    const isCurrent = firstProp(occ, "status") === "current";
    const hit = agencyOf(positionName);
    if (hit.agency === null) { unmatched.add({ segment: hit.segment, could_be: hit.couldBe.map((a) => a.name) }, isCurrent); continue; }
    if (hit.alias) aliases.add({ segment: hit.segment, agency: hit.agency.acronym ?? hit.agency.name }, isCurrent);
    resolved.push({
      personId, positionId,
      personName:      firstProp(person, "name") ?? "Unknown",
      agencyId:        hit.agency.id,
      agency:          hit.agency.acronym ?? hit.agency.name,
      posTitle:        hit.posTitle,
      isCurrent,
      startDate:       firstProp(occ, "startDate"),
      endDate:         firstProp(occ, "endDate"),
      appointmentType: firstProp(occ, "description"),
    });
  }

  const unmatchedSegments = unmatched.list(), aliasesUsed = aliases.list();
  const unmatchedOccupancies = unmatchedSegments.reduce((n, u) => n + u.occupancies, 0);
  for (const a of aliasesUsed) console.info(`  ${a.segment} read as ${a.agency} by its alias: ${a.occupancies} occupancies`);
  console.info(`  Agency matches: ${resolved.length.toLocaleString()}, unmatched: ${unmatchedOccupancies.toLocaleString()} under ${unmatchedSegments.length} names`);

  // ── Phase 2: Name-lookup for unknown persons (targeted, paginated) ─────
  // PostgREST db-max-rows=1000 means fetching all officials is impossible
  // client-side. Instead: collect only the names we actually need, then
  // query in ilike batches (case-insensitive, PLUM names are ALL CAPS).
  const unknownNames = new Set<string>();
  const unknown = new Map<string, PlumOccupancy[]>(); // by plum id, in the file's order
  for (const r of resolved) {
    if (rowOf.has(r.personId)) continue;
    unknownNames.add(nameKey(r.personName));
    const own = unknown.get(r.personId);
    if (own) own.push(r); else unknown.set(r.personId, [r]);
  }

  // FIX-1468 (cc-342 G2): EVERY row a key returns, not the first — the
  // match is decided in phase 3 by resolvePlumNameMatch (./resolve.ts).
  const officialByLowerName = new Map<string, NamedRow[]>();
  // Batch ilike queries: PostgREST supports `.in()` on normal columns, but
  // for case-insensitive we need ilike. Use paginated OR queries in chunks.
  const nameArr = [...unknownNames];
  const NAME_BATCH = 50;
  for (let i = 0; i < nameArr.length; i += NAME_BATCH) {
    const chunk = nameArr.slice(i, i + NAME_BATCH);
    // Build OR filter: full_name.ilike.NAME1,full_name.ilike.NAME2,...
    // A name containing a comma ("joseph knouff, jr.") would otherwise be
    // parsed as two separate OR conditions → PostgREST "failed to parse logic
    // tree" and the whole chunk's official lookup fails (plum_id bindings
    // silently drop). Double-quote each value so reserved chars (comma, dot,
    // parens) are literal; backslash-escape embedded " and \. Exact
    // case-insensitive match semantics unchanged — no wildcards are appended.
    const esc = (n: string): string => n.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const orFilter = chunk.map(n => `full_name.ilike."${esc(n)}"`).join(",");
    // FIX-545: silent-zero left names unmatched → duplicate officials inserted.
    const batch = rowsOrThrow(
      await db
        .from("officials")
        .select(`${ROW_COLUMNS}, jurisdictions!jurisdiction_id(short_name)`)
        .or(orFilter)
        .order("id"),
      "plum-book name-match preload",
    ) as NamedRow[];
    for (const o of batch) {
      if (isGovernorsSource(o.metadata?.source)) continue;
      const key = nameKey(o.full_name);
      const rows = officialByLowerName.get(key) ?? [];
      rows.push(o);
      officialByLowerName.set(key, rows);
    }
  }

  // ── Phase 3: Whose row each person takes ──────────────────────────────
  // By plum_id, else by name (resolve.ts), else a new row, one a person (plan.ts).
  const linked = new Map<string, string>();            // row id → the plum id that reached it by name
  const linkedFrom: string[] = [];                    // the source of each row a name reached
  const taken: ImportPlan["taken_by_appointment"] = [];
  const refused: ImportPlan["refused_by_name"] = [];
  // FIX-1468: appointees whose name two or more non-member rows hold, none of
  // them appointed at the agency, and whose name only a sitting member holds:
  // each takes the unmatched path.
  let nameAmbiguous = 0;
  let nameSittingMember = 0;
  const asked = [...officialByLowerName.values()].map((rows) => rows.filter((r) => !isSittingMember(r))).filter((rows) => rows.length > 1 || !rows.every(nameIsEnough));
  const heldByAsked = await edgesHeldBy(db, asked.flat().map((r) => r.id));
  const appointed = (rowId: string, agencyId: string): boolean => heldByAsked.has(edgeKey(rowId, agencyId));
  for (const [plumId, records] of unknown) {
    const { personName: name } = records[0] as PlumOccupancy;
    const byName = resolvePlumNameMatch(officialByLowerName.get(nameKey(name)) ?? [], records.map((r) => r.agencyId), appointed);
    if (byName.kind === "link") {
      const { row } = byName, source = row.metadata?.source ?? null;
      rowOf.set(plumId, row);
      linked.set(row.id, plumId);
      linkedFrom.push(source ?? "none");
      if (byName.by === "appointment") {
        const at = records.find((r) => appointed(row.id, r.agencyId));
        taken.push({ name, plum_id: plumId, agency: at?.agency ?? "", id: row.id, source, role_title: row.role_title });
      }
      continue;
    }
    if (byName.kind === "refused") {
      const { id, role_title, metadata, jurisdictions } = byName.row as NamedRow, lead = leadRecord(records);
      refused.push({ name, plum_id: plumId, agency: lead?.agency ?? "", post: lead?.posTitle ?? "", row: { id, role_title, state: jurisdictions?.short_name ?? null, source: metadata?.source ?? null } });
    } else if (byName.kind === "ambiguous") nameAmbiguous++;
    else if (byName.sitting.length > 0) nameSittingMember++;
  }
  console.info(
    `  Name matches: ${linkedFrom.length} linked, ${taken.length} of them by appointment, ${nameAmbiguous} name_ambiguous, ` +
      `${nameSittingMember} held only by a sitting member (FIX-1468), ${refused.length} refused`,
  );
  for (const r of refused) console.info(`  ${r.name} (${r.agency}, ${r.post}): not taken by name: ${r.row.role_title}, ${r.row.state ?? "no state"}, ${r.row.source ?? "no source"}, ${r.row.id}`);
  const fresh = newRows(resolved.filter((r) => !rowOf.has(r.personId)));

  // What each stored row changes. PLUM lists some people under two ids and a
  // row stores one, so each run linked the other id over the first (1,064 rows
  // on the clone, cc-475). A row whose id is one of this file's people keeps it.
  const people = new Set(resolved.map((r) => r.personId));
  const recordsOn = new Map<string, { row: StoredPlumRow; records: PlumOccupancy[] }>();
  for (const r of resolved) {
    const row = rowOf.get(r.personId);
    if (!row) continue;
    const on = recordsOn.get(row.id) ?? { row, records: [] };
    on.records.push(r);
    recordsOn.set(row.id, on);
  }
  const rowChanges: RowChange[] = [];
  for (const { row, records } of recordsOn.values()) {
    const plumId = people.has(row.source_ids?.["plum_id"] ?? "") ? null : linked.get(row.id) ?? null;
    const lead = leadRecord(records);
    const diff = lead === null ? null : decideRow(row, lead);
    if (plumId !== null || diff !== null) rowChanges.push({ row, agency: lead?.agency ?? "", plumId, diff });
  }

  // ── Phase 4: What each pair's edge needs, given what it holds ─────────
  const newRowOf = new Map(fresh.flatMap((n) => n.plumIds.map((id) => [id, NEW + n.lead.personId] as const)));
  const placed: PlacedOccupancy[] = resolved.flatMap((r) => {
    const row = rowOf.get(r.personId), planned = newRowOf.get(r.personId);
    return row ? [{ ...r, official: row.id }] : federalJurisdictionId && planned ? [{ ...r, official: planned }] : [];
  });
  const wanted = wantedEdges(placed, sourceDate);
  const edges = decideEdges(wanted, await edgesHeldBy(db, [...recordsOn.keys()]));

  const currentsByAgency = new Map<string, Set<string>>();
  for (const r of placed) if (r.isCurrent) currentsByAgency.set(r.agencyId, (currentsByAgency.get(r.agencyId) ?? new Set()).add(r.official));
  const stale: OpenEdge[] = [];
  for (const [agencyId, currentIds] of currentsByAgency) stale.push(...await staleAt(db, agencyId, currentIds, wanted));

  // A person the file dropped stops reading as serving (FIX-1549): a row the
  // import keeps, no id of which is in the file, with no open appointment at an
  // agency, from any source, once the sweep has run. Its title and dates stay.
  const notInFile = carrying.filter((row) => row.is_active === true && keepsRow(row) && !recordsOn.has(row.id) && !persons.has(row.source_ids?.["plum_id"] ?? ""));
  const swept = new Set(stale.map((e) => e.id));
  const heldByGone = await edgesHeldBy(db, notInFile.map((row) => row.id));
  const serving = new Set([...heldByGone.values()].filter((e) => e.ended_at === null && !swept.has(e.id)).map((e) => e.from_id));
  const dropped = notInFile.filter((row) => !serving.has(row.id));
  for (const row of dropped) rowChanges.push({ row, agency: "", plumId: null, diff: { before: { is_active: true }, after: { is_active: false } } });

  const toInsert = !federalJurisdictionId ? [] : fresh.map(({ lead, plumIds }) => ({ agency: lead.agency, plumIds, row: {
    full_name:       lead.personName,
    ...rowValues(lead),
    jurisdiction_id: federalJurisdictionId,
    source_ids:      { plum_id: lead.personId },
    metadata:        { source: "plum_book", appointment_type: lead.appointmentType },
  } }));
  const sameName = new Map<string, typeof toInsert>();
  for (const n of toInsert) sameName.set(nameKey(n.row.full_name), [...(sameName.get(nameKey(n.row.full_name)) ?? []), n]);
  const namesOnTwoRows = [...sameName.values()].filter((rows) => rows.length > 1)
    .map((rows) => ({ name: rows[0]?.row.full_name ?? "", rows: rows.map((n) => ({ agency: n.agency, plum_ids: n.plumIds })) }));
  for (const n of namesOnTwoRows) console.info(`  ${n.name}: ${n.rows.length} new rows, not joined: ${n.rows.map((x) => x.agency).join(", ")}`);

  // ── What the run says of itself ────────────────────────────────────────
  const diffs = rowChanges.flatMap((c) => c.diff ?? []);
  const has = (k: keyof PlumRowValues) => (d: RowDiff) => k in d.after;
  const counts = {
    rows: {
      insert: toInsert.length, ids_joined: toInsert.reduce((n, x) => n + x.plumIds.length - 1, 0), names_on_two_rows: namesOnTwoRows.length, update: rowChanges.length,
      activate: diffs.filter((d) => d.after.is_active === true).length, deactivate: diffs.filter((d) => d.after.is_active === false).length, dropped: dropped.length,
      retitle: diffs.filter(has("role_title")).length, dates_only: diffs.filter((d) => !has("role_title")(d) && !has("is_active")(d)).length,
      plum_id: rowChanges.filter((c) => c.plumId !== null).length,
    },
    name_links: tally(linkedFrom), name_links_by_appointment: tally(taken.map((x) => x.source ?? "none")), refused_by_name: refused.length,
    edges: { insert: edges.insert.length, update: edges.update.length, stale: stale.length },
    records_beside_confirmations: edges.records.length,
    left_alone: Object.fromEntries(Object.entries(edges.leftAlone).map(([source, pairs]) => [source, pairs.length])),
  };
  const plan: ImportPlan = {
    dry_run: !apply, today, source_date: sourceDate, counts,
    rows_to_insert: toInsert.map(({ agency, plumIds, row: { full_name, role_title, is_active, term_start, term_end, source_ids } }) =>
      ({ name: full_name, plum_id: source_ids.plum_id, plum_ids: plumIds, agency, role_title, is_active, term_start, term_end })),
    names_on_two_rows: namesOnTwoRows, taken_by_appointment: taken, refused_by_name: refused,
    rows: rowChanges.map(({ row, agency, plumId, diff }) => ({
      id: row.id, name: row.full_name, agency, source: row.metadata?.source ?? null,
      before: { ...diff?.before, ...(plumId === null ? {} : { plum_id: row.source_ids?.["plum_id"] ?? null }) },
      after: { ...diff?.after, ...(plumId === null ? {} : { plum_id: plumId }) },
    })),
    edges_to_insert: edges.insert, edges: edges.update,
    records: edges.records.map(({ id, name, agency, before, after }) => ({ id, name, agency, before, after })),
    stale: stale.map((e) => ({ id: e.id, official: e.from_id, title: e.metadata?.["position_title"] ?? null })),
    left_alone: edges.leftAlone, aliases_used: aliasesUsed, unmatched_segments: unmatchedSegments,
  };
  result.metadata = {
    dry_run: !apply, plan: counts, name_ambiguous: nameAmbiguous, name_sitting_member: nameSittingMember, refused_by_name: refused,
    unmatched_segments: unmatchedSegments.length, unmatched_occupancies: unmatchedOccupancies, aliases_used: aliasesUsed,
  };
  console.info(`  plan: ${JSON.stringify(counts)}`);
  if (!apply) return { result, plan };

  // ── The writes ─────────────────────────────────────────────────────────
  // Phase 3a: Batch insert new officials, get back IDs
  const made = new Map<string, string>(); // plum id → the new row's id
  const OFFICIAL_BATCH = 500;
  for (let i = 0; i < toInsert.length; i += OFFICIAL_BATCH) {
    const rows = toInsert.slice(i, i + OFFICIAL_BATCH).map((n) => n.row);
    const { data: ins, error } = await db
      .from("officials")
      .insert(rows)
      .select("id, source_ids");
    if (error) {
      result.failed += rows.length;
      console.warn(`  Official batch insert error: ${error.message}`);
      continue;
    }
    for (const o of ins ?? []) {
      const plumId = (o.source_ids as Record<string, string>).plum_id;
      if (plumId) { made.set(plumId, o.id as string); result.inserted++; }
    }
  }

  // Phase 3b: one write a changed row, whatever it changes.
  await each(rowChanges, WRITES_AT_ONCE, async ({ row, plumId, diff }) => {
    const now = new Date().toISOString();
    const { error } = await db
      .from("officials")
      .update({ ...(plumId === null ? { updated_at: now } : plumLinkUpdate(row.source_ids, plumId, now)), ...diff?.after })
      .eq("id", row.id);
    if (error) { result.failed++; console.warn(`  ${row.full_name}: update failed: ${error.message}`); } else result.updated++;
  });

  // The edges, in batches. A pair that has gained an edge since the read keeps it.
  const EDGE_BATCH = 500;
  const writeEdges = async (list: EdgeWrite[], ignoreDuplicates: boolean): Promise<void> => {
    const values = list.flatMap((e) => {
      const from_id = e.official.startsWith(NEW) ? made.get(e.official.slice(NEW.length)) : e.official;
      return from_id === undefined ? [] : [{ from_type: "official", from_id, to_type: "agency", to_id: e.agency_id, connection_type: "appointment", ...e.after }];
    });
    for (let i = 0; i < values.length; i += EDGE_BATCH) {
      const batch = values.slice(i, i + EDGE_BATCH);
      const { data, error } = await db
        .from("entity_connections")
        .upsert(batch, { onConflict: "from_type,from_id,to_type,to_id,connection_type", ignoreDuplicates })
        .select("id");
      if (error) { result.failed += batch.length; console.warn(`  Connection batch upsert error: ${error.message}`); } else result.updated += (data ?? []).length;
    }
  };
  await writeEdges(edges.insert, true);
  await writeEdges(edges.update, false);
  await each(edges.records, WRITES_AT_ONCE, async (r) => {
    const { error } = await db.from("entity_connections").update({ metadata: r.metadata }).eq("id", r.id);
    if (error) { result.failed++; console.warn(`  ${r.agency} ${r.name}: PLUM's record not written: ${error.message}`); } else result.updated++;
  });
  await each(stale, WRITES_AT_ONCE, async (e) => { if (await closeStale(db, e, today)) result.updated++; else result.failed++; });

  // The version, so the next weekly run can skip an unchanged file.
  if (index) await storeState(db, index);
  return { result, plan };
}

/** What a run asks of outside itself, so a test can answer for it. */
export interface Outside {
  index: () => Promise<DatasetIndex | null>;
  file: () => Promise<PlumFile>;
  startSync: typeof startSync; completeSync: typeof completeSync; failSync: typeof failSync;
}
const LIVE: Outside = { index: fetchDatasetIndex, file: downloadAndParse, startSync, completeSync, failSync };

export interface RunOptions { force?: boolean; dryRun?: boolean; planFile?: string }

/** A whole run: the switch, the version check, the import, and the run's own log row. */
export async function runPlumBook(db: Db, opts: RunOptions, outside: Outside): Promise<PipelineResult> {
  const logId  = await outside.startSync("plum_book");
  const result: PipelineResult = { inserted: 0, updated: 0, failed: 0, estimatedMb: 0 };
  const today  = new Date().toISOString().slice(0, 10);

  try {
    const { on, why } = await applySwitch(db);
    const apply = on && opts.dryRun !== true;
    if (!apply) result.metadata = { dry_run: true };
    console.info(`  ${apply ? "APPLY" : "DRY RUN, nothing is written but this run's log row"}: ${opts.dryRun ? "--dry-run" : why}`);

    // ── Version check (compare last_change, not ETag) ─────────────────────
    const datasetIdx = await outside.index();
    const lastChange = datasetIdx?.last_change ?? null;

    if (lastChange && !opts.force) {
      const stored = await getStoredState(db);
      if (stored.last_change === lastChange) {
        console.info(`  No new OPM data since ${lastChange} — skipping`);
        await outside.completeSync(logId, result);
        return result;
      }
      console.info(`  OPM data changed: ${lastChange} (was ${stored.last_change ?? "never run"})`);
    } else if (opts.force) {
      console.info(`  --force: skipping version check${lastChange ? ` (OPM data: ${lastChange})` : ""}`);
    } else {
      console.info("  Could not fetch dataset index — proceeding anyway");
    }

    // ── Download + parse ───────────────────────────────────────────────────
    console.info("  Downloading entities.ftm.json...");
    const { persons, positions, occupancies, bytes } = await outside.file();
    result.estimatedMb = +(bytes / 1024 / 1024).toFixed(2);
    console.info(
      `  Parsed: ${persons.size.toLocaleString()} persons, ` +
      `${positions.size.toLocaleString()} positions, ` +
      `${occupancies.length.toLocaleString()} occupancies ` +
      `(${result.estimatedMb} MB)`
    );

    const { result: imported, plan } = await runImport(db, { persons, positions, occupancies }, { apply, today, index: datasetIdx });
    result.inserted = imported.inserted;
    result.updated = imported.updated;
    result.failed = imported.failed;
    result.metadata = imported.metadata;

    if (opts.planFile) writeFileSync(opts.planFile, JSON.stringify(plan, null, 1) + "\n");

    await outside.completeSync(logId, result);
    console.info(`\n  ✓ Done${apply ? "" : " (dry: nothing written)"}. Inserted: ${result.inserted}, updated: ${result.updated}, failed: ${result.failed}`);
    return result;
  } catch (err) {
    await outside.failSync(logId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

export async function runPlumBookPipeline(opts: RunOptions = {}): Promise<PipelineResult> {
  console.info("\n=== OPM PLUM Book pipeline ===");
  return runPlumBook(createAdminClient() as Db, { ...opts, force: opts.force ?? process.argv.includes("--force") }, LIVE);
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--plan");
  const planFile = at < 0 ? undefined : argv[at + 1];
  if (at >= 0 && (!planFile || planFile.startsWith("--"))) {
    console.error("--plan needs a file");
    process.exit(2);
  }
  // A moment before exiting: right after a fetch, process.exit aborts node on Windows (exit 3221226505).
  runPlumBookPipeline({ force: argv.includes("--force"), dryRun: argv.includes("--dry-run"), planFile })
    .then(() => setTimeout(() => process.exit(0), 500))
    .catch((err) => {
      console.error(err);
      setTimeout(() => process.exit(1), 500);
    });
}
