/**
 * Legistar writer: what a city's answers become in our tables.
 *
 *   governing_bodies   bodies (the council, its committees); made, never changed here
 *   proposals          matters, with one bill_details each (chamber 'council')
 *   meetings           events
 *   agenda_items       event items
 *   votes              each member's vote on an item
 *   external_source_refs   the feed's number → our row, for all but votes
 *                          (source `legistar:<slug>:<type>`)
 *
 * Every batch reads what is stored first and writes a row only when it is new
 * or a column differs, so a second run over the same answers writes nothing,
 * and a dry run (`apply` false) does everything but the writes (cc-518). A new
 * row's id is made here, not by the database: a dry run then resolves a new
 * bill's items and votes exactly as an applied one. The ref goes in before the
 * row, so a run that dies between the two is finished by the next one.
 *
 * Who sits on a council, `officials`, is council-membership.ts's alone.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { rowsOrThrow } from "@civitics/db";
import { refreshPrimarySourceDirect } from "../../lib/direct-pg-upsert";
import { chunk } from "../utils";
import {
  bodyToGoverningBodyRow,
  isTestMatter,
  matterToProposalRow,
  matterToBillDetailsRow,
  eventToMeetingRow,
  eventItemToAgendaItemRow,
  legistarVoteToRow,
} from "./mappers";
import type {
  LegistarBody,
  LegistarMatter,
  LegistarEvent,
  LegistarEventItem,
  LegistarVote,
  MetroConfig,
} from "./types";

// Supabase-generated types treat `metadata` as `Json` (recursive), which
// mismatches the mapper outputs' `object` / `Record<string, unknown>`. The
// rest of the codebase opts out of strict client typing in pipeline writers;
// follow the same pattern here to avoid cast-every-insert noise.
type Db = any;
type Row = Record<string, unknown>;

const CHUNK_SIZE = 500;
/** Ids in one request's address. */
const LOOKUP_CHUNK_SIZE = 200;
/** PostgREST updates at once, as the councils' pass has. */
const WRITERS = 8;

export interface Written { made: number; changed: number; same: number; failed: number }
export const nothing = (): Written => ({ made: 0, changed: 0, same: 0, failed: 0 });
export function add(to: Written, w: Written): void {
  for (const k of ["made", "changed", "same", "failed"] as const) to[k] += w[k];
}

export interface Batch {
  /** The feed's number → our row's id, for every row given; a dry run's new rows among them. */
  ids: Map<number, string>;
  /** The ids that are new. */
  made: string[];
  written: Written;
}

// ---------------------------------------------------------------------------
// One batch of one table
// ---------------------------------------------------------------------------

/** Our rows for some of the feed's numbers. A failed read throws: read as empty, it would make every row again (FIX-545). */
export async function lookupRefs(db: Db, source: string, entityType: string, keys: readonly number[]): Promise<Map<number, string>> {
  const found = new Map<number, string>();
  for (const some of chunk([...keys], LOOKUP_CHUNK_SIZE)) {
    const rows = rowsOrThrow<{ entity_id: string; external_id: string }>(
      await db.from("external_source_refs").select("entity_id, external_id").eq("source", source).eq("entity_type", entityType).in("external_id", some.map(String)),
      `legistar ref lookup [${source}/${entityType}]`);
    for (const r of rows) found.set(Number(r.external_id), r.entity_id);
  }
  return found;
}

/** An instant is the same instant however it is printed; `metadata` is the same when it holds everything ours says. */
function same(column: string, stored: unknown, want: unknown): boolean {
  if (column === "metadata") return Object.entries(want as Row).every(([k, v]) => isDeepStrictEqual((stored as Row | null)?.[k], v));
  if (/_at$/.test(column) && typeof stored === "string" && typeof want === "string") return Date.parse(stored) === Date.parse(want);
  return stored === want;
}

interface Table { name: string; source: string; entityType: string; /** What a stored row is compared on; none: it is left as it is. */ compare: readonly string[] }
interface Wanted { key: number; row: Row; ref?: Row }

async function writeRows(db: Db, table: Table, wanted: readonly Wanted[], apply: boolean): Promise<Batch> {
  const written = nothing(), refs = await lookupRefs(db, table.source, table.entityType, wanted.map((w) => w.key));
  const stored = new Map<string, Row>();
  for (const some of chunk([...refs.values()], LOOKUP_CHUNK_SIZE)) {
    for (const r of rowsOrThrow<Row>(await db.from(table.name).select(["id", ...table.compare].join(", ")).in("id", some), `legistar stored ${table.name}`)) stored.set(r["id"] as string, r);
  }

  const ids = new Map<number, string>(), make: Array<Wanted & { id: string }> = [], change: Array<{ id: string; values: Row }> = [];
  for (const w of wanted) {
    const id = refs.get(w.key) ?? randomUUID(), had = stored.get(id);
    ids.set(w.key, id);
    if (!had) { make.push({ ...w, id }); continue; }
    const differs = table.compare.filter((c) => !same(c, had[c], w.row[c]));
    if (differs.length === 0) { written.same++; continue; }
    change.push({ id, values: Object.fromEntries(differs.map((c) => [c, c === "metadata" ? { ...(had[c] as Row), ...(w.row[c] as Row) } : w.row[c]])) });
  }

  if (!apply) return { ids, made: make.map((m) => m.id), written: { ...written, made: make.length, changed: change.length } };

  const made: string[] = [];
  for (const some of chunk(make, CHUNK_SIZE)) {
    const refRows = some.filter((m) => !refs.has(m.key)).map((m) => ({
      source: table.source, external_id: String(m.key), entity_type: table.entityType, entity_id: m.id, metadata: m.ref ?? {}, last_seen_at: new Date().toISOString(),
    }));
    const ref = refRows.length === 0 ? { error: null } : await db.from("external_source_refs").upsert(refRows, { onConflict: "source,external_id", ignoreDuplicates: true });
    const { error } = ref.error ? ref : await db.from(table.name).insert(some.map((m) => ({ id: m.id, ...m.row })));
    if (error) { console.error(`    legistar writer: ${table.name}, ${some.length} new rows: ${error.message}`); written.failed += some.length; continue; }
    written.made += some.length;
    made.push(...some.map((m) => m.id));
  }
  const queue = [...change];
  await Promise.all(Array.from({ length: WRITERS }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const { error } = await db.from(table.name).update(c.values).eq("id", c.id);
      if (error) { console.error(`    legistar writer: ${table.name} ${c.id}: ${error.message}`); written.failed++; } else written.changed++;
    }
  }));
  return { ids, made, written };
}

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

/** A body that is new gets a row. One council a city, by its number: another that is typed like one (Austin's "City Council Addendum Agenda") is not. */
export async function writeBodies(db: Db, bodies: readonly LegistarBody[], config: MetroConfig, apply: boolean): Promise<Batch> {
  const batch = await writeRows(db, { name: "governing_bodies", source: `${config.source}:body`, entityType: "governing_body", compare: [] }, bodies.map((b) => {
    const row = bodyToGoverningBodyRow(b, config.jurisdictionId);
    return {
      key: b.BodyId, ref: { body_name: b.BodyName, body_type: b.BodyTypeName },
      row: { ...row, type: b.BodyId === config.councilBodyId ? "municipal_council" : row.type === "municipal_council" ? "other" : row.type },
    };
  }), apply);
  // FIX-404: refresh primary_source on newly-bound rows.
  if (apply && batch.made.length > 0) await refreshPrimarySourceDirect("governing_body", batch.made);
  return batch;
}

// ---------------------------------------------------------------------------
// Council-body reconcile (FIX-471)
// ---------------------------------------------------------------------------

/**
 * Make sure the governing_bodies rows reflect reality:
 *   1. The council body is typed `municipal_council` and active.
 *   2. Any OTHER Legistar-sourced `municipal_council` body in the same
 *      jurisdiction — the mis-classified agenda/addendum variants the old
 *      classifier promoted (e.g. Austin's "City Council Addendum Agenda") — is
 *      demoted to `other` and deactivated. Not hard-deleted: history stays,
 *      it just stops presenting as a council roster.
 */
export async function reconcileCouncilBody(
  db: Db,
  jurisdictionId: string,
  councilBodyId: string,
): Promise<{ demoted: number }> {
  const { error: promoteErr } = await db
    .from("governing_bodies")
    .update({ type: "municipal_council", is_active: true })
    .eq("id", councilBodyId);
  if (promoteErr) {
    console.error(`    legistar writer: council promote ${councilBodyId}: ${promoteErr.message}`);
  }

  const { data, error: demoteErr } = await db
    .from("governing_bodies")
    .update({ type: "other", is_active: false })
    .eq("jurisdiction_id", jurisdictionId)
    .eq("type", "municipal_council")
    .neq("id", councilBodyId)
    .not("metadata->legistar_body_id", "is", null)
    .select("id");
  if (demoteErr) {
    console.error(`    legistar writer: council demote (${jurisdictionId}): ${demoteErr.message}`);
    return { demoted: 0 };
  }
  return { demoted: (data as Array<{ id: string }> | null)?.length ?? 0 };
}

// ---------------------------------------------------------------------------
// Matters
// ---------------------------------------------------------------------------

/** A clerk's temporary number ("TMP-11618") becomes the bill's own ("CB 121353"): the number follows. */
async function renumber(db: Db, matters: readonly LegistarMatter[], ids: ReadonlyMap<number, string>, config: MetroConfig, apply: boolean): Promise<Written> {
  const written = nothing(), stored = new Map<string, string>();
  for (const some of chunk(matters.map((m) => ids.get(m.MatterId)!), LOOKUP_CHUNK_SIZE)) {
    for (const r of rowsOrThrow<{ proposal_id: string; bill_number: string }>(await db.from("bill_details").select("proposal_id, bill_number").in("proposal_id", some), "legistar stored bill numbers")) stored.set(r.proposal_id, r.bill_number);
  }
  for (const m of matters) {
    const id = ids.get(m.MatterId)!, { bill_number } = matterToBillDetailsRow(m, id, config.jurisdictionId), had = stored.get(id);
    if (had === undefined || had === bill_number) continue;
    const { error } = apply ? await db.from("bill_details").update({ bill_number }).eq("proposal_id", id) : { error: null };
    if (!error) written.changed++;
    // Another bill of that session holds the number: the row keeps the one it has, and the run is not a failure.
    else if (error.code === "23505") console.warn(`    legistar writer: ${had} keeps its number: another bill is ${bill_number}`);
    else { console.error(`    legistar writer: bill number ${id}: ${error.message}`); written.failed++; }
  }
  return written;
}

export async function writeMatters(db: Db, matters: readonly LegistarMatter[], config: MetroConfig, bodies: ReadonlyMap<number, string>, apply: boolean): Promise<Batch & { renumbered: number; tests: number }> {
  const titled = matters.filter((m) => m.MatterTitle || m.MatterName || m.MatterFile), tests = titled.filter(isTestMatter).map((m) => m.MatterId);
  // A clerk's test is not brought in. One that is here already is kept as any other bill.
  const here = await lookupRefs(db, `${config.source}:matter`, "proposal", tests), out = new Set(tests.filter((id) => !here.has(id)));
  const named = titled.filter((m) => !out.has(m.MatterId));
  const batch = await writeRows(db, {
    name: "proposals", source: `${config.source}:matter`, entityType: "proposal",
    compare: ["type", "status", "governing_body_id", "title", "short_title", "introduced_at", "last_action_at", "resolved_at", "external_url", "metadata"],
  }, named.map((m) => ({
    key: m.MatterId, ref: { matter_file: m.MatterFile, matter_type: m.MatterTypeName },
    row: { ...matterToProposalRow(m, config.jurisdictionId, (m.MatterBodyId && bodies.get(m.MatterBodyId)) || null, config.client) },
  })), apply);

  const made = new Set(batch.made);
  const numbers = await renumber(db, named.filter((m) => !made.has(batch.ids.get(m.MatterId)!)), batch.ids, config, apply);
  batch.written.failed += numbers.failed;
  if (apply && made.size > 0) {
    // ignoreDuplicates: a city can give one number to two matters of a year. The second has no bill_details, so no votes.
    const details = named.filter((m) => made.has(batch.ids.get(m.MatterId)!)).map((m) => matterToBillDetailsRow(m, batch.ids.get(m.MatterId)!, config.jurisdictionId));
    for (const some of chunk(details, CHUNK_SIZE)) {
      const { error } = await db.from("bill_details").upsert(some, { onConflict: "jurisdiction_id,session,bill_number", ignoreDuplicates: true });
      if (error) { console.error(`    legistar writer: bill_details, ${some.length} rows: ${error.message}`); batch.written.failed += some.length; }
    }
    await refreshPrimarySourceDirect("proposal", batch.made);
  }
  return { ...batch, renumbered: numbers.changed, tests: out.size };
}

// ---------------------------------------------------------------------------
// Meetings and their items
// ---------------------------------------------------------------------------

/** A meeting of a body we do not hold is left out: its row needs one. */
export async function writeEvents(db: Db, events: readonly LegistarEvent[], config: MetroConfig, bodies: ReadonlyMap<number, string>, now: Date, apply: boolean): Promise<Batch> {
  return writeRows(db, {
    name: "meetings", source: `${config.source}:event`, entityType: "meeting",
    compare: ["governing_body_id", "title", "scheduled_at", "location", "status", "agenda_url", "minutes_url", "video_url", "metadata"],
  }, events.filter((e) => bodies.has(e.EventBodyId)).map((e) => ({
    key: e.EventId, ref: { event_date: e.EventDate, body_name: e.EventBodyName },
    row: { ...eventToMeetingRow(e, bodies.get(e.EventBodyId)!, config, now) },
  })), apply);
}

/** One meeting's items. A stored item keeps its place in the order: (meeting_id, sequence) is unique, and moving a run of them collides. */
export async function writeItems(db: Db, items: readonly LegistarEventItem[], meeting: { id: string; made: boolean }, bills: ReadonlyMap<number, string>, config: MetroConfig, apply: boolean): Promise<Batch> {
  const table = { name: "agenda_items", source: `${config.source}:item`, entityType: "agenda_item", compare: ["proposal_id", "title", "item_type", "description", "outcome", "metadata"] };
  // The feed repeats a number within a meeting now and then, and leaves others out.
  const taken = new Set(meeting.made ? [] : rowsOrThrow<{ sequence: number }>(await db.from("agenda_items").select("sequence").eq("meeting_id", meeting.id), "legistar agenda order").map((r) => r.sequence));
  const inOrder = [...items].sort((a, b) => (a.EventItemAgendaSequence ?? 999) - (b.EventItemAgendaSequence ?? 999));
  return writeRows(db, table, inOrder.map((item) => {
    const row = eventItemToAgendaItemRow(item, meeting.id, (item.EventItemMatterId && bills.get(item.EventItemMatterId)) || null, config.client);
    while (taken.has(row.sequence)) row.sequence++;
    taken.add(row.sequence);
    return { key: item.EventItemId, row: { ...row } };
  }), apply);
}

// ---------------------------------------------------------------------------
// Votes (one meeting's at a time)
// ---------------------------------------------------------------------------

export interface VoteInput { vote: LegistarVote; bill: string; official: string; day: string; item: string | null }

/** `newBills`: a dry run's, which have no bill_details to find. */
export async function writeVotes(db: Db, inputs: readonly VoteInput[], config: MetroConfig, apply: boolean, newBills: ReadonlySet<string> = new Set()): Promise<Written & { no_bill: number }> {
  const out = { ...nothing(), no_bill: 0 };
  const rows = new Map<string, NonNullable<ReturnType<typeof legistarVoteToRow>>>();
  for (const v of inputs) {
    const row = legistarVoteToRow(v.vote, v.bill, v.official, v.day, v.item, config.client);
    // The feed can repeat a member on one item, and one statement cannot write a row twice.
    if (row) rows.set(`${row.roll_call_id}|${row.official_id}`, row);
  }
  if (rows.size === 0) return out;

  const bills = new Set(apply ? [] : newBills), wanted = [...new Set([...rows.values()].map((r) => r.bill_proposal_id))];
  for (const some of chunk(wanted, LOOKUP_CHUNK_SIZE)) {
    for (const r of rowsOrThrow<{ proposal_id: string }>(await db.from("bill_details").select("proposal_id").in("proposal_id", some), "legistar voted bills")) bills.add(r.proposal_id);
  }
  const compare = ["bill_proposal_id", "vote", "voted_at", "metadata"] as const, stored = new Map<string, Row>();
  for (const some of chunk([...new Set([...rows.values()].map((r) => r.roll_call_id))], LOOKUP_CHUNK_SIZE)) {
    for (const r of rowsOrThrow<Row>(await db.from("votes").select(["roll_call_id", "official_id", ...compare].join(", ")).in("roll_call_id", some), "legistar stored votes")) stored.set(`${r["roll_call_id"] as string}|${r["official_id"] as string}`, r);
  }

  const write: Row[] = [];
  let made = 0;
  for (const [key, row] of rows) {
    const had = stored.get(key);
    if (!bills.has(row.bill_proposal_id)) out.no_bill++;
    else if (had && compare.every((c) => same(c, had[c], row[c]))) out.same++;
    else { write.push({ ...row }); if (!had) made++; }
  }
  if (!apply) return { ...out, made, changed: write.length - made };
  for (const some of chunk(write, CHUNK_SIZE)) {
    const { error } = await db.from("votes").upsert(some, { onConflict: "roll_call_id,official_id" });
    const fresh = some.filter((r) => !stored.has(`${r["roll_call_id"] as string}|${r["official_id"] as string}`)).length;
    if (error) { console.error(`    legistar writer: votes, ${some.length} rows: ${error.message}`); out.failed += some.length; }
    else { out.made += fresh; out.changed += some.length - fresh; }
  }
  return out;
}
