/**
 * A reduced archive into the database, one part at a time (FIX-1298).
 *
 * A PART is PART_AWARDS lines of the reduced file; `--max-parts` counts these.
 * The box gate is read before each part and every 100k lines, `--max-minutes`
 * at the same places, and the run's data_sync_log row is stamped at each write.
 * The cursor is the reduced file's line number: it is saved while the part runs,
 * so a killed run goes on from its last save, and what is read twice is compared
 * with what is stored and not sent.
 *
 * What a run may do comes in as `LoadDeps`, so the loop runs in a test without a
 * database.
 */

import { awardTotal, onlyBase, type AmountBasis } from "./amount";
import type { BulkCategory } from "./index";
import type { AwardSum, ReducedRow } from "./reduce";
import type { ApplyResult, AwardInput } from "./writer";

export const PART_AWARDS = 250_000;
/** Awards in one database write. */
export const BATCH_AWARDS = 1_000;
const CHECK_EVERY_ROWS = 100_000;
const SAVE_EVERY_BATCHES = 10;

/** Why a category stopped `partial` (data_sync_log.metadata.stop_reason). */
export type StopReason = "max_parts" | "max_minutes" | "gate" | "witness";

/** `public.box_backoff_gate()`'s return (migration 20261003030000). */
export interface GateReading {
  job:         string;
  clear:       boolean;
  reason:      string | null;
  age_seconds: number | null;
  waited_s:    number;
  wait_max_s:  number;
  polls:       number;
  readings:    unknown;
}

export interface StopSignal {
  reason: StopReason;
  /** The box_backoff_gate() jsonb, when the gate is why. */
  gate?:  GateReading;
}

export interface LoadCounts {
  /** Lines of the reduced file read. */
  read:         number;
  /** Awards whose agency is not one of ours. */
  no_agency:    number;
  /** Awards with no recipient, no date or no total to store. */
  no_total:     number;
  /** Contracts whose history the file does not hold whole: the running total stands. */
  unchecked:    number;
  /** Contracts stored at the sum of their transactions. */
  sum_taken:    number;
  /** Contracts that take USASpending's own record (./records.ts). */
  record_taken: number;
  sent:         number;
  added:        number;
  /** Rows the server inserted or rewrote. */
  changed:      number;
  unchanged:    number;
  /** Stored rows left as they are: they hold a later answer (B6). */
  left_newer:   number;
  left_sum:     number;
  /** Stored at USASpending's record, which this run did not read again. */
  left_record:  number;
  /** One payment, right already, without a label: left alone. */
  right_unlabelled: number;
  /** Not stored, and the total is zero or less (B7). */
  not_added:    number;
  /** --only-stored: an award we do not hold. */
  not_stored:   number;
  failed:       number;
}

export function emptyCounts(): LoadCounts {
  return {
    read: 0, no_agency: 0, no_total: 0, unchecked: 0, sum_taken: 0, record_taken: 0, sent: 0, added: 0, changed: 0,
    unchanged: 0, left_newer: 0, left_sum: 0, left_record: 0, right_unlabelled: 0, not_added: 0, not_stored: 0, failed: 0,
  };
}

export function addCounts(into: LoadCounts, from: LoadCounts): void {
  for (const k of Object.keys(into) as Array<keyof LoadCounts>) into[k] += from[k];
}

/**
 * The awards the run's earlier files put at zero or less, with the day. They were
 * not added (B7), so when the next file, an older one, brings a positive total for
 * an earlier day, nothing stored speaks against it. The rehearsal found 2 such
 * rows in 335,708 (cc-497).
 */
export async function settledAtZero(
  category: BulkCategory,
  earlier:  Array<AsyncIterable<ReducedRow>>,
  wanted?:  (key: string) => boolean,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const rows of earlier) {
    for await (const { key, award } of rows) {
      if (wanted && !wanted(key)) continue;
      const total = awardTotal(category, award);
      if (total && total.cents <= 0 && award.actionDate > (out.get(key) ?? "")) out.set(key, award.actionDate);
    }
  }
  return out;
}

export interface LoadDeps {
  category:   BulkCategory;
  /** Our agency for the award, or undefined. */
  agencyOf:   (a: AwardSum) => string | undefined;
  /** Dev lever --shard. */
  wanted?:    (key: string) => boolean;
  /** settledAtZero of the run's earlier files. */
  zeroOn?:    ReadonlyMap<string, string>;
  /** USASpending's own totals, in cents, for the awards that take them. */
  records?:   ReadonlyMap<string, number>;
  apply:      (batch: AwardInput[]) => Promise<ApplyResult>;
  gate:       () => Promise<StopSignal | null>;
  beat:       () => Promise<void>;
  saveCursor: (row: number) => Promise<void>;
  deadlineMs: number | null;
  nowMs?:     () => number;
  /** Told of every award that has no agency of ours, for the unmatched list. */
  onNoAgency?: (a: AwardSum, cents: number) => void;
}

export interface PartOutcome {
  counts: LoadCounts;
  /** The last line done. */
  cursor: number;
  /** The reduced file is read to its end. */
  ended:  boolean;
  stop:   StopSignal | null;
}

/**
 * Read up to `maxRows` lines from `rows` and write them. On a stop, what was read
 * is written first, so the cursor is exact.
 */
export async function loadPart(
  rows:    AsyncIterator<ReducedRow>,
  cursor:  number,
  deps:    LoadDeps,
  maxRows: number = PART_AWARDS,
): Promise<PartOutcome> {
  const now = deps.nowMs ?? Date.now;
  const counts = emptyCounts();
  const contracts = deps.category === "contracts";
  let batch: AwardInput[] = [];
  let batches = 0;
  let at = cursor;

  const flush = async (save: boolean): Promise<void> => {
    if (batch.length > 0) {
      const r = await deps.apply(batch);
      batch = [];
      batches++;
      counts.sent       += r.sent;
      counts.added      += r.added;
      counts.changed    += r.changed;
      counts.unchanged  += r.unchanged;
      counts.left_newer += r.leftNewer;
      counts.left_sum   += r.leftSum;
      counts.left_record += r.leftRecord;
      counts.right_unlabelled += r.rightUnlabelled;
      counts.not_added  += r.notAdded;
      counts.not_stored += r.notStored;
      counts.failed     += r.failed;
      await deps.beat();
      if (batches % SAVE_EVERY_BATCHES === 0) save = true;
    }
    if (save) await deps.saveCursor(at);
  };

  while (counts.read < maxRows) {
    const next = await rows.next();
    if (next.done) {
      await flush(true);
      return { counts, cursor: at, ended: true, stop: null };
    }
    const { row, key, award } = next.value;
    counts.read++;
    at = row;

    if (!deps.wanted || deps.wanted(key)) {
      const figure = deps.records?.get(key);
      const total = figure === undefined
        ? awardTotal(deps.category, award)
        : { cents: figure, basis: "award_record" as const, checked: true };
      const agencyId = deps.agencyOf(award);
      if (!agencyId) {
        counts.no_agency++;
        deps.onNoAgency?.(award, total?.cents ?? 0);
      } else if (!total || !award.recipient || award.actionDate.length < 10) {
        counts.no_total++;
      } else {
        if (contracts && !total.checked) counts.unchecked++;
        if (contracts && total.basis === "sum") counts.sum_taken++;
        if (total.basis === "award_record") counts.record_taken++;
        batch.push({
          agencyId,
          recipientName:      award.recipient,
          relationshipType:   contracts ? "contract" : "grant",
          amountCents:        total.cents,
          amountBasis:        total.basis,
          checked:            total.checked,
          onlyBase:           contracts && figure === undefined && onlyBase(award),
          asOf:               award.actionDate,
          zeroOn:             deps.zeroOn?.get(key) ?? null,
          usaspendingAwardId: key,
          naicsCode:          contracts ? award.code || null : null,
          cfdaNumber:         contracts ? null : award.code || null,
        });
      }
    }
    if (batch.length >= BATCH_AWARDS) await flush(false);

    if (at % CHECK_EVERY_ROWS === 0) {
      console.info(
        `    ... line ${at.toLocaleString()}: ${counts.sent.toLocaleString()} sent, ` +
        `${counts.changed.toLocaleString()} changed, ${(counts.unchanged + counts.right_unlabelled).toLocaleString()} already right`,
      );
      await deps.beat();
      const stop: StopSignal | null =
        deps.deadlineMs !== null && now() >= deps.deadlineMs ? { reason: "max_minutes" } : await deps.gate();
      if (stop) {
        await flush(true);
        return { counts, cursor: at, ended: false, stop };
      }
    }
  }
  await flush(true);
  return { counts, cursor: at, ended: false, stop: null };
}

export type { AmountBasis };
