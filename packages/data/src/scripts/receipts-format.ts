/**
 * FIX-1176 — the pure half of the daily receipts file.
 *
 * Everything here is a total function over plain data: no DB, no clock, no
 * process.env, no I/O. `receipts-daily.ts` does the reading; this decides what
 * the numbers MEAN and renders them. The split exists because the verdict
 * matrix is the part that has to be right, and the DB layer is the part that
 * cannot be tested without prod — see receipts-format.test.ts for the matrix.
 *
 * THE RULE THAT DRIVES THE SHAPE: a number in a receipts file is never a claim
 * without its instrument. Every section carries the SQL that produced it in a
 * collapsed block, so a reader who doubts a figure can re-run the exact
 * statement rather than reconstruct it. That is also why `queries` carries an
 * `elapsed_ms` per statement — "the job must never be a load on the box it
 * measures" is then checkable from the file itself.
 *
 * BANDS ARE NOT MEASUREMENTS. docs/receipts/bands.json is hand-edited and this
 * module never writes it. A job with no entry gets `no-band` — never `in-band`,
 * because "nobody wrote down what normal is" and "this is normal" are different
 * facts, and collapsing them is how a detector stops covering what it
 * enumerates (the FIX-977 / playbook E5 lesson, applied to durations).
 */

import { BINDING_ACTIONS } from "../pipelines/congress/legislator-ids";
import { nextCronOccurrence, restrictsDayOfMonthOrMonth } from "../lib/cron-next";
import type { BoxHealthSample } from "@civitics/db";
import { memoryDay, seriesStats, windowRows, type IoDay, type MemoryDay, type RootDay } from "../lib/box-health-series";
import { restartLines, SWAP_LINE_MB, STEP_LINE_MB, type OverSample, type RestartLines } from "../lib/restart-lines";
// Type-only: erased at runtime, so this formatter stays pure (no pg, no linker).
import type { PersonLinksReceipt } from "./receipts-person-links";
import type { AggregateKept } from "../pipelines/fec-bulk/keep-aggregate";
import type { ShadowReport } from "../pipelines/fec-bulk/landing-shadow";
import type { RecipientMoves } from "../pipelines/fec-bulk/recipients";
import type { ChamberRead, CongressRead } from "../pipelines/congress/votes";
import type { PromotionEntry, PromotionsBlock } from "../pipelines/congress/promote-candidates";
import type { CronJobBudgetStatic } from "../lib/cron-job-budget-static";
import type { EventsReceipt, FeedsReceipt, HoldsReceipt, MoneyReceipt, NotCapturable } from "./receipts-standing";

/**
 * Verdict vocabulary.
 *
 * The first six are cc-123 D2's list verbatim. `failed` and `running` are
 * ADDITIONS, and the reason is a contradiction between D2 and the tree: D2
 * assumes every firing yields a duration to compare, but
 * `cron.job_run_details.status` also carries `failed` (the job raised) and
 * `running` (no `end_time` yet, so no duration at all). Rendering either
 * against a band would report a crash that died in 3 s as `in-band`, which is
 * worse than having two more words.
 */
export type Verdict =
  | "in-band"
  | "above"
  | "below"
  | "missing"
  | "skipped"
  | "no-band"
  | "failed"
  | "running"
  | "inactive"
  | "scheduled";

/** One hand-written band. `hi_s` is the ceiling that matters; `lo_s` is usually 0. */
export interface Band {
  lo_s: number;
  hi_s: number;
  /** Where the numbers came from. Required — an unsourced band is folklore. */
  source: string;
}

export type Bands = Record<string, Band>;

/** A pg_cron job's most recent firing, joined to whatever data_sync_log said about it. */
export interface JobFiring {
  jobname: string;
  jobid: number | null;
  schedule: string | null;
  active: boolean;
  /**
   * The `data_sync_log.pipeline` this job's own writer writes, DERIVED from
   * `cron.job.command` → the procedure → its pipeline literal
   * (`lib/cron-job-pipelines.ts`). NULL for the twelve bare-`VACUUM` jobs, the
   * two watchdogs and `abuse-events-retention`, none of which write a row of
   * their own — and a NULL here is exactly why `sync_status` must also be NULL
   * for them rather than a neighbour's status (FIX-1190).
   */
  pipeline: string | null;
  /** ISO-8601 UTC, or null when the job has not fired in the lookback. */
  last_start: string | null;
  last_end: string | null;
  duration_s: number | null;
  /** `cron.job_run_details.status` — 'succeeded' | 'failed' | 'running' | … */
  cron_status: string | null;
  return_message: string | null;
  /** `data_sync_log.status` for the row this firing wrote, when one correlates. */
  sync_status: string | null;
  skip_reason: string | null;
  /**
   * FIX-1178 (d) — `metadata.phase_seconds`, the rule-tagger's DELETE/INSERT
   * split, as the raw jsonb text. NULL for every other job, and for a cadence
   * that timed nothing (the gated weekly branch skipping as
   * `skipped_unchanged`), which is why it renders as an em dash and not a zero.
   */
  phase_seconds?: string | null;
}

export interface JobVerdict extends JobFiring {
  band: Band | null;
  verdict: Verdict;
  /** Human tail for the verdict — the skip reason, the failure message, the band breached. */
  detail: string | null;
}

/**
 * The verdict matrix, in precedence order. The order IS the design:
 *
 *  1. A DELIBERATE SKIP outranks everything. The FIX-950 interlock turns a
 *     firing into a `skipped` data_sync_log row on purpose; calling that
 *     `missing` reports an operator's correct action as a fault. (This is the
 *     asymmetry FIX-1177 filed against the shared freshness readers, which
 *     count only `complete` and therefore cannot tell the two apart. The
 *     receipts file reads `data_sync_log` directly so that it can.)
 *  2. STILL RUNNING has no duration, so no band applies.
 *  3. FAILED is not a duration either — the number is how long it took to die.
 *  4. NEVER FIRED splits in two. A job with `active = false` has no schedule
 *     running, so "no firing in the lookback" is the CORRECT observation about
 *     it and not a fault: that is `inactive`, and the detail carries the
 *     schedule it would fire on if someone re-enabled it. `missing` is reserved
 *     for an ACTIVE job that should have fired and did not. Four prod jobs sit
 *     in the first class today — entity-connection-stats-rebuild,
 *     financial-entity-totals-incremental, rebuild-ec-incremental and
 *     rebuild-ec-incremental-mon — and rendering them `missing` put four
 *     permanent false alarms in every file, which is how a reader learns to
 *     skim the verdict column.
 *     FIX-1251 splits the ACTIVE-and-never-fired case once more: a job whose
 *     schedule restricts day-of-month or month (the five `1 * *` jobs) and
 *     whose schedule put NO occurrence inside the lookback window has simply
 *     not come round yet — `scheduled`, detail `monthly · next <ISO UTC>`. It
 *     read `missing` ~16 days of every month. An occurrence that DID fall in
 *     the window and left no firing is still `missing`, and so is every
 *     daily / weekly / sub-daily job. Needs `ctx` (the read instant and the
 *     lookback); without it the split is not made and the answer is `missing`.
 *  5. NO BAND is `no-band`. Never `in-band`.
 *  6. Only then is the duration compared.
 */
export interface VerdictContext {
  /** When the lookback was read — the file's `generated_at`. */
  asOf: Date;
  /** `CRON_LOOKBACK_DAYS` in receipts-daily.ts. */
  lookbackDays: number;
}

export function verdictFor(firing: JobFiring, band: Band | null, ctx?: VerdictContext): JobVerdict {
  const base = { ...firing, band };

  if (firing.sync_status === "skipped") {
    return {
      ...base,
      verdict: "skipped",
      detail: firing.skip_reason ?? "skipped (no reason recorded)",
    };
  }
  // FAILED IS CHECKED BEFORE IN-FLIGHT, and the order is load-bearing.
  // pg_cron leaves `end_time` NULL on a job that never got to run at all — the
  // FIX-1073/FIX-1137 `job startup timeout` class writes status='failed' with
  // no end_time. Inferring "in flight" from the null end_time first (which this
  // did until a prod read on 2026-09-12 caught it) reported
  // donor-party-rollup-refresh's 09-08 startup timeout as `running`, i.e. a
  // four-day-old failure rendered as healthy work in progress.
  if (firing.cron_status === "failed") {
    return {
      ...base,
      verdict: "failed",
      detail: firing.return_message ?? "cron status failed",
    };
  }
  // pg_cron's non-terminal statuses: starting, connecting, sending, running.
  // All of them mean "no duration yet", so none of them can be band-compared.
  if (firing.cron_status !== null && firing.cron_status !== "succeeded") {
    return {
      ...base,
      verdict: "running",
      detail: "in flight at read time (" + firing.cron_status + ") — no duration yet",
    };
  }
  if (firing.last_start !== null && firing.last_end === null) {
    return { ...base, verdict: "running", detail: "in flight at read time — no duration yet" };
  }
  if (firing.last_start === null || firing.duration_s === null) {
    // Checked only HERE, not at the top: a job deactivated mid-lookback still
    // has real firings to band-compare, and those are the interesting ones.
    if (!firing.active) {
      return {
        ...base,
        verdict: "inactive",
        detail:
          firing.schedule === null
            ? "job is disabled (active = false)"
            : "job is disabled (active = false); schedule would be " + firing.schedule,
      };
    }
    const scheduled = ctx ? monthlyNotYetDue(firing.schedule, ctx) : null;
    if (scheduled) return { ...base, verdict: "scheduled", detail: scheduled };
    return { ...base, verdict: "missing", detail: "no firing in the lookback window" };
  }
  return { ...base, ...compareToBand(firing.duration_s, band) };
}

/**
 * FIX-1251 — the `scheduled` detail, or null when the job does not qualify: its
 * schedule must restrict day-of-month or month, AND its first occurrence after
 * the lookback's start must be AFTER `asOf` (no occurrence fell in the window,
 * so no firing was owed). Exported for the tests.
 */
export function monthlyNotYetDue(schedule: string | null, ctx: VerdictContext): string | null {
  if (!restrictsDayOfMonthOrMonth(schedule)) return null;
  const windowStart = new Date(ctx.asOf.getTime() - ctx.lookbackDays * 86_400_000);
  const firstInWindow = nextCronOccurrence(schedule, windowStart);
  if (firstInWindow === null || firstInWindow.getTime() <= ctx.asOf.getTime()) return null;
  return "monthly · next " + firstInWindow.toISOString().replace(".000Z", "Z");
}

/**
 * The duration comparison on its own, so a UNIT band can use exactly the same
 * rule as a JOB band. Section 3's `rebuild_entity_search_index` ceiling
 * (FIX-1152) is a unit timing read out of a run row's `unit_seconds`, not a
 * pg_cron wall time — but "above" has to mean the same thing in both places or
 * the file teaches two different vocabularies.
 */
export function compareToBand(
  seconds: number | null,
  band: Band | null,
): { verdict: Verdict; detail: string | null } {
  if (seconds === null) return { verdict: "missing", detail: "no measurement" };
  if (band === null) return { verdict: "no-band", detail: "no band in docs/receipts/bands.json" };
  if (seconds > band.hi_s) return { verdict: "above", detail: fmtSeconds(seconds) + " > " + band.hi_s + " s" };
  if (seconds < band.lo_s) return { verdict: "below", detail: fmtSeconds(seconds) + " < " + band.lo_s + " s" };
  return { verdict: "in-band", detail: null };
}

export function verdictsFor(firings: JobFiring[], bands: Bands, ctx?: VerdictContext): JobVerdict[] {
  return firings.map((f) => verdictFor(f, bands[f.jobname] ?? null, ctx));
}

/** Rendered when the run has not concluded, because this file is part of it. */
export const RUN_IN_PROGRESS = "in progress (this file is written by its last job)";

/**
 * What goes in §1's `conclusion` cell.
 *
 * `gh` reports a run that is still going as `conclusion: ""`. Rendering the
 * empty string produced a blank cell in every scheduled file — indistinguishable
 * from "we could not read it" — when the true statement is that the run cannot
 * have concluded yet. A hand run over a past day reads a finished run and its
 * conclusion is passed through unchanged.
 */
export function runConclusionCell(n: Pick<NightlySection, "conclusion" | "jobs">): string | null {
  const c = (n.conclusion ?? "").trim();
  if (c !== "") return c;
  // No conclusion AND no jobs means `gh` was unavailable — say nothing rather
  // than claim the run is in flight, which we would not know.
  return n.jobs.length > 0 ? RUN_IN_PROGRESS : null;
}

// ---------------------------------------------------------------------------
// FIX-1218 — the nightly has TWO automated firing paths now
// ---------------------------------------------------------------------------

/**
 * One GHA run that names this nominal day. From FIX-1218 on a healthy day has
 * two: the `workflow_dispatch` the Vercel dispatcher fires at 21:00 (it does
 * the work), and the late `schedule` fallback, whose preflight finds the first
 * run's rows and skips every phase. A manual dispatch can make a third.
 */
export interface NightlyRunRow {
  run_id: number;
  /** `schedule` | `workflow_dispatch` — gh's own `event` field. */
  event: string | null;
  /** From the run's nightly_cron rows (`metadata.dispatched_by`); null when it wrote none. */
  dispatched_by: string | null;
  created_at: string;
  /** createdAt − the most recent 21:00 UTC slot, in hours. ~0.0x for a dispatched run. */
  offset_hours: number | null;
  conclusion: string | null;
  /** true when this run's preflight stood it down (see {@link isAlreadyRanRun}). */
  already_ran: boolean | null;
}

/** pipeline_state.gha_dispatch_nightly, as read. */
export interface DispatchStamp {
  at: string | null;
  status: string | null;
  http_status: number | null;
  run_id: number | null;
  detail: string | null;
  last_dispatched_at: string | null;
}

/** The fec-phase step the preflight skips in a duplicate run (nightly.yml). */
export const FEC_RUN_STEP = "Run FEC phase";

/**
 * Did this run's preflight stand it down? Read from its JOBS, not its run
 * conclusion (a stood-down run concludes `success`): fec-phase's "Run FEC
 * phase" step concluded `skipped`. That step is skipped for exactly one reason
 * — `already_ran == 'true'` — so the signature cannot be mistaken for a
 * cancellation (a cancelled step concludes `cancelled`). null when the steps
 * were not readable.
 */
export function isAlreadyRanRun(
  jobs: Array<{ name: string; steps?: Array<{ name: string; conclusion: string | null }> }>,
): boolean | null {
  const fec = jobs.find((j) => j.name === "fec-phase");
  const step = fec?.steps?.find((s) => s.name === FEC_RUN_STEP);
  if (step === undefined) return null;
  return step.conclusion === "skipped";
}

/**
 * How stale the nightly dispatcher's stamp may be: the cron fires daily, so a
 * day plus an hour. Older means the dispatcher MISSED a day, and the night ran
 * (if at all) on the late schedule fallback.
 */
export const DISPATCHER_STALE_HOURS = 25;

/**
 * The §1 dispatcher line — the FIX-1208 `vercelLivenessVerdict` shape, one
 * level up: `missing` when the stamp is absent or older than a day, `failed`
 * when the last call was refused or errored (the token, almost always), and
 * `in-band` otherwise.
 */
export function dispatcherLivenessVerdict(
  stamp: DispatchStamp | null | undefined,
  asOf: string,
): { verdict: Verdict; age_hours: number | null; line: string } {
  if (stamp === null || stamp === undefined || stamp.at === null) {
    return {
      verdict: "missing",
      age_hours: null,
      line:
        "Dispatcher last fired **never** — `pipeline_state.gha_dispatch_nightly` is absent. Either the " +
        "FIX-1218 migration is not on this database, or `/api/cron/gha-dispatch/nightly-request` has not dispatched since it was.",
    };
  }
  const t = Date.parse(stamp.at);
  const ref = Date.parse(asOf);
  const age = Number.isNaN(t) || Number.isNaN(ref) ? null : (ref - t) / 3_600_000;
  const stale = age === null || age > DISPATCHER_STALE_HOURS;
  const refused = stamp.status !== "dispatched";
  const head =
    "Dispatcher last fired " + stamp.at +
    (age === null ? "" : " (" + age.toFixed(1) + " h before this file)") +
    " — status **" + (stamp.status ?? "?") + "**, http " + (stamp.http_status ?? "none") +
    (stamp.run_id === null ? "" : ", run " + stamp.run_id);
  if (refused) {
    return {
      verdict: "failed",
      age_hours: age,
      line:
        head + " — **refused**: " + JSON.stringify(stamp.detail ?? "") +
        ". Last GOOD dispatch " + (stamp.last_dispatched_at ?? "never") +
        ". The schedule: fallback ran the night late; re-mint GITHUB_DISPATCH_TOKEN if this is a 401.",
    };
  }
  return {
    verdict: stale ? "missing" : "in-band",
    age_hours: age,
    line:
      head +
      (stale
        ? " — **missing**: more than " + DISPATCHER_STALE_HOURS + " h, i.e. the dispatcher skipped a day."
        : ""),
  };
}

/**
 * The nominal day a run names, as a UTC `YYYY-MM-DD` string.
 *
 * This is weekly-gate.ts's FIX-1163 rule, re-projected onto the file NAME
 * rather than the weekly gate: nightly.yml's cron fires at 21:00 UTC on the day
 * BEFORE the run it names, and each phase job carries
 * NIGHTLY_SLOT_OFFSET_HOURS=3 so the orchestrator reads the day off `now + 3h`.
 * The receipts file has to be named for the SAME day the run itself gated on,
 * or the file and the run it describes disagree about what day it is.
 *
 * Offset 0 (any non-scheduled invocation) is the plain UTC date, which is what
 * a human running `pnpm receipts:daily` by hand expects.
 *
 * Deliberately NOT imported from weekly-gate.ts: that module's
 * `nominalSlotInstant` projects through local `getDay()`, which is correct
 * there (it mirrors production's own gate, and GHA runners are UTC) and wrong
 * here (a file name must be UTC regardless of the machine's zone). Same rule,
 * different projection — so it is written out rather than shared, and this
 * comment is why.
 */
export function nominalDate(now: Date, slotOffsetHours: number): string {
  const shifted = new Date(now.getTime() + slotOffsetHours * 3_600_000);
  return shifted.toISOString().slice(0, 10);
}

/** One executed statement: the instrument behind a number. */
export interface QueryRecord {
  /** Stable key the sections reference. */
  key: string;
  sql: string;
  elapsed_ms: number | null;
  error: string | null;
}

export interface PhaseRow {
  phase: string;
  status: string;
  started_at: string | null;
  duration_s: number | null;
  peak_rss_mb: number | null;
  skip_reason: string | null;
  is_weekly: boolean | null;
}

/**
 * One job of the nightly run, from `gh run view <id> --json jobs`.
 *
 * These exist because the RUN-level conclusion is structurally unavailable to a
 * scheduled receipts file: the `receipts` job is a job OF the run it describes,
 * so at the moment it reads the API the run is still in progress and its
 * `conclusion` is the empty string. Every scheduled file shipped with a blank
 * cell there and it read as a missing value rather than as a fact about when
 * the file is written. The per-JOB conclusions are known at that moment — the
 * four phase jobs have all finished — so they are what the file can honestly
 * carry. A hand run (`--date` for a past day) describes a run that has ended,
 * so it keeps the run-level conclusion as well.
 */
export interface JobConclusion {
  name: string;
  conclusion: string | null;
  started_at: string | null;
  completed_at: string | null;
}

export interface NightlySection {
  /** From `gh run list`; null when `gh` was unavailable (locally, usually). */
  created_at: string | null;
  run_id: number | null;
  /**
   * Run-level conclusion. Empty/null whenever the file is written by a job of
   * the run it describes — see {@link JobConclusion}.
   */
  conclusion: string | null;
  /** Per-job conclusions; empty when `gh` was unavailable. */
  jobs: JobConclusion[];
  /** UTC hour:minute the cron slot names, e.g. "21:00". */
  slot_utc: string;
  /** createdAt − slot, in hours, when both are known. */
  offset_hours: number | null;
  nominal_date: string;
  slot_offset_hours: number;
  is_weekly: boolean | null;
  phases: PhaseRow[];
  /** Why the GHA half is absent, when it is. */
  gha_note: string | null;
  /**
   * FIX-1218 — EVERY run naming this day, any event. The single-run fields
   * above describe the one that did the work (the first not stood down).
   * Optional so files written before FIX-1218 still type-check.
   */
  runs?: NightlyRunRow[];
  /** FIX-1218 — pipeline_state.gha_dispatch_nightly; null when absent. */
  dispatcher?: DispatchStamp | null;
  /**
   * FIX-1238 — the window's `congress_votes` row: rolls skipped because their
   * bill has no `bill_details` row. Optional so older files type-check; null
   * when the window has no votes row.
   */
  votes_skips?: VotesSkips | null;
  /**
   * FIX-1552 — the same row's `metadata.congresses`: what the votes step read
   * of each Congress, in order. Null when the window has no row or its row
   * carries no list (a failed run writes none); absent in older files.
   */
  votes_congresses?: CongressRead[] | null;
  /**
   * cc-486 — the window's `congress_officials` row's `metadata.promotions`: what
   * became of every candidate → member pair. Null when no row in the window
   * carries it; absent in older files.
   */
  promotions?: PromotionsBlock | null;
  /**
   * FIX-1273 — the window's latest `tag_rules` row and its kept counts.
   * Optional so older files type-check; null when the window has no row.
   */
  tag_rules_kept?: TagRulesKept | null;
}

/** FIX-1238 — one `data_sync_log.metadata.skipped_rolls[]` entry, as rendered. */
export interface VotesSkippedRoll {
  roll: string;
  bill_key: string;
  proposal_id: string;
  reason: string;
  holder_proposal_id: string | null;
}

export interface VotesSkips {
  rows_failed: number | null;
  skipped_rolls: VotesSkippedRoll[];
}

/**
 * FIX-1238 — the one line under the nightly's Phases table. Empty when nothing
 * was skipped: the line exists to make a skip visible, not to report a zero.
 */
export function votesSkipsLine(v: VotesSkips | null | undefined): string | null {
  if (!v || v.skipped_rolls.length === 0) return null;
  const rolls = v.skipped_rolls
    .map((s) =>
      "`" + s.roll + "` (" + s.bill_key + ", " + s.reason +
      (s.holder_proposal_id ? "; key held by " + s.holder_proposal_id.slice(0, 8) : "") + ")",
    )
    .join(", ");
  return (
    "**congress_votes skipped " + v.skipped_rolls.length + " roll(s)** — the bill has no `bill_details` row " +
    "(FIX-1238; `rows_failed` " + (v.rows_failed ?? "—") + "): " + rolls
  );
}

/**
 * FIX-1552 — one line a Congress under the nightly's Phases table: the bills
 * listed, and per chamber the newest roll stored and the newest asked for.
 * Nothing judges it: it is there so a night that read the wrong Congress, or
 * none of a new one, does not look like a recess.
 */
export function votesCongressLines(v: CongressRead[] | null | undefined): string[] {
  if (v === undefined) return [];
  if (v === null) return ["**congress_votes**: missing — no row in the window says which Congress it read"];
  const chamber = (name: string, c: ChamberRead) =>
    name + " newest stored " + (c.newest_stored ? "`" + c.newest_stored + "`" : c.stored_unread ? "not read" : "none") +
    (c.newest_stored && c.stored_unread ? " (the stored rolls were not read)" : "") +
    ", newest asked for " + (c.newest_asked ? "`" + c.newest_asked + "`" : "none") +
    (c.refused > 0 ? ", **" + c.refused + " answered with another roll's file**" : "");
  return v.map(
    (c) =>
      "**congress_votes read Congress " + c.congress + "**: " + c.bills_listed + " bills listed" +
      (c.bill_lists_failed > 0 ? " (**" + c.bill_lists_failed + " of 4 lists failed**)" : "") +
      " · " + chamber("House", c.house) + " · " + chamber("Senate", c.senate),
  );
}

/**
 * cc-486 (M6) — the candidate → member merges, under the nightly's Phases table:
 * one line of counts, then each pair that was held or refused, or whose merge
 * failed, by name. A quiet night is the one line.
 */
export function promotionLines(b: PromotionsBlock | null | undefined): string[] {
  if (b === undefined) return [];
  const head = "**Members merged with their candidate rows** (`congress_officials`): ";
  if (b === null) return [head + "missing — no row in the window carries them"];
  if (b.counts === null) return [head + "**the step failed**: " + (b.error ?? "no reason given") + ". Merges before that may have run; the run's log names them"];
  const c = b.counts;
  const n = (v: number, label: string) => (v > 0 ? "**" + v + "** " : "0 ") + label;
  const out = [
    head + [n(c.merged, "merged"), n(c.held, "held"), n(c.refused, "refused"), n(c.deferred, "over the cap of " + b.cap), n(c.failed, "failed")].join(" · ") +
      (b.dataset === "read" ? "" : " · **the dataset was not read**, so none was confirmed" + (b.dataset_error ? " (" + b.dataset_error + ")" : "")) +
      (b.reviewed_errors.length > 0 ? " · **no merge line was acted on**: " + b.reviewed_errors.join("; ") : ""),
  ];
  const named = (label: string, list: PromotionEntry[], count: number) => {
    for (const e of list) {
      out.push("- " + label + " **" + e.name + "** (" + e.state + " " + e.office + ", `" + (e.bioguide ?? "?") + "`, `" + (e.fec_candidate_id ?? "?") + "`): " + e.reason);
    }
    if (count > list.length) out.push("- " + label + " and " + (count - list.length) + " more");
  };
  named("held", b.held, c.held);
  named("refused", b.refused, c.refused);
  named("failed", b.failed, c.failed);
  return out;
}

/**
 * FIX-1273 — the window's latest `tag_rules` row. The `kept_*` fields are the
 * FIX-1259 provenance guard's counts: rows a rule tagger handed to the upsert
 * that were left alone because the existing row is another writer's (ai,
 * curated). Null on a row written before FIX-1273, which carried no kept
 * metadata.
 */
export interface TagRulesKept {
  status: string | null;
  rows_inserted: number | null;
  kept_total: number | null;
  kept_proposals: number | null;
  kept_financial_entities: number | null;
  kept_officials: number | null;
}

/**
 * FIX-1273 — the one §1 line for the rule taggers. Unlike the skip line it
 * always renders: a kept count of zero is a reading, and the regression it
 * exists to catch is the count moving. `undefined` is a receipts file written
 * before FIX-1273 and renders nothing.
 */
export function tagRulesKeptLine(k: TagRulesKept | null | undefined): string | null {
  if (k === undefined) return null;
  const head = "**Rule taggers** (`tag_rules`): ";
  if (k === null) return head + "missing — no `tag_rules` row in the window (FIX-1273)";
  const n = (v: number | null): string => (v === null ? "—" : v.toLocaleString("en-US"));
  const status = k.status === "complete" ? "" : " · status `" + (k.status ?? "—") + "`";
  if (k.kept_total === null) {
    return head + n(k.rows_inserted) + " rows upserted" + status + " · (no kept metadata) — the row predates FIX-1273";
  }
  return (
    head + n(k.rows_inserted) + " rows upserted" + status + " · kept as another writer's: " +
    n(k.kept_proposals) + " proposals / " + n(k.kept_financial_entities) + " financial entities / " +
    n(k.kept_officials) + " officials (FIX-1259)"
  );
}

export interface UnitTiming {
  unit: string;
  seconds: number;
}

export interface VmRow {
  relation: string;
  pct_all_visible: number | null;
  n_dead_tup: number | null;
  relpages: number | null;
}

/**
 * FIX-1169 — one relation's visibility map as it stood FIVE MINUTES BEFORE its
 * vacuum ran, written by `record_vm_probe()` into `pipeline_state`.
 *
 * The distinction from `VmRow` above is the whole point. `vm_before` is stamped
 * at the 06:00 daily's run start, which is AFTER all three vacuums (03:00 FR,
 * 04:30 EC, 04:50 FE) — it measures what the vacuum LEFT. This measures what
 * the vacuum FOUND, which is the reading the gate decision needs and the one
 * nothing was taking.
 */
export interface VmProbeRow extends VmRow {
  /** The probe label: `pre-fr`, `pre-ec`, `pre-fe`. */
  label: string;
  /** When the probe ran (ISO-8601 UTC). */
  at: string | null;
}

export interface DailySection {
  /** The most recent firing of any status — what actually happened last. */
  run_started_at: string | null;
  run_status: string | null;
  run_skip_reason: string | null;
  /**
   * When the numbers below were taken: the most recent `complete` run. Differs
   * from `run_started_at` exactly when the last firing was skipped or failed,
   * and carrying both is what keeps a FIX-950 hold from erasing the series.
   */
  measured_at: string | null;
  units: number | null;
  units_ok: number | null;
  elapsed_seconds: number | null;
  search_unit_seconds: number | null;
  /** FIX-1152's ceiling, applied through the same `compareToBand` as a job band. */
  search_unit_band: Band | null;
  search_unit_verdict: Verdict;
  search_unit_detail: string | null;
  unit_seconds: UnitTiming[];
  vm_before: VmRow[];
  vm_now: VmRow[];
  weekly_started_at: string | null;
  weekly_status: string | null;
  weekly_elapsed_seconds: number | null;
}

export interface KeyValueRow {
  key: string;
  value: string;
}

export interface SkipRow {
  pipeline: string;
  started_at: string;
  skip_reason: string | null;
  source: string | null;
}

export interface CanaryCondition {
  key: string;
  tier: string;
  severity: number | null;
  unchangedRuns: number | null;
  detail: string;
}

export interface SldRow {
  state: string;
  chamber: string;
  unlinked: number;
}

export interface SldSection {
  total: number | null;
  linked: number | null;
  residual: number | null;
  by_state: SldRow[];
}

export interface FecSection {
  drop_probe: KeyValueRow[];
  indiv_watermark: KeyValueRow[];
  bulk_run_state: string | null;
  emit_runs: KeyValueRow[];
  emit_keys_note: string;
  /** cc-471 — the newest `fec_bulk` row's two FIX-1533 keys. Absent in older files. */
  landing?: FecLandingReceipt;
}

/** The sync row as stored; a key the run did not write is null. */
export interface FecLandingRow {
  started_at: string;
  status: string;
  aggregate_kept: { cycles: Record<string, AggregateKept> } | null;
  landing_shadow: { cycles: Record<string, ShadowReport> } | null;
}
export type FecLandingReceipt = { row: FecLandingRow | null } | { not_capturable: string };

/** §5's landing table (cc-471): the kept aggregate and the landing's shadow, a cycle at a time. */
export function fecLandingRows(row: FecLandingRow): Array<[string, string]> {
  const n = (v: number): string => v.toLocaleString("en-US");
  const mb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1) + " MB";
  const out: Array<[string, string]> = [["`fec_bulk` row", row.started_at + ", " + row.status]];

  const kept = Object.entries(row.aggregate_kept?.cycles ?? {});
  if (kept.length === 0) out.push(["aggregate_kept", "none"]);
  for (const [cycle, k] of kept) {
    out.push([
      "aggregate_kept " + cycle,
      k.ok ? k.key + " (agg " + mb(k.agg_bytes) + ", meta " + mb(k.meta_bytes) + ")" : "**not kept** — " + k.reason,
    ]);
  }

  const shadows = Object.entries(row.landing_shadow?.cycles ?? {});
  if (shadows.length === 0) out.push(["landing_shadow", "none"]);
  for (const [cycle, s] of shadows) {
    const at = "landing_shadow " + cycle;
    // cc-488: what the landing sent, first. A version before 3 names none, and was whole.
    if (s.mode !== undefined) out.push([at + ": mode", s.mode === null ? "**not decided** — the stage stopped first" : s.mode + " — " + s.mode_reason]);
    const base = s.base_ok
      ? s.base + " (download " + s.seconds.download + " s, check " + s.seconds.check + " s, merge " + s.seconds.merge + " s)"
      : s.base === "none" ? "none — " + s.reason : "**given up** on " + s.base + " — " + s.reason;
    out.push([at + ": base", base + (s.resumed ? "; resumed, this night's rows alone" : "")]);
    if (s.stage_error) out.push([at + ": the landing's stage", "**failed** — " + s.stage_error]);
    if (!s.base_ok && s.sent) {
      out.push([at + ": rows sent", Object.entries(s.sent).map(([stage, rows]) => stage + " " + (rows === null ? "not to its end" : n(rows))).join(", ")]);
    }
    if (!s.base_ok) {
      // Given up part way: the counts are not read, and refused rows are the landing's own.
      for (const [stage, c] of Object.entries(s.stages)) if (c?.failed) out.push([at + ": " + stage, "**failed " + n(c.failed) + "**"]);
      continue;
    }
    if (s.changed_donors !== null) out.push([at + ": changed donors", n(s.changed_donors)]);
    for (const [stage, c] of Object.entries(s.stages)) {
      if (c === null) { out.push([at + ": " + stage, "not run to its end this night"]); continue; }
      const m = c.missed;
      const missed = m === "not measured" ? 0 : m.recipient_moved + m.unexplained;
      out.push([
        at + ": " + stage,
        "sent " + n(c.sent) + ", would send " + n(c.would_send) + ", written " + n(c.written) +
          (m === "not measured" ? ", missed not measured"
            : missed === 0 ? ", missed 0"
            : ", **missed " + n(missed) + "** (" + n(m.recipient_moved) + " recipient moved, " + n(m.unexplained) + " unexplained)") +
          (c.partial ? ", **partial**" : "") +
          (c.failed === undefined ? "" : c.failed === 0 ? ", failed 0" : ", **failed " + n(c.failed) + "**"),
      ]);
    }
    if (s.gone) {
      const pairs = (g: { absent: number; under_floor: number }): string => n(g.absent) + " absent, " + n(g.under_floor) + " under the floor";
      out.push([at + ": gone pairs", "candidate " + pairs(s.gone.C) + "; committee " + pairs(s.gone.M)]);
    }
    if (s.recipients !== null) {
      const ids = (m: RecipientMoves | null): string => (m === null ? "not computable" : n(m.moved) + " moved, " + n(m.new) + " new, " + n(m.left) + " left");
      out.push([
        at + ": recipient ids",
        typeof s.recipients === "string" ? s.recipients : "candidate " + ids(s.recipients.candidates) + "; committee " + ids(s.recipients.committees),
      ]);
    }
  }
  return out;
}

/** The lines under §5's heading. A failed read says so; it is never "none". */
export function fecLandingLines(l: FecLandingReceipt | undefined): string[] {
  if (l === undefined) return ["Not read by this file."];
  if ("not_capturable" in l) return ["**not capturable** — " + l.not_capturable];
  if (l.row === null) return ["_No `fec_bulk` row._"];
  return [table(["key", "value"], fecLandingRows(l.row))];
}

export interface InterlockSection {
  prod_session: KeyValueRow[];
  skips_24h: SkipRow[];
}

export interface VacuumRow {
  jobname: string;
  start_time: string;
  duration_s: number | null;
  status: string;
}

/** FIX-1194 — one bucket of `job startup timeout` failures (an hour, or a day). */
export interface ForkerBucketRow {
  /** The bucket label, already formatted UTC ("2026-09-07 06:00" / "2026-09-07"). */
  bucket: string;
  failures: number;
  /** Distinct jobids that failed to start in this bucket. */
  jobs_affected: number;
}

/**
 * FIX-1194 — for one burst hour, the longest job that OVERLAPPED it and was
 * NOT itself a startup timeout. The forker hypothesis says a big in-flight job
 * is what starved pg_cron of workers; this is the row that either names a
 * candidate or fails to, and the failure to name one is itself the finding.
 */
export interface ForkerRunningRow {
  bucket: string;
  jobname: string | null;
  start_time: string | null;
  wall_s: number | null;
  status: string | null;
}

/** FIX-1194 — a budget cancel, with the firing path that acted. */
export interface ForkerCancelRow {
  acted_at: string;
  jobname: string;
  age_seconds: number | null;
  budget_seconds: number | null;
  acted_via: string;
}

export interface ForkerSection {
  by_hour_24h: ForkerBucketRow[];
  by_day_7d: ForkerBucketRow[];
  /** Only for hours at or above BURST_THRESHOLD failures. */
  running_in_bursts: ForkerRunningRow[];
  cancels_7d: ForkerCancelRow[];
  /**
   * FIX-1208 — `pipeline_state.cron_watchdog_vercel.at`, the ISO timestamp the
   * Vercel watchdog path last stamped, or null when the key is absent.
   *
   * WHY THIS AND NOT `cancels_7d`. `acted_via` is written only when a cancel
   * happens, so it is a CHANGE proxy: on a healthy day it is silent, and its
   * silence cannot be told apart from the route never having run. The stamp is
   * written on EVERY call, which is what makes "is the second path alive?"
   * answerable on a quiet day — the question FIX-1208 was filed for.
   */
  vercel_liveness_at?: string | null;
  /**
   * FIX-1194 P1-B — `pipeline_state.box_health`, the every-minute probe's latest
   * stamp, or null when the key is absent. The probe keeps only its latest
   * reading; the day's startup-timeout series is the tables above.
   */
  box_health?: Record<string, unknown> | null;
  /** FIX-1125 — `pipeline_state.box_health_mem`, the 2-minute route's ON-box mirror. */
  box_health_mem?: Record<string, unknown> | null;
  /** FIX-1125 — the day's memory series from the OFF-box ring, or why this runner cannot read it. */
  mem_day?: MemDay;
  /**
   * FIX-1194 / FIX-1125 (cc-183) — the same day, summarised for banking: swap
   * rates, MemAvailable min / median, swap peak, gaps. null when this runner
   * cannot read the ring. A memory threshold is sized from seven of these.
   */
  memory_day?: MemoryDay | null;
  /**
   * FIX-1289 — the window `memory_day` covers: exactly `[slot − 24 h, slot)`,
   * slot = the 21:00Z that names this nominal day. Present whether or not the
   * ring held it (when it did not, `memory_day` is null and `mem_day` says why).
   */
  window?: MemoryWindow | null;
  /**
   * FIX-1289 — the run that banked `memory_day` for this window. Every later
   * run of the same nominal day KEEPS the committed value and carries this, so
   * the schedule fallback's rewrite of the file (FIX-1218) leaves the day as the
   * first run banked it. null when nothing was banked.
   */
  memory_day_banked_by?: MemoryBankedBy | null;
  /**
   * FIX-1124 — both crawls' LIFETIME skip counters, `pipeline_state.<key>.skips`
   * verbatim (`{<reason>: n, last_skip_at, last_skip_reason}`). Banked so the
   * next file can take a delta: nothing else keeps a history of them.
   */
  crawl_skips?: CrawlSkips | null;
  /** FIX-1124 — the previous nominal day's `forker.crawl_skips`, or why there is none. */
  crawl_skips_baseline?: CrawlSkipsBaseline;
  /** FIX-1124 — crawl units whose running span overlapped a peer's, last 24 h. */
  crawl_overlaps_24h?: CrawlOverlapRow[];
  /**
   * FIX-1270 — `pipeline_state.ec_arm_parked` verbatim: the generic EC arms
   * parked after two consecutive cancels, `{<arm>: {since, cancels,
   * last_detail, fp, log_id}}`. `{}` (or an absent key) is nothing parked;
   * undefined is a file that predates the reader.
   */
  ec_arm_parked?: Record<string, Record<string, unknown>> | null;
}

/** FIX-1124 — one crawl's lifetime counters, as `pipeline_state` holds them. */
export type CrawlSkipCounters = Record<string, number | string | null>;

export interface CrawlSkips {
  ec_crawl: CrawlSkipCounters | null;
  fe_crawl: CrawlSkipCounters | null;
  /** When this file read them — the delta's interval is read_at to read_at. */
  read_at: string;
}

export type CrawlSkipsBaseline =
  | { available: true; file: string; skips: CrawlSkips }
  | { available: false; file: string; reason: string };

/**
 * FIX-1124 — one overlap: a crawl unit (`entity_connections_rebuild` /
 * `financial_entity_totals_refresh`) whose span met a peer's
 * (`refresh_derived_mvs` / `run_rule_taggers`). A peer that waited in
 * peer_wait_gate starts its span after the wait: it was not running then.
 */
export interface CrawlOverlapRow {
  crawl: string;
  crawl_status: string | null;
  crawl_start: string | null;
  crawl_end: string | null;
  peer: string;
  peer_cadence: string | null;
  peer_start: string | null;
  peer_end: string | null;
}

/**
 * FIX-1124 — the reasons the "Crawl skips" table prints, in this order: the two
 * peer reasons first (what part 1 added), then the clock and the cooldown, then
 * the two throttles. A reason a crawl has never recorded reads 0.
 */
export const CRAWL_SKIP_REASONS = [
  "peer_running",
  "peer_due",
  "blackout",
  "cycle_cooldown",
  "backoff",
  "peer_backoff",
] as const;

/** FIX-1125 — the off-box ring's day, as the receipt carries it. */
export type MemDay =
  | {
      available: true;
      n: number;
      first_at: string | null;
      last_at: string | null;
      min_mb: number | null;
      min_at: string | null;
      median_mb: number | null;
      max_mb: number | null;
      mem_total_mb: number | null;
    }
  | { available: false; reason: string };

/**
 * FIX-1194 P1-B — the probe is stale past THREE missed every-minute firings.
 * That is the design's signal ("stale > 3 min") and box_is_saturated()'s
 * default (180 s), so the receipt and the helper say the same thing.
 */
export const BOX_HEALTH_PROBE_STALE_MIN = 3;
/** FIX-1125 — the 2-minute route: five missed firings, VERCEL_LIVENESS_STALE_MIN's reasoning. */
export const BOX_HEALTH_MEM_STALE_MIN = 10;

/**
 * A stamp's liveness, in vercelLivenessVerdict's shape and vocabulary
 * (`missing` / `in-band`, rule 48). A stamp NEWER than the file's clock (the
 * file's clock is taken before its queries run) reads as 0.0 min rather than a
 * negative age.
 */
export function stampLivenessVerdict(
  label: string,
  source: string,
  at: unknown,
  asOf: string,
  staleMin: number,
  staleMeans: string,
): { verdict: Verdict; age_min: number | null; line: string } {
  if (typeof at !== "string" || at === "") {
    return {
      verdict: "missing",
      age_min: null,
      line: label + " last stamped **never** — `" + source + "` is absent.",
    };
  }
  const t = Date.parse(at);
  const ref = Date.parse(asOf);
  if (Number.isNaN(t) || Number.isNaN(ref)) {
    return { verdict: "missing", age_min: null, line: label + " last stamped `" + at + "` — unparseable timestamp." };
  }
  const ageMin = Math.max(0, (ref - t) / 60000);
  const stale = ageMin > staleMin;
  return {
    verdict: stale ? "missing" : "in-band",
    age_min: ageMin,
    line:
      label + " last stamped " + at + " (" + ageMin.toFixed(1) + " min before this file)" +
      (stale ? " — **missing**: more than " + staleMin + " min. " + staleMeans : ""),
  };
}

const n0 = (v: unknown): string => (v === null || v === undefined ? "—" : String(v));

/** FIX-1386 — how many busy instants §9 prints; the JSON carries the rest. */
const BUSY_INSTANTS_INLINE = 8;

const hhmm = (iso: string | null | undefined): string => (iso ? iso.slice(11, 16) + "Z" : "—");

/** FIX-1386 — the IO line's instants. A day banked before cc-265 has none, and FIX-1289 keeps it so. */
function instantsText(io: IoDay): string {
  const all = io.busy_instants;
  if (all === undefined) return "Instants: n/a (banked before cc-265).";
  const shown = all.slice(0, BUSY_INSTANTS_INLINE).map((b) => {
    const mbps = b.read_mbps === null ? "—" : String(Math.round(b.read_mbps * 10) / 10);
    const reads = b.reads_ps === null ? "—" : Math.round(b.reads_ps).toLocaleString("en-US");
    return hhmm(b.at) + " (" + Math.round(b.io_time_pct) + " %, " + mbps + " MB/s, " + reads + " r/s)";
  });
  const more = all.length - shown.length;
  const dropped = io.busy_instants_truncated ?? 0;
  if (more > 0 || dropped > 0) {
    shown.push("+ " + more + " more in the JSON" + (dropped > 0 ? ", " + dropped + " dropped at the cap" : ""));
  }
  return (
    "Busy instants: " + (all.length === 0 ? "none" : shown.join(" · ")) + ". Swap max at " +
    hhmm(io.swap_max_at) + "; MemAvailable min at " + hhmm(io.mem_available_min_at) + "."
  );
}

/**
 * FIX-1397 — root's mean read size, the attribution instrument: ~4–8 KiB is
 * page-sized (faults, swap), 64 KiB and up file-backed sequential. Days banked
 * before cc-267's sampler carry no read count and print n/a.
 */
function rootReadsText(root: RootDay): string {
  if (root.mean_read_kib === undefined || root.mean_read_kib === null || root.root_reads === undefined || root.root_reads === null) {
    return " · root mean read n/a";
  }
  const part = root.reads_hours !== undefined && root.reads_hours !== null && root.hours !== null && root.reads_hours < root.hours - 0.05
    ? ", over the last " + Math.round(root.reads_hours * 10) / 10 + " h"
    : "";
  return " · root mean read **" + root.mean_read_kib + " KiB** (" + root.root_reads.toLocaleString("en-US") + " reads" + part + ")";
}

/** FIX-1386 — the Root budget bullet. The file-backed clause is a hypothesis and says so. */
function rootBudgetText(root: RootDay | undefined): string {
  if (root === undefined) return "Root budget: n/a (banked before cc-265).";
  if (root.hours === null) return "Root budget (24 h): **missing** — " + root.reason + ".";
  const gb = (v: number | null) => (v === null ? "n/a" : v + " GB");
  return (
    "Root budget (" + Math.round(root.hours * 10) / 10 + " h, banked as `forker.memory_day.io.root`): root read **" +
    gb(root.root_read_gb) + "** · /data " + gb(root.data_read_gb) + " · swap-in " + gb(root.swap_in_gb) +
    (root.swap_in_share_pct === null ? "" : " (" + root.swap_in_share_pct + " % of root)") +
    " · major faults " + gb(root.majfault_gb) +
    (root.majfault_gb === null ? "" : " at one 4 KiB page per fault, a floor") +
    rootReadsText(root) +
    " — hypothesis, not measured: the rest of root's reads are file-backed (binaries, libraries, logs, WAL on root?)." +
    (root.reason === null ? "" : " (" + root.reason + ").")
  );
}

/** cc-468 — how many samples at 900 or over §9 prints; the JSON lists more. */
const OVER_INLINE = 8;

/** One sample at 900 or over, and what the ring cannot say about it. */
function overText(s: OverSample): string {
  const gap = s.missing_neighbour;
  return (
    s.swap_mb + " MB at " + hhmm(s.at) + " (MemAvailable " + s.mem_avail_mb + " MB" +
    (s.in_backup_hour ? ", inside the backup hour" : "") + ")" +
    (gap === null
      ? ""
      : gap === "both"
        ? "; the samples before and after it are missing from the ring, so two running cannot be ruled out"
        : "; the sample " + gap + " it is missing from the ring, so two running cannot be ruled out")
  );
}

/**
 * cc-468 — the restart rule's two lines (Craig's rulings 8 and 18) and the day
 * around them, one paragraph each. Printed only: nothing reads `fired`.
 */
export function restartLinesText(r: RestartLines | undefined): string[] {
  if (r === undefined) return ["Restart lines: n/a (banked before cc-468)."];
  const mb = (v: number | null) => (v === null ? "—" : (v > 0 ? "+" : "") + v + " MB");
  const over = r.line_900;
  const more = over.n - Math.min(over.n, OVER_INLINE);
  const listed = over.samples.slice(0, OVER_INLINE).map(overText).join(" · ") + (more > 0 ? " · + " + more + " more" : "");
  const step = r.line_650;
  const h = r.backup_hour;
  const l = r.level;
  const run = l?.longest_run_650 ?? null;
  const t = r.status_ticks;
  return [
    "Restart rule, the " + SWAP_LINE_MB + " line (swap at " + SWAP_LINE_MB + " MB or over outside 11:10–12:10Z, or two samples running inside it): " +
      (over.fired ? "**REACHED**. " : "not reached. ") +
      (over.n === 0
        ? "No sample at " + SWAP_LINE_MB + " or over."
        : over.n + (over.n === 1 ? " sample" : " samples") + " at " + SWAP_LINE_MB + " or over: " + listed + "." +
          (over.fired ? "" : " Listed, not acted on.")),
    "Restart rule, the " + STEP_LINE_MB + " line (a step: the lowest swap over 90 minutes at " + STEP_LINE_MB + " MB or over): " +
      (step.floor_mb === null
        ? "**not judged** — no 90 minutes in the window hold 36 samples."
        : (step.fired ? "**REACHED**" : "not reached") + ". The day's highest 90-minute floor is **" + step.floor_mb +
          " MB**, over the 90 minutes to " + hhmm(step.at) + "."),
    "Backup hour (11:10–12:10Z): " +
      (h === null
        ? "not whole in the window."
        : "swap peaked at **" + h.peak_mb + " MB** at " + hhmm(h.peak_at) + " with MemAvailable " + h.mem_avail_at_peak_mb +
          " MB, " + mb(h.difference_mb) + " against the " + h.base_median_mb + " MB median of 10:40–11:10Z (" + h.samples + " of 30 samples)."),
    "Swap over the day, the backup hour left out: " +
      (l === null
        ? "no samples."
        : "mean / p50 / p90 **" + l.mean_mb + " / " + l.p50_mb + " / " + l.p90_mb + " MB**; " + l.over_650 + " of " + l.samples +
          " samples at " + STEP_LINE_MB + " or over" +
          (run === null ? "." : ", the longest run " + run.samples + " (" + hhmm(run.from) + " → " + hhmm(run.to) + ").")),
    "Status ticks (swap at each `:00` sample against the one four minutes later): " +
      (t.n === 0
        ? "none in the window."
        : t.n + " ticks, median " + mb(t.median_change_mb) + "; " + t.up_100 + " rose 100 MB or more, " + t.down_100 + " fell 100 MB or more."),
  ];
}

/**
 * FIX-1194 P1-B / FIX-1125 — the §9 "Box health" lines. Pure, so the section is
 * testable without a database or Upstash.
 */
export function boxHealthLines(f: ForkerSection, asOf: string): string[] {
  const out: string[] = [];
  const bh = f.box_health ?? null;
  const mem = f.box_health_mem ?? null;

  out.push(
    stampLivenessVerdict(
      "Probe (`box-health-probe`, every minute)",
      "pipeline_state.box_health",
      bh?.["at"],
      asOf,
      BOX_HEALTH_PROBE_STALE_MIN,
      "The probe is a pg_cron firing, so a stale stamp IS the saturation signal — the forker could not start it, or the job is off.",
    ).line,
  );
  if (bh !== null) {
    const wall = (bh["watchdog_max_wall_10m"] ?? {}) as Record<string, unknown>;
    const b = (bh["backends"] ?? {}) as Record<string, unknown>;
    out.push("");
    out.push(
      "Latest probe reading: startup timeouts " + n0(bh["startup_timeouts_10m"]) + " (10 min) / " +
        n0(bh["startup_timeouts_60m"]) + " (60 min); watchdog max wall over 10 min " +
        n0(wall["budget"]) + " s (budget) / " + n0(wall["unit"]) + " s (unit); running budgeted jobs " +
        n0(bh["running_budgeted_jobs"]) + ", over budget " + n0(bh["running_over_budget"]) +
        "; client backends " + n0(b["client"]) + " of " + n0(b["max_connections"]) + " (" +
        n0(b["active"]) + " active, " + n0(b["idle_in_txn"]) + " idle in txn, " +
        n0(b["lock_waiting"]) + " lock-waiting); probe " + n0(bh["probe_ms"]) + " ms.",
    );
  }
  out.push("");
  out.push(
    stampLivenessVerdict(
      "Memory mirror (`/api/cron/box-health`, every 2 min)",
      "pipeline_state.box_health_mem",
      mem?.["at"],
      asOf,
      BOX_HEALTH_MEM_STALE_MIN,
      "The route's ON-box stamp has stopped landing; the off-box ring may still be fine (below).",
    ).line,
  );
  if (mem !== null) {
    const MB = 1024 * 1024;
    const num = (k: string) => (typeof mem[k] === "number" ? (mem[k] as number) : null);
    const avail = num("mem_available_bytes");
    const total = num("mem_total_bytes");
    const swapT = num("swap_total_bytes");
    const swapF = num("swap_free_bytes");
    out.push("");
    out.push(
      "Latest memory reading: " +
        (avail === null ? "—" : Math.round(avail / MB) + " MB") + " available of " +
        (total === null ? "—" : Math.round(total / MB) + " MB") +
        (avail !== null && total ? " (" + ((100 * avail) / total).toFixed(1) + " %)" : "") +
        ", swap in use " + (swapT !== null && swapF !== null ? Math.round((swapT - swapF) / MB) + " MB" : "—") +
        ", load1 " + n0(mem["load1"]) + ".",
    );
  }
  out.push("");
  const day = f.mem_day;
  if (day === undefined) {
    out.push("Day's memory series (off-box ring): not read.");
  } else if (!day.available) {
    out.push(
      "Day's memory series (off-box ring): **not available from this runner** — " + day.reason +
        ". `pnpm --filter @civitics/data data:box-health:series` reads the ring from anywhere with the " +
        "Upstash credentials and opens no Postgres connection; it is the instrument for this series.",
    );
  } else if (day.n === 0) {
    out.push("Day's memory series (off-box ring): the ring holds no samples from the last 24 h.");
  } else {
    out.push(
      "Day's memory series (off-box ring, " + (f.window ? "the window below" : "last 24 h") + "): " + day.n + " samples " + n0(day.first_at) + " → " +
        n0(day.last_at) + "; MemAvailable min **" + n0(day.min_mb) + " MB** (at " + n0(day.min_at) +
        ") / median " + n0(day.median_mb) + " MB / max " + n0(day.max_mb) + " MB" +
        (day.mem_total_mb !== null ? " of " + day.mem_total_mb + " MB" : "") + ".",
    );
  }
  const md = f.memory_day ?? null;
  if (md !== null && md.samples > 0) {
    const r = (s: { p50: number | null; p95: number | null; max: number | null }) =>
      n0(s.p50) + " / " + n0(s.p95) + " / " + n0(s.max);
    out.push("");
    out.push(
      "Memory series (24 h, banked as `forker.memory_day`): swap-in p50/p95/max **" + r(md.swapin_per_s) +
        "** pages/s, swap-out " + r(md.swapout_per_s) + " pages/s; MemAvailable min **" +
        n0(md.mem_available_mb.min) + " MB** / p50 " + n0(md.mem_available_mb.p50) + " MB; swap in use max " +
        n0(md.swap_used_mb.max) + " MB; gaps " + md.gaps + " (intervals over 6 min, not rated).",
    );
  }
  // FIX-1375 (cc-262) — the disk series, banked inside memory_day as `io`.
  if (md !== null && md.samples > 0) {
    const io = md.io;
    out.push("");
    if (io === undefined || io.rated === 0) {
      out.push(
        "IO (24 h): **missing** — no sample in the window carries disk rates (the sampler shipped with cc-262 on " +
          "2026-11-03; a day banked before it has none). FIX-1375's `io:` rung is sized from this line.",
      );
    } else {
      const r = (s: { p50: number | null; p95: number | null; max: number | null }) =>
        n0(s.p50) + " / " + n0(s.p95) + " / " + n0(s.max);
      out.push(
        "IO (24 h, banked as `forker.memory_day.io`, /data): read MB/s p50/p95/max **" + r(io.read_mbps) +
          "**, write " + r(io.write_mbps) + "; all disks " + r(io.all_mbps) + " MB/s; io_time p95/max **" +
          n0(io.io_time_pct.p95) + " / " + n0(io.io_time_pct.max) + " %**; **" + io.minutes_busy +
          " min** at io_time ≥ 90 %; rated " + io.rated + " of " + md.samples + " samples. " + instantsText(io),
      );
      out.push("");
      out.push(rootBudgetText(io.root));
    }
    // cc-468 — banked inside memory_day as `restart_lines`.
    for (const line of restartLinesText(md.restart_lines)) out.push("", line);
  }
  // FIX-1289 — which window, and who banked it.
  const w = f.window ?? null;
  if (w !== null) {
    const by = f.memory_day_banked_by ?? null;
    out.push("");
    out.push(
      "Memory window (FIX-1289): " + w.from + " → " + w.to + ", " +
        (md === null
          ? "**not banked**."
          : "banked by " + (by === null ? "an unrecorded run" : by.run_id === null ? "a hand run" : "run " + by.run_id) +
            (by === null ? "" : " at " + by.at) +
            (by !== null && by.at !== asOf ? " — kept: this run did not bank it again." : ".")),
    );
  }
  return out;
}

/** FIX-1124 — the nominal day before `date` (YYYY-MM-DD), whose file is the delta's baseline. */
export function previousNominalDay(date: string): string {
  return new Date(Date.parse(date + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
}

/** FIX-1289 — a memory window, `[from, to)`, as ISO instants. */
export type MemoryWindow = { from: string; to: string };

/** FIX-1289 — who banked a window: the GHA run (null for a hand run) and when. */
export type MemoryBankedBy = { run_id: number | null; at: string };

/**
 * FIX-1289 — the window a nominal day banks: `[slot − 24 h, slot)`, where slot
 * is `slotHourUtc` on the day BEFORE `date` — the nightly that names `date`
 * fires then (FIX-1163). So consecutive nominal days tile with no gap and no
 * overlap, whenever each day's receipts run actually wrote.
 */
export function memoryWindow(date: string, slotHourUtc: number): MemoryWindow {
  const to = Date.parse(previousNominalDay(date) + "T00:00:00Z") + slotHourUtc * 3_600_000;
  return { from: new Date(to - 86_400_000).toISOString(), to: new Date(to).toISOString() };
}

/**
 * FIX-1289 — bank exactly `window` from the ring, or refuse it.
 *
 * Refused (memory_day null, `day` says why) when the window has not closed or
 * when the ring's OLDEST sample is after `window.from`: a ring that does not
 * reach back to the window's start would bank a short day, and the head it
 * drops is the previous nightly (cc-202). Before FIX-1289 this banked "the 24 h
 * ending at write time", which moved with every run of the day.
 */
export function bankMemoryWindow(
  newestFirst: BoxHealthSample[],
  window: MemoryWindow,
  now: Date,
): { day: MemDay; memory_day: MemoryDay | null } {
  const refuse = (reason: string) => ({ day: { available: false as const, reason }, memory_day: null });
  if (now.getTime() < Date.parse(window.to)) {
    return refuse("window " + window.from + " → " + window.to + " has not closed at " + now.toISOString());
  }
  const times = newestFirst.map((x) => Date.parse(x.route_at)).filter((t) => Number.isFinite(t));
  if (times.length === 0) return refuse("the ring holds no samples; window " + window.from + " → " + window.to + " not held");
  const oldest = new Date(Math.min(...times)).toISOString();
  const newest = new Date(Math.max(...times)).toISOString();
  if (Date.parse(oldest) > Date.parse(window.from)) {
    return refuse("ring holds " + oldest + " → " + newest + "; window " + window.from + " → " + window.to + " not held");
  }
  const rows = windowRows(newestFirst, window);
  const st = seriesStats(rows, newestFirst);
  // cc-468 — over the whole ring: the window's first 90 minutes look back past `from`.
  const whole = windowRows(newestFirst, { from: oldest, to: new Date(Date.parse(newest) + 1).toISOString() });
  return {
    day: { available: true, ...st },
    memory_day: { ...memoryDay(rows, st), restart_lines: restartLines(whole, window) },
  };
}

/**
 * FIX-1289 — write-once. Given the COMMITTED file for this nominal day (null =
 * none), the day it already banked for `window`, or null when this run must
 * compute it: no file, an unparseable one, a day that was refused, a pre-1289
 * file with no window, or a different window. Only the memory keys are kept —
 * the rest of the file is rewritten as FIX-1218 intends.
 */
export function keptMemoryDay(
  committedJson: string | null,
  window: MemoryWindow,
): { mem_day: MemDay; memory_day: MemoryDay; banked_by: MemoryBankedBy | null } | null {
  if (committedJson === null) return null;
  let forker: Partial<ForkerSection> | undefined;
  try {
    forker = (JSON.parse(committedJson) as { forker?: Partial<ForkerSection> }).forker;
  } catch {
    return null;
  }
  const w = forker?.window;
  const md = forker?.memory_day ?? null;
  if (md === null || !w || w.from !== window.from || w.to !== window.to) return null;
  return {
    mem_day: forker?.mem_day ?? { available: false, reason: "kept memory_day; the committed file carried no mem_day" },
    memory_day: md,
    banked_by: forker?.memory_day_banked_by ?? null,
  };
}

/**
 * FIX-1124 — the baseline from the previous day's JSON text (`null` = no such
 * file). Pure: the caller reads the file, so a missing, unparseable or
 * pre-FIX-1124 file is a stated reason and never a throw.
 */
export function crawlSkipsBaselineFrom(file: string, json: string | null): CrawlSkipsBaseline {
  if (json === null) return { available: false, file, reason: file + " does not exist" };
  let parsed: { forker?: { crawl_skips?: CrawlSkips | null } };
  try {
    parsed = JSON.parse(json) as typeof parsed;
  } catch (err) {
    return { available: false, file, reason: file + " is unparseable (" + (err instanceof Error ? err.message : String(err)) + ")" };
  }
  const skips = parsed.forker?.crawl_skips ?? null;
  if (skips === null || typeof skips.read_at !== "string") {
    return { available: false, file, reason: file + " carries no forker.crawl_skips (it predates FIX-1124)" };
  }
  return { available: true, file, skips };
}

/**
 * FIX-1124 — the §9 "Crawl skips" lines: each crawl's skip counters as a 24 h
 * delta against the previous day's file (the counters are lifetime totals and
 * nothing else keeps their history), then the crawl↔peer overlap count. Pure,
 * so both shapes — baseline present / absent — are testable without a file.
 */
export function crawlSkipLines(f: ForkerSection): string[] {
  const out: string[] = [];
  const cur = f.crawl_skips ?? null;
  if (cur === null) {
    out.push("Crawl skips: not read.");
    return out;
  }
  const base = f.crawl_skips_baseline;
  const crawls = ["ec_crawl", "fe_crawl"] as const;
  const count = (c: CrawlSkipCounters | null | undefined, reason: string): number => {
    const v = c?.[reason];
    return typeof v === "number" ? v : 0;
  };
  const was = base?.available === true ? base.skips : null;

  if (base?.available === true) {
    const hours = (Date.parse(cur.read_at) - Date.parse(base.skips.read_at)) / 3_600_000;
    out.push(
      "Crawl skips — delta of the lifetime counters against `" + base.file + "` (read " + base.skips.read_at +
        " → " + cur.read_at + (Number.isFinite(hours) ? ", " + hours.toFixed(1) + " h" : "") +
        "). A skip that writes no `data_sync_log` row (every reason but the two throttles) is visible only here.",
    );
  } else {
    out.push(
      "Crawl skips — **no baseline** (" + (base === undefined ? "previous day's file not read" : base.reason) +
        "), so these are the LIFETIME counters, read " + cur.read_at + ". The next file takes its delta against this one.",
    );
  }
  out.push("");
  out.push(
    table(
      ["crawl", ...CRAWL_SKIP_REASONS, "last skip"],
      crawls.map((k) => {
        const now = cur[k];
        return [
          k,
          ...CRAWL_SKIP_REASONS.map((r) => {
            if (was === null) return count(now, r);
            const d = count(now, r) - count(was[k], r);
            // A negative delta is a counter someone reset, not negative skips.
            return d < 0 ? "reset (" + count(now, r) + ")" : d;
          }),
          now === null ? "—" : String(now["last_skip_reason"] ?? "—") + " @ " + String(now["last_skip_at"] ?? "—"),
        ];
      }),
    ).trimEnd(),
  );

  const ov = f.crawl_overlaps_24h ?? [];
  out.push("");
  out.push(
    "Crawl↔peer overlaps, last 24 h: **" + ov.length + "**" +
      (ov.length === 0
        ? " — no crawl unit's span met a `refresh_derived_mvs` or `run_rule_taggers` run."
        : ". The weekly cadences share these pipeline names and are not peer_due (not daily-form), so a " +
          "Tuesday row may be one; the `cadence` column says."),
  );
  if (ov.length > 0) {
    out.push("");
    out.push(
      table(
        ["crawl", "status", "crawl span", "peer", "cadence", "peer span"],
        ov.map((r) => [
          r.crawl,
          r.crawl_status,
          (r.crawl_start ?? "—") + " → " + (r.crawl_end ?? "running"),
          r.peer,
          r.peer_cadence,
          (r.peer_start ?? "—") + " → " + (r.peer_end ?? "running"),
        ]),
      ).trimEnd(),
    );
  }
  return out;
}

/**
 * FIX-1270 — the §9 "Parked EC arms" line. A parked arm is skipped by every
 * crawl firing until its source fingerprint moves or an operator deletes its
 * key, so its edges are as stale as `since`: this line is where that shows.
 * Pure; empty is the healthy reading and says so.
 */
export function parkedArmLines(f: ForkerSection): string[] {
  const parked = f.ec_arm_parked;
  if (parked === undefined) return ["Parked EC arms (FIX-1270): not read."];
  const arms = Object.entries(parked ?? {});
  if (arms.length === 0) {
    return ["Parked EC arms (FIX-1270): **none** — no generic arm has two consecutive cancels."];
  }
  const s = (v: unknown): string => (v === null || v === undefined ? "—" : String(v));
  return [
    "Parked EC arms (FIX-1270): **" + arms.length + "** — skipped by every firing until the source " +
      "fingerprint moves, or until `pipeline_state.ec_arm_parked->'<arm>'` is deleted. Their edges are as " +
      "stale as `since`.",
    "",
    table(
      ["arm", "since", "cancels", "fp parked on", "last cancel"],
      arms.map(([arm, v]) => [arm, s(v["since"]), s(v["cancels"]), s(v["fp"]), s(v["last_detail"])]),
    ).trimEnd(),
  ];
}

/**
 * FIX-1308 — the unit dispatcher, as the receipts file carries it: the parts of
 * `get_dispatcher_status()` a daily reader needs, or `not_capturable` with
 * the reason when the function is not on the database (the migration has not
 * landed) or its read failed.
 */
export type UnitDispatcherReceipt =
  | { not_capturable: string }
  | {
      last_tick_at: string | null;
      last_tick_source: string | null;
      ticks_60m: number;
      expected_ticks_60m: number;
      decisions_24h: Record<string, number>;
      live_count: number;
      eligible_rows: number;
      pause: boolean | null;
    };

/** get_dispatcher_status()'s jsonb → the receipt. Null (a failed read) is not capturable. */
export function unitDispatcherFromStatus(s: Record<string, unknown> | null | undefined): UnitDispatcherReceipt {
  if (s === null || s === undefined || typeof s !== "object") {
    return { not_capturable: "get_dispatcher_status() read failed" };
  }
  const n = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0) || 0);
  const decisions: Record<string, number> = {};
  for (const [k, v] of Object.entries((s["decisions_24h"] ?? {}) as Record<string, unknown>)) decisions[k] = n(v);
  const dials = (s["dials"] ?? null) as Record<string, unknown> | null;
  const registry = (s["registry"] ?? null) as Record<string, unknown> | null;
  return {
    last_tick_at: typeof s["last_tick_at"] === "string" ? (s["last_tick_at"] as string) : null,
    last_tick_source: typeof s["last_tick_source"] === "string" ? (s["last_tick_source"] as string) : null,
    ticks_60m: n(s["ticks_60m"]),
    expected_ticks_60m: n(s["expected_ticks_60m"]),
    decisions_24h: decisions,
    live_count: Array.isArray(s["live"]) ? (s["live"] as unknown[]).length : 0,
    eligible_rows: n(registry?.["eligible"]),
    pause: typeof dials?.["pause"] === "boolean" ? (dials["pause"] as boolean) : null,
  };
}

/**
 * FIX-1343 — the §9 stall-minute line, the cc-242 census's distress instrument
 * (docs/audits/2026-10-22-context-and-io-census.md §B1): runs of the four
 * monitors — box-health-probe, the two 2-minute watchdogs and dispatcher-tick,
 * each normally under 1 s — that took > 10 s, and `job startup timeout` rows,
 * over the last 24 h. `stall_minutes` counts the distinct minutes holding such
 * a run.
 */
export interface StallMinutesReceipt {
  stall_minutes: number;
  runs_over_10s: number;
  probe: number;
  watchdogs: number;
  tick: number;
  startup_timeouts: number;
}

/** FIX-1343 — the line. Pure. `undefined` is a file written before the reader existed. */
export function stallMinutesLine(s: StallMinutesReceipt | undefined): string {
  const head = "Stall minutes (24 h, FIX-1343): ";
  if (s === undefined) return head + "not read.";
  if (s.runs_over_10s === 0 && s.startup_timeouts === 0) return head + "none";
  return (
    head + s.stall_minutes + " min over " + s.runs_over_10s + " run(s) > 10 s (probe " + s.probe +
    " · watchdogs " + s.watchdogs + " · tick " + s.tick + ") · startup timeouts " + s.startup_timeouts
  );
}

/**
 * FIX-1308 — the §9 dispatcher line. Pure. `undefined` is a file written before
 * the reader existed ("not read"); `not_capturable` is a database without the
 * migration; otherwise the cadence, the 24 h decisions, the eligible rows and
 * the pause dial — paused is bold, because a paused dispatcher arms nothing.
 */
export function unitDispatcherLine(d: UnitDispatcherReceipt | undefined, asOf: string): string {
  if (d === undefined) return "Dispatcher (FIX-1308): not read.";
  if ("not_capturable" in d) return "Dispatcher (FIX-1308): not capturable — " + d.not_capturable + ".";
  const t = d.last_tick_at === null ? NaN : Date.parse(d.last_tick_at);
  const ref = Date.parse(asOf);
  const last =
    Number.isNaN(t) || Number.isNaN(ref)
      ? "last never"
      : "last " + ((ref - t) / 60_000).toFixed(1) + " min before this file, " + (d.last_tick_source ?? "?");
  const c = (k: string) => d.decisions_24h[k] ?? 0;
  return (
    "Dispatcher (FIX-1308): " + d.ticks_60m + "/" + d.expected_ticks_60m + " ticks last 60 min (" + last + "); " +
    "24 h: " + c("armed") + " armed / " + c("reaped") + " reaped / " + c("missed") + " missed / " +
    c("skipped") + " skipped; " + d.eligible_rows + " eligible rows; " +
    (d.pause === true ? "pause **true**" : "pause " + String(d.pause))
  );
}

/**
 * FIX-1309 (cc-379) — the receipt's top-level `cron_job_budget`: the static
 * rows (every row that is not a dispatcher one-shot) read against
 * `job_registry`, or `not_capturable` when the read failed.
 */
export type CronJobBudgetReceipt = { not_capturable: string } | CronJobBudgetStatic;

const fmtBudget = (s: number | null): string => (s === null ? "none" : s + " s");

/**
 * FIX-1309 — the §9 line. Pure. `undefined` is a file written before the reader
 * existed. A nonzero count is bold and is followed by the jobs it names; a row
 * that differs prints both budgets. Never a reason to UPDATE a row by hand:
 * the names go to Craig.
 */
export function cronJobBudgetLine(b: CronJobBudgetReceipt | undefined): string {
  const head = "cron_job_budget: ";
  if (b === undefined) return head + "not read.";
  if ("not_capturable" in b) return head + "not capturable — " + b.not_capturable + ".";
  const n = (k: number) => (k > 0 ? "**" + k + "**" : String(k));
  let line =
    head + b.static_rows + " static rows; " + n(b.differ.length) + " differ from job_registry; " +
    n(b.no_registry.length) + " name no registry row";
  if (b.differ.length > 0) {
    line +=
      " — differ: " +
      b.differ.map((r) => r.job + " " + fmtBudget(r.budget_seconds) + " vs registry " + fmtBudget(r.registry_seconds)).join(", ");
  }
  if (b.no_registry.length > 0) line += " — no registry row: " + b.no_registry.join(", ");
  return line;
}

/**
 * FIX-1318 — one `dispatch_log` row with `decision = 'reaped'`, as read. `job`
 * is the REGISTRY name (`job_registry.job`), which is also the bands.json key —
 * never the one-shot's `disp-<job>-<epoch>` jobname, which no band names.
 */
export interface DispatchLogReapedRow {
  job: string;
  armed_jobname: string | null;
  armed_for: string | null;
  reaped_at: string | null;
  unit_ms: number | null;
  reason: string | null;
}

/**
 * FIX-1318 — a dispatched one-shot's firing, band-judged. `status` is the
 * reap's `run_status` prefix (`succeeded: …` / `failed: …`); `other` is the
 * reap of a job row unscheduled before it ran, which has no `unit_ms`. A
 * failed firing is `failed` whatever its duration, the same rule `verdictFor`
 * applies to a pg_cron firing; otherwise `unit_ms / 1000` goes through
 * `compareToBand`, so `above` means the same thing in §2 and here.
 */
export interface DispatchedFiring extends DispatchLogReapedRow {
  status: "succeeded" | "failed" | "other";
  band: Band | null;
  verdict: Verdict;
  detail: string | null;
}

/**
 * FIX-1318 — the receipt's top-level `dispatched`. A TOP-LEVEL key, never rows
 * in `cron_jobs[]`: check-job-registry and the board iterate that array, and
 * these are not pg_cron jobs the registry lists.
 */
export type DispatchedReceipt =
  | { not_capturable: string }
  | { firings: DispatchedFiring[]; missed_24h: number };

/**
 * FIX-1325 — one `public.job_registry` row as the receipt carries it: the
 * dispatcher's scheduling columns, without `note`, `unit_call` or timestamps.
 * The seed fences in supabase/migrations say where a row STARTED; the RETURN /
 * MOVE migrations UPDATE it afterwards, and CI has no database to see that.
 * scripts/check-job-registry.mjs compares the fences against this copy.
 */
export interface JobRegistrySnapshotRow {
  job: string;
  deadline_rule: string | null;
  unit_shape: string | null;
  priority: number | null;
  cost_class: string | null;
  cap_mb: number | null;
  exclusion_group: string | null;
  budget_seconds: number | null;
  gates: string[];
  phase_lock: boolean | null;
  by_window_minutes: number | null;
  yield_to: string[];
  anchor_cadence: string | null;
}

/** FIX-1325 — the receipt's top-level `job_registry`. */
export type JobRegistrySnapshot =
  | { not_capturable: string }
  | { snapshot_at: string; rows: JobRegistrySnapshotRow[] };

/** `text[]` as pg returns it (an array), or its `{a,b}` literal. */
function textArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v !== "string" || v === "{}" || v === "") return [];
  return v.replace(/^\{|\}$/g, "").split(",").map((s) => s.replace(/^"|"$/g, ""));
}

const snapStr = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const snapNum = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Raw `job_registry` rows → the snapshot: every row, the thirteen columns,
 * sorted by `job` in code-unit order (not the database collation, which
 * ignores the hyphens), so two reads of one registry are byte-identical. Pure.
 */
export function jobRegistrySnapshot(
  rows: readonly Record<string, unknown>[],
  snapshotAt: string,
): JobRegistrySnapshot {
  const out = rows.map(
    (r): JobRegistrySnapshotRow => ({
      job: String(r["job"]),
      deadline_rule: snapStr(r["deadline_rule"]),
      unit_shape: snapStr(r["unit_shape"]),
      priority: snapNum(r["priority"]),
      cost_class: snapStr(r["cost_class"]),
      cap_mb: snapNum(r["cap_mb"]),
      exclusion_group: snapStr(r["exclusion_group"]),
      budget_seconds: snapNum(r["budget_seconds"]),
      gates: textArray(r["gates"]),
      phase_lock: r["phase_lock"] === null || r["phase_lock"] === undefined ? null : r["phase_lock"] === true,
      by_window_minutes: snapNum(r["by_window_minutes"]),
      yield_to: textArray(r["yield_to"]),
      anchor_cadence: snapStr(r["anchor_cadence"]),
    }),
  );
  out.sort((a, b) => (a.job < b.job ? -1 : a.job > b.job ? 1 : 0));
  return { snapshot_at: snapshotAt, rows: out };
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const trimDetail = (s: string): string => (s.length > 120 ? s.slice(0, 119).trimEnd() + "…" : s);

/** Rows → band-judged firings. Pure. */
export function dispatchedFirings(rows: readonly DispatchLogReapedRow[], bands: Bands): DispatchedFiring[] {
  return rows.map((row) => {
    const reason = row.reason ?? "";
    const status: DispatchedFiring["status"] = /^succeeded:/.test(reason)
      ? "succeeded"
      : /^failed:/.test(reason)
        ? "failed"
        : "other";
    const band = bands[row.job] ?? null;
    if (status === "failed") return { ...row, status, band, verdict: "failed", detail: oneLine(reason) };
    const v = compareToBand(row.unit_ms === null ? null : row.unit_ms / 1000, band);
    // `other` has no measurement; the reap's own reason says why, and is the better detail.
    const detail = status === "other" && v.verdict === "missing" && reason !== "" ? oneLine(reason) : v.detail;
    return { ...row, status, band, verdict: v.verdict, detail };
  });
}

/**
 * FIX-1318 — the §9 sub-list under the dispatcher line. Pure. `undefined` is a
 * file written before the reader existed. One bullet per reaped one-shot:
 * registry job, armed-for time, the unit's wall in seconds, the verdict, and
 * the band it was judged against.
 */
export function dispatchedLines(d: DispatchedReceipt | undefined): string[] {
  if (d === undefined) return ["Dispatched (24 h, FIX-1318): not read."];
  if ("not_capturable" in d) return ["Dispatched (24 h, FIX-1318): not capturable — " + d.not_capturable + "."];
  const missed = d.missed_24h > 0 ? "; **missed " + d.missed_24h + "**" : "";
  if (d.firings.length === 0) return ["Dispatched (24 h, FIX-1318): none" + missed + "."];
  const hhmm = (v: string | null): string => {
    const t = v === null ? NaN : Date.parse(v);
    return Number.isNaN(t) ? "—" : new Date(t).toISOString().slice(11, 16) + "Z";
  };
  const out = [
    "Dispatched (24 h, FIX-1318): " + d.firings.length + " reaped, band-judged by registry job name" + missed + ".",
    "",
  ];
  for (const f of d.firings) {
    const secs = f.unit_ms === null ? "—" : (f.unit_ms / 1000).toFixed(3) + " s";
    // `no-band` already says there is no band; any other verdict names what it was judged against.
    const band = f.band !== null ? " (" + f.band.lo_s + "–" + f.band.hi_s + " s)" : f.verdict === "no-band" ? "" : " (no band)";
    const verdict = f.verdict === "in-band" || f.verdict === "no-band" ? f.verdict : "**" + f.verdict + "**";
    const why = f.detail !== null && f.verdict !== "in-band" && f.verdict !== "no-band" ? " — " + trimDetail(f.detail) : "";
    out.push("- `" + f.job + "` " + hhmm(f.armed_for) + " " + secs + " " + verdict + band + why);
  }
  return out;
}

/**
 * FIX-1208 — how stale the Vercel watchdog stamp may be before it is `missing`.
 *
 * The route fires every 2 minutes, so ten minutes is five missed firings. Two
 * or three would flag on ordinary Vercel cron jitter and a redeploy; an hour
 * would not notice an outage until long after the budget guard had been offline
 * for it. Five missed firings is the smallest window that is unambiguous.
 */
export const VERCEL_LIVENESS_STALE_MIN = 10;

/**
 * The §9 liveness reading: how old the stamp is, and whether that is a problem.
 *
 * `missing` is the existing verdict vocabulary (rule 48) rather than a new
 * word, so nothing downstream has to learn anything.
 */
export function vercelLivenessVerdict(
  at: string | null | undefined,
  asOf: string,
): { verdict: Verdict; age_min: number | null; line: string } {
  if (at === null || at === undefined || at === "") {
    return {
      verdict: "missing",
      age_min: null,
      line:
        "Vercel path last fired **never** — `pipeline_state.cron_watchdog_vercel` is absent. " +
        "Either the FIX-1208 migration is not on this database, or the route has not run since it was.",
    };
  }
  const t = Date.parse(at);
  const ref = Date.parse(asOf);
  if (Number.isNaN(t) || Number.isNaN(ref)) {
    return {
      verdict: "missing",
      age_min: null,
      line: "Vercel path last fired `" + at + "` — unparseable timestamp.",
    };
  }
  const ageMin = (ref - t) / 60000;
  const stale = ageMin > VERCEL_LIVENESS_STALE_MIN;
  return {
    verdict: stale ? "missing" : "in-band",
    age_min: ageMin,
    line:
      "Vercel path last fired " + at + " (" + ageMin.toFixed(1) + " min before this file)" +
      (stale
        ? " — **missing**: more than " + VERCEL_LIVENESS_STALE_MIN +
          " min, i.e. at least five missed `*/2` firings. The budget guard's second path is offline."
        : ""),
  };
}

/**
 * The failure count at which an hour is a BURST worth naming a suspect for.
 *
 * Three, not one. A single startup timeout in an hour is ordinary scheduler
 * noise — FIX-1073's tiers exist because the rate is never zero — and pairing
 * each one with "the longest job running at the time" would manufacture a
 * suspect for every hour of every day. The whole value of the third table is
 * that it is SPARSE: when it names something, something was there to name.
 */
export const BURST_THRESHOLD = 3;

// ---------------------------------------------------------------------------
// FIX-1189 O2 — §10, FEC id divergence
// ---------------------------------------------------------------------------

/** One `congress_legislator_ids_report` row, as the receipts carry it. */
export interface LegislatorIdsRun {
  started_at: string | null;
  status: string | null;
  error: string | null;
  /** The stamp's metadata — `stampMetadata()` in legislator-ids-report.ts. */
  metadata: Record<string, unknown> | null;
}

/**
 * The latest row of any status and the latest `complete` one — the Q_DAILY_RUN
 * split: a failed night is stated as what happened, and the last real reading
 * is still carried, labelled with when it was taken.
 */
export interface LegislatorIdsSection {
  latest: LegislatorIdsRun | null;
  complete: LegislatorIdsRun | null;
  /**
   * FIX-1189 O1 — the writer's latest `congress_legislator_ids_bind` row, any
   * status. Absent in files written before cc-193; null until the writer's
   * flag is set and it has run once.
   */
  bind?: LegislatorIdsRun | null;
}

/** The writer's line — what O1 did on its latest run. Empty when it never ran. */
export function legislatorIdsBindLines(bind: LegislatorIdsRun | null | undefined): string[] {
  if (bind === undefined || bind === null) return [];
  const meta = bind.metadata ?? {};
  const head = "O1 writer (`congress_legislator_ids_bind`) " + esc(bind.started_at) + " — ";
  if (bind.status === "complete") {
    const a = (meta["acted"] ?? {}) as Record<string, unknown>;
    return [
      head + "acted: bound **" + num0(a["bound"]) + "**, promoted **" + num0(a["promoted"]) +
        "**, prior_appended **" + num0(a["prior_appended"]) + "**, refused_changed **" +
        num0(a["refused_changed"]) + "** (a refusal is a row whose live id moved after the read).",
      "",
    ];
  }
  if (bind.status === "skipped") {
    return [head + "skipped: " + esc(String(meta["skip_reason"] ?? "(no reason)")) + ".", ""];
  }
  return [head + "**" + esc(bind.status) + "**" + (bind.error ? ": " + esc(bind.error) : "") + ".", ""];
}

/** A report older than this is `missing` — a nightly step that skipped a night. */
export const LEGISLATOR_IDS_STALE_HOURS = 48;

/** What each class means, in one clause — the counts table's third column. */
const LEGISLATOR_ID_CLASS_MEANING: Record<string, string> = {
  noop: "row agrees with the dataset",
  bindable: "row holds no id; current id determinable — O1 binds (§4 b)",
  prior_office_live: "live id is a prior-office id — O1 promotes (§4 c)",
  prior_incomplete: "live is current; listed prior-office ids missing from `prior_fec_candidate_ids`",
  unlisted_live_id: "row holds an id the dataset does not list — report only (D3)",
  double_claim: "another row (a stub, or a 2nd row) claims a listed id — a manifest (§4 d)",
  cross_bioguide_claim: "a listed id is held by ANOTHER member's row — a human (§4 e)",
  ambiguous_current: "dataset cannot name the current id, and the row needs it",
  dataset_lag: "dataset lists no id for the member (sworn-in lag)",
  no_bioguide: "no `congress_gov` key — invisible to O1",
};

interface LegislatorIdEntry {
  name?: string;
  state?: string | null;
  live?: string | null;
  current_id?: string | null;
  reason?: string;
  double_claim_split?: "current_id" | "other_id";
}

function entriesOf(meta: Record<string, unknown>, cls: string): LegislatorIdEntry[] {
  const top = (meta["top_20"] ?? {}) as Record<string, unknown>;
  const list = top[cls];
  return Array.isArray(list) ? (list as LegislatorIdEntry[]) : [];
}

/** How many current-id double claims §10 lists — every one the stamp carries. */
export const LEGISLATOR_IDS_CURRENT_LIST_MAX = 50;

/**
 * The double claims whose member's CURRENT id sits on another row — the
 * money-on-a-stub shape. Stamps from cc-193 on mark each entry; an older stamp
 * is read off its reason string (`<current_id> also claimed by …`).
 */
function currentIdDoubleClaims(meta: Record<string, unknown>): LegislatorIdEntry[] {
  return entriesOf(meta, "double_claim").filter((e) =>
    e.double_claim_split !== undefined
      ? e.double_claim_split === "current_id"
      : !!e.current_id && (e.reason ?? "").includes(e.current_id + " also claimed by"),
  );
}

/** The numbers of one complete report, rendered. */
function legislatorIdsReportLines(meta: Record<string, unknown>, classes: readonly string[]): string[] {
  const out: string[] = [];
  const counts = (meta["counts"] ?? {}) as Record<string, unknown>;
  const n = (k: string): number => Number(counts[k] ?? 0);
  const population = num0(meta["population"]);
  const sum = classes.reduce((a, k) => a + n(k), 0);
  out.push(
    table(
      ["class", "rows", "meaning"],
      [
        ...classes.map((k) => [k === "noop" ? k : "**" + k + "**", n(k), LEGISLATOR_ID_CLASS_MEANING[k] ?? ""]),
        ["_total_", sum, population === sum ? "= population (" + population + ") — reconciles" : "**≠ population " + population + "**"],
      ],
    ),
  );
  const split = (meta["double_claim_split"] ?? {}) as Record<string, unknown>;
  out.push(
    "`double_claim` split: **" + num0(split["current_id"]) + "** with the member's CURRENT id on another row " +
      "(the money-on-a-stub shape), **" + num0(split["other_id"]) + "** with a prior-office or other-office id " +
      "(a separate candidacy row).",
  );
  out.push("");
  const unmatched = (meta["unmatched_dataset_members"] ?? {}) as Record<string, unknown>;
  const ref = ((meta["dataset_ref"] ?? {}) as Record<string, unknown>)["current"] as Record<string, unknown> | undefined;
  out.push(
    "Dataset: **" + num0(meta["dataset_members"]) + "** current members, " + num0(meta["matched_dataset_members"]) +
      " matched to a row, **" + num0(unmatched["count"]) + "** unmatched; " + num0(meta["dataset_ambiguous_current"]) +
      " with an ambiguous current id; " + num0(meta["historical_members_count"]) + " historical members (a count, D4). " +
      "`legislators-current.json` ETag `" + String(ref?.["etag"] ?? "?") + "`, Last-Modified " +
      String(ref?.["last_modified"] ?? "?") + ".",
  );
  out.push("");
  for (const cls of ["bindable", "prior_office_live"]) {
    out.push("#### Top 20 `" + cls + "` — what O1 would act on");
    out.push("");
    out.push(
      table(
        ["name", "state", "live", "current id"],
        entriesOf(meta, cls)
          .slice(0, 20)
          .map((e) => [e.name ?? "—", e.state ?? null, e.live ?? null, e.current_id ?? null]),
      ),
    );
  }
  // cc-193 (D5): the current-id half of double_claim in full — the rows the
  // promotion's dataset key exists for. Up to 50, i.e. every one the stamp lists.
  const cur = currentIdDoubleClaims(meta);
  const curCount = num0(split["current_id"]);
  out.push(
    "#### `double_claim` with the member's CURRENT id on another row — " +
      (cur.length >= curCount ? "all " + curCount : cur.length + " of " + curCount + " (the stamp lists no more)"),
  );
  out.push("");
  out.push(
    table(
      ["name", "state", "live", "current id", "held by"],
      cur
        .slice(0, LEGISLATOR_IDS_CURRENT_LIST_MAX)
        .map((e) => [
          e.name ?? "—",
          e.state ?? null,
          e.live ?? null,
          e.current_id ?? null,
          heldBy(e.reason ?? "", e.current_id ?? null),
        ]),
    ),
  );
  for (const cls of ["unlisted_live_id", "double_claim", "cross_bioguide_claim"]) {
    const names = entriesOf(meta, cls)
      .slice(0, 5)
      .map((e) => (e.name ?? "—") + (e.state ? " (" + e.state + ")" : ""));
    out.push(
      "- `" + cls + "`: **" + n(cls) + "**" + (names.length > 0 ? " — " + names.join(", ") + (n(cls) > 5 ? ", …" : "") : ""),
    );
  }
  out.push("");
  return out;
}

/** The first 8 of the row id holding `current` — from the classifier's reason. */
function heldBy(reason: string, current: string | null): string | null {
  if (!current) return null;
  const m = reason.match(new RegExp(current + " also claimed by ([0-9a-f]{8})"));
  return m ? m[1]! + "…" : null;
}

function num0(v: unknown): number {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? x : 0;
}

/**
 * §10's body. `classes` is the classifier's own list (BINDING_ACTIONS), passed
 * in so this module keeps no second copy of it.
 */
export function legislatorIdsLines(
  s: LegislatorIdsSection | undefined,
  asOf: string,
  classes: readonly string[],
): string[] {
  const out: string[] = [];
  if (s === undefined) {
    out.push("_Not read — this file predates FIX-1189 O2._");
    out.push("");
    return out;
  }
  const ref = Date.parse(asOf);
  const ageH = (at: string | null): number | null => {
    const t = at === null ? NaN : Date.parse(at);
    return Number.isNaN(t) || Number.isNaN(ref) ? null : (ref - t) / 3_600_000;
  };
  const latest = s.latest;
  const latestAge = latest === null ? null : ageH(latest.started_at);
  if (latest === null || latestAge === null || latestAge > LEGISLATOR_IDS_STALE_HOURS) {
    out.push(
      "**missing** — no `congress_legislator_ids_report` row in the last " + LEGISLATOR_IDS_STALE_HOURS + " h" +
        (latest === null ? " (none ever)." : " (latest " + esc(latest.started_at) + ", status " + esc(latest.status) + ")."),
    );
    out.push("");
  } else if (latest.status !== "complete") {
    out.push(
      "Latest run " + esc(latest.started_at) + " — **" + esc(latest.status) + "**" +
        (latest.error ? ": " + esc(latest.error) : "") +
        ". A failed report stamps `failed`, never an empty `complete`.",
    );
    out.push("");
  } else {
    out.push("Latest run " + esc(latest.started_at) + " — complete, " + (latestAge ?? 0).toFixed(1) + " h before this file.");
    out.push("");
  }
  out.push(...legislatorIdsBindLines(s.bind));
  const c = s.complete;
  if (c === null || c.metadata === null) {
    out.push("_No complete report yet — nothing to count._");
    out.push("");
    return out;
  }
  if (latest !== null && c.started_at !== latest.started_at) {
    out.push("> The numbers below are the last COMPLETE report's, taken " + esc(c.started_at) + ".");
    out.push("");
  }
  out.push(...legislatorIdsReportLines(c.metadata, classes));
  return out;
}

/**
 * cc-468 — one `pipeline_state` `vacuum_left:<job>` key (FIX-1521): what the
 * job's last dispatched vacuum left dead, and the line it is held against. A
 * field is null when the key does not carry it in the expected type.
 */
export interface VacuumLeftKey {
  key: string;
  at: string | null;
  n_dead_tup: number | null;
  line: number | null;
  over: boolean | null;
}

export type VacuumLeftReceipt = { keys: VacuumLeftKey[] } | { not_capturable: string };

/** `pipeline_state` rows → the table's rows. A value of the wrong shape keeps its key and reads as dashes. */
export function vacuumLeftKeys(rows: readonly { key: unknown; value: unknown }[]): VacuumLeftKey[] {
  return rows.map((r) => {
    const v = (typeof r.value === "object" && r.value !== null ? r.value : {}) as Record<string, unknown>;
    const number = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);
    return {
      key: String(r.key),
      at: typeof v["at"] === "string" ? v["at"] : null,
      n_dead_tup: number(v["n_dead_tup"]),
      line: number(v["line"]),
      over: typeof v["over"] === "boolean" ? v["over"] : null,
    };
  });
}

/** §4's small table. A failed read says so; it is never "no keys". */
export function vacuumLeftLines(v: VacuumLeftReceipt | undefined): string[] {
  if (v === undefined) return ["Not read by this file."];
  if ("not_capturable" in v) return ["**not capturable** — " + v.not_capturable];
  if (v.keys.length === 0) return ["_No `vacuum_left:` keys._"];
  const over = v.keys.filter((k) => k.over === true).length;
  return [
    table(
      ["key", "at", "dead after", "line", "over"],
      v.keys.map((k) => {
        const cells = [k.key, k.at, k.n_dead_tup, k.line, k.over === null ? null : k.over ? "yes" : "no"];
        return k.over === true ? cells.map((c) => "**" + (c ?? "—") + "**") : cells;
      }),
    ),
    v.keys.length + (v.keys.length === 1 ? " key, " : " keys, ") + (over === 0 ? "none over its line." : "**" + over + " over its line**."),
  ];
}

export interface ReceiptsData {
  nominal_date: string;
  generated_at: string;
  target: string;
  target_host: string;
  nightly: NightlySection;
  cron_jobs: JobVerdict[];
  daily: DailySection;
  vacuums: VacuumRow[];
  /** FIX-1169 — the pre-vacuum visibility-map readings, one row per relation. */
  vm_probes: VmProbeRow[];
  /** cc-468 — the `vacuum_left:<job>` keys (FIX-1521). Absent in older files. */
  vacuum_left?: VacuumLeftReceipt;
  fec: FecSection;
  interlock: InterlockSection;
  canary: { run_started_at: string | null; conditions: CanaryCondition[] };
  sld: SldSection;
  /** FIX-1194 — §9, the forker. */
  forker: ForkerSection;
  /** FIX-1189 O2 — §10. Optional so a pre-O2 JSON still renders. */
  legislator_ids?: LegislatorIdsSection;
  /**
   * FIX-1308 — §9, the unit dispatcher. Optional so a pre-FIX-1308 JSON still
   * renders. Not `dispatcher`: `nightly.dispatcher` is the GHA nightly
   * dispatcher's stamp (FIX-1218), a different machine.
   */
  unit_dispatcher?: UnitDispatcherReceipt;
  /**
   * FIX-1318 — §9, the last 24 h's dispatched one-shots band-judged by registry
   * job name. Optional so an older JSON still renders. Top-level on purpose:
   * not inside `cron_jobs[]`, which the registry checker and the board iterate.
   */
  dispatched?: DispatchedReceipt;
  /** FIX-1343 — §9, the stall-minute line. Optional so an older JSON still renders. */
  stall_minutes?: StallMinutesReceipt;
  /**
   * FIX-1325 — the live `public.job_registry`, for check-job-registry.mjs. JSON
   * only: the `.md` renders nothing from it. Optional so an older JSON still
   * renders, and the checker treats a file without it as "no live snapshot".
   */
  job_registry?: JobRegistrySnapshot;
  /**
   * FIX-1309 (cc-379) — the static `cron_job_budget` rows against `job_registry`
   * (§9's `cron_job_budget:` line). Optional so an older JSON still renders.
   */
  cron_job_budget?: CronJobBudgetReceipt;
  /**
   * cc-494 — §13 (`money`, `holds`, `feeds`) and §9's three events. Each is
   * optional so an older JSON still renders, and each carries its own failure.
   */
  money?: MoneyReceipt | NotCapturable;
  holds?: HoldsReceipt;
  feeds?: FeedsReceipt;
  events?: EventsReceipt;
  not_capturable: string[];
  queries: QueryRecord[];
  /**
   * FIX-1475 ruling Z2 (cc-365) — §12, the person linker's dry run. Present on
   * the weekly file (and on a `--person-links` run) only: absent, the key is
   * left out of the JSON and the `.md` says nothing about it.
   */
  person_links?: PersonLinksReceipt;
}

// ---------------------------------------------------------------------------
// §12 — person links (FIX-1475 ruling Z2, cc-365)
// ---------------------------------------------------------------------------

export const PERSON_LINKS_HEADING = "## 12. Person links (FIX-1475): the linker's dry run";

/**
 * D2 — gathered on the weekly run, the file's own `isWeekly` (§1, from the
 * nightly's phase rows), or on any run given `--person-links`. When the phase
 * rows carry no `isWeekly` (none in the window, or their read failed), the
 * nominal day's weekday decides by weekly-gate.ts's rule: Sunday is weekly.
 */
export function personLinksWanted(o: { flag: boolean; isWeekly: boolean | null; nominalDate: string }): boolean {
  if (o.flag) return true;
  if (o.isWeekly !== null) return o.isWeekly;
  return new Date(o.nominalDate + "T00:00:00Z").getUTCDay() === 0;
}

/** §12's lines; none when the run did not gather it. A failed read is the heading and one line (D3). */
export function personLinksLines(r: PersonLinksReceipt | undefined, targetHost: string): string[] {
  if (r === undefined) return [];
  const out: string[] = [PERSON_LINKS_HEADING, ""];
  if ("error" in r) {
    out.push(
      "**Not read** — " + oneLine(r.error) + " (after " + r.elapsed_ms + " ms). The linker's dry run failed here; every other section of this file is whole.",
      "",
    );
    return out;
  }
  out.push(
    "Weekly (§1's `isWeekly`), or any run given `--person-links`. The linker's own dry run — `buildPlan` in " +
      "`scripts/link-official-persons.ts`, its three feed GETs and its reads — on this file's read-only session: " +
      "nothing is written and nothing is claimed. A **drift** row is a row the linker would write today; a hold " +
      "**new** or **gone** is one the newest committed manifest does not list, or lists and the plan no longer has. " +
      "What to do about either: `docs/OPERATIONS.md` §Person links → The weekly read.",
    "",
  );
  out.push(table(["feed", "entries", "Last-Modified"], r.feeds.map((f) => [f.file, f.entries, f.last_modified])));
  const kinds = Object.entries(r.read.links_by_kind)
    .map(([k, n]) => "`" + k + "` " + n)
    .join(" · ");
  out.push(
    table(
      ["as read", "value"],
      [
        ["`officials` rows", r.read.rows + " (a bioguide, a seed, or a claim on one of " + r.read.listed_ids + " listed ids)"],
        ["`official_redirects`", r.read.redirects],
        ["people", r.read.people],
        ["links", r.read.links + " (" + kinds + ")"],
        ["retired links (`feed_fec_id`, the ref ending ` retired`)", r.read.retired_links],
      ],
    ),
  );
  out.push(
    "**Plan:** " +
      Object.entries(r.plan.counts)
        .map(([c, n]) => c + " " + n)
        .join(" · ") +
      ". Already linked **" + r.plan.already_linked + "**; listings one row alone claims (`# single_row`) " + r.plan.single_row +
      "; `# mixed_claims` " + r.plan.mixed_claims + ".",
    "",
  );
  // cc-377: the reviewed list (K3) and the feeds' Wikidata ids (K4). Absent on a JSON twin built before them.
  if (r.plan.reviewed && r.plan.wikidata) {
    const lines = r.plan.reviewed.lines;
    const outcomes = Object.entries(r.plan.reviewed.outcomes).map(([k, n]) => k + " " + n).join(" · ");
    out.push(
      "**Reviewed list (K3):** link " + (lines["link"] ?? 0) + " · never " + (lines["never"] ?? 0) + " · hold " + (lines["hold"] ?? 0) +
        " lines; the link lines plan " + (outcomes === "" ? "nothing" : outcomes) +
        ". **Wikidata (K4):** " + r.plan.wikidata.links + " link" + (r.plan.wikidata.links === 1 ? "" : "s") +
        "; own-key listings with no bioguide row " + r.plan.wikidata.no_primary +
        "; `wikidata_not_own` " + r.plan.wikidata.not_own + " (a `Q` that is not its row's own key decides nothing).",
      "",
    );
  }

  if (r.drift.total === 0) {
    out.push("**Drift: 0** — the linker would write nothing.", "");
  } else {
    out.push("**Drift: " + r.drift.total + " row" + (r.drift.total === 1 ? "" : "s") + " the linker would write.**", "");
    out.push(
      table(
        ["bioguide", "class", "row", "tier", "role", "evidence", "reason"],
        r.drift.rows.map((x) => [x.person_key, x.cls, x.official_id, x.tier, x.role_title, x.evidence_kind, x.reason]),
      ),
    );
    if (r.drift.total > r.drift.rows.length) out.push("…and " + (r.drift.total - r.drift.rows.length) + " more.", "");
  }

  const byClass = r.holds.by_class.map((h) => h.cls + " " + h.rows + " over " + h.keys + " key" + (h.keys === 1 ? "" : "s")).join(" · ");
  out.push("**Holds: " + r.holds.total + "**" + (byClass === "" ? "." : " (" + byClass + ")."), "");
  const diff = r.holds.diff;
  if (diff === null) {
    out.push("No committed manifest (`docs/audits/*-person-links-manifest*.tsv`): the holds print without a diff.", "");
  } else {
    out.push(
      "Against `docs/audits/" + diff.manifest + "`" + (diff.manifest_built_at ? " (built " + diff.manifest_built_at + ")" : "") +
        ": **" + diff.new_total + " new, " + diff.gone_total + " gone**." +
        (diff.manifest_db_host !== null && diff.manifest_db_host !== targetHost
          ? " That manifest was built on `" + diff.manifest_db_host + "`, not on this file's database, so its holds are another database's: a new or gone hold here is not drift."
          : ""),
      "",
    );
    const holdTable = (title: string, rows: HoldRowLike[], total: number): void => {
      if (total === 0) return;
      out.push("_" + title + "_", "");
      out.push(table(["bioguide", "class", "row", "reason"], rows.map((h) => [h.person_key, h.cls, h.official_id, h.reason])));
      if (total > rows.length) out.push("…and " + (total - rows.length) + " more.", "");
    };
    holdTable("New — not in the manifest", diff.new, diff.new_total);
    holdTable("Gone — in the manifest, not in the plan", diff.gone, diff.gone_total);
  }

  if (r.primaries.failures_total === 0) {
    out.push("**Primaries:** every person's primary is the one row carrying its bioguide (" + r.primaries.people + " of " + r.primaries.people + ").", "");
  } else {
    out.push(
      "**Primaries: " + r.primaries.failures_total + " person" + (r.primaries.failures_total === 1 ? "" : "s") +
        " whose primary `--apply` would refuse today** (its guard, read in advance).",
      "",
    );
    out.push(
      table(
        ["person", "primary row", "bioguide", "refusal"],
        r.primaries.failures.map((f) => [f.person_id, f.primary_official_id, f.key, f.reason]),
      ),
    );
    if (r.primaries.failures_total > r.primaries.failures.length) {
      out.push("…and " + (r.primaries.failures_total - r.primaries.failures.length) + " more.", "");
    }
  }
  out.push(queryBlock(r.queries, [...new Set(r.queries.map((q) => q.key))]));
  return out;
}

type HoldRowLike = { person_key: string; cls: string; official_id: string; reason: string };

/** The section's one line under "Instrument cost": its own, not in the DB total (the GETs are not DB time). */
export function personLinksCostLine(r: PersonLinksReceipt | undefined): string | null {
  if (r === undefined) return null;
  if ("error" in r) return "**Person links (§12):** failed after " + r.elapsed_ms + " ms — not in the total above.";
  return (
    "**Person links (§12):** " + r.feeds.length + " feed GETs " + r.timing.feeds_ms + " ms; the planner " + r.timing.plan_ms +
    " ms over " + r.timing.statements + " statements on this session (under the linker's own `statement_timeout`, " +
    "this file's set back after) — not in the total above."
  );
}

// ---------------------------------------------------------------------------
// §13 and §9's three events (cc-494)
// ---------------------------------------------------------------------------

/** Past this the newest usage snapshot's age is printed (it is written every 30 min). */
export const SNAPSHOT_STALE_HOURS = 6;
/** Past this a hold is bold. */
export const HOLD_LONG_DAYS = 14;

function usd(n: number): string {
  return "$" + n.toFixed(2);
}

/** The credit's table. Bold where it runs out before the cycle does. */
export function moneyLines(m: MoneyReceipt | NotCapturable): string[] {
  if ("not_capturable" in m) return ["**Failed** — " + m.not_capturable];
  const out = m.errors.map((e) => "**Failed** — " + e);
  const rows: [string, string][] = [];
  const c = m.cycle;
  if (c === null) {
    rows.push(["the credit", "not known: " + m.cycle_missing]);
  } else {
    rows.push([
      "billing cycle",
      c.start.slice(0, 10) + " → " + c.end.slice(0, 10) + ", " + c.days_counted + " of " + c.days_in_cycle + " days counted" +
        (c.basis === "vendor" ? "" : " (the calendar month, not Vercel's cycle: " + c.basis_note + ")"),
    ]);
    rows.push(["credit", usd(c.used_usd) + " used, " + usd(c.left_usd) + " of " + usd(c.credit_usd) + " left"]);
  }
  rows.push([
    "average a day",
    m.average === null
      ? "not known: no day's spend could be worked out"
      : usd(m.average.usd_per_day) + " over " + m.average.days + (m.average.days === 1 ? " day" : " days") +
        " (" + m.average.from + " → " + m.average.to + ")",
  ]);
  if (c !== null) {
    const r = m.runs_out;
    rows.push([
      "the credit runs out",
      r.state === "spent"
        ? "**spent**: " + usd(c.used_usd - c.credit_usd) + " over so far"
        : r.state === "before_cycle_end"
          ? "**" + r.date + "** at that average, " +
            (r.days_before_end === 0 ? "under a day" : r.days_before_end + (r.days_before_end === 1 ? " day" : " days")) + " before the cycle ends"
          : r.state === "after_cycle_end"
            ? "not in this cycle at that average"
            : r.state === "never" ? "not at that average" : "not known: no average",
    ]);
    if (m.cycle_ends_at_usd !== null) {
      const over = m.cycle_ends_at_usd - c.credit_usd;
      rows.push([
        "the cycle ends at",
        usd(m.cycle_ends_at_usd) + " of usage at that average" + (over > 0 ? ", " + usd(over) + " over the credit" : "") +
          (c.dashboard_projected_usage_usd === null ? "" : " (the dashboard's projection, on the cycle's own average: " + usd(c.dashboard_projected_usage_usd) + ")"),
      ]);
    }
  }
  if (m.verdict !== null) rows.push(["the latest day's spend", m.verdict.elevated ? "**" + m.verdict.reason + "**" : m.verdict.reason]);
  if (m.snapshot_at !== null) {
    const old = m.snapshot_age_hours !== null && m.snapshot_age_hours > SNAPSHOT_STALE_HOURS;
    rows.push(["read from the snapshot of", m.snapshot_at + (old ? ", **" + m.snapshot_age_hours + " h old**" : "")]);
  }
  out.push(table(["field", "value"], rows));
  return out;
}

/** Every hold a person set, oldest first; one past the line is bold. */
export function holdLines(h: HoldsReceipt): string[] {
  if ("not_capturable" in h) return ["**Failed** — " + h.not_capturable];
  if (h.holds.length === 0) return ["_No holds._"];
  const long = h.holds.filter((r) => r.long).length;
  return [
    table(
      ["pipeline", "held since (UTC)", "days", "still scheduled by", "reason"],
      h.holds.map((r) => {
        const cells = [r.pipeline, r.held_since, r.days, r.scheduled_by.length === 0 ? "no cron job, no registry row" : r.scheduled_by.join("; ")];
        return [...(r.long ? cells.map((c) => "**" + c + "**") : cells), r.reason];
      }),
    ),
    h.holds.length + (h.holds.length === 1 ? " hold, " : " holds, ") +
      (long === 0 ? "none" : "**" + long + "**") + " past " + HOLD_LONG_DAYS + " days.",
  ];
}

/** Each feed's newest file by the file's own date, and the feeds that store none. */
export function feedLines(f: FeedsReceipt): string[] {
  if ("not_capturable" in f) return ["**Failed** — " + f.not_capturable];
  return [
    table(
      ["feed", "newest file", "age", "stated cadence"],
      f.feeds.map((r) => {
        const cells = [r.feed, r.newest, r.age_days + (r.age_days === 1 ? " day" : " days"), r.cadence_hours === null ? "—" : r.cadence_hours + " h"];
        return r.late ? cells.map((c) => "**" + c + "**") : cells;
      }),
    ),
    ...(f.left_out.length === 0 ? [] : ["Not listed, having no file date: " + f.left_out.map((l) => l.feed + " (" + l.why + ")").join(", ") + "."]),
  ];
}

/** One line on a day with none; otherwise the counts, then a line an event. */
export function eventLines(e: EventsReceipt): string[] {
  if ("not_capturable" in e) return ["**Failed** — " + e.not_capturable];
  const kinds: [string, string[]][] = [
    ["two budgets due on one backend (FIX-1425)", e.fix1425],
    ["an IO hold read from a stale mirror (FIX-1392)", e.fix1392],
    ["a reap that closed a failed unit's rows (FIX-1421)", e.fix1421],
  ];
  const span = e.from + " → " + e.to;
  if (kinds.every(([, rows]) => rows.length === 0)) return ["None, " + span + ": " + kinds.map(([what]) => what).join("; ") + "."];
  return [
    span + ": " + kinds.map(([what, rows]) => what + " " + (rows.length === 0 ? "0" : "**" + rows.length + "**")).join("; ") + ".",
    "",
    ...kinds.flatMap(([, rows]) => rows.map((r) => "- " + r)),
  ];
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export function fmtSeconds(s: number | null): string {
  if (s === null || Number.isNaN(s)) return "—";
  if (s < 60) return s.toFixed(1) + " s";
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return s.toFixed(1) + " s (" + m + "m " + rest.toFixed(0) + "s)";
}

function esc(v: unknown): string {
  if (v === null || v === undefined) return "—";
  // A pipe inside a cell would split the column; a newline would end the row.
  return String(v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function table(headers: string[], rows: unknown[][]): string {
  if (rows.length === 0) return "_(no rows)_\n";
  const head = "| " + headers.join(" | ") + " |";
  const sep = "|" + headers.map(() => "---").join("|") + "|";
  const body = rows.map((r) => "| " + r.map(esc).join(" | ") + " |").join("\n");
  return head + "\n" + sep + "\n" + body + "\n";
}

/** The collapsed instrument block that follows every section's numbers. */
function queryBlock(queries: QueryRecord[], keys: string[]): string {
  const picked = keys
    .map((k) => queries.find((q) => q.key === k))
    .filter((q): q is QueryRecord => q !== undefined);
  if (picked.length === 0) return "";
  const body = picked
    .map((q) => {
      const head = q.error
        ? "-- " + q.key + " — ERROR: " + q.error
        : "-- " + q.key + " — " + (q.elapsed_ms === null ? "not timed" : q.elapsed_ms + " ms");
      return head + "\n" + q.sql.trim();
    })
    .join("\n\n");
  return "<details><summary>queries</summary>\n\n```sql\n" + body + "\n```\n\n</details>\n";
}

export function renderMarkdown(d: ReceiptsData): string {
  const out: string[] = [];
  const p = (s: string): void => {
    out.push(s);
  };

  p("# Receipts — " + d.nominal_date);
  p("");
  p(
    "Generated " +
      d.generated_at +
      " against **" +
      d.target +
      "** (`" +
      d.target_host +
      "`) by `pnpm receipts:daily` (FIX-1176). Read-only: the session runs with " +
      "`default_transaction_read_only = on`, so a write in here would fail rather than land.",
  );
  p("");
  p(
    "**The date is the nightly's NOMINAL day, not the wall clock.** nightly.yml's cron fires at " +
      d.nightly.slot_utc +
      " UTC on the day *before* the run it names, and each phase carries " +
      "`NIGHTLY_SLOT_OFFSET_HOURS` so the run gates on `now + offset` (FIX-1163, " +
      "`packages/data/src/pipelines/weekly-gate.ts`). This file used offset **" +
      d.nightly.slot_offset_hours +
      "h**, so it is named for the same day the run itself gated on.",
  );
  p("");
  p("---");
  p("");

  // 1 -------------------------------------------------------------------
  p("## 1. The nightly");
  p("");
  p(
    table(
      ["field", "value"],
      [
        ["slot (cron)", d.nightly.slot_utc + " UTC, previous day"],
        ["run createdAt", d.nightly.created_at],
        ["GHA run id", d.nightly.run_id],
        ["conclusion", runConclusionCell(d.nightly)],
        [
          "offset (createdAt − slot)",
          d.nightly.offset_hours === null ? null : d.nightly.offset_hours.toFixed(2) + " h",
        ],
        ["slot offset hours", d.nightly.slot_offset_hours],
        ["nominal day", d.nightly.nominal_date],
        ["isWeekly", d.nightly.is_weekly],
      ],
    ),
  );
  if (d.nightly.gha_note !== null) {
    p("> " + d.nightly.gha_note);
    p("");
  }
  // FIX-1218 — every run for the day and the dispatcher's own stamp. Absent on
  // files written before the dispatcher existed, so older data renders as it did.
  if (d.nightly.runs !== undefined) {
    p("### Runs for this nominal day");
    p("");
    p(
      "The dispatcher (`/api/cron/gha-dispatch/nightly-request`, a Vercel cron every 5 min 21–23 UTC, on the dispatcher's request stamp) fires " +
        "`workflow_dispatch`; the `schedule:` trigger still fires hours later as the fallback, and its " +
        "preflight stands it down when the dispatched run already did the day (FIX-1218). " +
        "`already_ran` is read from the run's fec-phase `" + FEC_RUN_STEP + "` step concluding `skipped`.",
    );
    p("");
    p(
      table(
        ["run", "event", "dispatched_by", "createdAt (UTC)", "offset", "conclusion", "role"],
        d.nightly.runs.map((r) => [
          r.run_id,
          r.event,
          r.dispatched_by,
          r.created_at,
          r.offset_hours === null ? null : r.offset_hours.toFixed(2) + " h",
          r.conclusion === null || r.conclusion === "" ? "in progress" : r.conclusion,
          r.already_ran === true ? "already_ran (stood down)" : r.already_ran === false ? "did the work" : "unknown",
        ]),
      ),
    );
  }
  if (d.nightly.dispatcher !== undefined) {
    p(dispatcherLivenessVerdict(d.nightly.dispatcher, d.generated_at).line);
    p("");
  }
  if (d.nightly.jobs.length > 0) {
    p("### Jobs");
    p("");
    p(
      "The run-level conclusion above is blank on a scheduled file by construction — " +
        "the `receipts` job is a job of the run it describes, so the run is still in " +
        "flight when this is read. These are known at that moment.",
    );
    p("");
    p(
      table(
        ["job", "conclusion", "started (UTC)", "completed (UTC)"],
        d.nightly.jobs.map((j) => [j.name, j.conclusion, j.started_at, j.completed_at]),
      ),
    );
  }
  p("### Phases");
  p("");
  p(
    table(
      ["phase", "status", "started (UTC)", "duration", "peak_rss_mb", "skip_reason"],
      d.nightly.phases.map((r) => [
        r.phase,
        r.status,
        r.started_at,
        fmtSeconds(r.duration_s),
        r.peak_rss_mb,
        r.skip_reason,
      ]),
    ),
  );
  for (const line of votesCongressLines(d.nightly.votes_congresses)) {
    p("");
    p(line);
    p("");
  }
  const merges = promotionLines(d.nightly.promotions);
  if (merges.length > 0) {
    p("");
    p(merges[0]!);
    p("");
    if (merges.length > 1) {
      for (const line of merges.slice(1)) p(line);
      p("");
    }
  }
  const skips = votesSkipsLine(d.nightly.votes_skips);
  if (skips) {
    p("");
    p(skips);
    p("");
  }
  const kept = tagRulesKeptLine(d.nightly.tag_rules_kept);
  if (kept) {
    p("");
    p(kept);
    p("");
  }
  p(queryBlock(d.queries, ["nightly_phases", "gha_dispatch_nightly", "promotions", "votes_skips", "tag_rules_kept"]));

  // 2 -------------------------------------------------------------------
  p("## 2. pg_cron jobs vs their bands");
  p("");
  p(
    "Every job in `cron.job`, matched **by NAME** — jobids differ between prod and the local " +
      "clone and are not portable (CLAUDE.md, FIX-946). `no-band` means nobody has written a " +
      "band for this job in `docs/receipts/bands.json`; it is not a pass. The `pipeline` " +
      "column is the job's OWN `data_sync_log` writer, derived from its command (FIX-1190); " +
      "`—` means the job writes no row, so its verdict comes from the cron status alone and " +
      "can never be a neighbour's `skipped`.",
  );
  p("");
  p(
    table(
      ["job", "active", "schedule", "pipeline", "last firing (UTC)", "duration", "phases", "cron status", "band", "verdict", "detail"],
      d.cron_jobs.map((j) => [
        j.jobname,
        j.active ? "yes" : "**no**",
        j.schedule,
        j.pipeline === null ? "—" : "`" + j.pipeline + "`",
        j.last_start,
        fmtSeconds(j.duration_s),
        // FIX-1178 (d). One column, `—` when the run stamped nothing.
        j.phase_seconds == null ? "—" : "`" + j.phase_seconds + "`",
        j.cron_status,
        j.band === null ? "—" : j.band.lo_s + "–" + j.band.hi_s + " s",
        j.verdict === "in-band" || j.verdict === "scheduled" ? j.verdict : "**" + j.verdict + "**",
        j.detail,
      ]),
    ),
  );
  p(queryBlock(d.queries, ["cron_jobs"]));

  // 3 -------------------------------------------------------------------
  p("## 3. The 06:00 UTC daily (`refresh_derived_mvs`)");
  p("");
  p(
    table(
      ["field", "value"],
      [
        ["last firing (UTC)", d.daily.run_started_at],
        ["status", d.daily.run_status],
        ["skip_reason", d.daily.run_skip_reason],
        [
          "numbers below measured at",
          d.daily.measured_at === null
            ? "— (no complete run found)"
            : d.daily.measured_at +
              (d.daily.measured_at === d.daily.run_started_at
                ? ""
                : " — **the last firing was not a completion, so these are the last COMPLETE run's**"),
        ],
        ["units ok / units", esc(d.daily.units_ok) + " / " + esc(d.daily.units)],
        ["wall", fmtSeconds(d.daily.elapsed_seconds)],
        ["`rebuild_entity_search_index`", fmtSeconds(d.daily.search_unit_seconds)],
        [
          "&nbsp;&nbsp;↳ vs band",
          (d.daily.search_unit_band === null
            ? "—"
            : d.daily.search_unit_band.lo_s + "–" + d.daily.search_unit_band.hi_s + " s") +
            " → " +
            (d.daily.search_unit_verdict === "in-band"
              ? "in-band"
              : "**" + d.daily.search_unit_verdict + "**") +
            (d.daily.search_unit_detail === null ? "" : " (" + d.daily.search_unit_detail + ")"),
        ],
      ],
    ),
  );
  p("### Unit timings");
  p("");
  p(table(["unit", "seconds"], d.daily.unit_seconds.map((u) => [u.unit, u.seconds.toFixed(1)])));
  p("### `vm_before` — the run's own reading");
  p("");
  p(
    table(
      ["relation", "pct_all_visible", "n_dead_tup", "relpages"],
      d.daily.vm_before.map((v) => [v.relation, v.pct_all_visible, v.n_dead_tup, v.relpages]),
    ),
  );
  p("### Visibility map now");
  p("");
  p(
    table(
      ["relation", "pct_all_visible", "n_dead_tup", "relpages"],
      d.daily.vm_now.map((v) => [v.relation, v.pct_all_visible, v.n_dead_tup, v.relpages]),
    ),
  );
  p("### The weekly (`refresh-derived-mvs-weekly`)");
  p("");
  p(
    table(
      ["field", "value"],
      [
        ["started (UTC)", d.daily.weekly_started_at],
        ["status", d.daily.weekly_status],
        ["wall", fmtSeconds(d.daily.weekly_elapsed_seconds)],
      ],
    ),
  );
  p(queryBlock(d.queries, ["daily_run", "vm_now", "weekly_run"]));

  // 4 -------------------------------------------------------------------
  p("## 4. Daily vacuums (FIX-1169's series)");
  p("");
  p(
    table(
      ["job", "start (UTC)", "duration", "status"],
      d.vacuums.map((v) => [v.jobname, v.start_time, fmtSeconds(v.duration_s), v.status]),
    ),
  );
  p("### Before the vacuum — `record_vm_probe()` (FIX-1169)");
  p("");
  p(
    "Taken five minutes BEFORE each vacuum, so this is what the vacuum FOUND. " +
      "The `vm_before` block in section 3 is stamped at the 06:00 daily's run start, " +
      "which is after all three vacuums — it is what they LEFT. Reading only that one " +
      "is why FIX-1169's gate question (would skipping this run have been safe?) had " +
      "no evidence behind it.",
  );
  p("");
  p(
    d.vm_probes.length === 0
      ? "_No probe rows yet. The three jobs (`vm-probe-pre-fr` 02:55, `vm-probe-pre-ec` 04:25, `vm-probe-pre-fe` 04:45 UTC) first fire the morning after they are scheduled._\n"
      : table(
          ["label", "probed at (UTC)", "relation", "pct_all_visible", "n_dead_tup", "relpages"],
          d.vm_probes.map((v) => [
            v.label,
            v.at,
            v.relation,
            v.pct_all_visible,
            v.n_dead_tup,
            v.relpages,
          ]),
        ),
  );
  p("### What each vacuum left — `vacuum_left:<job>` (FIX-1521)");
  p("");
  p(
    "The dispatcher stamps one key per dead-tuple vacuum row each time its vacuum succeeds. " +
      "`over` means the table still held its line's worth of dead tuples after its own vacuum, so its row waits for its floor.",
  );
  p("");
  for (const line of vacuumLeftLines(d.vacuum_left)) p(line);
  p("");
  p(queryBlock(d.queries, ["vacuums", "vm_probes", "vacuum_left"]));

  // 5 -------------------------------------------------------------------
  p("## 5. FEC — drop probe, watermarks, emit set");
  p("");
  p("### `pipeline_state.fec_drop_probe`");
  p("");
  p(table(["key", "value"], d.fec.drop_probe.map((r) => [r.key, r.value])));
  p("### `pipeline_state.fec_indiv_watermark`");
  p("");
  p(table(["cycle", "last_modified"], d.fec.indiv_watermark.map((r) => [r.key, r.value])));
  p("### `pipeline_state.fec_bulk_run_state`");
  p("");
  p(
    d.fec.bulk_run_state === null
      ? "_Absent — no bulk run in flight. FIX-754 clears this key at cycle completion, so its absence IS the \"cycle complete\" signal._\n"
      : "```json\n" + d.fec.bulk_run_state + "\n```\n",
  );
  p("### `fec_emit_runs` — latest per (cycle, source)");
  p("");
  p(table(["run", "detail"], d.fec.emit_runs.map((r) => [r.key, r.value])));
  p("");
  p("> " + d.fec.emit_keys_note);
  p("");
  p("### The newest landing — what it kept, and its shadow (FIX-1533)");
  p("");
  p(
    "`mode` is what the landing sent. A whole one sends every row, and `missed` is the rows it wrote whose donor had not changed " +
      "since the last landing: what a changed-only one would have left out. A changed-only one cannot say, so it reads not measured.",
  );
  p("");
  for (const line of fecLandingLines(d.fec.landing)) p(line);
  p("");
  p(queryBlock(d.queries, ["fec_state", "fec_emit", "fec_landing"]));

  // 6 -------------------------------------------------------------------
  p("## 6. Prod-session interlock footprint (FIX-950)");
  p("");
  p("### `prod_session_state()` now");
  p("");
  p(table(["field", "value"], d.interlock.prod_session.map((r) => [r.key, r.value])));
  p("### Every `skipped` row in the last 24 h");
  p("");
  p(
    table(
      ["pipeline", "started (UTC)", "source", "skip_reason"],
      d.interlock.skips_24h.map((s) => [s.pipeline, s.started_at, s.source, s.skip_reason]),
    ),
  );
  p(queryBlock(d.queries, ["prod_session", "skips_24h"]));

  // 7 -------------------------------------------------------------------
  p("## 7. Canary conditions");
  p("");
  p(
    "Last `canary_check` run: " +
      esc(d.canary.run_started_at) +
      ". Conditions are keyed and carry an unchanged-run counter (FIX-1036); the canary pages on " +
      "a TRANSITION, so a long-standing `escalate` here is not new news.",
  );
  p("");
  p(
    table(
      ["key", "tier", "severity", "unchanged runs", "detail"],
      d.canary.conditions.map((c) => [c.key, c.tier, c.severity, c.unchangedRuns, c.detail]),
    ),
  );
  p(queryBlock(d.queries, ["canary"]));

  // 8 -------------------------------------------------------------------
  p("## 8. SLD district linkage");
  p("");
  p(
    table(
      ["field", "value"],
      [
        ["total active state legislators", d.sld.total],
        ["linked", d.sld.linked],
        ["residual (unlinked)", d.sld.residual],
      ],
    ),
  );
  p("### Residual by state / chamber");
  p("");
  p(
    "Expected shape after FIX-914: **ME lower only** (tribal representatives). Any other state " +
      "in this table is a regression.",
  );
  p("");
  p(table(["state", "chamber", "unlinked"], d.sld.by_state.map((r) => [r.state, r.chamber, r.unlinked])));
  p(queryBlock(d.queries, ["sld_coverage", "sld_residual"]));

  // 9 -------------------------------------------------------------------
  p("## 9. The forker (FIX-1194) — job startup timeouts and who was running");
  p("");
  p(
    "A pg_cron job that cannot fork a background worker fails `job startup timeout` and " +
      "does no work at all. That matters most for the two `" +
      "*" +
      "/2` watchdogs, because the condition that starves the forker — a large landing " +
      "draining its derived work — is the same condition their budgets exist to bound. " +
      "On 2026-08-31 06:06–12:05 UTC every watchdog firing failed this way and nothing " +
      "was bounded for six hours (FIX-1123).",
  );
  p("");
  p(stallMinutesLine(d.stall_minutes));
  p("");
  p("### Startup timeouts by UTC hour, last 24 h");
  p("");
  p("Only hours with at least one failure. An empty table is the good answer.");
  p("");
  p(
    table(
      ["hour (UTC)", "failures", "jobs affected"],
      d.forker.by_hour_24h.map((r) => [r.bucket, r.failures, r.jobs_affected]),
    ),
  );
  p("### Startup timeouts by day, last 7 days");
  p("");
  p(
    "The same predicate at day resolution, so the episodic-vs-chronic reading is in the " +
      "file rather than in someone's memory of last week (the cc-139 §1d shape). A single " +
      "spike day next to six clean ones is an incident; seven similar days is a baseline, " +
      "and they call for different work.",
  );
  p("");
  p(
    table(
      ["day (UTC)", "failures", "jobs affected"],
      d.forker.by_day_7d.map((r) => [r.bucket, r.failures, r.jobs_affected]),
    ),
  );
  p("### Who was running during each burst hour (≥ " + BURST_THRESHOLD + " failures)");
  p("");
  p(
    "For every hour above with at least " +
      BURST_THRESHOLD +
      " failures, the longest job OVERLAPPING that hour that was not itself a startup " +
      "timeout. This is a SUSPECT, not a verdict — overlap is not causation, and the row " +
      "is here to be argued with. An hour that reaches the threshold and names nothing is " +
      "the more interesting outcome: it says the starvation had no big in-flight job " +
      "behind it, which is what cc-139 found for 2026-09-07 (12/30 and 10/30 with no DB " +
      "trace at all).",
  );
  p("");
  p(
    table(
      ["burst hour (UTC)", "longest overlapping job", "started", "wall", "status"],
      d.forker.running_in_bursts.map((r) => [
        r.bucket,
        r.jobname,
        r.start_time,
        fmtSeconds(r.wall_s),
        r.status,
      ]),
    ),
  );
  p("### Budget cancels, last 7 days — and which path acted");
  p("");
  p(
    "`acted_via` is `pg_cron` (the `" +
      "*" +
      "/2` job) or `vercel` (the FIX-1194 route, which needs no pg_cron worker). A " +
      "`vercel` row inside a window where the hour table above shows failures is the " +
      "receipt P2-A was built for: the second path did the work the first could not.",
  );
  p("");
  p(
    table(
      ["acted at (UTC)", "job", "age", "budget", "via"],
      d.forker.cancels_7d.map((r) => [
        r.acted_at,
        r.jobname,
        fmtSeconds(r.age_seconds),
        r.budget_seconds === null ? "—" : r.budget_seconds + " s",
        r.acted_via,
      ]),
    ),
  );
  // FIX-1208 — one line, because the table above cannot answer it. `acted_via`
  // only appears when a cancel happened, so an empty cancels table is the
  // healthy case AND the total-outage case, and nothing distinguishes them.
  p("");
  p(vercelLivenessVerdict(d.forker.vercel_liveness_at, d.generated_at).line);
  p(
    "",
  );
  p(
    "_Read from `pipeline_state.cron_watchdog_vercel`, which " +
      "`run_cron_watchdogs()` rewrites on EVERY call. That wrapper's only caller is " +
      "the Vercel route — pg_cron calls the two inner watchdogs directly — so the row " +
      "is a Vercel receipt by construction rather than by trust._",
  );
  // FIX-1194 P1-B / FIX-1125 — the probe and the memory series.
  p("");
  p("### Box health — the probe and the memory series (FIX-1194 P1-B / FIX-1125)");
  p("");
  p(
    "The every-minute `box-health-probe` stamps `pipeline_state.box_health` on EVERY firing. It " +
      "is itself a pg_cron firing, so it goes dark exactly when the forker is starved, and its AGE " +
      "is the signal `box_is_saturated()` reads first. The 2-minute Vercel route scrapes the " +
      "box's memory, writes it OFF the box (an Upstash ring that survives a database outage) and " +
      "then mirrors it on the box. Memory is report-only: no threshold until a week of data sizes one.",
  );
  p("");
  for (const line of boxHealthLines(d.forker, d.generated_at)) p(line);
  // FIX-1124 — the crawls yield to the 06:xx jobs by reading them, not a clock.
  p("");
  p("### Peers — crawl skips and crawl↔daily overlaps (FIX-1124)");
  p("");
  p(
    "`ec-crawl` and `fe-crawl` skip `peer_running` while `refresh_derived_mvs` or `run_rule_taggers` " +
      "has a running row, and `peer_due` from 1,800 s before either daily slot to 60 s after it. " +
      "The blackout still stands until a week of these shows zero overlaps; then part 2 retires it.",
  );
  p("");
  for (const line of crawlSkipLines(d.forker)) p(line);
  p("");
  for (const line of parkedArmLines(d.forker)) p(line);
  p("");
  p(unitDispatcherLine(d.unit_dispatcher, d.generated_at));
  p("");
  for (const line of dispatchedLines(d.dispatched)) p(line);
  p("");
  // FIX-1309 — the static budget rows the watchdog reads, against the registry.
  p(cronJobBudgetLine(d.cron_job_budget));
  p("");
  if (d.events !== undefined) {
    p("### Three events, last 24 h (FIX-1425, FIX-1392, FIX-1421)");
    p("");
    for (const line of eventLines(d.events)) p(line);
    p("");
  }
  p(
    queryBlock(d.queries, [
      "stall_minutes",
      "forker_24h",
      "forker_7d",
      "forker_running",
      "forker_cancels",
      "forker_vercel_liveness",
      "box_health",
      "crawl_skips",
      "crawl_overlaps",
      "ec_arm_parked",
      "dispatcher_landed",
      "dispatcher_status",
      "dispatched_24h",
      "dispatch_missed_24h",
      "cron_job_budget_static",
      "standing_events",
    ]),
  );

  // 10 ------------------------------------------------------------------
  p("## 10. FEC id divergence (FIX-1189 O2)");
  p("");
  p(
    "The nightly enrichment-light step `congress_legislator_ids_report` compares every federal elected " +
      "row's FEC candidate ids (`authoritativeClaims()`: live + prior, retired excluded) with " +
      "`unitedstates/congress-legislators`' `id.fec[]` for that bioguide. **Report-only**: it writes " +
      "nothing to `officials`. O1, the writer (`congress_legislator_ids_bind`, the fec phase's step before " +
      "`fec_bulk`, behind `CIVITICS_LEGISLATOR_IDS_BIND`), acts on `bindable`, `prior_office_live` and " +
      "`prior_incomplete`; its line below appears once it has run.",
  );
  p("");
  for (const line of legislatorIdsLines(d.legislator_ids, d.generated_at, BINDING_ACTIONS)) p(line);
  p(queryBlock(d.queries, ["legislator_ids"]));

  // 11 ------------------------------------------------------------------
  p("## 11. Not capturable here");
  p("");
  p("Named reads that have **no SQL surface**, listed so nobody reads their absence as a clean check.");
  p("");
  p(d.not_capturable.map((s) => "- " + s).join("\n"));
  p("");

  // 12 ------------------------------------------------------------------
  // FIX-1475 ruling Z2 (cc-365): the weekly file only — a weekday file says
  // nothing, so sections 1–11 keep their numbers and their bytes.
  for (const line of personLinksLines(d.person_links, d.target_host)) p(line);

  // 13 ------------------------------------------------------------------
  // cc-494 — absent from a file written before it.
  if (d.money !== undefined || d.holds !== undefined || d.feeds !== undefined) {
    p("## 13. Money, holds and feeds");
    p("");
    p("Printed only: nothing pages on this section.");
    p("");
    if (d.money !== undefined) {
      p("### The Vercel credit");
      p("");
      for (const line of moneyLines(d.money)) p(line);
      p("");
    }
    if (d.holds !== undefined) {
      p("### Holds (`rollup_watch_overrides`)");
      p("");
      p("The canary does not watch a held pipeline. A supervised session's own holds are left out.");
      p("");
      for (const line of holdLines(d.holds)) p(line);
      p("");
    }
    if (d.feeds !== undefined) {
      p("### Each bulk feed's newest file");
      p("");
      p("The date is the file's own, as stored when it landed, never the run's. Bold past twice a cadence `job_registry` states.");
      p("");
      for (const line of feedLines(d.feeds)) p(line);
      p("");
    }
    p(queryBlock(d.queries, ["credit_snapshot", "credit_daily", "holds", "feeds"]));
  }

  // Instrument cost ------------------------------------------------------
  p("---");
  p("");
  p("## Instrument cost");
  p("");
  p(
    table(
      ["query", "elapsed", "error"],
      d.queries.map((q) => [q.key, q.elapsed_ms === null ? "—" : q.elapsed_ms + " ms", q.error]),
    ),
  );
  const total = d.queries.reduce((a, q) => a + (q.elapsed_ms ?? 0), 0);
  p("");
  p("**Total DB time: " + total + " ms** across " + d.queries.length + " statements.");
  p("");
  const personLinksCost = personLinksCostLine(d.person_links);
  if (personLinksCost !== null) {
    p(personLinksCost);
    p("");
  }

  return out.join("\n") + "\n";
}

/** The machine sidecar. Same data, no prose — this is what tooling reads. */
export function renderJson(d: ReceiptsData): string {
  return JSON.stringify(d, null, 2) + "\n";
}
