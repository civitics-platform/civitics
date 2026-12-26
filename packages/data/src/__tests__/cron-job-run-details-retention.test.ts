/**
 * FIX-1221 + FIX-1223 — cron.job_run_details keeps 42 days, and the one reader
 * that looked past that stops needing the purged rows.
 *
 * Runs via:  tsx --test src/__tests__/cron-job-run-details-retention.test.ts
 *
 * Source anchors (no DB, run in CI), against the latest migration that
 * defines list_scheduled_rollup_pipelines() and the one that schedules the
 * retention job:
 *   - the FIX-1135 era boundary reads public.cron_job_first_seen;
 *   - correlation reads both sides from v_corr_since, and its 42 days is the
 *     retention job's 42 days (one number, two places — pinned here);
 *   - the correlation join goes through a shared minute, never a bare range
 *     (FIX-1223: the range join cost 35.7 s on prod and the canary's 8 s
 *     timeout fell back to a 1-entry literal for 17 days), with
 *     enable_nestloop off so a 1-row misestimate cannot bring it back;
 *   - the job: one statement, an odd minute off the crawls, a budget row.
 *
 * Behavioural, against the local clone, inside BEGIN … ROLLBACK:
 *   - a synthetic driver's era boundary does not move when its run rows older
 *     than 42 days are deleted (the purge, simulated on its rows only);
 *   - a run in an INTERIOR minute of a long firing still correlates to it,
 *     and a run 2 minutes outside every firing does not.
 * Skips when the DB is unreachable or unmigrated.
 *
 * FIX-1505: the cases that open the local clone are in cron-job-run-details-retention.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "..", "..", "supabase", "migrations");

function latestContaining(needle: string): string {
  const f = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((n) => n.endsWith(".sql"))
    .sort()
    .filter((n) => fs.readFileSync(path.join(MIGRATIONS_DIR, n), "utf8").includes(needle))
    .pop();
  assert.ok(f, `no migration contains ${needle}`);
  return fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8");
}

const DEFINES = "CREATE OR REPLACE FUNCTION public.list_scheduled_rollup_pipelines(";

function registrySource(): string {
  const src = latestContaining(DEFINES);
  const i = src.indexOf(DEFINES);
  return src.slice(i, src.indexOf("$function$;", src.indexOf("AS $function$", i)));
}

test("FIX-1221: the era boundary reads cron_job_first_seen, and correlation reads the retention window", () => {
  const f = registrySource();
  assert.match(f, /LEAST\(min\(fs\.first_seen_at\), min\(rd\.start_time\)\) AS first_firing/);
  assert.match(f, /LEFT JOIN public\.cron_job_first_seen fs ON fs\.jobname = j\.jobname/);
  assert.match(f, /v_corr_since timestamptz := GREATEST\(v_since, now\(\) - make_interval\(days => \d+\)\)/);
  // Both sides of the two-sided support test, and the firings, read v_corr_since.
  assert.match(f, /runs AS \(SELECT pipeline, started_at FROM all_runs WHERE metadata->>'source' LIKE 'pg_cron%'\s+AND started_at >= v_corr_since\)/);
  assert.match(f, /FROM cron\.job_run_details\s+WHERE start_time >= v_corr_since GROUP BY 1/);
  assert.match(f, /FROM cron\.job_run_details d\s+WHERE d\.start_time >= v_corr_since/);
});

test("FIX-1223: correlation joins through a shared minute, with nested loops off", () => {
  const f = registrySource();
  const header = f.slice(0, f.indexOf("AS $function$"));
  assert.match(header, /\bSTABLE SECURITY DEFINER\b/);
  assert.match(header, /SET search_path TO 'public', 'cron', 'pg_catalog'/);
  assert.match(header, /SET enable_nestloop TO 'off'/);
  assert.equal((header.match(/\bSET\s+\w+/g) ?? []).length, 2, "search_path and enable_nestloop, nothing else");
  assert.doesNotMatch(header, /statement_timeout/, "a routine-level statement_timeout bounds nothing (FIX-1128)");
  assert.match(f, /firing_minutes AS MATERIALIZED \(/);
  assert.match(f, /generate_series\(date_trunc\('minute', f\.lo\), date_trunc\('minute', f\.hi\),\s+interval '1 minute'\)/);
  assert.match(f, /ON d\.minute = date_trunc\('minute', r\.started_at\)\s+AND r\.started_at BETWEEN d\.lo AND d\.hi/);
  // The old shape — a join whose only condition is the range — must not return.
  assert.doesNotMatch(f, /JOIN cron\.job_run_details d\s+ON r\.started_at BETWEEN/);
});

test("FIX-1221: the retention job deletes at the registry's 42 days, one statement, 01:51, budgeted", () => {
  const f = registrySource();
  const corrDays = Number(/v_corr_since timestamptz := GREATEST\(v_since, now\(\) - make_interval\(days => (\d+)\)\)/.exec(f)![1]);
  // The scheduling declaration, not the bare literal: FIX-1307's job_registry
  // seed also carries 'cron-job-run-details-retention' and sorts later.
  const job = latestContaining("CONSTANT text := 'cron-job-run-details-retention'");
  const m = /cron\.schedule\(c_jobname, c_sched,\s+\$job\$(.*?)\$job\$\)/s.exec(job);
  assert.ok(m, "the job is scheduled by name");
  const cmd = m[1]!;
  assert.doesNotMatch(cmd, /;/, "one statement: a multi-statement pg_cron command runs in an implicit transaction block");
  const retentionDays = Number(/^DELETE FROM cron\.job_run_details WHERE start_time < now\(\) - make_interval\(days => (\d+)\)$/.exec(cmd)?.[1]);
  assert.equal(retentionDays, corrDays, "the purge and the registry's correlation window are one number");
  assert.equal(retentionDays, 42);
  const sched = /c_sched\s+CONSTANT text := '([^']+)'/.exec(job)![1]!;
  assert.equal(sched, "51 1 * * *");
  const [min, hour] = sched.split(" ").map(Number) as [number, number];
  assert.equal(min % 2, 1, "an odd minute clears the */2 watchdogs");
  assert.notEqual(min % 15, 0, "clear of ec-crawl (*/15) and fe-crawl (*/30)");
  assert.ok(hour >= 18 || hour <= 5, "inside the 18-05 UTC quiet band");
  assert.match(job, /INSERT INTO public\.cron_job_budget \(jobname, budget_seconds, note\)\s+VALUES \(\s+'cron-job-run-details-retention',\s+300,/);
});
