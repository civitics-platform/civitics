/**
 * Who serves in a state's legislature: whoever is on the state's own list, and
 * nobody else (cc-520). Runs in the nightly right after the bulk import, on the
 * files that import fetched. The import writes the people a list names; this
 * marks the rows it no longer does.
 *
 * membership-plan.ts says what a run writes: `is_active`, `tier` and
 * `metadata.left_list`, on rows with an OpenStates id, and nothing else.
 *
 * THE SWITCH. A run writes only when `pipeline_state` `state_legislators_apply`
 * reads exactly {"enabled": true}. Otherwise it is dry: it decides everything
 * and writes only its own data_sync_log row, which carries `metadata.dry_run`.
 * OPERATIONS §Who serves in a state legislature.
 *
 *   tsx src/pipelines/openstates-bulk/membership.ts [--dry-run] [--plan <file>] [--feed <folder>]
 *   tsx src/pipelines/openstates-bulk/membership.ts --undo <an applied run's plan> [--dry-run]
 *
 * By hand it asks for the lists itself, one request a state we hold rows of.
 * --feed reads kept files (<state>.csv) and asks for nothing.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterKey, createAdminClient, rowsOrThrow, selectAllKeyset } from "@civitics/db";
import { applySwitch } from "../legistar/council-membership";
import { completeSync, failSync, startSync, type PipelineResult } from "../sync-log";
import { chunk, errMsg } from "../utils";
import { planLegislators, type ChamberCount, type LegislatorsPlan, type LegislatorValues, type LegislatorWrite, type StoredLegislator } from "./membership-plan";
import { parseStateList, readStateList, type PersonRow } from "./state-list";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const PIPELINE = "state_legislators";
const LOOKUP_CHUNK = 200;
/** PostgREST updates at once, as the councils' pass has it. */
const WRITERS = 8;

export const APPLY_SWITCH_KEY = "state_legislators_apply";

/** A state's list, whole. Throws when there is none, and the state's rows stay as they are. */
export type Ask = (state: string) => Promise<ReadonlyArray<Pick<PersonRow, "id" | "current_chamber">>>;

// ---------------------------------------------------------------------------
// What is stored
// ---------------------------------------------------------------------------

const COLUMNS = "id, full_name, district_name, is_active, tier, source_ids, metadata";
interface Row { id: string; full_name: string; district_name: string | null; is_active: boolean; tier: string; source_ids: Record<string, unknown>; metadata: Record<string, unknown> }
type Metadata = Map<string, Record<string, unknown>>;

const textOf = (v: unknown): string | null => (typeof v === "string" ? v : null);
const valuesOf = (r: Row): LegislatorValues => ({ is_active: r.is_active, tier: r.tier, left_list: textOf(r.metadata["left_list"]) });

/** D: every row with an OpenStates id, and no other. A failed read throws. */
async function readLegislators(db: Db): Promise<Row[]> {
  return selectAllKeyset<Row, string>("state legislators", (after, limit) =>
    afterKey(db.from("officials").select(COLUMNS).not("source_ids->>openstates_id", "is", null).order("id").limit(limit), "id", after), { key: (r) => r.id });
}

// ---------------------------------------------------------------------------
// The writes
// ---------------------------------------------------------------------------

/** `left_list` is a key of `metadata`, absent for null; the rest of that column is kept. */
function columnsOf({ left_list, ...columns }: Partial<LegislatorValues>, metadata: Record<string, unknown>): Record<string, unknown> {
  if (left_list === undefined) return columns;
  const { left_list: _, ...rest } = metadata;
  return { ...columns, metadata: left_list === null ? rest : { ...rest, left_list } };
}

async function change(db: Db, rows: ReadonlyArray<Pick<LegislatorWrite, "id" | "after">>, metadata: Metadata): Promise<{ changed: number; failed: number }> {
  const done = { changed: 0, failed: 0 }, queue = [...rows];
  await Promise.all(Array.from({ length: WRITERS }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const { error } = await db.from("officials").update(columnsOf(r.after, metadata.get(r.id) ?? {})).eq("id", r.id);
      if (error) { console.warn(`  row ${r.id}: ${error.message}`); done.failed++; } else done.changed++;
    }
  }));
  return done;
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

export interface PlanFile extends LegislatorsPlan { dry_run: boolean; day: string; /** States we hold rows of and have no whole list of. */ not_read: Array<{ state: string; why: string }> }

const nameOf = (c: ChamberCount): string => `${c.state} ${c.chamber}`;

export async function runStateLegislators(db: Db, ask: Ask, opts: { apply: boolean; day: string }): Promise<{ result: PipelineResult; plan: PlanFile }> {
  const rows = await readLegislators(db), metadata: Metadata = new Map(rows.map((r) => [r.id, r.metadata]));
  const stored = rows.map((r): StoredLegislator => ({
    id: r.id, full_name: r.full_name, district_name: r.district_name, source_ids: r.source_ids, ...valuesOf(r),
    openstates_id: String(r.source_ids["openstates_id"]), state: textOf(r.metadata["state"]) ?? "", org_classification: textOf(r.metadata["org_classification"]) ?? "",
  }));

  const lists = new Map<string, Awaited<ReturnType<Ask>>>(), not_read: PlanFile["not_read"] = [];
  for (const state of [...new Set(stored.map((r) => r.state))].sort()) {
    try { lists.set(state, await ask(state)); } catch (err) { not_read.push({ state, why: errMsg(err) }); }
  }
  const plan: PlanFile = { dry_run: !opts.apply, day: opts.day, not_read, ...planLegislators({ day: opts.day, lists, stored }) };
  const done = opts.apply ? await change(db, plan.rows, metadata) : { changed: 0, failed: 0 };

  const n = (why: LegislatorWrite["why"]): number => plan.rows.filter((r) => r.why === why).length;
  return {
    plan,
    result: {
      inserted: 0, updated: done.changed, failed: done.failed, estimatedMb: 0,
      metadata: {
        dry_run: plan.dry_run, day: plan.day, rows: stored.length, states_read: lists.size, not_read,
        under_floor: plan.under_floor.map((c) => `${nameOf(c)}: ${c.listed} of ${c.seats ?? "?"}`), left: n("left"), back: n("back"),
        by_chamber: Object.fromEntries(plan.chambers.filter((c) => c.left + c.back > 0).map((c) => [nameOf(c), { left: c.left, back: c.back }])),
        other_office: plan.other_office,
      },
    },
  };
}

export function report(plan: PlanFile): void {
  const sum = (k: "seats" | "listed" | "serving" | "left" | "back"): number => plan.chambers.reduce((a, c) => a + (c[k] ?? 0), 0);
  console.info(`  ${plan.chambers.length} chambers, ${sum("seats")} seats: ${sum("listed")} on the lists, ${sum("serving")} of ours read as serving; ${sum("left")} left, ${sum("back")} back`);
  for (const c of plan.chambers.filter((x) => x.left + x.back > 0)) console.info(`    ${nameOf(c)}: ${c.left} left${c.back > 0 ? `, ${c.back} back` : ""} (${c.listed} on the list, ${c.seats ?? "?"} seats)`);
  for (const c of plan.under_floor) console.warn(`    ${nameOf(c)}: the list names ${c.listed} of ${c.seats ?? "?"} seats: left as it is`);
  for (const s of plan.not_read) console.warn(`    ${s.state}: no list (${s.why}): left as it is`);
  for (const o of plan.other_office) console.warn(`    left whole, another pass decides it: ${o.state} ${o.name}, row ${o.id}: ${o.keys.join(", ")}`);
}

/**
 * Puts back what an applied run wrote, by its plan: each row gets its `before`
 * where it still reads the run's `after`; one written since is left and named by
 * its id.
 */
export async function undoStateLegislators(db: Db, plan: PlanFile, apply: boolean): Promise<PipelineResult> {
  if (plan.dry_run) throw new Error("the plan is a dry run's: it wrote nothing, and there is nothing to put back");
  const stored = new Map<string, LegislatorValues>(), metadata: Metadata = new Map(), back: Array<Pick<LegislatorWrite, "id" | "after">> = [], moved: string[] = [];
  for (const ids of chunk(plan.rows.map((r) => r.id), LOOKUP_CHUNK)) {
    for (const r of rowsOrThrow<Row>(await db.from("officials").select(COLUMNS).in("id", ids), "state legislators to put back")) { stored.set(r.id, valuesOf(r)); metadata.set(r.id, r.metadata); }
  }
  for (const r of plan.rows) {
    const row = stored.get(r.id);
    const holds = (want: Partial<LegislatorValues>): boolean => row !== undefined && (Object.keys(want) as Array<keyof LegislatorValues>).every((k) => row[k] === want[k]);
    if (holds(r.before)) continue;
    if (holds(r.after)) back.push({ id: r.id, after: r.before }); else moved.push(r.id);
  }
  const done = apply ? await change(db, back, metadata) : { changed: 0, failed: 0 };
  return { inserted: 0, updated: done.changed, failed: done.failed, estimatedMb: 0, metadata: { dry_run: !apply, undo: true, to_put_back: back.length, moved_since: moved } };
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

export interface LegislatorsOptions { dryRun: boolean; planFile: string | undefined; feed: string | undefined; undo: string | undefined }

/** What a run asks of outside itself, so a test can answer for it. */
export interface Outside { ask: Ask; startSync: typeof startSync; completeSync: typeof completeSync; failSync: typeof failSync }
const OUTSIDE: Outside = { ask: async (state) => (await readStateList(state)).people, startSync, completeSync, failSync };

/** `lists`: what the bulk import of the same run read. Without it the run asks. */
export async function runStateLegislatorsPipeline(
  opts: Partial<LegislatorsOptions> & { lists?: ReadonlyMap<string, { people: PersonRow[] } | { why: string }> } = {}, db: Db = createAdminClient(), outside: Outside = OUTSIDE,
): Promise<PipelineResult> {
  console.info("\n=== State legislators: who has left their state's list ===");
  const logId = await outside.startSync(PIPELINE);
  try {
    if (opts.undo !== undefined) {
      const result = await undoStateLegislators(db, JSON.parse(readFileSync(opts.undo, "utf8")) as PlanFile, opts.dryRun !== true);
      await outside.completeSync(logId, result);
      console.info(`  ✓ Undo${opts.dryRun ? " (dry: nothing written)" : ""}: ${JSON.stringify(result)}`);
      return result;
    }
    const { on, why } = await applySwitch(db, APPLY_SWITCH_KEY), apply = on && opts.dryRun !== true, { feed, lists } = opts;
    console.info(`  ${apply ? "APPLY" : "DRY RUN"}: ${opts.dryRun ? "--dry-run" : why}`);
    const imported: Ask = async (state) => {
      const list = lists?.get(state);
      if (list === undefined || "why" in list) throw new Error(list?.why ?? "the import did not ask for it");
      return list.people;
    };
    const ask = lists !== undefined ? imported : feed !== undefined ? async (state: string) => parseStateList(readFileSync(join(feed, `${state.toLowerCase()}.csv`), "utf8")) : outside.ask;
    const { result, plan } = await runStateLegislators(db, ask, { apply, day: new Date().toISOString().slice(0, 10) });
    report(plan);
    if (opts.planFile) writeFileSync(opts.planFile, JSON.stringify(plan, null, 1) + "\n");
    await outside.completeSync(logId, result);
    console.info(`  ✓ Done${apply ? "" : " (dry: nothing written)"}. Planned: ${plan.rows.length}, changed: ${result.updated}, failed: ${result.failed}`);
    return result;
  } catch (err) {
    await outside.failSync(logId, errMsg(err));
    throw err;
  }
}

/** An unknown flag is an error: a mistyped --dry-run must not become an applied run. */
export function parseArgs(argv: readonly string[]): LegislatorsOptions | { error: string } {
  const out: LegislatorsOptions = { dryRun: false, planFile: undefined, feed: undefined, undo: undefined };
  const takes = { "--plan": "planFile", "--feed": "feed", "--undo": "undo" } as const;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--" || a === "--allow-prod") continue; // pnpm's own, and createAdminClient's guard, which the prod key carries
    if (a === "--dry-run") { out.dryRun = true; continue; }
    if (!(a in takes)) return { error: `unknown argument ${a}` };
    const value = argv[++i];
    if (!value || value.startsWith("--")) return { error: `${a} needs a value` };
    out[takes[a as keyof typeof takes]] = value;
  }
  if (out.undo !== undefined && (out.planFile ?? out.feed) !== undefined) return { error: "--undo reads one plan, and goes with --dry-run alone" };
  return out;
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(args.error);
    process.exitCode = 2;
  } else {
    // No process.exit(): right after a fetch it aborts node on Windows, and a run that wrote everything reads as failed (cc-474).
    runStateLegislatorsPipeline(args).catch((err) => {
      console.error("Pipeline failed:", err);
      process.exitCode = 1;
    });
  }
}
