/**
 * cc-431 — FIX-1521 file 1, a migration since cc-435 (written in supabase/held/;
 * cc-435 moved it and pushed it class P, a PIN MOVE af6f430d… → e5fa4a40…):
 *   20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql   (G1, G2, G3)
 *   scripts/fix1521-revert-dispatch-one-unit.sql                 (→ af6f430d…, the vacuum_left:% keys deleted)
 *
 * Runs via:  tsx --test src/__tests__/dispatcher-r21.test.ts
 *
 * Text (no DB, run in CI): the body is FIX-1484's af6f430d… plus ONLY the six
 * hunks (2 lines changed, 105 added); the trigger's two copies and the three
 * vac_rel expressions are equal; G2 sits after the pct term and before the
 * floor, and cc-357's request lines are untouched; the guard, the read-back,
 * the revert's target and its key delete.
 * Clone (CIVITICS_CLONE_TESTS=1), each case inside BEGIN … ROLLBACK with the
 * file applied inside it (the clone carries it since cc-435; a re-apply is its
 * guard's no-op); a case that reads the OLD body first runs the file's revert
 * on a raw client inside the same transaction (never through
 * withCurrentPins(): PIN_LINEAGE would rewrite the revert's target af6f430d…
 * to e5fa4a40…, cc-435 G3). The fixture is a fabricated bare dead_tuples row
 * `cc431-vac` over a table made in the transaction: such a table has no stats
 * entry, so n_dead_tup reads 0 (not NULL) and its last vacuum is only the
 * reaped rows a case writes (cc-369). Under `dead_tuples > 0% of trigger` it
 * is over its line at any count. The one-shot's run is a synthetic
 * cron.job_run_details row on this file's own runid (r17 / r18's shape).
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

function one(dir: string, suffix: string): string {
  const hits = fs.readdirSync(dir).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix} in ${dir}, found ${hits.join(", ") || "none"}`);
  return read(path.join(dir, hits[0] as string));
}
// cc-435: a migration, found by its suffix (it was supabase/held/fix1521_1_…)
const FILE = () => one(MIGRATIONS, "_fix1521_1_dispatch_one_unit_vacuum_left.sql");
const BASE = () => one(MIGRATIONS, "_fix1484_1_dispatch_one_unit_vacuum_request_fix1367.sql");
const REVERT = () => read(path.join(ROOT, "scripts", "fix1521-revert-dispatch-one-unit.sql"));

const WAS = "af6f430d6bfe9805eed5a14e2ca837fa";
const NOW = "e5fa4a400dffff3b0eb0a0a4c63d68b7";
const PINS = {
  get_dispatcher_status: "d6bb02aab3eb8c9625275227f564c5c9",
  box_is_saturated: "b05961ca6d1cf7e56874071bfe334da1",
  prod_op_gate: "70a799ab3df2484fc424fe2762ffa797",
};
const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");

/** dispatch_one_unit's prosrc: the LAST definition in the text, between its dollar quotes. */
function prosrc(src: string): string {
  const i = src.lastIndexOf("CREATE OR REPLACE FUNCTION public.dispatch_one_unit");
  assert.notEqual(i, -1, "dispatch_one_unit is defined");
  const m = src.slice(i).match(/AS (\$\w*\$)([\s\S]*?)\1/);
  assert.ok(m, "no dollar-quoted body");
  return m[2] as string;
}

type Hunk = { at: number; removed: string[]; added: string[] };
/** An LCS line diff of `a` → `b`, grouped into hunks (r18's / r19's / r20's). */
function hunks(a: string, b: string): Hunk[] {
  const x = a.split("\n");
  const y = b.split("\n");
  const L = Array.from({ length: x.length + 1 }, () => new Int32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      L[i]![j] = x[i] === y[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
    }
  }
  const out: Hunk[] = [];
  let cur: Hunk | null = null;
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { cur = null; i++; j++; continue; }
    if (!cur) { cur = { at: j + 1, removed: [], added: [] }; out.push(cur); }
    if (j >= y.length || (i < x.length && L[i + 1]![j]! >= L[i]![j + 1]!)) cur.removed.push(x[i++]!);
    else cur.added.push(y[j++]!);
  }
  return out;
}
function section(body: string, from: string, to: string, start = 0): string {
  const i = body.indexOf(from, start);
  const k = body.indexOf(to, i + from.length);
  assert.ok(i !== -1 && k !== -1, `section ${from} … ${to}`);
  return body.slice(i, k);
}
/** Every `v_trigger :=` statement, from its first character to its `;`, indentation included. */
function triggers(body: string): string[] {
  return [...body.matchAll(/^ *v_trigger :=[\s\S]*?;$/gm)].map((m) => m[0]);
}
const VAC_REL = String.raw`THEN to_regclass(substring(j.unit_call FROM '^\s*VACUUM\s*(?:\([^)]*\))?\s*([a-zA-Z0-9_."]+)'))`;
const RULE_RE = String.raw`'^dead_tuples > ([0-9]+(?:\.[0-9]+)?)% of trigger(?:\s*\+\s*floor\s+(.+))?$'`;

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("the body is FIX-1484's af6f430d… plus ONLY the six hunks (2 lines changed, 105 added), and hashes to the read-back's pin", () => {
  const was = prosrc(BASE());
  const now = prosrc(FILE());
  assert.equal(md5(was), WAS, "the history file's body");
  assert.equal(md5(now), NOW, "this file's body");
  const hs = hunks(was, now);
  const removed = hs.flatMap((h) => h.removed);
  const added = hs.flatMap((h) => h.added);
  assert.deepEqual(removed.map((l) => l.trim()), [
    "|| CASE WHEN v_closed > 0 THEN format('; closed %s running row(s)', v_closed) ELSE '' END,",
    "round(EXTRACT(epoch FROM (v_run_end - r.run_start)) * 1000)::int);",
  ], "the two changed lines");
  assert.equal(added.length, 105, "G1's 8 + 51 + 4 + 14 and G2's 2 + 26");
  assert.equal(hs.length, 6, "six diff hunks");
  for (const line of [
    "v_left       jsonb;         -- FIX-1521 (cc-431 G1): what a succeeded vacuum left, for vacuum_left:<job>",
    "v_left_over   boolean;      -- FIX-1521 (cc-431 G2): vacuum_left:<job>, its over",
    "RETURNING ticked_at INTO v_left_at;",
    "VALUES ('vacuum_left:' || r.job, jsonb_build_object('at', v_left_at) || v_left, now())",
    "WHERE ps.key = 'vacuum_left:' || r.job",
    "THEN format('; left %s dead, line %s', v_left->>'n_dead_tup', round(v_left_line)) ELSE '' END,",
  ]) {
    assert.equal(now.split(line).length - 1, 1, `once: ${line}`);
  }
  console.info(`[r21] dispatch_one_unit ${was.split("\n").length} → ${now.split("\n").length} lines; −${removed.length} +${added.length}; ${hs.length} diff hunks at ` +
    hs.map((h) => `+${h.at}(${h.removed.length}/${h.added.length})`).join(" "));
});

test("G1: the trigger's two copies are equal character for character, the rule regex is the branch's, and vac_rel's three copies are one expression", () => {
  const now = prosrc(FILE());
  const t = triggers(now);
  assert.equal(t.length, 2, "two v_trigger statements: step 3's stamp and step 6's branch");
  assert.equal(t[0], t[1], "step 3's copy is step 6's, indentation included");
  assert.deepEqual(triggers(prosrc(BASE())), [t[1]], "step 6's is FIX-1484's own");
  assert.equal(now.split(RULE_RE).length - 1, 2, "the rule regex: the branch's and step 3's");
  assert.equal(now.split(VAC_REL).length - 1, 3, "vac_rel: the census, the pick's loop, and step 3's stamp");
  assert.equal(prosrc(BASE()).split(VAC_REL).length - 1, 2);
  // over is the branch's own >=; the stamp reads n_dead_tup off the branch's join
  const reap = section(now, "-- FIX-1521 (cc-431 G1): what a succeeded vacuum left.", "-- FIX-1444 D5 (i)");
  assert.ok(reap.includes("'over', v_dead >= v_left_line,"));
  assert.ok(reap.includes("v_left_line := v_trigger * v_m[1]::numeric / 100;"));
  assert.ok(now.includes("v_pct_ttd := CASE WHEN v_dead >= v_trigger * v_m[1]::numeric / 100"));
  assert.match(stripComments(reap), /FROM pg_class c\s+LEFT JOIN pg_stat_user_tables s ON s\.relid = c\.oid\s+WHERE c\.oid = v_left_rel;\s+IF v_dead IS NOT NULL THEN/);
  for (const k of ["at", "job", "rel", "n_dead_tup", "trigger", "pct", "line", "over", "relpages", "relallvisible", "run_end", "armed_jobname"]) {
    assert.ok(reap.includes(`'${k}'`), `the stamp carries ${k}`);
  }
});

test("G1: only a succeeded run reads; the read and the write each sit in their own EXCEPTION block; the suffix rides after the closed clause", () => {
  const reap = stripComments(section(prosrc(FILE()), "-- FIX-1521 (cc-431 G1): what a succeeded vacuum left.", "-- FIX-1444 D5 (i)"));
  assert.match(reap, /v_left := NULL;\s+IF r\.run_status = 'succeeded' THEN\s+BEGIN\s+SELECT j\.deadline_rule,/);
  const blocks = [...reap.matchAll(/EXCEPTION WHEN OTHERS THEN/g)].length;
  assert.equal(blocks, 2, "the read's block and the write's block");
  const ins = section(reap, "INSERT INTO public.dispatch_log", "RETURNING ticked_at INTO v_left_at;");
  assert.ok(ins.indexOf("; closed %s running row(s)") < ins.indexOf("; left %s dead, line %s"), "after `; closed N`");
  assert.ok(reap.indexOf("RETURNING ticked_at INTO v_left_at;") < reap.indexOf("INSERT INTO public.pipeline_state"), "written after the reap's row");
  assert.match(reap, /ON CONFLICT \(key\) DO UPDATE SET value = EXCLUDED\.value, updated_at = EXCLUDED\.updated_at;/, "every succeeded reap replaces the key");
});

test("G2 / G3: the hold sits after the pct term and before the floor; it nulls v_pct_ttd only; cc-357's request lines are byte-identical", () => {
  const now = prosrc(FILE());
  const was = prosrc(BASE());
  const d = section(now, "ELSIF r.deadline_rule LIKE 'dead_tuples > %' THEN", "v_bad := 'unknown deadline form';");
  const dw = section(was, "ELSIF r.deadline_rule LIKE 'dead_tuples > %' THEN", "v_bad := 'unknown deadline form';");
  const iPct = d.indexOf("v_pct_ttd := CASE WHEN v_dead >= v_trigger");
  const iHold = d.lastIndexOf("\n", d.indexOf("-- FIX-1521 (cc-431 G2)")) + 1;  // the line's start
  const iFloor = d.indexOf("v_floor_ttd := CASE WHEN v_m[2] IS NULL THEN NULL");
  assert.ok(iPct < iHold && iHold < iFloor, "pct → hold → floor");
  assert.ok(d.indexOf("v_lastvac := GREATEST(v_lastvac,") < iHold, "after v_lastvac is final");
  const hold = stripComments(d.slice(iHold, iFloor));
  assert.match(hold, /IF v_left_over AND v_left_key_at IS NOT NULL\s+AND COALESCE\(v_lastvac <= v_left_key_at, true\)\s+AND \(v_m\[2\] IS NOT NULL OR v_now < v_left_key_at \+ interval '24 hours'\) THEN\s+v_pct_ttd := NULL;\s+END IF;/);
  assert.match(hold, /AND jsonb_typeof\(ps\.value\) = 'object';\s+EXCEPTION WHEN OTHERS THEN/);
  assert.equal([...hold.matchAll(/:=/g)].length, 5, "v_left_over / v_left_key_at reset twice, v_pct_ttd once");
  // the branch less the hold is FIX-1484's, so the floor, the ttd, the term and the request are today's
  const strip = d.slice(0, iHold) + d.slice(d.indexOf("                -- D-c (FIX-1326)"));
  assert.equal(strip, dw, "the branch less G2's lines is FIX-1484's, byte for byte");
  assert.equal(now.split("'vacuum_left:' || r.job").length - 1, 2, "the key is named twice: step 3 writes it, step 6 reads it");
});

test("the guard admits FIX-1484's body or this file's; the read-back pins it and the three untouched routines; the file is a migration (cc-435)", () => {
  const sql = FILE();
  const guard = sql.slice(0, sql.indexOf("CREATE OR REPLACE FUNCTION"));
  assert.ok(guard.includes(`v_d IS DISTINCT FROM '${WAS}' AND v_d IS DISTINCT FROM '${NOW}'`));
  // cc-435: moved by one `git mv`; the header says so, and supabase/held/ holds no copy
  assert.match(guard, /-- A MIGRATION SINCE cc-435\. Written by cc-431 as\n-- supabase\/held\/fix1521_1_/);
  assert.doesNotMatch(guard, /NOT A MIGRATION YET/);
  assert.deepEqual(fs.readdirSync(MIGRATIONS).filter((f) => /_fix1521_/.test(f)).sort(), [
    "20261218001000_fix1521_1_dispatch_one_unit_vacuum_left.sql",
    "20261218002000_fix1521_2_odr_row_index_cleanup_on.sql",
  ], "files 1 and 2, in push order");
  const held = path.join(ROOT, "supabase", "held");
  assert.deepEqual(fs.existsSync(held) ? fs.readdirSync(held).filter((f) => /fix1521/.test(f)) : [], [], "supabase/held/ holds no FIX-1521 file");
  const rb = sql.slice(sql.lastIndexOf("DO $$"));
  assert.ok(rb.includes(`c_new_d CONSTANT text := '${NOW}'`));
  assert.ok(rb.includes(`c_old_d CONSTANT text := '${WAS}'`));
  for (const [name, m] of Object.entries(PINS)) {
    assert.ok(rb.includes(`'${m}'`), `${name} pinned at ${m}`);
    assert.ok(rb.includes(`proname = '${name}'`), name);
  }
  const appends = [...rb.matchAll(/v_missing := v_missing \|\| ([^;]+);/g)].map((m) => m[1]!);
  assert.equal(appends.length, 5);
  for (const a of appends) assert.match(a, /::text$/, a);
  const outside = stripComments(sql.slice(0, sql.indexOf("CREATE OR REPLACE FUNCTION")) + sql.slice(sql.indexOf("\n$function$;\n")))
    .replace(/'(?:[^']|'')*'/g, "''");
  assert.doesNotMatch(outside, /\bUPDATE\b|\bINSERT\b|\bDELETE\b|\bTRUNCATE\b|\bDROP\b/i, "a body and its grants, nothing else");
  const g = (s: string) => s.slice(s.lastIndexOf("ALTER FUNCTION public.dispatch_one_unit(text) OWNER TO postgres;")).split("\n").slice(0, 3).join("\n");
  assert.equal(g(sql), g(BASE()), "owner and grants as FIX-1484's");
});

test("the revert: FIX-1484's body verbatim, its guard admits either, it deletes every vacuum_left:% key and prints the count, its read-back RAISEs", () => {
  const sql = REVERT();
  assert.equal(md5(prosrc(sql)), WAS, "the revert's target");
  assert.equal(prosrc(sql), prosrc(BASE()), "byte for byte the migration's body");
  const guard = sql.slice(0, sql.indexOf("CREATE OR REPLACE FUNCTION"));
  assert.ok(guard.includes(`v_d IS DISTINCT FROM '${NOW}' AND v_d IS DISTINCT FROM '${WAS}'`));
  assert.match(guard, /scripts\/fix1521-revert-odr-row\.sql first/);
  const tail = sql.slice(sql.indexOf("\n$function$;\n"));
  assert.match(tail, /DELETE FROM public\.pipeline_state WHERE key LIKE 'vacuum\\_left:%';\s+GET DIAGNOSTICS v_n = ROW_COUNT;\s+RAISE NOTICE '\[fix1521-revert-dispatch-one-unit\] vacuum_left:%% keys deleted: %', v_n;/);
  assert.match(tail, /IF v_d IS DISTINCT FROM 'af6f430d6bfe9805eed5a14e2ca837fa' OR v_k <> 0 THEN\s+RAISE EXCEPTION/);
  for (const s of [FILE(), sql]) {
    assert.ok(s.includes("--prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-odr-row.sql"), "the gated run line, row first");
    assert.ok(s.includes("--prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1521-revert-dispatch-one-unit.sql"), "then the body");
  }
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  return c;
}

/** r20's: wait, outside the transaction, for no vacuum to be running (the io rung's occupant). */
async function noVacuumLive(c: Client, maxS = 300): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const n = (await c.query("SELECT count(*)::int AS n FROM pg_stat_progress_vacuum WHERE datname = current_database()")).rows[0].n;
    if (n === 0) return;
    if ((Date.now() - t0) / 1000 > maxS) throw new Error(`a vacuum is still running on the clone after ${maxS}s — re-run`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/** One rolled-back transaction, the registry's table lock FIRST (r9's reason). */
async function inTx(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>): Promise<void> {
  const c = await clone(t);
  if (!c) return;
  try {
    await noVacuumLive(c);
    await c.query("BEGIN");
    try {
      await c.query("LOCK TABLE public.job_registry IN SHARE ROW EXCLUSIVE MODE");
      await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

const VAC = "cc431-vac";
const VAC_T = "cc431_vac_t";
const OVER_RULE = "dead_tuples > 0% of trigger + floor 24 hours";  // over its line at any count
const UNDER_RULE = "dead_tuples > 100% of trigger + floor 24 hours"; // 0 dead under a line of 50

/**
 * r20's stage: prod's dials (cooldown 0), no mirror, no session, no hold, an
 * empty dispatch_log, a fresh probe, no vacuum_request / vacuum_left key; every
 * looped row parked. Plus the fabricated bare dead_tuples row `cc431-vac` over a
 * table made here, rule `rule`, phase_lock `lock` (odr's is false).
 */
async function stage(c: Client, o: { rule?: string; lock?: boolean; unitCall?: string } = {}): Promise<void> {
  await c.query(
    `UPDATE public.platform_dials SET pause = false, rearm_cooldown_seconds = 0, max_live_caps_mb = 100000,
            landing_after_minutes = 30, landing_quiet_factor = 3, stall_hold_minutes = 120, ramp_minutes = 60, max_concurrent_units = 2`,
  );
  await c.query(`DELETE FROM public.pipeline_state WHERE key IN ('box_health_mem', 'prod_session', 'dispatcher_hold')
                    OR key LIKE 'gha_dispatch_request_%' OR key LIKE 'vacuum_request:%' OR key LIKE 'vacuum\\_left:%'`);
  await c.query("DELETE FROM public.dispatch_log");
  await c.query(
    `INSERT INTO public.pipeline_state (key, value, updated_at)
     VALUES ('box_health', jsonb_build_object('at', clock_timestamp(), 'startup_timeouts_10m', 0,
                                              'watchdog_max_wall_10m', jsonb_build_object('unit', 0, 'budget', 0)), now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
  );
  await c.query(`CREATE TABLE public.${VAC_T} (x int)`);
  await c.query(
    `INSERT INTO public.job_registry (job, runner, pipeline, unit_shape, unit_call, priority, deadline_rule, cost_class, cap_mb,
                                      exclusion_group, budget_seconds, gates, idempotent_refire, phase_lock, note)
     VALUES ($1, 'pg_cron', NULL, 'bare', $4, 4, $2, 'io', 64,
             'cc431', 900, '{}', true, $3, 'cc-431 r21: a fabricated dead_tuples row; no-band')`,
    [VAC, o.rule ?? OVER_RULE, o.lock ?? false, o.unitCall ?? `VACUUM (ANALYZE) public.${VAC_T};`],
  );
  await c.query(
    "UPDATE public.job_registry SET deadline_rule = 'at 0 0 1 1 *' WHERE deadline_rule NOT LIKE 'at %' AND job <> 'dispatcher-tick' AND job <> $1",
    [VAC],
  );
}

let jobid = 990_431_000;
let runid = 9_431_000_000;
/**
 * A one-shot as step 3 reads one (r17 / r18's shape): an `armed` row with a
 * jobid no cron.job carries, and its run row above the floor, 5 → 2 min ago.
 * cc-369: the runid is this file's own (9 431 000 000 up), never max(runid) + 1.
 */
async function run(c: Client, status: "succeeded" | "failed", message: string): Promise<number> {
  const id = jobid++;
  const rid = runid++;
  const floor = (await c.query("SELECT COALESCE(max(runid), 0)::bigint AS f FROM cron.job_run_details")).rows[0].f;
  await c.query(
    `INSERT INTO public.dispatch_log (source, job, decision, reason, armed_jobid, armed_jobname, armed_for, runid_floor, ticked_at)
     VALUES ('manual', $1, 'armed', 'synthetic (cc-431)', $2, $3, clock_timestamp() - interval '5 minutes', $4, clock_timestamp() - interval '6 minutes')`,
    [VAC, id, `disp-${VAC}-${id}`, floor],
  );
  await c.query(
    `INSERT INTO cron.job_run_details (jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time)
     VALUES ($1, $2::bigint, 1, 'postgres', 'postgres', 'synthetic cc-431', $3, $4, clock_timestamp() - interval '5 minutes', clock_timestamp() - interval '2 minutes')`,
    [id, rid, status, message],
  );
  return id;
}
/** A reaped succeeded one-shot `minAgo` minutes ago: the dispatcher's own last vacuum. Returns its ticked_at. */
async function vacuumed(c: Client, minAgo: number): Promise<string> {
  return (await c.query(
    `INSERT INTO public.dispatch_log (source, job, decision, reason, armed_jobid, armed_jobname, armed_for, ticked_at)
     VALUES ('manual', $1, 'reaped', 'succeeded: VACUUM', 990000 + floor(random() * 9999)::int, 'disp-cc431-' || $1,
             clock_timestamp() - make_interval(secs => ($2::float8 + 1) * 60), clock_timestamp() - make_interval(secs => $2::float8 * 60))
     RETURNING ticked_at::text AS at`,
    [VAC, minAgo],
  )).rows[0].at;
}
/** A stamp as G1 writes one, over or not, dated by a reaped row `minAgo` minutes ago (which it also plants). */
async function planted(c: Client, over: boolean, minAgo: number): Promise<string> {
  const at = await vacuumed(c, minAgo);
  await c.query(
    `INSERT INTO public.pipeline_state (key, value, updated_at)
     VALUES ('vacuum_left:' || $1, jsonb_build_object('at', $2::timestamptz, 'job', $1, 'rel', 'public.${VAC_T}', 'n_dead_tup', 7,
             'trigger', 50, 'pct', 0, 'line', 0, 'over', $3::boolean, 'relpages', 0, 'relallvisible', 0,
             'run_end', $2::timestamptz, 'armed_jobname', 'disp-cc431-planted'), now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [VAC, at, over],
  );
  return at;
}
const leftKey = async (c: Client) =>
  (await c.query("SELECT value FROM public.pipeline_state WHERE key = 'vacuum_left:' || $1", [VAC])).rows[0]?.value as Record<string, unknown> | undefined;
const apply1 = (c: Client) => c.query(FILE());
type Tick = { id: number; decision: string; job: string | null; reason: string; excluded: string[] };
async function tick(c: Client): Promise<Tick> {
  const id = (await c.query("SELECT public.dispatch_one_unit('manual') AS d")).rows[0].d.id;
  const r = (await c.query("SELECT decision, job, reason, excluded FROM public.dispatch_log WHERE id = $1", [id])).rows[0];
  return { id, decision: r.decision, job: r.job, reason: r.reason, excluded: (r.excluded as string[] | null) ?? [] };
}
const reapOf = async (c: Client, armedJobid: number) =>
  (await c.query("SELECT reason, ticked_at::text AS at FROM public.dispatch_log WHERE armed_jobid = $1 AND decision = 'reaped'", [armedJobid])).rows[0] as
    { reason: string; at: string } | undefined;
const phaseDue = async (c: Client) =>
  (await c.query("SELECT phase_due_at FROM public.job_registry WHERE job = $1", [VAC])).rows[0].phase_due_at as Date | null;
const md5Of = async (c: Client) =>
  (await c.query("SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'dispatch_one_unit' AND pronamespace = 'public'::regnamespace")).rows[0].m;
/**
 * The OLD body, inside the case's own transaction: this file's revert on the
 * raw client (the clone carries this file since cc-435, so the real revert).
 * Never through withCurrentPins() (cc-435 G3).
 */
async function toOld(c: Client): Promise<void> {
  await c.query(REVERT());
  assert.equal(await md5Of(c), WAS, "the revert reads back FIX-1484's body");
}
/** The clock out of a reason. */
const clockless = (s: string) => s.replace(/(→|in) -?\d\d:\d\d:\d\d/g, "$1 T").replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?\+00/g, "TS");
const PCT = (rule: string) => `${rule} → -00:00:01`;

test("clone (a) the loop, and its end: one tick reaps a succeeded vacuum that left the table over its line — the old body re-arms it, this file stamps the key and holds it", async (t) => {
  await inTx(t, async (c) => {
    await toOld(c);
    await c.query("SAVEPOINT old");
    // the old body
    await stage(c);
    const oId = await run(c, "succeeded", "VACUUM");
    const o = await tick(c);
    const oReap = await reapOf(c, oId);
    const oKey = await leftKey(c);
    await c.query("ROLLBACK TO SAVEPOINT old");
    // this file
    await apply1(c);
    assert.equal(await md5Of(c), NOW);
    await stage(c);
    const nId = await run(c, "succeeded", "VACUUM");
    const n = await tick(c);
    const nReap = await reapOf(c, nId);
    const nKey = await leftKey(c);
    console.info(`[r21] (a) old: reap "${oReap?.reason}" · tick ${o.decision} ${o.job ?? ""} "${o.reason}" · key ${JSON.stringify(oKey ?? null)}`);
    console.info(`[r21] (a) new: reap "${nReap?.reason}" · tick ${n.decision} ${n.job ?? ""} "${n.reason}" · key ${JSON.stringify(nKey ?? null)}`);
    // the old body: the reaping tick arms the row again, on pct
    assert.equal(oReap?.reason, "succeeded: VACUUM");
    assert.equal(o.decision, "armed", o.reason);
    assert.equal(o.job, VAC);
    assert.equal(o.reason, PCT(OVER_RULE));
    assert.equal(oKey, undefined, "the old body writes no key");
    // this file: the same tick reaps, stamps, suffixes, and does not arm
    assert.equal(nReap?.reason, "succeeded: VACUUM; left 0 dead, line 0");
    assert.ok(nKey, "the key is written");
    assert.equal(nKey["over"], true);
    assert.equal(nKey["n_dead_tup"], 0);
    assert.equal(nKey["line"], 0);
    assert.equal(nKey["trigger"], 50, "autovacuum_vacuum_threshold 50 + 0.2 × GREATEST(-1, 0)");
    assert.equal(nKey["pct"], 0);
    assert.equal(nKey["rel"], `public.${VAC_T}`);
    assert.equal(nKey["job"], VAC);
    assert.equal(nKey["relpages"], 0);
    assert.equal(nKey["relallvisible"], 0);
    assert.equal(nKey["armed_jobname"], `disp-${VAC}-${nId}`);
    const exact = (await c.query(
      `SELECT (ps.value->>'at')::timestamptz = d.ticked_at AS at_eq,
              (ps.value->>'run_end')::timestamptz = r.end_time AS end_eq
         FROM public.pipeline_state ps, public.dispatch_log d, cron.job_run_details r
        WHERE ps.key = 'vacuum_left:' || $1 AND d.armed_jobid = $2 AND d.decision = 'reaped' AND r.jobid = $2`,
      [VAC, nId],
    )).rows[0];
    assert.deepEqual(exact, { at_eq: true, end_eq: true }, "`at` is the reaped row's own ticked_at; run_end the run's end");
    assert.equal(n.decision, "nothing_due", n.reason);
    // (at + 24 h) − the tick's start: `at` is the reap's own clock, a few ms after it, so 1 day
    assert.match(n.reason, new RegExp(`^next: ${VAC} in (1 day|23:59:\\d\\d)$`), "the floor's ttd, about 24 h");
  });
});

test("clone (b) a held row's ttd is the floor's and its term floor; with over false, or a later reaped succeeded row, it is due on pct as today", async (t) => {
  // held, the floor not yet due: not armed, next in the floor's ttd
  await inTx(t, async (c) => {
    await apply1(c);
    await stage(c);
    await planted(c, true, 60);
    const n = await tick(c);
    assert.equal(n.decision, "nothing_due", n.reason);
    assert.match(n.reason, new RegExp(`^next: ${VAC} in 22:59:\\d\\d$`));
  });
  // held, the floor overdue by an hour, phase-locked: armed on the floor's ttd, and phase_due_at says the term is floor
  await inTx(t, async (c) => {
    await apply1(c);
    await stage(c, { lock: true });
    await planted(c, true, 25 * 60);
    const n = await tick(c);
    assert.equal(n.decision, "armed", n.reason);
    assert.match(n.reason, /^dead_tuples > 0% of trigger \+ floor 24 hours → -01:00:0\d$/);
    assert.notEqual(await phaseDue(c), null, "a floor arm on a phase_lock row sets phase_due_at (pct leaves it NULL)");
  });
  // over false: due on pct, phase_due_at NULL (the pct term)
  await inTx(t, async (c) => {
    await apply1(c);
    await stage(c, { lock: true });
    await planted(c, false, 60);
    const n = await tick(c);
    assert.equal(n.decision, "armed", n.reason);
    assert.equal(n.reason, PCT(OVER_RULE));
    assert.equal(await phaseDue(c), null, "the pct term");
  });
  // over true, but a later reaped succeeded row: v_lastvac is past `at`, the hold is released
  await inTx(t, async (c) => {
    await apply1(c);
    await stage(c, { lock: true });
    await planted(c, true, 60);
    await vacuumed(c, 30);
    const n = await tick(c);
    assert.equal(n.decision, "armed", n.reason);
    assert.equal(n.reason, PCT(OVER_RULE));
    assert.equal(await phaseDue(c), null, "the pct term");
  });
});

test("clone (c) no key: decision, job, reason, excluded and phase_due_at are the old body's on the same fixture (clock aside)", async (t) => {
  for (const [rule, lastMin] of [
    [UNDER_RULE, 60],       // not due
    [UNDER_RULE, 25 * 60],  // floor due
    [OVER_RULE, 60],        // pct due
  ] as const) {
    await inTx(t, async (c) => {
      await toOld(c);
      await stage(c, { rule, lock: true });
      await vacuumed(c, lastMin);
      await c.query("SAVEPOINT old");
      const o = await tick(c);
      const op = await phaseDue(c);
      await c.query("ROLLBACK TO SAVEPOINT old");
      await apply1(c);
      const n = await tick(c);
      const np = await phaseDue(c);
      const msg = `${rule} / ${lastMin} min: old ${o.reason} · new ${n.reason}`;
      assert.equal(n.decision, o.decision, msg);
      assert.equal(n.job, o.job, msg);
      assert.equal(clockless(n.reason), clockless(o.reason), msg);
      assert.deepEqual(n.excluded.map(clockless), o.excluded.map(clockless), msg);
      assert.equal(np === null, op === null, `phase_due_at set alike: ${msg}`);
      assert.equal(await leftKey(c), undefined, "no reap, no key");
    });
  }
});

test("clone (d) a request newer than the last vacuum arms a held row, its reason ending `; on request <instant>`", async (t) => {
  await inTx(t, async (c) => {
    await apply1(c);
    await stage(c);
    await planted(c, true, 60);
    const at = (await c.query(
      `INSERT INTO public.pipeline_state (key, value, updated_at)
       VALUES ('vacuum_request:' || $1, jsonb_build_object('requested_at', clock_timestamp(), 'by', 'cc-431 r21'), now())
       RETURNING (value->>'requested_at')::timestamptz::text AS at`,
      [VAC],
    )).rows[0].at;
    const n = await tick(c);
    assert.equal(n.decision, "armed", n.reason);
    assert.equal(n.reason, `${PCT(OVER_RULE)}; on request ${at}`);
  });
});

test("clone (e) a failed run writes no key and leaves a planted one as it was; its reaped reason is today's. No stats row, or a rule that is not dead_tuples, writes nothing", async (t) => {
  await inTx(t, async (c) => {
    await toOld(c);
    await c.query("SAVEPOINT old");
    await stage(c);
    const oId = await run(c, "failed", "ERROR:  cc-431 boom");
    await tick(c);
    const oReap = await reapOf(c, oId);
    await c.query("ROLLBACK TO SAVEPOINT old");
    await apply1(c);
    await stage(c);
    await planted(c, true, 60);
    const before = await leftKey(c);
    const nId = await run(c, "failed", "ERROR:  cc-431 boom");
    await tick(c);
    const nReap = await reapOf(c, nId);
    assert.equal(nReap?.reason, "failed: ERROR:  cc-431 boom");
    assert.equal(nReap?.reason, oReap?.reason, "the old body's reason, byte for byte");
    assert.deepEqual(await leftKey(c), before, "the planted key, unchanged");
  });
  for (const [why, o] of [
    ["a table with no stats row (pg_catalog)", { unitCall: "VACUUM (ANALYZE) pg_catalog.pg_description;" }],
    ["a stale_after rule", { rule: "stale_after 7 days" }],
  ] as const) {
    await inTx(t, async (c) => {
      await apply1(c);
      await stage(c, o);
      const id = await run(c, "succeeded", "VACUUM");
      await tick(c);
      assert.equal((await reapOf(c, id))?.reason, "succeeded: VACUUM", why);
      assert.equal(await leftKey(c), undefined, `${why}: no key`);
    });
  }
});

test("clone (f) a succeeded run under the line writes the key with over false and no suffix, replacing a planted over key", async (t) => {
  await inTx(t, async (c) => {
    await apply1(c);
    await stage(c, { rule: UNDER_RULE });
    await planted(c, true, 120);
    const id = await run(c, "succeeded", "VACUUM");
    const n = await tick(c);
    const reap = await reapOf(c, id);
    const key = await leftKey(c);
    assert.equal(reap?.reason, "succeeded: VACUUM", "no suffix");
    assert.ok(key);
    assert.equal(key["over"], false);
    assert.equal(key["line"], 50);
    assert.equal(key["pct"], 100);
    assert.equal(key["armed_jobname"], `disp-${VAC}-${id}`, "the planted key was replaced");
    const eq = (await c.query(
      "SELECT (value->>'at')::timestamptz = $2::timestamptz AS eq FROM public.pipeline_state WHERE key = 'vacuum_left:' || $1", [VAC, reap!.at],
    )).rows[0].eq;
    assert.equal(eq, true);
    assert.equal(n.decision, "nothing_due", n.reason);
  });
});

test("clone (g) a held row whose rule has no floor waits until 24 hours after `at`, then is due on pct", async (t) => {
  const rule = "dead_tuples > 0% of trigger";
  await inTx(t, async (c) => {
    await apply1(c);
    await stage(c, { rule });
    await planted(c, true, 60);
    const n = await tick(c);
    assert.equal(n.decision, "nothing_due", n.reason);
    assert.equal(n.reason, "1 eligible row(s), none with a deadline that applies", "no pct, no floor: no deadline");
  });
  await inTx(t, async (c) => {
    await apply1(c);
    await stage(c, { rule });
    await planted(c, true, 24 * 60 + 1);
    const n = await tick(c);
    assert.equal(n.decision, "armed", n.reason);
    assert.equal(n.reason, PCT(rule));
  });
});

test("clone (h) a key whose value is not an object, has no `at`, or does not parse is no key: due on pct as today", async (t) => {
  for (const v of ["[true]", "\"over\"", "true", "{\"over\": true}", "{\"over\": \"yes\", \"at\": \"2026-12-17T04:23:00Z\"}", "{\"over\": true, \"at\": \"not a date\"}"]) {
    await inTx(t, async (c) => {
      await apply1(c);
      await stage(c);
      await vacuumed(c, 60);
      await c.query("INSERT INTO public.pipeline_state (key, value, updated_at) VALUES ('vacuum_left:' || $1, $2::jsonb, now())", [VAC, v]);
      const n = await tick(c);
      assert.equal(n.decision, "armed", `${v}: ${n.reason}`);
      assert.equal(n.reason, PCT(OVER_RULE), v);
    });
  }
});
