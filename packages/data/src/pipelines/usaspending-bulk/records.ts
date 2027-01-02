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
 * BESIDE THEM, counted apart (cc-503): a contract booked under two transaction
 * numbers or more prints one number's total, so the file ranks it far too low.
 * One prints $125M and is worth $3,093M. Up to SPLIT_AWARDS of those are read too.
 *
 * A RECORD THAT IS PLAINLY SHORT IS REFUSED (cc-503, `plainlyShort`). USASpending
 * adds up the transactions it holds, and for some awards it holds few: little from
 * before late 1999, and nothing older than 2026-11-09 for two NASA vehicles whose
 * records had just been made again. The running total stands there, unchecked, and
 * a stored row is left. `metadata.records.refused` names each.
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
 * for what is missing and nothing else. The file goes with the folds. Its stamp
 * names the database too (FIX-1598): which awards are asked for depends on what is
 * stored there, and a clone run's file can lie beside the folds a prod run takes.
 * A file under another stamp is not taken, and is set aside, never written over.
 */

import * as fs from "fs";
import * as path from "path";
import { awardTotal } from "./amount";
import type { AwardSum, ReducedRow } from "./reduce";
import { decideAward } from "./writer";

/** `--records`: how many a run reads for the first time. */
export const RECORD_AWARDS = 1_000;
/** Beside them, the most contracts of two transaction numbers or more. The December 2026 files show 359. */
export const SPLIT_AWARDS = 600;
/** So many without an answer in a row, and USASpending is refusing: stop asking. */
export const REFUSALS_IN_A_ROW = 20;
const REQUEST_GAP_MS = 1_000;
const BEAT_EVERY = 60;
const LOOKUP_KEYS = 1_000;

/**
 * USASpending's record leaves most of the award out: it is under a tenth of what the
 * office reports, zero and below included. An office's doubled or tripled total makes
 * the record a half or a third of it. Of the 899 largest read in December 2026, four
 * records lay under 7 % and were all short; the next lay at 20 % and up, and those
 * look right (docs/audits/2026-12-26-federal-spending.md).
 */
export function plainlyShort(fileCents: number | null, recordCents: number): boolean {
  return fileCents !== null && fileCents > 0 && recordCents * 10 < fileCents;
}

export interface FileAnswer {
  cents: number;
  /** The day of the line it comes from. */
  asOf:  string;
  /** The transaction numbers the run's files show for the award. */
  numbers: string[];
}

export interface Unchecked {
  /** Awards the run's files leave unchecked, at the newest line's running total. */
  unchecked: Map<string, FileAnswer>;
  /** Of `known`, the awards a file of the run names: the newest line's day and total, null when it prints none. */
  named:     Map<string, { cents: number | null; asOf: string }>;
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
  const named: Unchecked["named"] = new Map();
  for (const rows of files) {
    for await (const { key, award } of rows()) {
      if (opts.wanted && !opts.wanted(key)) continue;
      const total = awardTotal("contracts", award);
      if (opts.known.has(key)) {
        const was = named.get(key);
        // On one day the figure a whole history checks is the one to hold the record against.
        if (!was || award.actionDate > was.asOf || (award.actionDate === was.asOf && total?.checked)) {
          named.set(key, { cents: total?.cents ?? null, asOf: award.actionDate });
        }
      }
      if (!total || total.checked || !award.recipient || !opts.agencyOf(award)) continue;
      if (award.actionDate >= (unchecked.get(key)?.asOf ?? "")) {
        unchecked.set(key, { cents: total.cents, asOf: award.actionDate, numbers: [...award.series.keys()] });
      }
    }
  }
  for (const rows of files.length > 1 ? files : []) {
    for await (const { key, award } of rows()) {
      const found = unchecked.get(key);
      if (!found) continue;
      if (award.actionDate >= found.asOf && awardTotal("contracts", award)?.checked) unchecked.delete(key);
      else for (const n of award.series.keys()) if (!found.numbers.includes(n)) found.numbers.push(n);
    }
  }
  for (const [key, { cents }] of unchecked) if (cents <= 0) unchecked.delete(key);
  return { unchecked, named };
}

/** What is stored for some awards: writer.ts reads the same two keys. */
export type StoredBasis = Map<string, { basis: string | null; asOf: string | null }>;

export interface Chosen {
  key:   string;
  /** What the files say; null when they print no total, which only a stored record can be chosen with. */
  cents: number | null;
  /**
   * `again`: a stored record a file names. `largest`: one of the largest unchecked.
   * `split`: none of those, and booked under two transaction numbers or more.
   */
  why:   "again" | "largest" | "split";
}

/**
 * The stored records to read again; the `limit` largest unchecked awards this run
 * would write; then up to `split` more that show two transaction numbers, the
 * largest first. An award it would leave (a later answer is stored, or it is not
 * stored under --only-stored) costs no request.
 */
export async function chooseRecords(
  found:  Unchecked,
  opts: { limit: number; split: number; onlyStored: boolean; stored: (keys: string[]) => Promise<StoredBasis> },
): Promise<Chosen[]> {
  const again = new Map<string, number | null>();
  const readAgain = (
    key: string, file: { cents: number | null; asOf: string }, s: { basis: string | null; asOf: string | null } | undefined,
  ): boolean => {
    if (s?.basis !== "award_record") return false;
    if (file.asOf >= (s.asOf ?? "")) again.set(key, file.cents);
    return true;
  };
  const known = [...found.named.keys()].sort();
  for (let i = 0; i < known.length; i += LOOKUP_KEYS) {
    const chunk = known.slice(i, i + LOOKUP_KEYS);
    const stored = await opts.stored(chunk);
    for (const key of chunk) readAgain(key, found.named.get(key)!, stored.get(key));
  }

  const pick = async (from: Array<[string, FileAnswer]>, limit: number, why: Chosen["why"]): Promise<Chosen[]> => {
    const out: Chosen[] = [];
    for (let i = 0; i < from.length && out.length < limit; i += LOOKUP_KEYS) {
      const chunk = from.slice(i, i + LOOKUP_KEYS);
      const stored = await opts.stored(chunk.map(([key]) => key));
      for (const [key, file] of chunk) {
        if (again.has(key)) continue;
        const s = stored.get(key);
        if (readAgain(key, file, s) || out.length >= limit) continue;
        const input = { amountCents: file.cents, amountBasis: "running_total" as const, checked: false, asOf: file.asOf };
        if (decideAward(s, input, opts.onlyStored) === "write") out.push({ key, cents: file.cents, why });
      }
    }
    return out;
  };
  const ranked = [...found.unchecked].sort((a, b) => b[1].cents - a[1].cents || (a[0] < b[0] ? -1 : 1));
  const largest = await pick(ranked, opts.limit, "largest");
  const taken = new Set(largest.map((c) => c.key));
  const split = await pick(ranked.filter(([key, f]) => f.numbers.length >= 2 && !taken.has(key)), opts.split, "split");
  const first = [...again].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, cents]): Chosen => ({ key, cents, why: "again" }));
  return [...first, ...largest, ...split];
}

// ---------------------------------------------------------------------------
// The figures, on disk
// ---------------------------------------------------------------------------

export interface RecordFile {
  chosen:  Chosen[];
  /** Answered: cents, or null where USASpending gave no total. */
  answers: Map<string, number | null>;
}

export const RECORD_FILE = "contracts.records.jsonl";
export const recordsPath = (dir: string): string => path.join(dir, RECORD_FILE);

/** What a record file is good for: these folds and limits, on this database (its host, no secret). */
export const recordStamp = (run: string, database: string): string => `${run}|${database}`;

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

/**
 * Written whole, so a half line at the end of the old one does not meet a new one.
 * A file there that is not this run's is set aside first; its new name comes back.
 */
export function writeRecordFile(dir: string, stamp: string, file: RecordFile): string | null {
  const aside = readRecordFile(dir, stamp) ? null : setAside(dir);
  const lines = [JSON.stringify({ stamp, chosen: file.chosen }), ...[...file.answers].map((a) => JSON.stringify(a))];
  fs.writeFileSync(recordsPath(dir), `${lines.join("\n")}\n`);
  return aside;
}

function setAside(dir: string): string | null {
  if (!fs.existsSync(recordsPath(dir))) return null;
  const base = `${RECORD_FILE}.aside-${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`;
  let name = base;
  for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = `${base}-${n}`;
  fs.renameSync(recordsPath(dir), path.join(dir, name));
  return name;
}

/** The file goes when the run is done with it. Another database's stays. */
export function removeRecordFile(dir: string, database: string): void {
  try {
    const { stamp } = JSON.parse(fs.readFileSync(recordsPath(dir), "utf8").split("\n")[0]!) as { stamp: string };
    if (stamp.endsWith(`|${database}`)) fs.unlinkSync(recordsPath(dir));
  } catch { /* not there, or not one of ours */ }
}

interface RecordPair {
  key:    string;
  /** Dollars. */
  file:   number;
  record: number;
}

export interface RecordsReading {
  /** Stored records a file names again. */
  read_again:   number;
  /** The largest unchecked. */
  first_time:   number;
  answered:     number;
  not_answered: number;
  /** Not asked: USASpending refused REFUSALS_IN_A_ROW in a row, or the dial stopped the run. */
  not_asked:    number;
  /** Of the largest that take the record: the files' dollars, the record's, and how many differ by over 1 % and 5 %. */
  file_dollars:   number;
  record_dollars: number;
  off_1_pct:      number;
  off_5_pct:      number;
  /** The same of the contracts booked under two transaction numbers or more, beside the largest. */
  split: { asked: number; taken: number; file_dollars: number; record_dollars: number; off_5_pct: number };
  /** Records plainly short of the files' figure, all of them, largest first: not taken. */
  refused: RecordPair[];
  /** The largest differences among those taken, in dollars. */
  largest_differences: RecordPair[];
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

/** The answers that are not taken: plainly short of what the files say. */
export function refusedOf(file: RecordFile): Set<string> {
  return new Set(file.chosen.filter((c) => {
    const record = file.answers.get(c.key);
    return typeof record === "number" && plainlyShort(c.cents, record);
  }).map((c) => c.key));
}

/** The totals the load takes, by award. */
export function figuresOf(file: RecordFile): Map<string, number> {
  const refused = refusedOf(file);
  return new Map([...file.answers].filter((a): a is [string, number] => a[1] !== null && !refused.has(a[0])));
}

export function describeRecords(file: RecordFile): RecordsReading {
  const refused = refusedOf(file);
  const dollars = (cents: number): number => Math.round(cents / 100);
  type Cents = { key: string; file: number; record: number };
  const pairs = (which: (c: Chosen) => boolean): Cents[] => file.chosen.filter(which)
    .map((c) => ({ key: c.key, file: c.cents, record: file.answers.get(c.key) }))
    .filter((p): p is Cents => p.file !== null && typeof p.record === "number")
    .sort((a, b) => Math.abs(b.file - b.record) - Math.abs(a.file - a.record));
  const sum = (ps: Cents[], of: "file" | "record"): number => dollars(ps.reduce((s, p) => s + p[of], 0));
  const off = (ps: Cents[], share: number): number =>
    ps.filter((p) => Math.abs(p.file - p.record) > share * Math.abs(p.record) + 1).length;
  const inDollars = (p: Cents): RecordPair => ({ key: p.key, file: dollars(p.file), record: dollars(p.record) });
  const asked = (why: Chosen["why"]): number => file.chosen.filter((c) => c.why === why).length;

  const largest = pairs((c) => c.why === "largest" && !refused.has(c.key));
  const split = pairs((c) => c.why === "split" && !refused.has(c.key));
  const answers = [...file.answers.values()];
  return {
    read_again:   asked("again"),
    first_time:   asked("largest"),
    answered:     answers.filter((a) => a !== null).length,
    not_answered: answers.filter((a) => a === null).length,
    not_asked:    file.chosen.length - answers.length,
    file_dollars:   sum(largest, "file"),
    record_dollars: sum(largest, "record"),
    off_1_pct:      off(largest, 0.01),
    off_5_pct:      off(largest, 0.05),
    split: {
      asked: asked("split"), taken: split.length,
      file_dollars: sum(split, "file"), record_dollars: sum(split, "record"), off_5_pct: off(split, 0.05),
    },
    refused: pairs((c) => refused.has(c.key)).map(inDollars),
    largest_differences: pairs((c) => c.why !== "again" && !refused.has(c.key)).slice(0, 50).map(inDollars),
  };
}
