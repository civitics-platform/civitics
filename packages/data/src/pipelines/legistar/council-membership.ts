/**
 * Who sits on a city's council: Seattle, San Francisco, Austin (FIX-1571,
 * FIX-1574, cc-508). Runs weekly in the nightly, after the federal judges'
 * pass, and inside the full Legistar ingest. One request a city.
 *
 * council-rule.ts says who is a member and who serves, council-plan.ts what a
 * run writes. A person of the feed who never sat on the council gets no row; a
 * row they already have is marked `metadata.council_member: false`, and its
 * page answers "not found".
 *
 * THE SWITCH. A run writes only when `pipeline_state` `council_membership_apply`
 * reads exactly {"enabled": true}. Otherwise it is dry: it reads and decides
 * everything and writes only its own data_sync_log row, which carries
 * `metadata.dry_run`. OPERATIONS §Who sits on a city's council.
 *
 *   tsx src/pipelines/legistar/index.ts --membership-only [--metro <client>] [--dry-run] [--plan <file>] [--feed <folder>]
 *   tsx src/pipelines/legistar/index.ts --membership-only --undo <an applied run's plan> [--dry-run]
 *
 * --feed reads kept answers (<client>.json, the city's OfficeRecords) and asks Legistar for nothing.
 */

import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterKey, createAdminClient, rowsOrThrow, selectAllKeyset } from "@civitics/db";
import { refreshPrimarySourceDirect } from "../../lib/direct-pg-upsert";
import { completeSync, failSync, startSync, type PipelineResult } from "../sync-log";
import { chunk, errMsg } from "../utils";
import { LegistarClient } from "./client";
import { planCity, type CityPlan, type CouncilValues, type CouncilWrite, type StoredCouncilRow } from "./council-plan";
import { cleanName, readCouncil } from "./council-rule";
import { METRO_CLIENTS, type Metro } from "./metros";
import type { LegistarOfficeRecord } from "./types";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const PIPELINE = "council_membership";
const LOOKUP_CHUNK = 200;
/** PostgREST updates at once: a first run changes about 1,640 rows, and one at a time holds a prod session for minutes. */
const WRITERS = 8;

/** `pipeline_state` key: exactly {"enabled": true} lets a run write; no row, or any other value, is a dry run. */
export const APPLY_SWITCH_KEY = "council_membership_apply";

/** Fails closed: a switch that cannot be read is off. The bills' pass has its own key (bills.ts). */
export async function applySwitch(db: Db, key = APPLY_SWITCH_KEY): Promise<{ on: boolean; why: string }> {
  const { data, error } = await db.from("pipeline_state").select("value").eq("key", key).maybeSingle();
  if (error) return { on: false, why: `pipeline_state.${key} could not be read: ${error.message}` };
  const on = isDeepStrictEqual(data?.value, { enabled: true });
  return { on, why: `pipeline_state.${key} is ${data ? (on ? "on" : "not enabled") : "absent"}` };
}

/** A city whose answer decides nothing: none came, or it is not whole. Its rows stay as they are, and the other cities go on. */
export class CityUndecided extends Error {}

export const sourceOf = (metro: Pick<Metro, "slug">): string => `legistar:${metro.slug}`;

// ---------------------------------------------------------------------------
// What is stored
// ---------------------------------------------------------------------------

const COLUMNS = "id, full_name, first_name, last_name, role_title, tier, is_active, term_start, term_end, governing_body_id, source_ids, metadata";
type Row = Omit<CouncilValues, "council_member" | "record_ends"> & { id: string; source_ids: Record<string, unknown>; metadata: Record<string, unknown> };
type Metadata = Map<string, Record<string, unknown>>;

const valuesOf = ({ metadata, ...r }: Row): Omit<StoredCouncilRow, "persons"> => ({
  ...r, council_member: metadata["council_member"] === false ? false : null, record_ends: typeof metadata["record_ends"] === "string" ? metadata["record_ends"] : null,
});

async function rowsById(db: Db, ids: readonly string[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (const some of chunk([...ids], LOOKUP_CHUNK)) rows.push(...rowsOrThrow<Row>(await db.from("officials").select(COLUMNS).in("id", some), "council membership rows"));
  return rows;
}

/** Our row for each of the feed's numbers. A failed read throws: read as empty, it would make every sitting member again. */
export async function rowOfPerson(db: Db, metro: Pick<Metro, "slug">): Promise<Map<number, string>> {
  const refs = await selectAllKeyset<{ external_id: string; entity_id: string }, string>("council membership refs", (after, limit) =>
    afterKey(db.from("external_source_refs").select("external_id, entity_id").eq("source", `${sourceOf(metro)}:person`).eq("entity_type", "official").order("external_id").limit(limit), "external_id", after), { key: (r) => r.external_id });
  return new Map(refs.map((r) => [Number(r.external_id), r.entity_id]));
}

/** Our row of the council itself, and the city it is in. */
export async function councilBody(db: Db, metro: Metro): Promise<{ id: string; jurisdiction_id: string }> {
  const [ref] = rowsOrThrow<{ entity_id: string }>(await db.from("external_source_refs").select("entity_id").eq("source", `${sourceOf(metro)}:body`).eq("entity_type", "governing_body").eq("external_id", String(metro.councilBodyId)), "council membership body ref");
  const [body] = ref ? rowsOrThrow<{ id: string; jurisdiction_id: string }>(await db.from("governing_bodies").select("id, jurisdiction_id").eq("id", ref.entity_id), "council membership body") : [];
  if (!body) throw new Error(`council membership: no row of ${metro.name}'s council (body ${metro.councilBodyId}) is stored`);
  return body;
}

// ---------------------------------------------------------------------------
// The writes
// ---------------------------------------------------------------------------

/** The columns as `officials` has them: `council_member` and `record_ends` are keys of `metadata`, absent for null, and the rest of that is kept. */
function columnsOf({ council_member, record_ends, ...columns }: Partial<CouncilValues>, metadata: Record<string, unknown>): Record<string, unknown> {
  const keys = Object.entries({ council_member, record_ends }).filter(([, v]) => v !== undefined);
  if (keys.length === 0) return columns;
  const rest = Object.entries(metadata).filter(([k]) => !keys.some(([key]) => key === k));
  return { ...columns, metadata: Object.fromEntries([...rest, ...keys.filter(([, v]) => v !== null)]) };
}

interface Written { made: number; changed: number; failed: number }

async function change(db: Db, rows: readonly CouncilWrite[], metadata: Metadata): Promise<Written> {
  const done: Written = { made: 0, changed: 0, failed: 0 }, queue = [...rows];
  await Promise.all(Array.from({ length: WRITERS }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const { error } = await db.from("officials").update(columnsOf(r.after, metadata.get(r.id!) ?? {})).eq("id", r.id);
      if (error) { console.warn(`  row ${r.id}: ${error.message}`); done.failed++; } else done.changed++;
    }
  }));
  return done;
}

/** A member with no row. The row first, then its ref; a run that lost the ref between them finds the row by its own key. */
async function make(db: Db, metro: Metro, body: { jurisdiction_id: string }, rows: readonly CouncilWrite[], emails: ReadonlyMap<number, string | null>): Promise<Written> {
  const done: Written = { made: 0, changed: 0, failed: 0 };
  for (const r of rows) {
    const source_ids = { [sourceOf(metro)]: String(r.person) };
    const [before] = rowsOrThrow<{ id: string }>(await db.from("officials").select("id").contains("source_ids", source_ids), "council membership made row");
    const id = before?.id ?? randomUUID();
    const row = before ? { error: null } : await db.from("officials").insert({
      id, ...columnsOf(r.after, { legistar_person_id: r.person, email: emails.get(r.person) ?? null }), jurisdiction_id: body.jurisdiction_id, source_ids,
    });
    const ref = row.error ? row : await db.from("external_source_refs").upsert(
      [{ source: `${sourceOf(metro)}:person`, external_id: String(r.person), entity_type: "official", entity_id: id, metadata: { full_name: r.name }, last_seen_at: new Date().toISOString() }],
      { onConflict: "source,external_id", ignoreDuplicates: true });
    if (ref.error) { console.warn(`  ${r.name}: ${ref.error.message}`); done.failed++; continue; }
    done.made++;
    await refreshPrimarySourceDirect("official", [id]);
  }
  return done;
}

// ---------------------------------------------------------------------------
// One city
// ---------------------------------------------------------------------------

export interface CityRun { plan: CityPlan; written: Written; rowOfPerson: Map<number, string> }

export async function runCity(db: Db, metro: Metro, records: readonly LegistarOfficeRecord[], opts: { apply: boolean; day: string }): Promise<CityRun> {
  const council = readCouncil(records, metro, opts.day), serving = council.members.filter((m) => m.serves);
  if (council.members.length < metro.seats) throw new CityUndecided(`${metro.name}: ${council.members.length} members in ${records.length} office records, fewer than its ${metro.seats} seats: the answer is not whole, and nothing is decided`);
  // At a change of term a clerk can be late: read as it stands, a council would be nearly all "former".
  if (council.alive && serving.length * 2 <= metro.seats) throw new CityUndecided(`${metro.name}: ${serving.length} of ${metro.seats} seats have a record in force, though the feed is alive (newest start ${council.newest_start}): its new terms are not in yet, and nothing is decided`);

  const body = await councilBody(db, metro), refs = await rowOfPerson(db, metro);
  const persons = new Map<string, number[]>(), metadata: Metadata = new Map();
  for (const [person, id] of refs) persons.set(id, [...(persons.get(id) ?? []), person]);
  const stored = (await rowsById(db, [...persons.keys()])).map((r): StoredCouncilRow => { metadata.set(r.id, r.metadata); return { ...valuesOf(r), persons: persons.get(r.id)!.sort((a, b) => a - b) }; });
  if (stored.length < persons.size) throw new Error(`council membership: ${persons.size - stored.length} of ${metro.name}'s refs name a row that is not there`);

  const plan = planCity({ city: metro.name, source: sourceOf(metro), council, body: body.id, stored, clean: cleanName });
  const written: Written = { made: 0, changed: 0, failed: 0 };
  if (opts.apply) {
    const changed = await change(db, plan.rows.filter((r) => r.id !== null), metadata);
    const made = await make(db, metro, body, plan.rows.filter((r) => r.id === null), new Map(council.members.map((m) => [m.person, m.email])));
    Object.assign(written, { made: made.made, changed: changed.changed, failed: made.failed + changed.failed });
  }
  return { plan, written, rowOfPerson: opts.apply && written.made > 0 ? await rowOfPerson(db, metro) : refs };
}

const list = (names: readonly string[]): string => (names.length === 0 ? "none" : names.join(", "));

export function report(plan: CityPlan): void {
  console.info(`  ${plan.city}: ${plan.rows_stored} rows; ${plan.serving.length} serve, ${plan.left.length} left, ${plan.at_record_end.length} on it when the record ends, ${plan.never_members} never sat on the council; writes ${plan.rows.length}`);
  if (!plan.alive) console.warn(`    the feed has stopped: its newest member began ${plan.newest_start}, and its record ends ${plan.record_ends}. Nobody is read as serving`);
  if (plan.at_record_end.length > 0) console.info(`    on the council when the record ends: ${list(plan.at_record_end.map((m) => m.name))}`);
  console.info(`    serve: ${list(plan.serving.map((m) => `${m.name} (${m.title})`))}`);
  console.info(`    start reading as serving: ${list(plan.starts)}; stop: ${list(plan.stops)}`);
  if (plan.not_yet.length > 0) console.info(`    not members yet: ${list(plan.not_yet.map((n) => `${n.full_name} from ${n.start}`))}`);
  for (const u of plan.unlisted) console.warn(`    a title that is no member's: "${u.title}" (person ${u.person})`);
  if (plan.left_without_row.length > 0) console.info(`    left, and have no row: ${list(plan.left_without_row)}`);
  for (const o of plan.other_office) console.warn(`    left whole, it carries another office's key: row ${o.id}${o.name ? ` (${o.name})` : ""}: ${o.keys.join(", ")}`);
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

export interface PlanFile { dry_run: boolean; day: string; undecided: Array<{ city: string; why: string }>; cities: CityPlan[] }

export async function askOfficeRecords(metro: Metro): Promise<LegistarOfficeRecord[]> {
  return new LegistarClient(metro.client).fetchOfficeRecords().catch((err: unknown) => { throw new CityUndecided(`${metro.name} did not answer: ${errMsg(err)}`); });
}

type Ask = (metro: Metro) => Promise<LegistarOfficeRecord[]>;

/** Every city; one that is undecided is recorded and the rest go on. A failed read or write of ours is not that: it throws. */
export async function runCouncilMembership(db: Db, metros: readonly Metro[], ask: Ask, opts: { apply: boolean; day: string }): Promise<{ result: PipelineResult; plan: PlanFile }> {
  const plan: PlanFile = { dry_run: !opts.apply, day: opts.day, undecided: [], cities: [] };
  const result: PipelineResult = { inserted: 0, updated: 0, failed: 0, estimatedMb: 0 };
  for (const metro of metros) {
    try {
      const run = await runCity(db, metro, await ask(metro), opts);
      report(run.plan);
      plan.cities.push(run.plan);
      result.inserted += run.written.made; result.updated += run.written.changed; result.failed += run.written.failed;
    } catch (err) {
      if (!(err instanceof CityUndecided)) throw err;
      console.warn(`  ✗ ${err.message}`);
      plan.undecided.push({ city: metro.name, why: err.message });
      result.failed++;
    }
  }
  result.metadata = {
    dry_run: plan.dry_run, day: plan.day, undecided: plan.undecided,
    cities: Object.fromEntries(plan.cities.map((c) => [c.city, {
      newest_start: c.newest_start, alive: c.alive, record_ends: c.record_ends, rows: c.rows_stored, serving: c.serving.length, left: c.left.length, at_record_end: c.at_record_end.map((m) => m.name),
      never_members: c.never_members, starts: c.starts, stops: c.stops, not_yet: c.not_yet.map((n) => n.full_name), unlisted: c.unlisted, left_without_row: c.left_without_row, other_office: c.other_office, writes: { make: c.rows.filter((r) => r.id === null).length, change: c.rows.filter((r) => r.id !== null).length },
    }])),
  };
  return { result, plan };
}

/**
 * Puts back what an applied run wrote, by its plan: each row gets its `before`
 * where it still reads the run's `after`; one written since is left and named by
 * its id. A row the run made is not deleted: it reads not active.
 */
export async function undoCouncilMembership(db: Db, plan: PlanFile, apply: boolean): Promise<PipelineResult> {
  if (plan.dry_run) throw new Error("the plan is a dry run's: it wrote nothing, and there is nothing to put back");
  const back: CouncilWrite[] = [], moved: string[] = [], metadata: Metadata = new Map();
  for (const city of plan.cities) {
    const metro = METRO_CLIENTS.find((m) => sourceOf(m) === city.source);
    if (!metro) throw new Error(`the plan names a city we do not read: ${city.source}`);
    const refs = await rowOfPerson(db, metro);
    const idOf = (r: CouncilWrite): string | undefined => r.id ?? refs.get(r.person);
    const stored = new Map((await rowsById(db, city.rows.flatMap((r) => idOf(r) ?? []))).map((r) => { metadata.set(r.id, r.metadata); return [r.id, valuesOf(r)]; }));
    for (const r of city.rows) {
      const id = idOf(r), row = id === undefined ? undefined : stored.get(id);
      const holds = (want: Partial<CouncilValues>): boolean => row !== undefined && (Object.keys(want) as Array<keyof CouncilValues>).every((k) => row[k] === want[k]);
      const want: Partial<CouncilValues> = r.before ?? { is_active: false, tier: "former" };
      if (holds(want)) continue;
      if (id === undefined || !holds(r.after)) moved.push(id ?? `person ${r.person}`);
      else back.push({ ...r, id, before: r.after, after: want });
    }
  }
  const done = apply ? await change(db, back, metadata) : { changed: 0, failed: 0 };
  return { inserted: 0, updated: done.changed, failed: done.failed, estimatedMb: 0, metadata: { dry_run: !apply, undo: true, to_put_back: back.length, moved_since: moved } };
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

export interface MembershipOptions { metro: string | undefined; dryRun: boolean; planFile: string | undefined; feed: string | undefined; undo: string | undefined }

/** What a run asks of outside itself, so a test can answer for it. */
export interface Outside { ask: Ask; startSync: typeof startSync; completeSync: typeof completeSync; failSync: typeof failSync }

export async function runCouncilMembershipPipeline(
  opts: Partial<MembershipOptions> = {}, db: Db = createAdminClient(), outside: Outside = { ask: askOfficeRecords, startSync, completeSync, failSync },
): Promise<PipelineResult> {
  console.info("\n=== City councils: who sits on them ===");
  const logId = await outside.startSync(PIPELINE);
  try {
    if (opts.undo !== undefined) {
      const result = await undoCouncilMembership(db, JSON.parse(readFileSync(opts.undo, "utf8")) as PlanFile, opts.dryRun !== true);
      await outside.completeSync(logId, result);
      console.info(`  ✓ Undo${opts.dryRun ? " (dry: nothing written)" : ""}: ${JSON.stringify(result)}`);
      return result;
    }
    const { on, why } = await applySwitch(db), apply = on && opts.dryRun !== true, { feed } = opts;
    console.info(`  ${apply ? "APPLY" : "DRY RUN"}: ${opts.dryRun ? "--dry-run" : why}`);
    const ask: Ask = feed === undefined ? outside.ask : async (m) => JSON.parse(readFileSync(join(feed, `${m.client}.json`), "utf8")) as LegistarOfficeRecord[];
    const { result, plan } = await runCouncilMembership(db, METRO_CLIENTS.filter((m) => opts.metro === undefined || m.client === opts.metro), ask, { apply, day: new Date().toISOString().slice(0, 10) });
    if (opts.planFile) writeFileSync(opts.planFile, JSON.stringify(plan, null, 1) + "\n");
    await outside.completeSync(logId, result);
    console.info(`  ✓ Done${apply ? "" : " (dry: nothing written)"}. Made: ${result.inserted}, changed: ${result.updated}, failed: ${result.failed}${plan.undecided.length > 0 ? `; undecided: ${plan.undecided.map((u) => u.city).join(", ")}` : ""}`);
    return result;
  } catch (err) {
    await outside.failSync(logId, errMsg(err));
    throw err;
  }
}
