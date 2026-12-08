/**
 * FIX-1309 (cc-379) — the static `cron_job_budget` rows, read against
 * `job_registry`.
 *
 * WHY THE TABLE IS NOT A VIEW. `dispatch_one_unit()` INSERTs a budget row for
 * every one-shot it arms and DELETEs it at the reap, and a one-shot is no
 * registry row, so a view over `job_registry` cannot hold it. Its STATIC rows (one per cron jobname)
 * stay because they are the watchdog's only budget for a parked job that is
 * un-parked: `scripts/fix1311-unpark-derived-layer-crons.sql` re-activates the
 * cron rows by name and inserts no budget. So the rows stay, and this check
 * keeps each equal to its registry row (Craig's ruling (a′), 12-06).
 *
 * One SQL text and one classifier, shared by the clone case
 * (`src/__tests__/fix1309-static-budgets.test.ts`) and the daily receipts' §9
 * line (`receipts-daily.ts` → `cronJobBudgetLine` in `receipts-format.ts`).
 */

/**
 * A dispatcher one-shot's jobname. `dispatch_one_unit` names it
 * `'disp-' || v_pick_job || '-' || floor(EXTRACT(epoch FROM v_now))::bigint`
 * (20261203002000_fix1484_1_dispatch_one_unit_vacuum_request_fix1367.sql);
 * the clone case's source anchor fails if the newest body stops doing so. A
 * static row is every other row. Passed to SQL as `$1`, so the read and the
 * classifier cannot disagree on it.
 */
export const DISPATCH_ONE_SHOT_PATTERN = "^disp-.+-[0-9]+$";

/**
 * Every static row beside its registry row: `registered` false is a job with no
 * `job_registry` row; `registry_seconds` NULL on a registered row is a registry
 * job with no budget. Bound by the caller's `statement_timeout`; the table holds
 * tens of rows.
 */
export const Q_CRON_JOB_BUDGET_STATIC = `
SELECT b.jobname,
       b.budget_seconds,
       (j.job IS NOT NULL) AS registered,
       j.budget_seconds AS registry_seconds
FROM public.cron_job_budget b
LEFT JOIN public.job_registry j ON j.job = b.jobname
WHERE b.jobname !~ $1
ORDER BY b.jobname`;

/** A static row whose budget is not its registry row's. */
export interface CronJobBudgetDiffer {
  job: string;
  budget_seconds: number | null;
  registry_seconds: number | null;
}

/** The read, classified. Job names are sorted in code-unit order. */
export interface CronJobBudgetStatic {
  static_rows: number;
  differ: CronJobBudgetDiffer[];
  no_registry: string[];
}

const toNum = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Rows of `Q_CRON_JOB_BUDGET_STATIC` → the counts and names. Pure. A row with
 * no registry row is counted under `no_registry` only, never also as differing.
 */
export function cronJobBudgetStatic(rows: readonly Record<string, unknown>[]): CronJobBudgetStatic {
  const differ: CronJobBudgetDiffer[] = [];
  const noRegistry: string[] = [];
  for (const r of rows) {
    const job = String(r["jobname"]);
    if (r["registered"] !== true) {
      noRegistry.push(job);
      continue;
    }
    const budget = toNum(r["budget_seconds"]);
    const registry = toNum(r["registry_seconds"]);
    if (budget !== registry) differ.push({ job, budget_seconds: budget, registry_seconds: registry });
  }
  const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  differ.sort((a, b) => byCode(a.job, b.job));
  noRegistry.sort(byCode);
  return { static_rows: rows.length, differ, no_registry: noRegistry };
}
