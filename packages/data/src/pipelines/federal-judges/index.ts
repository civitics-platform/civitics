/**
 * Which federal judges serve, by the Federal Judicial Center's own list
 * (cc-507): the Supreme Court and the thirteen courts of appeals, and every
 * judge CourtListener has already brought. Runs weekly in the nightly, right
 * after CourtListener's pass, which brings the names and the opinions.
 *
 * rule.ts says where a judge stands on a day, plan.ts what a run writes,
 * source.ts reads the file. No judge is active for want of an end date: a row
 * that matches no judge of the Center's reads not active.
 *
 * THE SWITCH. The run writes only when `pipeline_state` `federal_judges_apply`
 * reads exactly {"enabled": true}. Otherwise it is dry: it reads and decides
 * everything and writes only its own data_sync_log row, which carries
 * `metadata.dry_run` and the plan's counts. OPERATIONS §Which federal judges serve.
 *
 *   tsx src/pipelines/federal-judges/index.ts [--dry-run] [--plan <file>] [--file <judges.csv>]
 *   tsx src/pipelines/federal-judges/index.ts --undo <an applied run's plan> [--dry-run]
 *
 * --file reads a kept copy of the Center's file and asks the site for nothing.
 */

import { isDeepStrictEqual } from "node:util";
import { readFileSync, writeFileSync } from "node:fs";
import { afterKey, createAdminClient, rowsOrThrow, selectAllKeyset } from "@civitics/db";
import { otherRows } from "../governors/same-person";
import { COURT_FULL_NAMES } from "../courtlistener/writer";
import { completeSync, failSync, startSync, type PipelineResult } from "../sync-log";
import { decide, OWN_SOURCE, type JudgesPlan, type RowValues, type RowWrite, type StoredJudge } from "./plan";
import { COURTS, holdsSeat, nameOf, standingOn, type Judge } from "./rule";
import { fetchJudges, latestEntry, readJudgesFile, type JudgesFile } from "./source";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

const PIPELINE = "federal_judges";

/** `pipeline_state` key: exactly {"enabled": true} lets the run write; no row, or any other value, is a dry run. */
export const APPLY_SWITCH_KEY = "federal_judges_apply";

/** Fails closed: a switch that cannot be read is off. */
export async function applySwitch(db: Db): Promise<{ on: boolean; why: string }> {
  const { data, error } = await db.from("pipeline_state").select("value").eq("key", APPLY_SWITCH_KEY).maybeSingle();
  if (error) return { on: false, why: `pipeline_state.${APPLY_SWITCH_KEY} could not be read: ${error.message}` };
  const on = isDeepStrictEqual(data?.value, { enabled: true });
  return { on, why: `pipeline_state.${APPLY_SWITCH_KEY} is ${data ? (on ? "on" : "not enabled") : "absent"}` };
}

/** I: a file cut short would say most of our judges have left. 4,098 judges and 9 justices on 2026-12-26. */
const MIN_JUDGES = 3500, MIN_JUSTICES = 7;

export function assertWhole(judges: readonly Judge[], day: string): void {
  const justices = judges.filter((j) => { const s = standingOn(j, day); return holdsSeat(s) && s?.service.court === COURTS["scotus"]!.name; }).length;
  if (judges.length < MIN_JUDGES || justices < MIN_JUSTICES) {
    throw new Error(`the judges file has ${judges.length} judges and ${justices} justices in active service, under ${MIN_JUDGES} and ${MIN_JUSTICES}: it is not whole, and nothing is decided`);
  }
}

// ---------------------------------------------------------------------------
// What is stored
// ---------------------------------------------------------------------------

const COLUMNS = "id, full_name, first_name, last_name, role_title, tier, is_active, term_start, term_end, governing_body_id, source_ids, metadata, created_at";

/** Oldest first. A failed read throws: read as empty, it would make every sitting judge again. */
async function storedJudges(db: Db): Promise<StoredJudge[]> {
  const rows = await selectAllKeyset<StoredJudge & { created_at: string }, string>("federal judges rows", (after, limit) =>
    afterKey(db.from("officials").select(COLUMNS)
      .or("source_ids->>courtlistener_person_id.not.is.null,source_ids->>fjc_nid.not.is.null").order("id").limit(limit), "id", after), { key: (r) => r.id });
  return rows.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id)).map(({ created_at: _, ...r }) => r);
}

/** Our body for each court, the oldest of its name, as CourtListener's pass takes it; and the jurisdiction they are in. */
async function courtBodies(db: Db): Promise<{ bodies: Map<string, string>; federalId: string }> {
  const rows = rowsOrThrow(await db.from("governing_bodies").select("id, name, jurisdiction_id").eq("type", "judicial")
    .in("name", Object.values(COURT_FULL_NAMES)).order("created_at").order("id"), "federal judges courts") as unknown as Array<{ id: string; name: string; jurisdiction_id: string }>;
  const bodies = new Map(Object.keys(COURTS).flatMap((id) => { const b = rows.find((r) => r.name === COURT_FULL_NAMES[id]); return b ? [[id, b.id] as const] : []; }));
  const scotus = rows.find((r) => r.id === bodies.get("scotus"));
  if (!scotus) throw new Error("federal judges courts: no body for the Supreme Court is stored, and it gives a made row its jurisdiction");
  return { bodies, federalId: scotus.jurisdiction_id };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

interface Written { made: number; changed: number; failed: number }

async function writeAll(db: Db, rows: readonly RowWrite[], federalId: string): Promise<Written> {
  const done: Written = { made: 0, changed: 0, failed: 0 };
  for (const r of rows) {
    const { error } = r.id !== null
      ? await db.from("officials").update(r.after).eq("id", r.id)
      : await db.from("officials").insert({ ...r.after, jurisdiction_id: federalId });
    if (error) { console.warn(`  ${r.name} (${r.id ?? r.nid}): ${error.message}`); done.failed++; }
    else if (r.id !== null) done.changed++;
    else done.made++;
  }
  return done;
}

export interface SameName { made: string; nid: string; rows: Array<{ id: string; full_name: string; role_title: string; state: string | null; source: string | null; tier: string; is_active: boolean }> }

/** Any other row under a made judge's name: for the person linker's reader. Nothing is joined. */
async function sameNames(db: Db, plan: JudgesPlan, judges: readonly Judge[]): Promise<SameName[]> {
  const people = plan.made.map((m) => {
    const j = judges.find((x) => x.nid === m.nid)!, middle = j.middle.replace(/\./g, "");
    return { ...m, names: [...new Set([nameOf(j), nameOf({ ...j, suffix: "" }), `${j.first} ${j.last}`, ...(middle === "" ? [] : [`${j.first} ${middle[0]}. ${j.last}`, `${j.first} ${middle[0]} ${j.last}`])])] };
  });
  const rows = await otherRows(db, { qids: [], bioguides: [], fecs: [], names: people.flatMap((p) => p.names) }, OWN_SOURCE, "federal judges");
  return people.flatMap((p) => {
    const lower = p.names.map((n) => n.toLowerCase());
    const same = rows.filter((r) => lower.includes(r.full_name.trim().toLowerCase())).map(({ source_ids: _, ...r }) => r);
    return same.length === 0 ? [] : [{ made: p.name, nid: p.nid, rows: same }];
  });
}

export interface PlanFile extends JudgesPlan { dry_run: boolean; day: string; source: Record<string, unknown>; counts: Record<string, unknown>; same_name: SameName[] }

/** Gather, decide, and write when `apply`. Its result's metadata is the sync row's. */
export async function runFederalJudges(db: Db, opts: { apply: boolean; day: string }, file: JudgesFile): Promise<{ result: PipelineResult; plan: PlanFile }> {
  const { apply, day } = opts, { judges } = file;
  assertWhole(judges, day);
  const stored = await storedJudges(db);
  const { bodies, federalId } = await courtBodies(db);
  const plan = decide({ day, judges, stored, bodies });
  const same_name = await sameNames(db, plan, judges);
  const done = apply ? await writeAll(db, plan.rows, federalId) : { made: 0, changed: 0, failed: 0 };

  const source = { from: file.from, dated: file.dated, latest_entry: latestEntry(judges, day), judges: judges.length };
  const counts = {
    rows: stored.length, matched: plan.matched, unmatched: plan.unmatched.length, unmatched_active: plan.unmatched.filter((u) => u.was_active).length,
    linked: stored.filter((r) => r.source_ids["fjc_jid"] !== undefined).length, standing: plan.standing, stops: plan.stops.length, made: plan.made.length,
    nid_gone: plan.nid_gone.length, duplicates: plan.duplicates.length, link_differs: plan.link_differs.length, same_name: same_name.length,
    writes: { make: plan.rows.filter((r) => r.id === null).length, change: plan.rows.filter((r) => r.id !== null).length },
  };
  const result: PipelineResult = {
    inserted: done.made, updated: done.changed, failed: done.failed, estimatedMb: 0,
    metadata: {
      dry_run: !apply, day, source, plan: counts, courts: plan.courts, made: plan.made.map((m) => `${m.name}: ${m.title}, ${m.court}`),
      unmatched: plan.unmatched.map((u) => `${u.name} (${u.courtlistener}): ${u.why}`), nid_gone: plan.nid_gone, duplicates: plan.duplicates, link_differs: plan.link_differs,
    },
  };
  return { result, plan: { dry_run: !apply, day, source, counts, ...plan, same_name } };
}

// ---------------------------------------------------------------------------
// The way back
// ---------------------------------------------------------------------------

/**
 * Puts back what an applied run wrote, by its plan: a changed row gets its
 * `before` where it still reads the run's `after`, and a row written since is
 * left and named. A row the run made is not deleted: it reads not active.
 */
export async function undoFederalJudges(db: Db, plan: Pick<PlanFile, "dry_run" | "rows">, apply: boolean): Promise<PipelineResult> {
  if (plan.dry_run) throw new Error("the plan is a dry run's: it wrote nothing, and there is nothing to put back");
  const stored = await storedJudges(db);
  const moved: string[] = [], back: RowWrite[] = [];
  for (const r of plan.rows) {
    const row = stored.find((s) => (r.id !== null ? s.id === r.id : s.source_ids["fjc_nid"] === r.nid && s.metadata["source"] === OWN_SOURCE));
    const holds = (want: Partial<RowValues>): boolean => row !== undefined && (Object.keys(want) as Array<keyof RowValues>).every((k) => isDeepStrictEqual(row[k], want[k]));
    const want: Partial<RowValues> = r.before ?? { is_active: false, tier: "former" };
    if (holds(want)) continue;
    if (row === undefined || !holds(r.after)) moved.push(`${r.name} (${r.id ?? r.nid})`);
    else back.push({ ...r, id: row.id, before: r.after, after: want });
  }
  const done = apply ? await writeAll(db, back, "") : { made: 0, changed: 0, failed: 0 };
  return { inserted: 0, updated: done.changed, failed: done.failed, estimatedMb: 0, metadata: { dry_run: !apply, undo: true, to_put_back: back.length, moved_since: moved } };
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

export interface RunOptions { dryRun: boolean; planFile: string | undefined; file: string | undefined; undo: string | undefined }

/** An unknown flag is an error: a mistyped --dry-run must not become an applied run. */
export function parseArgs(argv: readonly string[]): RunOptions | { error: string } {
  const out: RunOptions = { dryRun: false, planFile: undefined, file: undefined, undo: undefined };
  const takes = { "--plan": "planFile", "--file": "file", "--undo": "undo" } as const;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--" || a === "--allow-prod") continue; // pnpm's own, and createAdminClient's guard, which the prod key carries
    if (a === "--dry-run") { out.dryRun = true; continue; }
    if (!(a in takes)) return { error: `unknown argument ${a}` };
    const value = argv[++i];
    if (!value || value.startsWith("--")) return { error: `${a} needs a file` };
    out[takes[a as keyof typeof takes]] = value;
  }
  if (out.undo !== undefined && (out.planFile ?? out.file) !== undefined) return { error: "--undo reads one plan, and goes with --dry-run alone" };
  return out;
}

/** What a run asks of outside itself, so a test can answer for it. */
export interface Outside { fetchJudges: typeof fetchJudges; startSync: typeof startSync; completeSync: typeof completeSync; failSync: typeof failSync }

export async function runFederalJudgesPipeline(
  opts: Partial<RunOptions> = {}, db: Db = createAdminClient(), outside: Outside = { fetchJudges, startSync, completeSync, failSync },
): Promise<PipelineResult> {
  console.info("\n=== Federal judges pipeline ===");
  const logId = await outside.startSync(PIPELINE);
  try {
    if (opts.undo !== undefined) {
      const result = await undoFederalJudges(db, JSON.parse(readFileSync(opts.undo, "utf8")) as PlanFile, opts.dryRun !== true);
      await outside.completeSync(logId, result);
      console.info(`  ✓ Undo${opts.dryRun ? " (dry: nothing written)" : ""}: ${JSON.stringify(result)}`);
      return result;
    }
    const { on, why } = await applySwitch(db);
    const apply = on && opts.dryRun !== true;
    console.info(`  ${apply ? "APPLY" : "DRY RUN"}: ${opts.dryRun ? "--dry-run" : why}`);

    const file = opts.file === undefined ? await outside.fetchJudges() : readJudgesFile(opts.file);
    const { result, plan } = await runFederalJudges(db, { apply, day: new Date().toISOString().slice(0, 10) }, file);
    if (opts.planFile) writeFileSync(opts.planFile, JSON.stringify(plan, null, 1) + "\n");

    await outside.completeSync(logId, result);
    console.info(`  the Center's file: ${JSON.stringify(plan.source)}`);
    console.info(`  plan: ${JSON.stringify(plan.counts)}`);
    console.info(`  in active service, of the seats (senior; read active before): ${plan.courts.map((c) => `${c.court.replace(/^U\.S\. Court of Appeals for the /, "")} ${c.active}/${c.seats} (${c.senior}; ${c.stored_active_before})`).join(", ")}`);
    for (const u of plan.unmatched) console.warn(`  matches nobody, not active: ${u.name} (${u.courtlistener}, ${u.id}): ${u.why}`);
    console.info(`  ✓ Done${apply ? "" : " (dry: nothing written)"}. Made: ${result.inserted}, changed: ${result.updated}, failed: ${result.failed}`);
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
    runFederalJudgesPipeline(args).catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
  }
}
