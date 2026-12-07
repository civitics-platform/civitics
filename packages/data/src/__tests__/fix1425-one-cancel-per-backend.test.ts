/**
 * FIX-1425 (cc-335) — one cancel per backend:
 *   20261202000000_fix1425_one_cancel_per_backend.sql
 *   scripts/fix1425-revert-one-cancel-per-backend.sql
 *
 * Runs via:  tsx --test src/__tests__/fix1425-one-cancel-per-backend.test.ts
 *
 * Text (no DB, run in CI): each new body is fix1101's plus additions only (every
 * fix1101 line kept, in order), md5 e20fdc78… → 117e63c5… and 4996f602… →
 * 6d3651f4…; the 300 s grace is a constant in both; D2 sits after the window's
 * once-guard and before its probe and writes `deferred_sibling_cancel` with
 * signaled false; D3 sits before the job loop's probe and writes no ledger row;
 * the loop still runs before the window call (D4); the guard, the restated SET /
 * REVOKE / COMMENT and the read-back (D6); the revert holds fix1101's text.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), two connections. A "sleeper" backend stands in
 * for the crawl: a DO block shaped like FIX-1028's window handler — it sleeps,
 * and `WHEN query_canceled` sleeps 3 s more INSIDE the handler, then raises a
 * NOTICE marker. One cancel returns the marker; a second cancel inside the
 * handler escapes as 57014, which is what 11-16 and 11-23 did (`line 474 at
 * assignment`). The watchdog side runs on the other connection inside BEGIN …
 * ROLLBACK, so every row a case writes (the window and budget keys in
 * pipeline_state, the action rows, the fake run) goes with the ROLLBACK. Only
 * the cancel signal is not transactional, and that is the thing measured.
 * The fake run is made the way the dispatcher makes a one-shot: cron.schedule()
 * then cron.alter_job(active := false), because the clone refuses `postgres` a
 * direct INSERT INTO cron.job. Its command carries the `CALL public.<probe>`
 * string the loop's ILIKE reads.
 *
 * Cases: (a) a window over its 5 s budget, no sibling → cancelled, the marker;
 * (b) the same with a signalled job-level row for the pid dated now → not
 * cancelled, one deferral row, none more on a second call; (c) the grace: a
 * window older than the sleeper (so the probe, not D2, refuses) with the sibling
 * 301 s old reaches the probe and with it 299 s old defers; then the real window
 * with a 301 s-old sibling is cancelled; (d) a run over its job budget whose pid
 * carries a `canceled` window row inside the grace → not cancelled, no ledger
 * row, `deferred` names it; (e) the same past the grace → cancelled, the row
 * written; (f) the 11-16 replay: a run over its job budget AND a published
 * window on the same pid over its budget, ONE enforce_cron_job_budgets() call →
 * the marker, one ledger row, one deferral row.
 *
 * The clone cases skip unless the live bodies are this file's.
 * CIVITICS_FIX1425_REPLAY_OLD=1 runs them against fix1101's bodies instead: that
 * is how cc-335 showed (f) failing on the old bodies with the escaped 57014.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const CLONE = process.env["CIVITICS_CLONE_TESTS"] === "1";
const REPLAY_OLD = process.env["CIVITICS_FIX1425_REPLAY_OLD"] === "1";

function one(suffix: string): string {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
}
const FILE = () => one("_fix1425_one_cancel_per_backend.sql");
const BASE = () => one("_fix1101_ec_window_budget_and_fec_interlock.sql");
const REVERT = () => read(path.join(ROOT, "scripts", "fix1425-revert-one-cancel-per-backend.sql"));

const W = "enforce_ec_window_budget";
const J = "enforce_cron_job_budgets";
const OLD = { [W]: "e20fdc7847b927159302580089230750", [J]: "4996f602cc1a1ece3ebc4921fc63d037" } as const;
const NEW = { [W]: "117e63c5377cc29eb457d89d81cce129", [J]: "6d3651f436a803e7dffb1a2e128f4228" } as const;

const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");

/** A function's prosrc: its LAST definition in the text, between the dollar quotes. */
function prosrc(src: string, name: string): string {
  const i = src.lastIndexOf(`CREATE OR REPLACE FUNCTION public.${name}()`);
  assert.notEqual(i, -1, `${name} is defined`);
  const a = src.indexOf("AS $$", i) + "AS $$".length;
  return src.slice(a, src.indexOf("$$;", a));
}

/** The CREATE header (through `AS $$`) of a function's last definition. */
function header(src: string, name: string): string {
  const i = src.lastIndexOf(`CREATE OR REPLACE FUNCTION public.${name}()`);
  return src.slice(i, src.indexOf("AS $$", i));
}

/** The COMMENT ON FUNCTION statement for a function (its last one). */
function comment(src: string, name: string): string {
  const i = src.lastIndexOf(`COMMENT ON FUNCTION public.${name}() IS`);
  assert.notEqual(i, -1, `${name} has a COMMENT`);
  return src.slice(i, src.indexOf("';\n", i) + 2);
}

/** Lines of `next` not in `prev`, or null when `prev`'s lines are not all kept in order. */
function additions(prev: string, next: string): string[] | null {
  const p = prev.split("\n");
  let k = 0;
  const added: string[] = [];
  for (const line of next.split("\n")) {
    if (k < p.length && line === p[k]) k++;
    else added.push(line);
  }
  return k === p.length ? added : null;
}

// ---------------------------------------------------------------------------
// Text — no database.
// ---------------------------------------------------------------------------

test("text: both bodies are fix1101's plus additions only, md5 old → new", () => {
  for (const n of [W, J] as const) {
    assert.equal(md5(prosrc(BASE(), n)), OLD[n], `${n}: fix1101's text is prod's body (cc-335 read 1)`);
    assert.equal(md5(prosrc(FILE(), n)), NEW[n], `${n}: this file's body`);
    const added = additions(prosrc(BASE(), n), prosrc(FILE(), n));
    assert.notEqual(added, null, `${n}: every fix1101 line is kept, in order`);
    assert.ok(added!.some((l) => l.includes("c_sibling_grace CONSTANT int := 300;")), `${n}: the grace is added`);
  }
});

test("text: D1 — the grace is one 300 s constant per body, read only in the sibling predicate", () => {
  for (const n of [W, J] as const) {
    const code = stripComments(prosrc(FILE(), n));
    assert.equal(code.match(/c_sibling_grace CONSTANT int := 300;/g)?.length, 1, n);
    assert.equal(code.match(/make_interval\(secs => c_sibling_grace\)/g)?.length, 1, `${n}: one grace predicate`);
    assert.doesNotMatch(code, /platform_dials|pipeline_state[^;]*sibling/, `${n}: not a dial`);
  }
});

test("text: D2 — the window enforcer defers after its once-guard, before its probe, once per window", () => {
  const code = stripComments(prosrc(FILE(), W));
  const age = code.indexOf("IF v_age <= v_budget THEN");
  const once = code.indexOf("a.outcome        = 'canceled'");
  const sib = code.indexOf("FROM public.cron_job_budget_action a");
  const probe = code.indexOf("AND a.backend_start  < v_started");
  const cancel = code.indexOf("pg_cancel_backend(v_pid)");
  assert.ok(age > 0 && age < once && once < sib && sib < probe && probe < cancel, "age → once-guard → sibling → probe → cancel");

  const block = code.slice(sib, probe);
  for (const p of [
    "a.job_pid  = v_pid",
    "AND a.signaled",
    "AND a.acted_at >= v_started",
    "AND a.acted_at >  now() - make_interval(secs => c_sibling_grace)",
    "a.outcome        = 'deferred_sibling_cancel'",
    "(v_idx, v_started, v_pid, round(v_age, 1), v_budget, false, 'deferred_sibling_cancel')",
    "RETURN jsonb_build_object('action', 'none',",
    "'sibling_runid', v_sib_runid",
  ]) assert.ok(block.includes(p), `D2 block carries ${p}`);
  assert.doesNotMatch(block, /pg_cancel_backend/, "the deferral sends nothing");
  // The once-guard is unchanged: it keys on 'canceled', so a deferral row never blocks a later cancel.
  assert.equal(code.match(/a\.outcome\s+= 'canceled'/g)?.length, 1);
});

test("text: D3 + D4 — the job loop defers before its probe with no ledger row; the loop still runs first", () => {
  const code = stripComments(prosrc(FILE(), J));
  const target = code.indexOf("CONTINUE WHEN v_target IS NULL;");
  const sib = code.indexOf("FROM public.ec_window_budget_action w");
  const probe = code.indexOf("FROM pg_stat_activity a");
  const cancel = code.indexOf("pg_cancel_backend(r.job_pid)");
  assert.ok(target > 0 && target < sib && sib < probe && probe < cancel, "v_target → sibling → probe → cancel");

  const block = code.slice(sib, probe);
  for (const p of [
    "w.backend_pid    = r.job_pid",
    "w.outcome        = 'canceled'",
    "AND w.signaled",
    "AND w.window_started >= r.start_time",
    "AND w.acted_at       >  now() - make_interval(secs => c_sibling_grace)",
    "'window_action_id',          v_win_id",
    "CONTINUE;",
  ]) assert.ok(block.includes(p), `D3 block carries ${p}`);
  assert.doesNotMatch(block, /INSERT INTO public\.cron_job_budget_action/, "a deferral writes no ledger row");
  assert.equal(code.match(/INSERT INTO public\.cron_job_budget_action/g)?.length, 1, "the one ledger INSERT is the cancel's");
  assert.ok(code.includes("'deferred',  v_deferred,"), "the payload carries deferred");
  assert.ok(code.indexOf("END LOOP;") < code.indexOf("v_window := public.enforce_ec_window_budget();"), "D4: loop, then window");
});

test("text: D6 — the guard, SET / REVOKE / COMMENT restated, the read-back", () => {
  const f = FILE();
  for (const n of [W, J] as const) {
    assert.equal(header(f, n), header(BASE(), n), `${n}: header and SET search_path unchanged`);
    assert.ok(f.includes(`REVOKE ALL ON FUNCTION public.${n}() FROM PUBLIC, anon, authenticated;`), `${n}: REVOKE`);
    const was = comment(BASE(), n);
    const now = comment(f, n);
    assert.ok(now.startsWith(was.slice(0, -2)), `${n}: the comment keeps fix1101's text`);
    assert.match(now, /FIX-1425 \(cc-335\)/, `${n}: one FIX-1425 sentence`);
    assert.equal((f.match(new RegExp(OLD[n], "g")) ?? []).length >= 3, true, `${n}: guard + read-back name the old md5`);
    assert.equal((f.match(new RegExp(NEW[n], "g")) ?? []).length >= 3, true, `${n}: guard + read-back name the new md5`);
  }
  assert.ok(f.indexOf("[fix1425] guard:") < f.indexOf(`CREATE OR REPLACE FUNCTION public.${W}()`), "the guard runs first");
  assert.ok(f.lastIndexOf("[fix1425] read-back ok:") > f.lastIndexOf(`COMMENT ON FUNCTION public.${J}()`), "the read-back runs last");
  assert.ok(f.includes("c_cfg   CONSTANT text := 'search_path=public, pg_catalog';"));
  assert.ok(f.includes("c_acl   CONSTANT text := '{postgres=X/postgres,service_role=X/postgres}';"));
  // D5 — nothing else is defined, altered or written at top level.
  const top = f.replace(/\$\$[\s\S]*?\$\$/g, () => "$$…$$");
  const stmts = stripComments(top).match(/^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|GRANT|REVOKE|COMMENT|DO|SELECT)\b[^\n]*/gm) ?? [];
  assert.deepEqual(
    stmts.map((s) => s.split(/\s+/).slice(0, 2).join(" ")),
    ["DO $$…$$;", "CREATE OR", "REVOKE ALL", "COMMENT ON", "CREATE OR", "REVOKE ALL", "COMMENT ON", "DO $$…$$;"],
  );
});

test("text: the revert — fix1101's bodies and comments verbatim, behind the mirror guard", () => {
  const r = REVERT();
  for (const n of [W, J] as const) {
    assert.equal(prosrc(r, n), prosrc(BASE(), n), `${n}: fix1101's body verbatim`);
    assert.equal(md5(prosrc(r, n)), OLD[n]);
    assert.equal(header(r, n), header(BASE(), n));
    assert.equal(comment(r, n), comment(BASE(), n), `${n}: fix1101's comment verbatim`);
    assert.ok(r.includes(`REVOKE ALL ON FUNCTION public.${n}() FROM PUBLIC, anon, authenticated;`));
    assert.ok(r.includes(`'${NEW[n]}', '${OLD[n]}'`), `${n}: the guard accepts FIX-1425's or fix1101's`);
  }
  assert.ok(r.indexOf("[fix1425 revert] guard:") < r.indexOf(`CREATE OR REPLACE FUNCTION public.${W}()`));
  assert.ok(r.lastIndexOf("[fix1425 revert] read-back ok:") > r.lastIndexOf(`COMMENT ON FUNCTION public.${J}()`));
});

// ---------------------------------------------------------------------------
// Clone — two connections; the watchdog side rolled back.
// ---------------------------------------------------------------------------

const PROBE = "public.fix1425_probe_sleeper";
/** cc-371: fakeRun's cron.job_run_details runids, this file's own (see fakeRun). */
let fakeRunid = 9_425_000_000;
const MARKER = "fix1425-marker: the handler finished";
const SLEEPER_SQL = `DO $sleeper$
-- FIX-1425 stand-in for the crawl. The job loop's ILIKE reads this: CALL ${PROBE}
BEGIN
  BEGIN
    PERFORM pg_sleep(60);
  EXCEPTION WHEN query_canceled THEN
    -- FIX-1028's shape: the handler is still running when a second cancel lands.
    PERFORM pg_sleep(3);
    RAISE NOTICE '${MARKER}';
  END;
END $sleeper$`;

type Outcome = { kind: "marker" } | { kind: "slept" } | { kind: "error"; code: string; message: string };
type Pending = { kind: "pending" };

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function settle(p: Promise<Outcome>, ms: number): Promise<Outcome | Pending> {
  return Promise.race([p, pause(ms).then((): Pending => ({ kind: "pending" }))]);
}

test("clone: one cancel per backend — (a)–(f) with a sleeper standing in for the crawl", async (t) => {
  if (!CLONE) {
    t.skip("CIVITICS_CLONE_TESTS not set");
    return;
  }
  const main = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  const sleeper = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  try {
    await main.connect();
    await sleeper.connect();
  } catch {
    t.skip("local Docker DB unreachable");
    await main.end().catch(() => undefined);
    await sleeper.end().catch(() => undefined);
    return;
  }
  const notices: string[] = [];
  sleeper.on("notice", (n) => notices.push(n.message ?? ""));
  main.on("notice", () => undefined);

  try {
    const live = (await main.query<{ w: string; j: string }>(
      `SELECT (SELECT md5(prosrc) FROM pg_proc WHERE proname = '${W}' AND pronamespace = 'public'::regnamespace) AS w,
              (SELECT md5(prosrc) FROM pg_proc WHERE proname = '${J}' AND pronamespace = 'public'::regnamespace) AS j`,
    )).rows[0]!;
    const want = REPLAY_OLD ? OLD : NEW;
    if (live.w !== want[W] || live.j !== want[J]) {
      t.skip(`live bodies ${live.w} / ${live.j} are not ${REPLAY_OLD ? "fix1101's" : "20261202000000's"}`);
      return;
    }

    const { pid, backendStart } = (await sleeper.query<{ pid: number; backendStart: string }>(
      `SELECT pg_backend_pid() AS pid, backend_start::text AS "backendStart" FROM pg_stat_activity WHERE pid = pg_backend_pid()`,
    )).rows[0]!;
    // A published window must start AFTER its backend (the window probe), and be
    // over the 5 s floor budget: let the sleeper age past it once.
    for (;;) {
      const old = (await main.query<{ ok: boolean }>(
        "SELECT clock_timestamp() - $1::timestamptz > interval '5.5 seconds' AS ok", [backendStart],
      )).rows[0]!.ok;
      if (old) break;
      await pause(250);
    }
    const windowStart = (await main.query<{ s: string }>(
      "SELECT ($1::timestamptz + interval '1 millisecond')::text AS s", [backendStart],
    )).rows[0]!.s;

    /**
     * Start the sleeper's DO block; resolves once it is running in pg_stat_activity.
     * The outcome comes back BOXED: an async function adopts a returned promise,
     * so returning it bare would wait out the whole sleep.
     */
    const start = async (): Promise<{ p: Promise<Outcome> }> => {
      notices.length = 0;
      const p: Promise<Outcome> = sleeper.query(SLEEPER_SQL).then(
        (): Outcome => (notices.includes(MARKER) ? { kind: "marker" } : { kind: "slept" }),
        (e: { code?: string; message?: string }): Outcome => ({ kind: "error", code: e.code ?? "?", message: e.message ?? "" }),
      );
      for (let i = 0; i < 40; i++) {
        const r = await main.query<{ state: string; query: string }>(
          "SELECT state, query FROM pg_stat_activity WHERE pid = $1", [pid],
        );
        if (r.rows[0]?.state === "active" && r.rows[0].query.includes(PROBE)) break;
        await pause(50);
      }
      await pause(200);
      return { p };
    }
    /** Cancel a sleeper this case left running (outside any transaction) and wait for it. */
    const stop = async (p: Promise<Outcome>): Promise<Outcome> => {
      if ((await settle(p, 0)).kind === "pending") await main.query("SELECT pg_cancel_backend($1)", [pid]);
      return p;
    }
    /** One case: a fresh sleeper, always reaped, so a failed case never leaves one queued. */
    const withSleeper = async (fn: (p: Promise<Outcome>) => Promise<void>): Promise<void> => {
      const { p } = await start();
      try {
        await fn(p);
      } finally {
        await stop(p);
      }
    }
    const inTx = async (fn: () => Promise<void>): Promise<void> => {
      await main.query("BEGIN");
      try {
        await fn();
      } finally {
        await main.query("ROLLBACK");
      }
    }
    const windowBudget5 = () =>
      main.query(
        `INSERT INTO public.pipeline_state (key, value) VALUES ('entity_connections_window_budget', '{"seconds": 5}')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      );
    const publish = (idx: number, startedAt: string) =>
      main.query(
        `INSERT INTO public.pipeline_state (key, value)
         VALUES ('entity_connections_window_inflight', jsonb_build_object(
                   'window_idx', $1::int, 'started_at', $2::timestamptz, 'backend_pid', $3::int,
                   'mode', 'incremental', 'log_id', NULL))
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [idx, startedAt, pid],
      );
    const unpublish = () => main.query("DELETE FROM public.pipeline_state WHERE key = 'entity_connections_window_inflight'");
    /** A signalled job-level cancel of this pid, `ago` seconds before the transaction's now(). */
    const jobRow = async (ago: number) =>
      (await main.query<{ runid: string }>(
        `INSERT INTO public.cron_job_budget_action (runid, jobid, jobname, job_pid, age_seconds, budget_seconds, signaled, acted_at)
         VALUES (9914250000 + $2::int, 0, 'fix1425-sibling', $1, 1880.4, 1800, true, now() - make_interval(secs => $2::int))
         RETURNING runid::text`,
        [pid, ago],
      )).rows[0]!.runid;
    /** A signalled window-level cancel of this pid. */
    const windowRow = async (startedAgo: number, actedAgo: number) =>
      (await main.query<{ id: string }>(
        `INSERT INTO public.ec_window_budget_action (window_idx, window_started, backend_pid, age_seconds, budget_seconds, signaled, outcome, acted_at)
         VALUES (8, clock_timestamp() - make_interval(secs => $2::int), $1, 1872.6, 1800, true, 'canceled', now() - make_interval(secs => $3::int))
         RETURNING id::text`,
        [pid, startedAgo, actedAgo],
      )).rows[0]!.id;
    /**
     * A one-shot over its job budget on this pid, made as the dispatcher makes one.
     *
     * cc-371: the run row's runid is this file's own (9 425 000 000 up), never
     * max(runid) + 1. That is the value cron.runid_seq hands the clone's own
     * scheduler next: box-health-probe takes one each minute, so the scheduler's
     * insert either collides with this row (`job_run_details_pkey`) or waits on
     * this case's uncommitted one until its rollback. The cc-153 shape r17 and r18
     * took in cc-369; postgres has no USAGE on the sequence for nextval.
     */
    const fakeRun = async (name: string): Promise<string> => {
      const jobid = (await main.query<{ jobid: string }>(
        `SELECT cron.schedule($1, '0 0 1 1 *', 'CALL ${PROBE}()')::text AS jobid`, [name],
      )).rows[0]!.jobid;
      await main.query("SELECT cron.alter_job($1::bigint, active := false)", [jobid]);
      await main.query("INSERT INTO public.cron_job_budget (jobname, budget_seconds, note) VALUES ($1, 5, 'cc-335 fake run')", [name]);
      return (await main.query<{ runid: string }>(
        `INSERT INTO cron.job_run_details (jobid, runid, job_pid, database, username, command, status, start_time)
         VALUES ($1::bigint, $3::bigint, $2, 'postgres', 'postgres', 'CALL ${PROBE}()', 'running',
                 clock_timestamp() - interval '60 seconds')
         RETURNING runid::text`,
        [jobid, pid, fakeRunid++],
      )).rows[0]!.runid;
    }
    const outcomes = async () =>
      Object.fromEntries((await main.query<{ outcome: string; n: number }>(
        "SELECT outcome, count(*)::int AS n FROM public.ec_window_budget_action WHERE backend_pid = $1 AND acted_at >= now() GROUP BY outcome",
        [pid],
      )).rows.map((r) => [r.outcome, r.n]));
    const ledger = async (runid: string) =>
      (await main.query<{ n: number; signaled: boolean | null }>(
        "SELECT count(*)::int AS n, bool_and(signaled) AS signaled FROM public.cron_job_budget_action WHERE runid = $1::bigint",
        [runid],
      )).rows[0]!;
    const windowCall = async () =>
      (await main.query<{ r: Record<string, unknown> }>("SELECT public.enforce_ec_window_budget() AS r")).rows[0]!.r;
    const jobCall = async () =>
      (await main.query<{ r: Record<string, unknown> }>("SELECT public.enforce_cron_job_budgets() AS r")).rows[0]!.r;

    await t.test("(a) a window over its budget, no sibling → cancelled; one canceled row; the marker", async () => {
      await withSleeper(async (p) => {
        await inTx(async () => {
          await windowBudget5();
          await publish(101, windowStart);
          const r = await windowCall();
          assert.equal(r["action"], "canceled", JSON.stringify(r));
          assert.deepEqual(await outcomes(), { canceled: 1 });
        });
        assert.deepEqual(await settle(p, 8000), { kind: "marker" });
      });
    });

    await t.test("(b) a job-level cancel of the pid dated now → not cancelled; one deferral row, none on a second call", async () => {
      await withSleeper(async (p) => {
        await inTx(async () => {
          await windowBudget5();
          await publish(102, windowStart);
          const runid = await jobRow(0);
          const r = await windowCall();
          assert.equal(r["action"], "none", JSON.stringify(r));
          assert.match(String(r["reason"]), new RegExp(`^deferred: runid ${runid} was cancelled at its job budget `));
          assert.equal(String(r["sibling_runid"]), runid);
          assert.deepEqual(await outcomes(), { deferred_sibling_cancel: 1 });
          const signaled = (await main.query("SELECT signaled FROM public.ec_window_budget_action WHERE backend_pid = $1 AND outcome = 'deferred_sibling_cancel'", [pid])).rows[0];
          assert.deepEqual(signaled, { signaled: false });
          const again = await windowCall();
          assert.equal(again["action"], "none");
          assert.deepEqual(await outcomes(), { deferred_sibling_cancel: 1 }, "a second call inside the grace writes no second row");
        });
        assert.deepEqual(await settle(p, 1500), { kind: "pending" }, "no cancel was sent");
        assert.deepEqual(await stop(p), { kind: "marker" });
      });
    });

    await t.test("(c) the grace: 301 s reaches the probe, 299 s defers; the real window with a 301 s sibling is cancelled", async () => {
      await withSleeper(async (p) => {
        // A window published 400 s ago: older than the sleeper, so the probe —
        // never D2 — is what refuses. The sibling acted after the window started.
        for (const [ago, want] of [[301, "cancel probe unsatisfied"], [299, "deferred"]] as const) {
          await inTx(async () => {
            await windowBudget5();
            const old = (await main.query<{ s: string }>("SELECT (now() - interval '400 seconds')::text AS s")).rows[0]!.s;
            await publish(103, old);
            await jobRow(ago);
            const r = await windowCall();
            assert.equal(r["action"], "none", JSON.stringify(r));
            assert.ok(String(r["reason"]).startsWith(want), `sibling ${ago} s old: ${JSON.stringify(r)}`);
            assert.deepEqual(await outcomes(), ago === 301 ? {} : { deferred_sibling_cancel: 1 });
          });
        }
        assert.deepEqual(await settle(p, 500), { kind: "pending" });
        await inTx(async () => {
          await windowBudget5();
          await publish(104, windowStart);
          await jobRow(301);
          const r = await windowCall();
          assert.equal(r["action"], "canceled", JSON.stringify(r));
          assert.deepEqual(await outcomes(), { canceled: 1 });
        });
        assert.deepEqual(await settle(p, 8000), { kind: "marker" });
      });
    });

    await t.test("(d) a run over its job budget, its pid's window cancelled inside the grace → not cancelled, no ledger row, deferred names it", async () => {
      await withSleeper(async (p) => {
        await inTx(async () => {
          await unpublish();
          const runid = await fakeRun("fix1425-probe-d");
          const winId = await windowRow(30, 0);
          const r = await jobCall();
          assert.equal(r["canceled"], 0, JSON.stringify(r));
          const deferred = r["deferred"] as Array<Record<string, unknown>>;
          assert.equal(deferred.length, 1, JSON.stringify(r));
          assert.equal(String(deferred[0]!["runid"]), runid);
          assert.equal(deferred[0]!["jobname"], "fix1425-probe-d");
          assert.equal(deferred[0]!["pid"], pid);
          assert.equal(String(deferred[0]!["window_action_id"]), winId);
          assert.equal((await ledger(runid)).n, 0, "a deferral writes no cron_job_budget_action row");
          assert.equal((r["ec_window"] as Record<string, unknown>)["reason"], "no window in flight");
        });
        assert.deepEqual(await settle(p, 1500), { kind: "pending" }, "no cancel was sent");
        assert.deepEqual(await stop(p), { kind: "marker" });
      });
    });

    await t.test("(e) the same with the window cancel 301 s old → cancelled, the ledger row written", async () => {
      await withSleeper(async (p) => {
        await inTx(async () => {
          await unpublish();
          const runid = await fakeRun("fix1425-probe-e");
          // window_started (30 s ago) is after the run's start, so only the grace fails.
          await windowRow(30, 301);
          const r = await jobCall();
          assert.equal(r["canceled"], 1, JSON.stringify(r));
          assert.deepEqual(r["deferred"], []);
          assert.deepEqual(await ledger(runid), { n: 1, signaled: true });
        });
        assert.deepEqual(await settle(p, 8000), { kind: "marker" });
      });
    });

    await t.test("(f) the 11-16 replay: job budget AND window budget due on one pid, ONE call → one cancel, the marker", async () => {
      await withSleeper(async (p) => {
        let runid = "";
        let payload: Record<string, unknown> = {};
        let rows: Record<string, number> = {};
        let led = { n: -1, signaled: null as boolean | null };
        await inTx(async () => {
          await windowBudget5();
          await publish(108, windowStart);
          runid = await fakeRun("fix1425-probe-f");
          payload = await jobCall();
          rows = await outcomes();
          led = await ledger(runid);
        });
        // The sleeper first: on fix1101's bodies this is where the escaped 57014 shows.
        assert.deepEqual(await settle(p, 8000), { kind: "marker" }, `payload ${JSON.stringify(payload)}`);
        assert.equal(payload["canceled"], 1, JSON.stringify(payload));
        assert.deepEqual(led, { n: 1, signaled: true });
        assert.deepEqual(rows, { deferred_sibling_cancel: 1 });
        const ec = payload["ec_window"] as Record<string, unknown>;
        assert.equal(ec["action"], "none");
        assert.equal(String(ec["sibling_runid"]), runid);
      });
    });
  } finally {
    await sleeper.end().catch(() => undefined);
    await main.end().catch(() => undefined);
  }
});
