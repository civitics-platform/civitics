/**
 * The largest contracts no file can check take USASpending's own total (cc-499).
 *
 * Where a contract's history is not whole in the run's files, the running total
 * stands and nothing can contradict it (./amount.ts). 1,000 awards hold 61 % of
 * those dollars. So before a contracts run writes, the largest of them are read
 * from USASpending's award record, one a second, and the row takes that figure:
 * `amount_basis` = `award_record`. An award that is not answered keeps the
 * running total, unchecked, as before.
 *
 * A STORED `award_record` row that a file of this run names again is read again
 * first, and does not count toward the number. Whatever the file prints, such a
 * row is only ever replaced by a new reading: not answered, it is left as it is
 * (writer.ts `left_record`). Which rows those are is kept in
 * `pipeline_state.usaspending_award_records`, because finding them in the table
 * would read all of it. Without the list they are still left, only not refreshed.
 *
 * THE FIGURES are kept in one file beside the folds: the stamp of the run's files
 * and the awards chosen, then a line an answer as it comes. A resumed run asks
 * for what is missing and nothing else. The file goes with the folds.
 */

import * as fs from "fs";
import * as path from "path";
import { awardTotal } from "./amount";
import type { AwardSum, ReducedRow } from "./reduce";
import { decideAward } from "./writer";

/** `--records`: how many a run reads for the first time. */
export const RECORD_AWARDS = 1_000;
/** So many without an answer in a row, and USASpending is refusing: stop asking. */
export const REFUSALS_IN_A_ROW = 20;
const REQUEST_GAP_MS = 1_000;
const BEAT_EVERY = 60;
const LOOKUP_KEYS = 1_000;

export interface FileAnswer {
  cents: number;
  /** The day of the line it comes from. */
  asOf:  string;
}

export interface Unchecked {
  /** Awards the run's files leave unchecked, at the newest line's running total. */
  unchecked: Map<string, FileAnswer>;
  /** Of `known`, the awards a file of the run names, with its newest day. */
  named:     Map<string, string>;
}

/**
 * An award is unchecked when no line of its newest day is checked. A delta often
 * holds one late modification of a contract whose whole history the Full has, so
 * the files are read twice: for the unchecked lines, then for what checks them.
 */
export async function readUnchecked(
  files: Array<() => AsyncIterable<ReducedRow>>,
  opts: { known: ReadonlySet<string>; agencyOf: (a: AwardSum) => string | undefined; wanted?: (key: string) => boolean },
): Promise<Unchecked> {
  const unchecked = new Map<string, FileAnswer>();
  const named = new Map<string, string>();
  for (const rows of files) {
    for await (const { key, award } of rows()) {
      if (opts.wanted && !opts.wanted(key)) continue;
      if (opts.known.has(key) && award.actionDate > (named.get(key) ?? "")) named.set(key, award.actionDate);
      const total = awardTotal("contracts", award);
      if (!total || total.checked || !award.recipient || !opts.agencyOf(award)) continue;
      if (award.actionDate >= (unchecked.get(key)?.asOf ?? "")) unchecked.set(key, { cents: total.cents, asOf: award.actionDate });
    }
  }
  for (const rows of files.length > 1 ? files : []) {
    for await (const { key, award } of rows()) {
      const found = unchecked.get(key);
      if (found && award.actionDate >= found.asOf && awardTotal("contracts", award)?.checked) unchecked.delete(key);
    }
  }
  for (const [key, { cents }] of unchecked) if (cents <= 0) unchecked.delete(key);
  return { unchecked, named };
}

/** What is stored for some awards: writer.ts reads the same two keys. */
export type StoredBasis = Map<string, { basis: string | null; asOf: string | null }>;

export interface Chosen {
  key:   string;
  /** What the files say; null for a stored record that is read again. */
  cents: number | null;
}

/**
 * The stored records to read again, then the `limit` largest unchecked awards
 * this run would write. An award it would leave (a later answer is stored, or it
 * is not stored under --only-stored) costs no request.
 */
export async function chooseRecords(
  found:  Unchecked,
  opts: { limit: number; onlyStored: boolean; stored: (keys: string[]) => Promise<StoredBasis> },
): Promise<Chosen[]> {
  const again = new Set<string>();
  const readAgain = (key: string, day: string, s: { basis: string | null; asOf: string | null } | undefined): boolean => {
    if (s?.basis !== "award_record") return false;
    if (day >= (s.asOf ?? "")) again.add(key);
    return true;
  };
  const known = [...found.named.keys()].sort();
  for (let i = 0; i < known.length; i += LOOKUP_KEYS) {
    const chunk = known.slice(i, i + LOOKUP_KEYS);
    const stored = await opts.stored(chunk);
    for (const key of chunk) readAgain(key, found.named.get(key)!, stored.get(key));
  }

  const first: Chosen[] = [];
  const ranked = [...found.unchecked].sort((a, b) => b[1].cents - a[1].cents || (a[0] < b[0] ? -1 : 1));
  for (let i = 0; i < ranked.length && first.length < opts.limit; i += LOOKUP_KEYS) {
    const chunk = ranked.slice(i, i + LOOKUP_KEYS);
    const stored = await opts.stored(chunk.map(([key]) => key));
    for (const [key, { cents, asOf }] of chunk) {
      if (again.has(key)) continue;
      const s = stored.get(key);
      if (readAgain(key, asOf, s) || first.length >= opts.limit) continue;
      const input = { amountCents: cents, amountBasis: "running_total" as const, checked: false, asOf };
      if (decideAward(s, input, opts.onlyStored) === "write") first.push({ key, cents });
    }
  }
  return [...[...again].sort().map((key) => ({ key, cents: null })), ...first];
}

// ---------------------------------------------------------------------------
// The figures, on disk
// ---------------------------------------------------------------------------

export interface RecordFile {
  chosen:  Chosen[];
  /** Answered: cents, or null where USASpending gave no total. */
  answers: Map<string, number | null>;
}

export const recordsPath = (dir: string): string => path.join(dir, "contracts.records.jsonl");

/** What an earlier invocation of the same run asked and was told, or null. */
export function readRecordFile(dir: string, stamp: string): RecordFile | null {
  let lines: string[];
  try {
    lines = fs.readFileSync(recordsPath(dir), "utf8").split("\n");
  } catch {
    return null;
  }
  try {
    const head = JSON.parse(lines[0]!) as { stamp: string; chosen: Chosen[] };
    if (head.stamp !== stamp) return null;
    const answers = new Map<string, number | null>();
    // The last piece is empty, or the half of a line a kill cut off.
    for (const line of lines.slice(1, -1)) {
      const [key, cents] = JSON.parse(line) as [string, number | null];
      answers.set(key, cents);
    }
    return { chosen: head.chosen, answers };
  } catch {
    return null;
  }
}

/** Written whole, so a half line at the end of the old one does not meet a new one. */
export function writeRecordFile(dir: string, stamp: string, file: RecordFile): void {
  const lines = [JSON.stringify({ stamp, chosen: file.chosen }), ...[...file.answers].map((a) => JSON.stringify(a))];
  fs.writeFileSync(recordsPath(dir), `${lines.join("\n")}\n`);
}

export function removeRecordFile(dir: string): void {
  try { fs.unlinkSync(recordsPath(dir)); } catch { /* not there */ }
}

export interface RecordsReading {
  /** Stored records a file names again, and the largest unchecked. */
  read_again:   number;
  first_time:   number;
  answered:     number;
  not_answered: number;
  /** Not asked: USASpending refused REFUSALS_IN_A_ROW in a row, or the dial stopped the run. */
  not_asked:    number;
  /** Of the first-time ones answered: the files' dollars, the record's, and how many differ by over 1 % and 5 %. */
  file_dollars:   number;
  record_dollars: number;
  off_1_pct:      number;
  off_5_pct:      number;
  /** The largest differences, in dollars. */
  largest_differences: Array<{ key: string; file: number; record: number }>;
}

/** Ask for every chosen award that has no answer yet. false from `goOn` stops it, with what it has kept. */
export async function askRecords(
  dir:  string,
  file: RecordFile,
  deps: {
    total:  (key: string) => Promise<number | null>;
    sleep:  (ms: number) => Promise<void>;
    goOn:   () => Promise<boolean>;
    nowMs?: () => number;
  },
): Promise<{ stopped: "refused" | "deadline" | null }> {
  const now = deps.nowMs ?? Date.now;
  const todo = file.chosen.filter((c) => !file.answers.has(c.key));
  let refused = 0;
  for (let i = 0; i < todo.length; i++) {
    if (i % BEAT_EVERY === 0 && !(await deps.goOn())) return { stopped: "deadline" };
    const t0 = now();
    const { key } = todo[i]!;
    const cents = await deps.total(key);
    file.answers.set(key, cents);
    fs.appendFileSync(recordsPath(dir), `${JSON.stringify([key, cents])}\n`);
    refused = cents === null ? refused + 1 : 0;
    if (refused >= REFUSALS_IN_A_ROW) return { stopped: "refused" };
    await deps.sleep(Math.max(0, REQUEST_GAP_MS - (now() - t0)));
  }
  return { stopped: null };
}

/** The totals the load takes, by award. */
export function figuresOf(file: RecordFile): Map<string, number> {
  return new Map([...file.answers].filter((a): a is [string, number] => a[1] !== null));
}

export function describeRecords(file: RecordFile): RecordsReading {
  const first = file.chosen.filter((c): c is { key: string; cents: number } => c.cents !== null);
  const pairs = first
    .map((c) => ({ key: c.key, file: c.cents, record: file.answers.get(c.key) }))
    .filter((p): p is { key: string; file: number; record: number } => typeof p.record === "number");
  const off = (share: number): number =>
    pairs.filter((p) => Math.abs(p.file - p.record) > share * Math.abs(p.record) + 1).length;
  const dollars = (cents: number): number => Math.round(cents / 100);
  const answers = [...file.answers.values()];
  return {
    read_again:   file.chosen.length - first.length,
    first_time:   first.length,
    answered:     answers.filter((a) => a !== null).length,
    not_answered: answers.filter((a) => a === null).length,
    not_asked:    file.chosen.length - answers.length,
    file_dollars:   dollars(pairs.reduce((s, p) => s + p.file, 0)),
    record_dollars: dollars(pairs.reduce((s, p) => s + p.record, 0)),
    off_1_pct:      off(0.01),
    off_5_pct:      off(0.05),
    largest_differences: pairs
      .sort((a, b) => Math.abs(b.file - b.record) - Math.abs(a.file - a.record))
      .slice(0, 50)
      .map((p) => ({ key: p.key, file: dollars(p.file), record: dollars(p.record) })),
  };
}
