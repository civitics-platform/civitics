/**
 * FIX-1487 (cc-375 T6) — the term-dates dry run. Writes nothing.
 *
 * Reads the two congress-legislators files (the tree's fetch and floors) and
 * every `officials` row carrying a bioguide, in one read-only transaction with
 * `statement_timeout` 30 s and no claim, and prints what the officials phase
 * would write (`../pipelines/congress/term-dates.ts`):
 *
 *   sitting   T3 over every ACTIVE row, by its role: the feed's run start, a
 *             Representative's run end, a senator's null end; a member the feed
 *             does not list, or lists with no term of the row's chamber, kept.
 *   departed  T5 over every INACTIVE row: the run's start and end, an end after
 *             today held back as null and named.
 *
 * The counts by class, the start shifts in bands, and every row whose dates
 * would change with before and after. `--out <tsv>` writes every row read —
 * changed or not — with its stored dates, so the file is also the way back: a
 * row is put back with one UPDATE of `term_start` / `term_end` to the file's
 * `*_before` cells (docs/OPERATIONS.md §Term dates).
 *
 * Run:
 *   pnpm --filter @civitics/data data:term-dates -- [--out <tsv>]
 *   pnpm --filter @civitics/data data:term-dates:prod -- [--out <tsv>]   (adds --allow-prod)
 */

import * as fs from "fs";
import * as path from "path";
import { Client } from "pg";
import { buildDbUrl } from "../lib/heavy-rebuild";
import { loadSenateKeyFeeds, type SenateKeyFeeds } from "../pipelines/congress/senate-key";
import {
  buildTermIndex,
  departedCounts,
  DEPARTED_CLASSES,
  isoDay,
  planDeparted,
  planSitting,
  rowLabel,
  shiftBand,
  sittingCounts,
  SITTING_CLASSES,
  TERM_FEEDS_TIMEOUT_MS,
  type DepartedEntry,
  type ShiftBand,
  type SittingEntry,
  type TermRow,
} from "../pipelines/congress/term-dates";
import { dbIdentity, isLocalIdentity } from "./promote-former-members";

export const PLAN_FORMAT = "term-dates/1";
const READ_STATEMENT_TIMEOUT = "30s";

export interface CliArgs {
  out: string | null;
  allowProd: boolean;
}

export function parseCliArgs(rawArgv: readonly string[]): CliArgs | { error: string } {
  // pnpm forwards the `--` that separates its own flags from the script's.
  const argv = rawArgv.filter((a) => a !== "--");
  for (const a of argv) {
    if (a.startsWith("--") && !["--out", "--allow-prod", "--dry-run"].includes(a)) return { error: `unknown flag ${a}` };
  }
  const i = argv.indexOf("--out");
  if (i === -1) return { out: null, allowProd: argv.includes("--allow-prod") };
  const v = argv[i + 1];
  if (!v || v.startsWith("--")) return { error: "--out needs a path" };
  return { out: v, allowProd: argv.includes("--allow-prod") };
}

/** Every bioguide row, with its two dates as text. One statement. */
export const ROWS_SQL = `
SELECT id::text, source_ids->>'congress_gov' AS bioguide, full_name, role_title, is_active,
       term_start::text AS term_start, term_end::text AS term_end
  FROM public.officials
 WHERE source_ids ? 'congress_gov'
 ORDER BY id`;

/** The read, inside one READ ONLY transaction under a 30 s bound. */
export async function readRows(c: Client): Promise<TermRow[]> {
  await c.query("BEGIN TRANSACTION READ ONLY");
  try {
    await c.query(`SET LOCAL statement_timeout = '${READ_STATEMENT_TIMEOUT}'`);
    const rows = (await c.query<TermRow>(ROWS_SQL)).rows;
    return rows.map((r) => ({ ...r, is_active: r.is_active === true }));
  } finally {
    await c.query("ROLLBACK");
  }
}

export interface Plan {
  today: string;
  sitting: SittingEntry[];
  departed: DepartedEntry[];
}

export function buildPlan(rows: readonly TermRow[], feeds: SenateKeyFeeds, today: string): Plan {
  const index = buildTermIndex(feeds);
  return { today, sitting: planSitting(rows, index), departed: planDeparted(rows, index, today) };
}

export const PLAN_COLUMNS = [
  "section", "class", "official_id", "bioguide", "name", "role_title", "is_active",
  "term_start_before", "term_end_before", "term_start_after", "term_end_after", "start_shift_days", "feed_end_held_back",
] as const;

const clean = (s: string | null | undefined): string => (s ?? "").replace(/[\t\r\n]+/g, " ");

function startShift(before: string | null, after: string | null): string {
  if (!before || !after || before === after) return before === after ? "0" : "";
  return String(Math.round((Date.parse(`${after}T00:00:00Z`) - Date.parse(`${before}T00:00:00Z`)) / 86_400_000));
}

type AnyEntry = (SittingEntry & { section: "sitting"; future_end?: null }) | (DepartedEntry & { section: "departed" });

function entries(plan: Plan): AnyEntry[] {
  return [
    ...plan.sitting.map((e) => ({ ...e, section: "sitting" as const })),
    ...plan.departed.map((e) => ({ ...e, section: "departed" as const })),
  ];
}

const isWrite = (e: AnyEntry): boolean => e.cls === "write" || e.cls === "write_future";

export function startBands(es: readonly AnyEntry[]): Record<ShiftBand, number> {
  const out: Record<ShiftBand, number> = { "0": 0, "1-7": 0, "8-31": 0, "32-365": 0, ">365": 0, set: 0, cleared: 0 };
  for (const e of es) if (isWrite(e)) out[shiftBand(e.row.term_start, e.term_start)] += 1;
  return out;
}

export interface PlanSummary {
  sitting: Record<string, number>;
  departed: Record<string, number>;
  sitting_starts_moved: number;
  sitting_ends_moved: number;
  sitting_start_bands: Record<ShiftBand, number>;
  departed_starts_moved: number;
  departed_ends_moved: number;
  departed_start_bands: Record<ShiftBand, number>;
}

export function summarize(plan: Plan): PlanSummary {
  const s = plan.sitting.map((e) => ({ ...e, section: "sitting" as const }));
  const d = plan.departed.map((e) => ({ ...e, section: "departed" as const }));
  const moved = (es: AnyEntry[], k: "term_start" | "term_end") => es.filter((e) => isWrite(e) && e.row[k] !== e[k]).length;
  return {
    sitting: sittingCounts(plan.sitting),
    departed: departedCounts(plan.departed),
    sitting_starts_moved: moved(s, "term_start"),
    sitting_ends_moved: moved(s, "term_end"),
    sitting_start_bands: startBands(s),
    departed_starts_moved: moved(d, "term_start"),
    departed_ends_moved: moved(d, "term_end"),
    departed_start_bands: startBands(d),
  };
}

export interface PlanHeader {
  db: string;
  built_at: string;
  today: string;
  current_last_modified: string | null;
  historical_last_modified: string | null;
}

export function renderPlan(header: PlanHeader, plan: Plan): string {
  const sum = summarize(plan);
  const lines = [
    "# FIX-1487 term dates — scripts/term-dates.ts (cc-375); a dry run: nothing was written",
    `# format: ${PLAN_FORMAT}`,
    ...Object.entries(header).map(([k, v]) => `# ${k}: ${v ?? ""}`),
    `# sitting: ${SITTING_CLASSES.map((c) => `${c}=${sum.sitting[c]}`).join(" ")}`,
    `# departed: ${DEPARTED_CLASSES.map((c) => `${c}=${sum.departed[c]}`).join(" ")}`,
    "# every row read is listed; a row is put back by setting term_start / term_end to its *_before cells",
    PLAN_COLUMNS.join("\t"),
  ];
  for (const e of entries(plan)) {
    const cells: Record<(typeof PLAN_COLUMNS)[number], string> = {
      section: e.section,
      class: e.cls,
      official_id: e.row.id,
      bioguide: e.row.bioguide,
      name: e.row.full_name ?? "",
      role_title: e.row.role_title ?? "",
      is_active: String(e.row.is_active),
      term_start_before: e.row.term_start ?? "",
      term_end_before: e.row.term_end ?? "",
      term_start_after: e.term_start ?? "",
      term_end_after: e.term_end ?? "",
      start_shift_days: startShift(e.row.term_start, e.term_start),
      feed_end_held_back: e.future_end ?? "",
    };
    lines.push(PLAN_COLUMNS.map((c) => clean(cells[c])).join("\t"));
  }
  return lines.join("\n") + "\n";
}

const fmt = (s: string | null): string => s ?? "null";

/** The plan as log lines: counts, bands, every changed row, every named row. */
export function planLines(plan: Plan): string[] {
  const sum = summarize(plan);
  const out: string[] = [];
  out.push(`  sitting (${plan.sitting.length} active rows): ${SITTING_CLASSES.map((c) => `${c} ${sum.sitting[c]}`).join(" · ")}`);
  out.push(`    starts moved ${sum.sitting_starts_moved}, ends moved ${sum.sitting_ends_moved}; start shift bands (days): ${Object.entries(sum.sitting_start_bands).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  out.push(`  departed (${plan.departed.length} inactive rows): ${DEPARTED_CLASSES.map((c) => `${c} ${sum.departed[c]}`).join(" · ")}`);
  out.push(`    starts moved ${sum.departed_starts_moved}, ends moved ${sum.departed_ends_moved}; start shift bands (days): ${Object.entries(sum.departed_start_bands).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  const named = entries(plan).filter((e) => !["write", "same"].includes(e.cls));
  if (named.length > 0) {
    out.push(`\n  named (kept as stored, or an end held back):`);
    for (const e of named) out.push(`    ${e.section.padEnd(8)} ${e.cls.padEnd(16)} ${rowLabel(e.row)} (${e.row.role_title ?? "?"}) ${fmt(e.row.term_start)} → ${fmt(e.row.term_end)}${e.future_end ? ` · feed end ${e.future_end}` : ""}`);
  }
  const held = plan.departed.filter((e) => e.cls === "same" && e.future_end);
  for (const e of held) out.push(`    departed same (end held back) ${rowLabel(e.row)} feed end ${e.future_end}`);
  out.push(`\n  rows whose dates change (before → after):`);
  for (const e of entries(plan).filter(isWrite)) {
    out.push(`    ${e.section.padEnd(8)} ${e.cls.padEnd(12)} ${rowLabel(e.row).padEnd(40)} ${(e.row.role_title ?? "?").padEnd(14)} ${fmt(e.row.term_start)} → ${fmt(e.row.term_end)}   ⇒   ${fmt(e.term_start)} → ${fmt(e.term_end)}`);
  }
  return out;
}

export interface DryRunDeps {
  feeds?: () => Promise<SenateKeyFeeds>;
  log?: (line: string) => void;
  now?: () => Date;
}

/** The dry run. Writes the plan file (with `--out`) and nothing else; returns the exit code. */
export async function runDryRun(args: CliArgs, c: Client, identity: string, deps: DryRunDeps = {}): Promise<number> {
  const log = deps.log ?? ((l: string) => console.info(l));
  const feeds = await (deps.feeds ?? (() => loadSenateKeyFeeds(AbortSignal.timeout(TERM_FEEDS_TIMEOUT_MS))))();
  for (const [k, f] of Object.entries(feeds) as Array<[string, SenateKeyFeeds["current"]]>) {
    log(`  ${k.padEnd(10)} ${f.listings.length} entries, Last-Modified ${f.ref.last_modified ?? "?"}`);
  }
  const rows = await readRows(c);
  const today = isoDay((deps.now ?? (() => new Date()))());
  log(`  officials rows with a bioguide: ${rows.length} (${rows.filter((r) => r.is_active).length} active, ${rows.filter((r) => !r.is_active).length} inactive); today ${today}`);
  const plan = buildPlan(rows, feeds, today);
  for (const l of planLines(plan)) log(l);
  if (args.out) {
    const header: PlanHeader = {
      db: identity,
      built_at: (deps.now ?? (() => new Date()))().toISOString(),
      today,
      current_last_modified: feeds.current.ref.last_modified,
      historical_last_modified: feeds.historical.ref.last_modified,
    };
    fs.writeFileSync(args.out, renderPlan(header, plan), "utf8");
    log(`\n  plan: ${path.resolve(args.out)} (${rows.length} rows; nothing was written to the database)`);
  } else {
    log(`\n  nothing was written to the database`);
  }
  return 0;
}

async function main(args: CliArgs): Promise<void> {
  const dsn = buildDbUrl();
  const identity = dbIdentity(dsn);
  const client = new Client({ connectionString: dsn });
  console.info(`# FIX-1487 — term dates (dry run)`);
  console.info(`  db: ${identity}`);
  await client.connect();
  try {
    const code = await runDryRun(args, client, identity);
    if (code !== 0) process.exitCode = code;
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
    console.error(`✗ ${identity} is not the local clone; pass --allow-prod (data:term-dates:prod) to run against it.`);
    process.exit(1);
  }
  main(parsed).catch((err) => {
    console.error("Fatal:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
