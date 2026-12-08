/**
 * FIX-1309 (cc-379) — the static `cron_job_budget` rows are kept and checked
 * against `job_registry` (Craig's ruling (a′), 12-06).
 *
 * Runs via:  tsx --test src/__tests__/fix1309-static-budgets.test.ts
 *
 * Why the rows stay: `dispatch_one_unit()` INSERTs a budget row for every
 * one-shot it arms and DELETEs it at the reap, so the table cannot become a view
 * over the registry; and the static rows are the watchdog's only budget for a
 * parked job that is un-parked (`scripts/fix1311-unpark-derived-layer-crons.sql`
 * inserts none). So a check keeps each equal to its registry row.
 *
 * Source anchor (no DB, runs in CI): the newest `dispatch_one_unit` still names
 * its one-shots `disp-<job>-<epoch>`, which `DISPATCH_ONE_SHOT_PATTERN` separates
 * from every static row, and still inserts and reaps their budget rows by that
 * name.
 *
 * Clone (CIVITICS_CLONE_TESTS=1): every static row, read by
 * `Q_CRON_JOB_BUDGET_STATIC`, (i) equals its registry row's `budget_seconds`,
 * and (ii) names a job the registry has. No count is a literal: the rows are
 * whatever the clone holds. It plants nothing and changes nothing.
 *
 * The red proofs: FIX1309_MUTATE=budget (one static row's budget + 1) or
 * FIX1309_MUTATE=rename (one static row's jobname + `-renamed`) makes the case
 * apply that one UPDATE inside a transaction, read, and ROLL BACK before it
 * asserts, so (i) or (ii) fails by name and the clone ends as it started.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { body, read, stripComments } from "./lib/migration-text";
import {
  DISPATCH_ONE_SHOT_PATTERN,
  Q_CRON_JOB_BUDGET_STATIC,
  cronJobBudgetStatic,
} from "../lib/cron-job-budget-static";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const LOCAL_URL =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/** The newest migration that defines public.dispatch_one_unit, and its body (comments stripped). */
function newestDispatchOneUnit(): { file: string; code: string } {
  const re = /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.dispatch_one_unit\s*\(/gi;
  let file = "";
  let src = "";
  for (const f of fs.readdirSync(MIGRATIONS).filter((x) => x.endsWith(".sql")).sort()) {
    const t = read(path.join(MIGRATIONS, f));
    const all = [...t.matchAll(re)];
    if (all.length) {
      file = f;
      src = t.slice((all[all.length - 1] as RegExpMatchArray).index);
    }
  }
  assert.ok(src, "no migration defines public.dispatch_one_unit");
  const sig = (src.match(re) as RegExpMatchArray)[0];
  return { file, code: stripComments(body(src, sig)) };
}

test("source: the newest dispatch_one_unit names its one-shots disp-<job>-<epoch> and budgets them by that name", () => {
  const { file, code } = newestDispatchOneUnit();
  assert.ok(
    code.includes("v_armed_name := 'disp-' || v_pick_job || '-' || floor(EXTRACT(epoch FROM v_now))::bigint;"),
    `${file}: the one-shot's name is no longer 'disp-' || job || '-' || epoch — re-derive DISPATCH_ONE_SHOT_PATTERN from it`,
  );
  assert.match(
    code,
    /INSERT INTO public\.cron_job_budget \(jobname, budget_seconds, note\)\s+VALUES \(v_armed_name, v_pick_budget,/,
    `${file}: the arm no longer budgets the one-shot by its own name`,
  );
  assert.ok(
    code.includes("DELETE FROM public.cron_job_budget WHERE jobname = r.armed_jobname;"),
    `${file}: the reap no longer deletes the one-shot's budget row`,
  );
  const oneShot = new RegExp(DISPATCH_ONE_SHOT_PATTERN);
  for (const name of ["disp-ec-crawl-1765190000", "disp-refresh-derived-mvs-weekly-1765154820"]) {
    assert.ok(oneShot.test(name), `${name} is a one-shot`);
  }
  for (const name of ["dispatcher-tick", "ec-crawl", "box-health-probe", "rebuild-ec-incremental-mon"]) {
    assert.ok(!oneShot.test(name), `${name} is a static row`);
  }
});

type Mutation = "budget" | "rename";

test("clone: every static cron_job_budget row equals its job_registry budget and names a registry job", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const mutate = (process.env["FIX1309_MUTATE"] ?? "") as Mutation | "";
  assert.ok(["", "budget", "rename"].includes(mutate), `FIX1309_MUTATE must be budget or rename, got ${mutate}`);
  const c = new Client({ connectionString: LOCAL_URL });
  try {
    await c.connect();
  } catch {
    t.skip("local clone unreachable");
    return;
  }
  let rows: Record<string, unknown>[];
  try {
    if (mutate === "") {
      rows = (await c.query(Q_CRON_JOB_BUDGET_STATIC, [DISPATCH_ONE_SHOT_PATTERN])).rows;
    } else {
      await c.query("BEGIN");
      try {
        const target = `(SELECT min(jobname) FROM public.cron_job_budget WHERE jobname !~ $1)`;
        const set = mutate === "budget" ? "budget_seconds = budget_seconds + 1" : "jobname = jobname || '-renamed'";
        const hit = await c.query(
          `UPDATE public.cron_job_budget SET ${set} WHERE jobname = ${target} RETURNING jobname, budget_seconds`,
          [DISPATCH_ONE_SHOT_PATTERN],
        );
        t.diagnostic(`FIX1309_MUTATE=${mutate}: ${JSON.stringify(hit.rows)} (rolled back before the asserts)`);
        rows = (await c.query(Q_CRON_JOB_BUDGET_STATIC, [DISPATCH_ONE_SHOT_PATTERN])).rows;
      } finally {
        await c.query("ROLLBACK");
      }
    }
  } finally {
    await c.end();
  }
  const s = cronJobBudgetStatic(rows);
  t.diagnostic(`${s.static_rows} static rows; ${s.differ.length} differ; ${s.no_registry.length} name no registry row`);
  assert.deepEqual(
    s.differ.map((d) => `${d.job}: cron_job_budget ${d.budget_seconds} s, job_registry ${d.registry_seconds === null ? "none" : d.registry_seconds + " s"}`),
    [],
    "(i) a static cron_job_budget row differs from job_registry.budget_seconds — never a hand UPDATE; name it to Craig",
  );
  assert.deepEqual(s.no_registry, [], "(ii) a static cron_job_budget row names a job with no job_registry row");
});
