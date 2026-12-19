/**
 * FIX-1516 (cc-440) — the clone side of the two files' tests
 * (fix1516-canary-clock.test.ts, fix1516-watch-rows.test.ts). Built and held
 * by cc-440 in supabase/held-fix1516/; migrations since cc-442
 * (20261219003000 and 20261219004000, one `git mv` each).
 *
 * Every case is one rolled-back transaction that plants its own job_registry
 * and data_sync_log rows under pipeline names no real job uses (H2, cc-369):
 * nothing a rehearsal or a live clone job wrote decides it. A clone that
 * carries the files (the push, and every clone migrated since cc-442) is put
 * back to the old bodies inside the case's transaction first, by the two
 * reverts in their order (fix1516ToOld), on the raw client: their targets are
 * PIN_LINEAGE keys, so they never run through withCurrentPins() (cc-442 G3).
 */
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read } from "./migration-text";

export const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
export const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
export const HELD = path.join(ROOT, "supabase", "held");
/** Where cc-440 held the two files; empty or absent since cc-442's move. */
export const HELD_1516 = path.join(ROOT, "supabase", "held-fix1516");
export const FILE1_NAME = "20261219003000_fix1516_1_canary_judges_on_what_starts_a_pipeline.sql";
export const FILE2_NAME = "20261219004000_fix1516_2_fec_bulk_declared_crs_row_deleted.sql";
export const FILE1_PATH = path.join(MIGRATIONS, FILE1_NAME);
export const FILE2_PATH = path.join(MIGRATIONS, FILE2_NAME);
/** The files supabase/held-fix1516/ still holds: none since cc-442 (git drops the empty directory). */
export const heldFix1516 = (): string[] => (fs.existsSync(HELD_1516) ? fs.readdirSync(HELD_1516) : []);
export const REVERT_ROWS_PATH = path.join(ROOT, "scripts", "fix1516-revert-watch-rows.sql");
export const REVERT_CLOCK_PATH = path.join(ROOT, "scripts", "fix1516-revert-canary-clock.sql");
export const FILE1 = () => read(FILE1_PATH);
export const FILE2 = () => read(FILE2_PATH);
export const REVERT_ROWS = () => read(REVERT_ROWS_PATH);
export const REVERT_CLOCK = () => read(REVERT_CLOCK_PATH);

/** md5(prosrc), as cc-440 Phase 0 read the clone (the old) and as file 1 writes (the new). */
export const FRESH_OLD = "49aaca4f6594264bca352ab124f9ff0b";
export const FRESH_NEW = "d318b49e37d33aae7e9d8267f4bae92f";
export const LIST_OLD = "b0cf44e02c85c128ac6a644b545a1277";
export const LIST_NEW = "93f5950ca08e747cbdd130455ef7ec25";
export const BATCH = "02a290ddcd7dff1849ada1ed7f063f5c";

const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

export type Fresh = Record<string, unknown> & {
  pipeline: string;
  stale: boolean;
  status: string;
  hours_since_complete: number | null;
  clock_at?: string | null;
  clock_source?: string | null;
};
export type El = Record<string, unknown> & { pipeline: string };
type T = { skip: (m: string) => void };

export async function md5s(c: Client): Promise<{ fresh: string; list: string; batch: string }> {
  const r = await c.query(
    `SELECT proname, md5(prosrc) AS m FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('check_rollup_freshness', 'list_scheduled_rollup_pipelines', 'check_rollup_freshness_batch')`,
  );
  const m = new Map(r.rows.map((x) => [x.proname as string, x.m as string]));
  return { fresh: m.get("check_rollup_freshness")!, list: m.get("list_scheduled_rollup_pipelines")!, batch: m.get("check_rollup_freshness_batch")! };
}

/**
 * Inside the caller's transaction: a clone that carries the files goes back to
 * the old state, reverts in order. Each revert is sent as `{ text }`, which
 * withCurrentPins() never rewrites: the clock revert's target (b0cf44e0…) is a
 * PIN_LINEAGE key since cc-442 (G3).
 */
export async function fix1516ToOld(c: Client): Promise<boolean> {
  const m = await md5s(c);
  if (m.fresh === FRESH_OLD && m.list === LIST_OLD) return false;
  await c.query({ text: REVERT_ROWS() });
  await c.query({ text: REVERT_CLOCK() });
  return true;
}

/**
 * One rolled-back transaction on the clone, the registry's table lock first
 * (dispatcher-r9's reason), started from the old bodies. Skips without
 * CIVITICS_CLONE_TESTS=1.
 */
export async function inTx(t: T, fn: (c: Client, notices: string[]) => Promise<void>): Promise<void> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  try {
    await c.query("BEGIN");
    try {
      await c.query("LOCK TABLE public.job_registry IN SHARE ROW EXCLUSIVE MODE");
      await fix1516ToOld(c);
      const m = await md5s(c);
      if (m.fresh !== FRESH_OLD || m.list !== LIST_OLD) throw new Error(`the case does not start on the old bodies: ${JSON.stringify(m)}`);
      notices.length = 0;
      await fn(c, notices);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

/** A job_registry row for a planted pipeline. */
export async function reg(c: Client, job: string, pipeline: string, runner: "github_actions" | "pg_cron", rule: string): Promise<void> {
  await c.query(
    `INSERT INTO public.job_registry (job, runner, pipeline, unit_shape, unit_call, priority, deadline_rule, cost_class, note)
     VALUES ($1, $2, $3, $4, $5, 5, $6, 'cpu', 'cc-440 test row, rolled back')`,
    [job, runner, pipeline, runner === "pg_cron" ? "atomic" : "resumable", runner === "pg_cron" ? "SELECT 1" : `gha-dispatch:${job}`, rule],
  );
}

/** A data_sync_log row that ended `endAgoH` hours ago (negative: in the future), five minutes long. */
export async function row(c: Client, pipeline: string, status: string, endAgoH: number, meta: Record<string, unknown> = {}): Promise<void> {
  await c.query(
    `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
     VALUES ($1, $2, now() - make_interval(secs => $3::float8 * 3600) - interval '5 minutes', now() - make_interval(secs => $3::float8 * 3600), $4::jsonb)`,
    [pipeline, status, endAgoH, JSON.stringify(meta)],
  );
}

/** An ISO instant `h` hours from the transaction's now(), as toISOString() writes it. */
export async function isoFromNow(c: Client, h: number): Promise<string> {
  const r = await c.query(
    `SELECT to_char((now() + make_interval(secs => $1::float8 * 3600)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS s`,
    [h],
  );
  return r.rows[0].s as string;
}

export async function fresh(c: Client, pipeline: string, maxH: number): Promise<Fresh> {
  return (await c.query("SELECT public.check_rollup_freshness($1, $2) AS f", [pipeline, maxH])).rows[0].f as Fresh;
}

export async function list(c: Client): Promise<{ pipelines: El[]; orphans: unknown[] }> {
  return (await c.query("SELECT public.list_scheduled_rollup_pipelines() AS r")).rows[0].r as { pipelines: El[]; orphans: unknown[] };
}

export async function entry(c: Client, pipeline: string): Promise<El | undefined> {
  return (await list(c)).pipelines.find((e) => e.pipeline === pipeline);
}

/** A statement that must fail, inside a savepoint so the case's transaction survives. */
export async function refuses(c: Client, sql: string, want: RegExp): Promise<string> {
  await c.query("SAVEPOINT r");
  let err: Error | null = null;
  try {
    await c.query(sql);
  } catch (e) {
    err = e as Error;
  }
  await c.query("ROLLBACK TO SAVEPOINT r");
  if (!err) throw new Error(`expected a refusal matching ${want}`);
  if (!want.test(err.message)) throw new Error(`refusal ${JSON.stringify(err.message)} does not match ${want}`);
  return err.message;
}

/** The answer without the two keys file 1 adds. */
export const withoutClock = (f: Record<string, unknown>) => {
  const { clock_at: _a, clock_source: _s, ...rest } = f;
  return rest;
};
