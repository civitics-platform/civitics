/**
 * FIX-1487 (cc-375 T5) — the officials phase's step after the reconcile step:
 * every inactive Senator or Representative row carrying a bioguide takes its
 * term dates from the congress-legislators feeds (`planDeparted`,
 * ./term-dates). A feed end after the run's day is not written (the end is
 * null and the row is named). Only a row whose dates differ is written, one
 * PK-keyed UPDATE each, so `updated_at` moves once; a second night writes 0.
 *
 * No feed, no write: a run whose feeds did not load skips the step and says so.
 * Non-fatal, like its neighbours: the caller catches a read failure.
 */

import { createAdminClient, selectAllKeyset, afterKey } from "@civitics/db";
import {
  departedCounts,
  departedWrites,
  NAMED_KEPT,
  planDeparted,
  rowLabel,
  type DepartedEntry,
  type DepartedResult,
  type TermIndex,
  type TermRow,
} from "./term-dates";

type Db = ReturnType<typeof createAdminClient>;

export interface DepartedStepOptions {
  db: Db;
  index: TermIndex | null;
  /** The run's day, YYYY-MM-DD (UTC). */
  today: string;
  /** Tests: the rows, instead of the read. */
  readRows?: () => Promise<TermRow[]>;
  /** Tests: one write; returns an error message or null. */
  writeRow?: (e: DepartedEntry) => Promise<string | null>;
  log?: (line: string) => void;
}

/** Every inactive bioguide row. Fail-loud, keyset-paged. */
export async function readDepartedRows(db: Db): Promise<TermRow[]> {
  const rows = await selectAllKeyset<
    { id: string; full_name: string | null; role_title: string | null; is_active: boolean | null; term_start: string | null; term_end: string | null; source_ids: unknown },
    string
  >(
    "term dates: inactive bioguide rows",
    (after, limit) =>
      afterKey(
        db
          .from("officials")
          .select("id, full_name, role_title, is_active, term_start, term_end, source_ids")
          .not("source_ids->>congress_gov", "is", null)
          .eq("is_active", false)
          .order("id")
          .limit(limit),
        "id",
        after,
      ),
    { key: (r) => r.id },
  );
  return rows.map((r) => ({
    id: r.id,
    bioguide: String((r.source_ids as Record<string, unknown> | null)?.["congress_gov"] ?? ""),
    full_name: r.full_name,
    role_title: r.role_title,
    is_active: r.is_active === true,
    term_start: r.term_start,
    term_end: r.term_end,
  }));
}

/** One row's two dates, keyed by id and still inactive (a row the main loop re-activated is not touched). */
export function writeDepartedRow(db: Db): (e: DepartedEntry) => Promise<string | null> {
  return async (e) => {
    const { error } = await db
      .from("officials")
      .update({ term_start: e.term_start, term_end: e.term_end })
      .eq("id", e.row.id)
      .eq("is_active", false);
    return error ? error.message : null;
  };
}

const names = (plan: readonly DepartedEntry[], pick: (e: DepartedEntry) => boolean, extra?: (e: DepartedEntry) => string): string[] =>
  plan.filter(pick).slice(0, NAMED_KEPT).map((e) => `${rowLabel(e.row)}${extra ? ` ${extra(e)}` : ""}`);

/** T5. Throws only on the read; a failed write is counted. */
export async function runDepartedTermDates(opts: DepartedStepOptions): Promise<DepartedResult> {
  const log = opts.log ?? ((l: string) => console.info(l));
  if (!opts.index) {
    const skipped: DepartedResult = {
      mode: "skipped", reason: "no feed this run", read: 0, counts: null, written: 0, write_failed: 0,
      future_end_held: [], not_in_feed: [], no_chamber_term: [],
    };
    log("  ⚠ FIX-1487: departed members' term dates skipped — no feed this run");
    return skipped;
  }
  const rows = await (opts.readRows ?? (() => readDepartedRows(opts.db)))();
  const plan = planDeparted(rows, opts.index, opts.today);
  const write = opts.writeRow ?? writeDepartedRow(opts.db);
  let written = 0;
  let failed = 0;
  for (const e of departedWrites(plan)) {
    const err = await write(e);
    if (err) {
      failed += 1;
      log(`    ✗ term dates ${rowLabel(e.row)}: ${err}`);
    } else {
      written += 1;
    }
  }
  const result: DepartedResult = {
    mode: "ran",
    reason: null,
    read: rows.length,
    counts: departedCounts(plan),
    written,
    write_failed: failed,
    future_end_held: names(plan, (e) => e.future_end !== null, (e) => `feed end ${e.future_end}`),
    not_in_feed: names(plan, (e) => e.cls === "not_in_feed"),
    no_chamber_term: names(plan, (e) => e.cls === "no_chamber_term"),
  };
  log(
    `  FIX-1487: departed members' term dates — ${rows.length} inactive rows read, ${written} written` +
      (failed ? `, ${failed} failed` : "") +
      ` (${result.counts!.same} already the feed's; ${result.counts!.not_in_feed} not in the feed; ` +
      `${result.counts!.no_chamber_term} with no term of their chamber; ${result.future_end_held.length} end(s) held back)`,
  );
  for (const n of [...result.future_end_held, ...result.not_in_feed, ...result.no_chamber_term]) log(`      named: ${n}`);
  return result;
}
