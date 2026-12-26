/**
 * The governors: who holds each state's governorship today, by Wikidata's
 * office holders, each on an officials row of their own (FIX-1551). The fifty
 * states, the District (its mayor) and the five territories. Runs daily in the
 * nightly.
 *
 * rule.ts says who is governor on a day, plan.ts what a run writes, wikidata.ts
 * asks. A row of another source is never written, linked or taken.
 *
 * A CHANGE TAKES TWO DAYS. A stored governor is replaced or ended only when the
 * last completed run of an earlier day said the same, by its log row's `answers`;
 * until then the change is `held`. A governor-elect listed beforehand waits for
 * nothing on their day.
 *
 * WHO IS NEXT. When Wikidata lists someone to come on two days, the office's row
 * keeps them in `metadata.next_holder` until their day, and the state's page
 * prints it (cc-491).
 *
 * THE SWITCH. The run writes only when `pipeline_state` `governors_apply` reads
 * exactly {"enabled": true}. Otherwise it is dry: it reads and decides
 * everything and writes only its own data_sync_log row, which carries
 * `metadata.dry_run` and the plan's counts. OPERATIONS §Who is a state's governor.
 *
 *   tsx src/pipelines/governors/index.ts [--dry-run] [--plan <file>] [--as-of <day>]
 *
 * --as-of decides as if the run's day were that day, and is always dry.
 */

import { isDeepStrictEqual } from "node:util";
import { writeFileSync } from "node:fs";
import { createAdminClient, rowsOrThrow } from "@civitics/db";
import { slugifyGoverningBodies } from "../../lib/slugify-governing-bodies";
import { sparql } from "../agency-leadership/wikidata";
import { completeSync, failSync, startSync, type PipelineResult } from "../sync-log";
import { OWN_SOURCE, PLANNED, decide, namesOf, type Earlier, type GovernorsPlan, type Jurisdiction, type RowWrite, type StoredGovernor, type StoredOffice } from "./plan";
import { comingAfter, dayAnswer, governorOn, type DayAnswer } from "./rule";
import { otherRows } from "./same-person";
import { WikidataGovernors, type GovernorSource, type StateAnswer } from "./wikidata";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const PIPELINE = "governors";

/** `pipeline_state` key: exactly {"enabled": true} lets the run write; no row, or any other value, is a dry run. */
export const APPLY_SWITCH_KEY = "governors_apply";

/** Fails closed: a switch that cannot be read is off. */
export async function applySwitch(db: Db): Promise<{ on: boolean; why: string }> {
  const { data, error } = await db.from("pipeline_state").select("value").eq("key", APPLY_SWITCH_KEY).maybeSingle();
  if (error) return { on: false, why: `pipeline_state.${APPLY_SWITCH_KEY} could not be read: ${error.message}` };
  const on = isDeepStrictEqual(data?.value, { enabled: true });
  return { on, why: `pipeline_state.${APPLY_SWITCH_KEY} is ${data ? (on ? "on" : "not enabled") : "absent"}` };
}

// ---------------------------------------------------------------------------
// What is stored
// ---------------------------------------------------------------------------

const STATE_LEVEL = ["state", "federal_district", "unincorporated_territory"];

async function jurisdictionsOf(db: Db): Promise<Jurisdiction[]> {
  return rowsOrThrow(await db.from("jurisdictions").select("id, short_name, name")
    .in("type", STATE_LEVEL).eq("is_synthetic", false).eq("is_active", true).order("short_name"), "governors jurisdictions") as unknown as Jurisdiction[];
}

/** G and H: every match, oldest first. A failed read throws: read as empty, it would insert them all again. */
async function officesIn(db: Db, ids: string[]): Promise<StoredOffice[]> {
  return rowsOrThrow(await db.from("governing_bodies").select("id, jurisdiction_id, metadata")
    .eq("type", "executive").in("jurisdiction_id", ids).order("created_at").order("id"), "governors offices") as unknown as StoredOffice[];
}

const ROW_COLUMNS = "id, jurisdiction_id, full_name, last_name, role_title, party, tier, governing_body_id, is_active, term_start, term_end, source_ids";
const PAGE = 1000;

async function ownRows(db: Db): Promise<StoredGovernor[]> {
  const rows = rowsOrThrow(await db.from("officials").select(ROW_COLUMNS)
    .eq("metadata->>source", OWN_SOURCE).order("created_at").order("id").limit(PAGE), "governors own rows") as unknown as Array<
    Omit<StoredGovernor, "qid"> & { source_ids: { wikidata_id?: string } | null }>;
  if (rows.length === PAGE) throw new Error(`governors own rows: the read filled its page of ${PAGE}`);
  return rows.flatMap(({ source_ids, ...r }) => (source_ids?.wikidata_id ? [{ ...r, qid: source_ids.wikidata_id }] : []));
}

/**
 * cc-482 F: the last completed run of an earlier day (UTC), dry or applied. A
 * run as of another day answered for that day and not its own, so it does not
 * count. When the log cannot be read every change is held.
 */
async function earlierAnswers(db: Db, today: string): Promise<Earlier> {
  const { data, error } = await db.from("data_sync_log").select("started_at, metadata")
    .eq("pipeline", PIPELINE).eq("status", "complete").is("metadata->>as_of", null).lt("started_at", `${today}T00:00:00Z`)
    .order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (error || !data) return { day: null, why: error ? `the log could not be read: ${error.message}` : "no completed run on an earlier day", answers: {} };
  const answers = (data.metadata as { answers?: Record<string, DayAnswer> } | null)?.answers ?? {};
  return { day: new Date(data.started_at).toISOString().slice(0, 10), why: null, answers };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

interface Written { offices_inserted: number; next_holders: number; rows_inserted: number; rows_updated: number; failed: number }

async function writeAll(db: Db, plan: GovernorsPlan, done: Written): Promise<void> {
  const made = new Map<string, string>(); // the state → the office this run inserted
  const failed = (what: string, message: string | undefined): void => { console.warn(`  ${what}: ${message}`); done.failed++; };
  for (const o of plan.offices) {
    const { data, error } = await db.from("governing_bodies")
      .insert({ jurisdiction_id: o.jurisdiction_id, type: "executive", name: o.name, is_active: true, ...(o.next_holder === null ? {} : { metadata: { next_holder: o.next_holder } }) }).select("id").single();
    if (error || !data?.id) { failed(`${o.state} office insert`, error?.message); continue; }
    made.set(o.state, data.id as string);
    done.offices_inserted++;
  }
  for (const n of plan.next) {
    const { error } = await db.from("governing_bodies").update({ metadata: n.metadata }).eq("id", n.office_id);
    if (error) failed(`${n.state} next holder`, error.message);
    else done.next_holders++;
  }
  const real = (r: RowWrite): Record<string, unknown> | null => {
    const body = r.after.governing_body_id;
    if (!body?.startsWith(PLANNED)) return r.after;
    const id = made.get(r.state);
    return id === undefined ? null : { ...r.after, governing_body_id: id };
  };
  for (const r of plan.rows) {
    const values = real(r);
    if (values === null) { failed(`${r.state} ${r.name}`, "not written: the office was not inserted"); continue; }
    const { error } = r.id !== null
      ? await db.from("officials").update(values).eq("id", r.id)
      : await db.from("officials").insert({ ...values, jurisdiction_id: r.jurisdiction_id, source_ids: { wikidata_id: r.qid }, metadata: { source: OWN_SOURCE } });
    if (error) failed(`${r.state} ${r.name}`, error.message);
    else if (r.id !== null) done.rows_updated++;
    else done.rows_inserted++;
  }
  // Every pipeline that inserts a body fills its slug (lib/slugify-governing-bodies).
  if (done.offices_inserted > 0) await slugifyGoverningBodies(db);
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/** Wikidata answered for no jurisdiction: nothing is decided, and nobody has left office. */
export class WikidataSilent extends Error {}

const heldLine = (h: GovernorsPlan["held"][number]): string =>
  `${h.state}: ${h.stored.join(" and ")} is stored, Wikidata now has ${h.now === null ? "nobody" : `${h.now.name} (${h.now.qid}) since ${h.now.since}`}; ${h.earlier}`;

export interface PlanFile extends GovernorsPlan { dry_run: boolean; today: string; as_of: boolean; counts: Record<string, unknown> }

/** Gather, decide, and write when `apply`. Its result's metadata is the sync row's. */
export async function runGovernors(
  db: Db, opts: { apply: boolean; today: string; asOf?: boolean }, source: GovernorSource,
): Promise<{ result: PipelineResult; plan: PlanFile }> {
  const { apply, today, asOf = false } = opts;
  if (apply && asOf) throw new Error("a run as of another day never writes");
  const jurisdictions = await jurisdictionsOf(db);
  const offices = await officesIn(db, jurisdictions.map((j) => j.id));
  const stored = await ownRows(db);
  const earlier = await earlierAnswers(db, today);

  const answers = await source.states(jurisdictions.map((j) => j.short_name));
  const read = [...answers.values()].flatMap((a: StateAnswer) => a.holders ?? []);
  if (read.length === 0) throw new WikidataSilent(`Wikidata gave no governor for any of ${jurisdictions.length} jurisdictions: nothing is decided`);

  const governors = [...answers.values()].flatMap((a) => governorOn(a.holders ?? [], today).governor ?? []);
  const next = [...answers.values()].flatMap((a) => comingAfter(a.holders ?? [], today));
  const people = await source.people([...new Set([...governors, ...next].map((h) => h.qid))]);
  const facts = governors.flatMap((h) => people.get(h.qid) ?? []);
  const others = await otherRows(db, {
    qids: governors.map((h) => h.qid), bioguides: facts.flatMap((p) => p.bioguides), fecs: facts.flatMap((p) => p.fecs),
    names: [...new Set(governors.flatMap((h) => (h.name === null ? [] : namesOf(h.name))))],
  }, OWN_SOURCE);

  const plan = decide({ today, jurisdictions, answers, people, offices, stored, others, earlier });
  const done: Written = { offices_inserted: 0, next_holders: 0, rows_inserted: 0, rows_updated: 0, failed: plan.unread.length };
  if (apply) await writeAll(db, plan, done);

  const rowsWhere = (f: (r: RowWrite) => boolean): number => plan.rows.filter(f).length;
  const counts = {
    jurisdictions: jurisdictions.length, governors: plan.governors.length, nobody: plan.nobody.length, unread: plan.unread.length, held: plan.held.length,
    statements: { read: read.length, no_start: read.filter((h) => h.start === null).length, deprecated: read.filter((h) => h.rank === "deprecated").length },
    two_in_force: plan.two_in_force.length, two_parties: plan.two_parties.length, coming: plan.coming.length,
    checks: { person: plan.checks.filter((c) => c.differ === "person").length, day: plan.checks.filter((c) => c.differ === "day").length, unanswered: plan.unchecked.length },
    offices_to_insert: plan.offices.length,
    next_holder: { write: plan.next.filter((n) => n.after !== null).length, remove: plan.next.filter((n) => n.after === null).length },
    rows: { insert: rowsWhere((r) => r.id === null), change: rowsWhere((r) => r.why === "changed"), end: rowsWhere((r) => r.why.startsWith("ended")) },
    end_unknown: plan.end_unknown.length,
    same_person: { by_id: plan.same_person.filter((s) => s.by_id.length > 0).length, by_name_alone: plan.same_person.filter((s) => s.by_id.length === 0).length },
    duplicates: { rows: plan.duplicates.rows.length, offices: plan.duplicates.offices.length }, wikidata_requests: source.asked,
  };
  const when = (h: { name: string | null; since: string } | null): string => (h === null ? "nobody" : `${h.name} since ${h.since}`);
  const result: PipelineResult = {
    inserted: done.offices_inserted + done.rows_inserted, updated: done.rows_updated + done.next_holders, failed: done.failed, estimatedMb: 0,
    metadata: {
      dry_run: !apply, ...(asOf ? { as_of: today } : {}), plan: counts,
      nobody: plan.nobody, unread: plan.unread, held: plan.held.map(heldLine), end_unknown: plan.end_unknown, unchecked: plan.unchecked,
      two_in_force: plan.two_in_force.map((t) => `${t.state}: ${t.holders.map(when).join("; ")}`),
      two_parties: plan.two_parties.map((t) => `${t.state} ${t.name}: ${t.parties.join(", ")}`),
      page_differs: plan.checks.map((c) => `${c.state}: the office ${when(c.office)}, the page ${when(c.page)}`),
      coming: plan.coming.map((c) => `${c.state} ${c.name} ${c.starts}`),
      next_holder: plan.next.map((n) => `${n.state} ${n.after === null ? "none" : `${n.after.name} ${n.after.starts}`}`),
      earlier_day: earlier.day, answers: Object.fromEntries([...answers].flatMap(([s, a]) => (a.holders === null ? [] : [[s, dayAnswer(a.holders, today)]]))),
      ...(apply ? { written: { offices_inserted: done.offices_inserted, next_holders: done.next_holders, rows_inserted: done.rows_inserted, rows_updated: done.rows_updated } } : {}),
    },
  };
  return { result, plan: { dry_run: !apply, today, as_of: asOf, counts, ...plan } };
}

export interface RunOptions { dryRun: boolean; planFile: string | undefined; asOf: string | undefined }

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** An unknown flag is an error: a mistyped --dry-run must not become an applied run. */
export function parseArgs(argv: readonly string[]): RunOptions | { error: string } {
  const out: RunOptions = { dryRun: false, planFile: undefined, asOf: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--" || a === "--allow-prod") continue; // pnpm's own, and createAdminClient's guard, which the prod key carries
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--plan" || a === "--as-of") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) return { error: `${a} needs a ${a === "--plan" ? "file" : "day"}` };
      if (a === "--plan") out.planFile = value;
      else if (!DAY.test(value) || Number.isNaN(Date.parse(value))) return { error: `--as-of ${value} is not a day, YYYY-MM-DD` };
      else out.asOf = value;
    } else return { error: `unknown argument ${a}` };
  }
  return out;
}

/** What a run asks of outside itself, so a test can answer for it. */
export interface Outside { source: GovernorSource; startSync: typeof startSync; completeSync: typeof completeSync; failSync: typeof failSync }

export async function runGovernorsPipeline(
  opts: Partial<RunOptions> = {}, db: Db = createAdminClient(),
  outside: Outside = { source: new WikidataGovernors(sparql), startSync, completeSync, failSync },
): Promise<PipelineResult> {
  console.info("\n=== Governors pipeline ===");
  const logId = await outside.startSync(PIPELINE);
  try {
    const { on, why } = await applySwitch(db);
    const apply = on && opts.dryRun !== true && opts.asOf === undefined;
    console.info(`  ${apply ? "APPLY" : "DRY RUN"}: ${opts.asOf ? `--as-of ${opts.asOf}` : opts.dryRun ? "--dry-run" : why}`);

    const { result, plan } = await runGovernors(db, { apply, today: opts.asOf ?? new Date().toISOString().slice(0, 10), asOf: opts.asOf !== undefined }, outside.source);
    if (opts.planFile) writeFileSync(opts.planFile, JSON.stringify(plan, null, 1) + "\n");

    await outside.completeSync(logId, result);
    console.info(`  plan: ${JSON.stringify(plan.counts)}`);
    for (const u of plan.unread) console.warn(`  ${u.state}: not decided, its rows left as they are: ${u.why}`);
    for (const h of plan.held) console.warn(`  held for a second day's run: ${heldLine(h)}`);
    console.info(`  ✓ Done${apply ? "" : " (dry: nothing written)"}. Inserted: ${result.inserted}, updated: ${result.updated}, failed: ${result.failed}`);
    return result;
  } catch (err) {
    await outside.failSync(logId, err instanceof Error ? err.message : String(err));
    throw err;
  }
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exitCode = 2;
  } else {
    // No process.exit(): right after a fetch it aborts node on Windows, and a run that wrote everything reads as failed (cc-474).
    runGovernorsPipeline(args).catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
  }
}
