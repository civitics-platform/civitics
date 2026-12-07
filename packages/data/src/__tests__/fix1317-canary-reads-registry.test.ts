/**
 * FIX-1317 (cc-371) — the canary's pipeline list takes a returned job's cadence
 * from job_registry. Built and HELD:
 *   supabase/held/fix1317_canary_reads_job_registry.sql   (not a migration yet)
 *   scripts/fix1317-revert-canary-reads-registry.sql      (its revert)
 *
 * Runs via:  tsx --test src/__tests__/fix1317-canary-reads-registry.test.ts
 *
 * Text (no DB, run in CI): the file is held, not a migration; its body is
 * FIX-1221's (20260920160000) plus the C1–C3 lines and nothing else; the revert
 * carries FIX-1221's body byte for byte; C2's text is one text in the body and
 * in C4's guard; the seventeen rows' notes cross-check between the two files,
 * each keeps its "FIX-NNNN (cc-NNN) — " prefix; no guard reads a hold (cc-253).
 *
 * Clone (CIVITICS_CLONE_TESTS=1), each case one rolled-back transaction that
 * applies the held file's text inside it and plants its own data_sync_log rows
 * for every pipeline it asserts on (PROMPT_TEMPLATE §Database, cc-369):
 *   C6  every listed pipeline reads the same before and after, cadence_source
 *       override → registry on the ten and nowhere else;
 *   the bullet's sentence: one registry write moves donor_rollup_refresh;
 *   C3  a returned job with no override row is not an orphan;
 *   C2  a walker, an `at`-only pipeline and front_door_watch read as before;
 *   C5  the crawls read 24 and the sweeps 744, source override;
 *   a held and a retired row (and a session hold on one of the ten) NULL both
 *   thresholds; the guards refuse; the revert gives the first answer back;
 *   the file and the revert apply under the gate's session hold, and the
 *   release's sweep (`cadence_hours IS NULL` on the session's note only)
 *   deletes none of the seventeen.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";
import { SESSION_HOLD_NOTE, SESSION_HOLD_PREFIX } from "../lib/prod-session";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const HELD = path.join(ROOT, "supabase", "held");
const HELD_FILE = path.join(HELD, "fix1317_canary_reads_job_registry.sql");
const REVERT_FILE = path.join(ROOT, "scripts", "fix1317-revert-canary-reads-registry.sql");
const FIX1221 = path.join(MIGRATIONS, "20260920160000_fix1221_1222_1223_registry_era_retention_burst_weight.sql");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const FILE = () => read(HELD_FILE);
const REVERT = () => read(REVERT_FILE);
const md5 = (s: string) => crypto.createHash("md5").update(s, "utf8").digest("hex");

const OLD = "56287b117254af747145384038b4b2ea";  // FIX-1221's body, the clone's and (read by the push prompt) prod's
const NEW = "b0cf44e02c85c128ac6a644b545a1277";  // this file's
const SIG = "CREATE OR REPLACE FUNCTION public.list_scheduled_rollup_pipelines(p_lookback_days integer DEFAULT 90)";

/** C4: the ten copies, at the cadence C2 gives (equal to the copy). */
const TEN: Record<string, number> = {
  agency_staffing_rollup_refresh: 168, contract_flow_rollups_rebuild: 168, donor_party_rollup_refresh: 168,
  donor_rollup_refresh: 12, financial_entity_inbound_rollup: 24, group_donor_rollup_refresh: 168,
  official_vote_stats_rebuild: 24, treemap_individuals_global_refresh: 168, refresh_derived_mvs: 24, run_rule_taggers: 24,
};
/** C5: seven rows keep their number. */
const SEVEN: Record<string, number> = {
  donation_edge_orphan_sweep: 744, donor_party_rollup_orphan_sweep: 744, donor_rollup_orphan_sweep: 744,
  entity_connection_stats_orphan_sweep: 744, financial_entity_totals_reconcile: 744,
  entity_connections_rebuild: 24, financial_entity_totals_refresh: 24,
};
const WALKER = "congress_bill_details";        // github_actions, stale_after 2 hours
const AT_ONLY = "platform_counts_daily";        // pg_cron, `at 53 3 * * *` only
const FRONT_DOOR = "front_door_watch";          // override 0.25, no registry row
const HELD_ROW = "usaspending_bulk";            // a human hold (FIX-1291)
const RETIRED_ROW = "recipient_count_reconcile";
const KEYS = ["cadence_hours", "report_after_hours", "escalate_after_hours", "orphan", "held", "retired"] as const;

function body(src: string): string {
  const i = src.indexOf(SIG);
  assert.notEqual(i, -1, "the signature");
  const a = src.indexOf("AS $function$", i) + "AS $function$".length;
  return src.slice(a, src.indexOf("$function$;", a));
}
function header(src: string): string {
  const i = src.indexOf(SIG);
  return src.slice(i, src.indexOf("AS $function$", i));
}
/** The VALUES rows of a `WITH <name>(…) AS (VALUES …)` block, first occurrence. */
function valuesRows(src: string, name: string): string[][] {
  const i = src.indexOf(`WITH ${name}(`);
  assert.notEqual(i, -1, `WITH ${name}(`);
  const block = src.slice(src.indexOf("(VALUES", i), src.indexOf("\n  )", i));
  const rows: string[][] = [];
  for (const m of block.matchAll(/\(((?:'(?:[^']|'')*'|[^()'])*)\)/g)) {
    const cells = [...m[1]!.matchAll(/'((?:[^']|'')*)'|([^,\s][^,]*)/g)].map((c) =>
      c[1] !== undefined ? c[1].replace(/''/g, "'") : c[2]!.trim());
    rows.push(cells);
  }
  return rows;
}
const prefix = (note: string) => note.slice(0, note.indexOf(" — ") + 3);

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("held, not a migration: the file is in supabase/held/ alone, and no migration names FIX-1317's registry CTE", () => {
  assert.ok(fs.existsSync(HELD_FILE));
  assert.ok(FILE().includes("NOT A MIGRATION YET."));
  assert.deepEqual(fs.readdirSync(HELD).filter((f) => f.includes("fix1317")), ["fix1317_canary_reads_job_registry.sql"]);
  const named = fs.readdirSync(MIGRATIONS).filter((f) => /fix1317|registry_cadence_h/i.test(f + fs.readFileSync(path.join(MIGRATIONS, f), "utf8")));
  assert.deepEqual(named, [], "no migration carries the file yet");
});

test("the bodies: the revert's is FIX-1221's byte for byte; the held one is it plus C1–C3 and nothing else; one header", () => {
  const was = body(read(FIX1221));
  assert.equal(md5(was), OLD);
  assert.equal(body(REVERT()), was, "the revert restores the tree's text");
  const now = body(FILE());
  assert.equal(md5(now), NEW);
  assert.equal(header(FILE()), header(read(FIX1221)));
  assert.equal(header(REVERT()), header(read(FIX1221)));
  // Take the C1–C3 lines out again and FIX-1221's body is what is left.
  const back = now
    .replace(/ {4}-- FIX-1317 — the registry's cadence\.[\s\S]*? {4}registry AS \([\s\S]*?\n {4}\),\n/, "")
    .replace("             rg.registry_h                  AS registry_cadence_h,\n", "")
    .replace("      LEFT JOIN registry     rg ON rg.pipeline = c.pipeline\n", "")
    .replace(/ {13}-- FIX-1317 — an override row's cadence first[^\n]*\n[^\n]*\n[^\n]*\n/, "")
    .replace("r.override_cadence_h, r.registry_cadence_h, r.declared_h", "r.override_cadence_h, r.declared_h")
    .replace("               WHEN r.registry_cadence_h IS NOT NULL THEN 'registry'\n", "")
    .replace(/ {13}-- FIX-1317 — a pipeline the registry gives[^\n]*\n[^\n]*\n/, "")
    .replace("              AND NOT r.has_override\n              AND r.registry_cadence_h IS NULL) AS orphan", "              AND NOT r.has_override) AS orphan");
  assert.equal(back, was);
  assert.ok(now.includes("cron_job_first_seen"), "cron-job-run-details-retention's clone cases key on this token");
});

test("C2 is one text: the body's registry CTE and C4's guard read the rule the same way", () => {
  const sql = FILE();
  const fromBody = / {4}registry AS \(\n {6}(SELECT j\.pipeline,[\s\S]*?GROUP BY j\.pipeline)\n {4}\),/.exec(body(sql));
  assert.ok(fromBody);
  const c4 = sql.slice(sql.indexOf("── 2. C4"), sql.indexOf("── 3. C5"));
  assert.ok(c4.includes(`), registry AS (\n      ${fromBody[1]}\n  )`), "C4's guard carries the body's C2 text");
  const c2 = fromBody[1]!;
  assert.match(c2, /WHERE j\.runner = 'pg_cron' AND j\.pipeline IS NOT NULL/);
  assert.match(c2, /public\.cron_cadence_hours\(substring\(j\.deadline_rule FROM '\^by\\s\+\(\.\+\)\$'\)\)/);
  assert.match(c2, /trim_scale\(ROUND\(min\(/, "several rows give the smallest");
  assert.doesNotMatch(c2, /\bat\b|dead_tuples|github_actions/);
});

test("the seventeen rows: the held file's old md5s are the revert's old notes, its new notes the revert's guard, every prefix kept", () => {
  const ten = valuesRows(FILE(), "want");  // C4's first block
  const c5 = FILE().slice(FILE().indexOf("── 3. C5"));
  const seven = valuesRows(c5, "want");
  const back = valuesRows(REVERT(), "back");
  assert.deepEqual(ten.map((r) => r[0]).sort(), Object.keys(TEN).sort());
  assert.deepEqual(seven.map((r) => r[0]).sort(), Object.keys(SEVEN).sort());
  assert.equal(back.length, 17);
  for (const [p, hours, wasMd5, note] of [...ten, ...seven]) {
    const b = back.find((r) => r[0] === p);
    assert.ok(b, p);
    const [, nowHours, nowMd5, , wasHours, wasNote] = b;
    assert.equal(Number(hours!.replace("::numeric", "")), TEN[p!] ?? SEVEN[p!], `${p}: hours`);
    assert.equal(Number(wasHours!.replace("::numeric", "")), TEN[p!] ?? SEVEN[p!], `${p}: the revert's hours`);
    assert.equal(nowHours, p! in TEN ? "NULL::numeric" : `${SEVEN[p!]}::numeric`, `${p}: the state FIX-1317 leaves`);
    assert.equal(md5(wasNote!), wasMd5, `${p}: the held guard's md5 is the revert's old note`);
    assert.equal(md5(note!), nowMd5, `${p}: the revert's guard is the held file's new note`);
    assert.equal(prefix(note!), prefix(wasNote!), `${p}: the prefix the older reverts match on`);
    assert.match(prefix(note!), /^FIX-\d+ \(cc-\d+\) — $/);
    assert.doesNotMatch(note!, /mirrors/, `${p}: the note stops calling it a copy`);
    assert.match(wasNote!, /mirrors/, `${p}: the old note was a copy`);
  }
  const rdm = ten.find((r) => r[0] === "refresh_derived_mvs")!;
  assert.ok(rdm[3]!.endsWith("; weekly RETURNED 2026-10-28 (FIX-1363)"), "dispatcher-r6's suffix read survives");
});

test("cc-253: no guard in either file reads a hold, so both apply under the gate's session hold", () => {
  for (const sql of [FILE(), REVERT()]) {
    const code = stripComments(sql.replace(body(sql), ""));
    assert.doesNotMatch(code, /held_since|hold_reason/);
  }
  assert.match(FILE(), /IF v_n NOT IN \(0, 10\) THEN/);
  assert.match(FILE(), /IF v_n NOT IN \(0, 7\) THEN/);
  assert.match(REVERT(), /IF v_n NOT IN \(0, 17\) THEN/);
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

type El = Record<string, unknown> & { pipeline: string };
type Answer = { pipelines: El[]; orphans: unknown[] };

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  return c;
}
/** One rolled-back transaction; the registry's table lock first (r9's reason). */
async function inTx(t: { skip: (m: string) => void }, fn: (c: Client, notices: string[]) => Promise<void>): Promise<void> {
  const c = await clone(t);
  if (!c) return;
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  try {
    await c.query("BEGIN");
    try {
      await c.query("LOCK TABLE public.job_registry IN SHARE ROW EXCLUSIVE MODE");
      assert.equal(await fnMd5(c), OLD, "the clone carries FIX-1221's body (the file is held)");
      await fn(c, notices);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}
const fnMd5 = async (c: Client) =>
  (await c.query("SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace")).rows[0].m as string;
async function answer(c: Client): Promise<Answer> {
  return (await c.query("SELECT public.list_scheduled_rollup_pipelines() AS r")).rows[0].r as Answer;
}
const byPipeline = (a: Answer) => new Map(a.pipelines.map((e) => [e.pipeline, e]));
/** A closure one hour ago (and one a day before it), so the pipeline is listed with has_closures. */
async function plant(c: Client, pipelines: string[], meta: Record<string, unknown> = { source: "pg_cron", cc371: true }): Promise<void> {
  await c.query(
    `INSERT INTO public.data_sync_log (pipeline, started_at, completed_at, rows_inserted, rows_updated, status, metadata)
     SELECT p, now() - make_interval(hours => h), now() - make_interval(hours => h) + interval '30 seconds', 1, 0, 'complete', $2::jsonb
       FROM unnest($1::text[]) p, unnest(ARRAY[1, 25]) h`,
    [pipelines, JSON.stringify(meta)],
  );
}
async function plantAll(c: Client): Promise<void> {
  await plant(c, [...Object.keys(TEN), ...Object.keys(SEVEN), AT_ONLY, FRONT_DOOR, HELD_ROW, RETIRED_ROW]);
  await plant(c, [WALKER], { github_workflow: "bill-details.yml", github_run_id: "cc371", cc371: true });
}
/** A statement that must fail, inside a savepoint so the case's transaction survives. */
async function refuses(c: Client, sql: string, want: RegExp): Promise<void> {
  await c.query("SAVEPOINT r");
  let err: Error | null = null;
  try { await c.query(sql); } catch (e) { err = e as Error; }
  await c.query("ROLLBACK TO SAVEPOINT r");
  assert.ok(err, `expected a refusal matching ${want}`);
  assert.match(err!.message, want);
}
const rows17 = async (c: Client) =>
  (await c.query(
    "SELECT pipeline, cadence_hours::text AS h, note, held_since IS NOT NULL AS held FROM public.rollup_watch_overrides WHERE pipeline = ANY ($1) ORDER BY pipeline",
    [[...Object.keys(TEN), ...Object.keys(SEVEN)]],
  )).rows as Array<{ pipeline: string; h: string | null; note: string; held: boolean }>;

test("clone C6: every listed pipeline reads the same before and after the file; cadence_source override → registry on the ten, nowhere else", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    const before = await answer(c);
    await c.query(FILE());
    assert.equal(await fnMd5(c), NEW);
    const after = await answer(c);
    assert.deepEqual(after.orphans, before.orphans);
    const b = byPipeline(before), a = byPipeline(after);
    assert.deepEqual([...a.keys()].sort(), [...b.keys()].sort(), "the same pipelines listed");
    const moved: string[] = [];
    for (const [p, was] of b) {
      const now = a.get(p)!;
      for (const k of KEYS) assert.deepEqual(now[k], was[k], `${p}.${k}`);
      const { cadence_source: s0, ...rest0 } = was;
      const { cadence_source: s1, ...rest1 } = now;
      assert.deepEqual(rest1, rest0, `${p}: every other key`);
      if (s0 !== s1) {
        assert.deepEqual([s0, s1], ["override", "registry"], p);
        moved.push(p);
      }
    }
    assert.deepEqual(moved.sort(), Object.keys(TEN).sort(), "exactly the ten change source");
    for (const [p, h] of Object.entries(TEN)) {
      const e = a.get(p)!;
      assert.equal(e["cadence_hours"], h, p);
      assert.equal(e["report_after_hours"], h * 1.5, `${p}: report`);
      assert.equal(e["escalate_after_hours"], h * 2.5, `${p}: escalate`);
      assert.equal(e["orphan"], false, p);
    }
    assert.ok(notices.some((n) => /^\[fix1317\] read-back ok: md5 b0cf44e0.*cadence_source override -> registry on 10 /.test(n)), notices.join("\n"));
    for (const r of await rows17(c)) {
      assert.equal(r.h, r.pipeline in TEN ? null : String(SEVEN[r.pipeline]), `${r.pipeline}: cadence_hours`);
    }
  });
});

test("clone, the bullet's sentence: with the file, one registry write — donor-rollup-refresh to stale_after 6 hours — reads 6 / 9.0 / 15.0 from registry; before it, the copy still answered 12", async (t) => {
  await inTx(t, async (c) => {
    await plant(c, ["donor_rollup_refresh"]);
    await c.query("SAVEPOINT pre");
    await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 6 hours' WHERE job = 'donor-rollup-refresh'");
    const old = byPipeline(await answer(c)).get("donor_rollup_refresh")!;
    assert.deepEqual([old["cadence_hours"], old["cadence_source"]], [12, "override"], "today a dial move is two writes");
    await c.query("ROLLBACK TO SAVEPOINT pre");
    await c.query(FILE());
    const n = await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 6 hours' WHERE job = 'donor-rollup-refresh'");
    assert.equal(n.rowCount, 1);
    const e = byPipeline(await answer(c)).get("donor_rollup_refresh")!;
    assert.deepEqual(
      [e["cadence_hours"], e["report_after_hours"], e["escalate_after_hours"], e["cadence_source"], e["orphan"]],
      [6, 9.0, 15.0, "registry", false],
    );
  });
});

test("clone C3: a returned job with no override row is not an orphan — one of the ten's row deleted, and a synthetic job that never had one", async (t) => {
  await inTx(t, async (c) => {
    const P = "zz_fix1317_returned";
    await plant(c, ["group_donor_rollup_refresh", P]);
    await c.query(
      `INSERT INTO public.job_registry (job, runner, pipeline, unit_shape, unit_call, priority, deadline_rule, cost_class, note)
       VALUES ('zz-fix1317-returned', 'pg_cron', $1, 'atomic', 'CALL public.zz_fix1317_none();', 3, 'stale_after 6 hours', 'cpu', 'cc-371 synthetic')`,
      [P],
    );
    await c.query("DELETE FROM public.rollup_watch_overrides WHERE pipeline = 'group_donor_rollup_refresh'");
    const was = byPipeline(await answer(c));
    assert.equal(was.get(P)!["orphan"], true, "the old body: pg_cron rows, no active job, no override row");
    assert.equal(was.get("group_donor_rollup_refresh")!["orphan"], was.get("group_donor_rollup_refresh")!["has_active_job"] !== true);
    // C4 expects all ten rows; with one deleted it refuses (the guard), so the body alone is applied here.
    await refuses(c, FILE(), /\[fix1317\] C4: neither the copy this file was built on nor its own state: group_donor_rollup_refresh \(cadence no row, note md5 -, registry 168\)/);
    const sql = FILE();
    await c.query(sql.slice(0, sql.indexOf("-- ── 2. C4")) + "DROP TABLE pg_temp.fix1317_before;");
    assert.equal(await fnMd5(c), NEW);
    const now = byPipeline(await answer(c));
    for (const [p, h] of [[P, 6], ["group_donor_rollup_refresh", 168]] as const) {
      const e = now.get(p)!;
      assert.deepEqual([e["orphan"], e["cadence_hours"], e["cadence_source"], e["escalate_after_hours"]], [false, h, "registry", h * 2.5], p);
    }
    const orphans = (await answer(c)).orphans as Array<{ pipeline: string }>;
    assert.ok(!orphans.some((o) => o.pipeline === P || o.pipeline === "group_donor_rollup_refresh"));
  });
});

test("clone C2's exclusions: a walker, an `at`-only pipeline and front_door_watch read exactly as before, none from registry", async (t) => {
  await inTx(t, async (c) => {
    await plantAll(c);
    const b = byPipeline(await answer(c));
    await c.query(FILE());
    const a = byPipeline(await answer(c));
    for (const p of [WALKER, AT_ONLY, FRONT_DOOR]) {
      assert.ok(b.get(p), `${p} listed`);
      assert.deepEqual(a.get(p), b.get(p), p);
      assert.notEqual(a.get(p)!["cadence_source"], "registry", p);
    }
    assert.equal(a.get(WALKER)!["driver"], "github_actions");
    assert.equal(a.get(FRONT_DOOR)!["cadence_hours"], 0.25);
  });
});

test("clone C5: the two crawls read 24 and the five sweeps 744, source override; their notes stop calling it a copy", async (t) => {
  await inTx(t, async (c) => {
    await plantAll(c);
    await c.query(FILE());
    const a = byPipeline(await answer(c));
    for (const [p, h] of Object.entries(SEVEN)) {
      const e = a.get(p)!;
      assert.deepEqual([e["cadence_hours"], e["cadence_source"]], [h, "override"], p);
      assert.equal(e["report_after_hours"], h * 1.5, p);
    }
    for (const r of await rows17(c)) {
      if (r.pipeline in SEVEN) assert.doesNotMatch(r.note, /mirrors/, r.pipeline);
    }
  });
});

test("clone: a held row, a retired row and a session hold on one of the ten still NULL both thresholds", async (t) => {
  await inTx(t, async (c) => {
    await plantAll(c);
    await c.query(FILE());
    await c.query(
      "UPDATE public.rollup_watch_overrides SET held_since = now(), hold_reason = 'prod session held: cc-371 test' WHERE pipeline = 'official_vote_stats_rebuild'",
    );
    const a = byPipeline(await answer(c));
    for (const [p, kind] of [[HELD_ROW, "held"], [RETIRED_ROW, "retired"], ["official_vote_stats_rebuild", "held"]] as const) {
      const e = a.get(p)!;
      assert.equal(e[kind], true, p);
      assert.deepEqual([e["report_after_hours"], e["escalate_after_hours"]], [null, null], p);
    }
    assert.deepEqual([a.get("official_vote_stats_rebuild")!["cadence_hours"], a.get("official_vote_stats_rebuild")!["cadence_source"]], [24, "registry"]);
  });
});

test("clone, the guards: the file refuses on another body; C4 refuses a row that is not the copy, and a registry rule that no longer equals it; each writes nothing", async (t) => {
  await inTx(t, async (c) => {
    const rows = await rows17(c);
    // Another body: FIX-1221's with one comment line added.
    const other = REVERT().slice(REVERT().indexOf(SIG), REVERT().indexOf("$function$;") + "$function$;".length)
      .replace("DECLARE\n", "DECLARE\n  -- cc-371: another body\n");
    await c.query(other);
    const moved = await fnMd5(c);
    assert.notEqual(moved, OLD);
    await refuses(c, FILE(), new RegExp(`list_scheduled_rollup_pipelines md5 ${moved} is neither FIX-1221's ${OLD} nor this file's ${NEW}`));
    assert.equal(await fnMd5(c), moved);
    await c.query(REVERT().slice(REVERT().indexOf(SIG), REVERT().indexOf("$function$;") + "$function$;".length));
    assert.equal(await fnMd5(c), OLD);

    await c.query("SAVEPOINT g");
    await c.query("UPDATE public.rollup_watch_overrides SET cadence_hours = 167 WHERE pipeline = 'group_donor_rollup_refresh'");
    await refuses(c, FILE(), /C4: neither the copy this file was built on nor its own state: group_donor_rollup_refresh \(cadence 167, note md5 ce9cc961, registry 168\)/);
    await c.query("ROLLBACK TO SAVEPOINT g");

    await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 6 hours' WHERE job = 'donor-rollup-refresh'");
    await refuses(c, FILE(), /C4: neither the copy this file was built on nor its own state: donor_rollup_refresh \(cadence 12, note md5 6ad7d2fc, registry 6\)/);
    assert.equal(await fnMd5(c), OLD, "the refusal rolled the body back with it");
    assert.deepEqual(await rows17(c), rows);
  });
});

test("clone: the revert after the file gives the function's first answer back key for key, and the seventeen rows; each file applies twice", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    const first = await answer(c);
    const rows = await rows17(c);
    await c.query(FILE());
    await c.query(FILE());
    assert.ok(notices.some((n) => n === "[fix1317] C4: 0 of the ten override rows gave up their cadence"), "idempotent");
    assert.equal(await fnMd5(c), NEW);
    await c.query(REVERT());
    await c.query(REVERT());
    assert.ok(notices.some((n) => n === "[fix1317-revert] 0 of the seventeen rows restored"), "idempotent");
    assert.equal(await fnMd5(c), OLD);
    const again = await answer(c);
    assert.deepEqual(again, first, "key for key");
    assert.deepEqual(await rows17(c), rows);
  });
});

test("clone, cc-253: under the gate's session hold on all seventeen rows, the file applies and reads back; the release's sweep keeps all seventeen; the revert applies", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    await c.query(
      "UPDATE public.rollup_watch_overrides SET held_since = now(), hold_reason = $2 WHERE pipeline = ANY ($1)",
      [[...Object.keys(TEN), ...Object.keys(SEVEN)], `${SESSION_HOLD_PREFIX}cc-371 rehearsal`],
    );
    await c.query(FILE());
    assert.ok(notices.some((n) => /^\[fix1317\] read-back ok: .*override -> registry on 10 /.test(n)), notices.join("\n"));
    const a = byPipeline(await answer(c));
    for (const p of Object.keys(TEN)) {
      assert.deepEqual([a.get(p)!["held"], a.get(p)!["report_after_hours"], a.get(p)!["cadence_source"]], [true, null, "registry"], p);
    }
    assert.ok((await rows17(c)).every((r) => r.held), "the holds stand");
    // The release: clearGuardedHolds()'s UPDATE and deleteInertHoldRows()'s DELETE
    // (prod-session.ts; dispatch_one_unit's D-h sweep is the same pair). The DELETE
    // reads `cadence_hours IS NULL`, but only on a row carrying the session's note:
    // the ten NULL rows carry their own, so none is swept.
    await c.query("UPDATE public.rollup_watch_overrides SET held_since = NULL, hold_reason = NULL, updated_at = now() WHERE hold_reason LIKE $1", [`${SESSION_HOLD_PREFIX}%`]);
    await c.query(
      "DELETE FROM public.rollup_watch_overrides WHERE note = $1 AND held_since IS NULL AND retired_at IS NULL AND cadence_hours IS NULL",
      [SESSION_HOLD_NOTE],
    );
    const after = await rows17(c);
    assert.equal(after.length, 17, "the release's sweep deletes none of the seventeen");
    assert.deepEqual(after.filter((r) => r.h === null).map((r) => r.pipeline).sort(), Object.keys(TEN).sort());
    assert.ok(after.every((r) => !r.held));
    await c.query(REVERT());
    assert.equal(await fnMd5(c), OLD);
  });
});
