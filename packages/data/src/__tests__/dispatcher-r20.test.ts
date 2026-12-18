/**
 * cc-357, rebuilt by cc-362 — file 1 of 3, a migration since cc-360 (written in
 * supabase/held/; cc-360 moved it, a PIN MOVE d0f5bf5b… → af6f430d…):
 *   20261203002000_fix1484_1_dispatch_one_unit_vacuum_request_fix1367.sql   (D2 (i) + FIX-1367, D5 and E3)
 *
 * Runs via:  tsx --test src/__tests__/dispatcher-r20.test.ts
 *
 * Text (no DB, run in CI): the body is FIX-1454's d0f5bf5b… plus ONLY the eight
 * hunks (cc-357's six, cc-362's two; a line diff: three lines changed, 55
 * added); the guard (the live body or this file's, never cc-357's interim
 * 43a69b36…) and the read-back. Its revert is checked with the other three in
 * the crawl-dials test.
 * Clone (CIVITICS_CLONE_TESTS=1), each inside BEGIN … ROLLBACK with the file
 * applied inside it (the clone carries it since cc-360; a case that reads the
 * old body first runs fix1484-revert-dispatch-one-unit.sql on a raw client,
 * inside the same transaction — G3: never through withCurrentPins(), which
 * would rewrite the revert's target d0f5bf5b… to af6f430d…): a fabricated dead_tuples row `cc357-vac` over a table
 * created in the transaction (so its last vacuum is only what the case writes),
 * phase_lock on; the request key; FIX-1367's census on the two refresh rows,
 * by cadence (D5, (e)) and by unit_call (E3: (g) a second connection running
 * the weekly's unit_call, (h) the routine with an argument no row carries,
 * (i) a routine one row names). cc-360 moved the pin: PIN_LINEAGE carries
 * d0f5bf5b… → af6f430d…, and the older dispatcher-*.test.ts read it there.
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
const FILE = () => one(MIGRATIONS, "_1_dispatch_one_unit_vacuum_request_fix1367.sql");
const BASE = () => one(MIGRATIONS, "_fix1454_fix1455_gha_one_row_reap_and_crs_walker_row.sql");

const WAS = "d0f5bf5b59120716ab15e73c805435d2";
const NOW = "af6f430d6bfe9805eed5a14e2ca837fa";
const INTERIM = "43a69b363145cd14f78319391af16e02";  // cc-357's build: live only in its clone rehearsal, never accepted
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
/** An LCS line diff of `a` → `b`, grouped into hunks (r18's / r19's). */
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
function section(body: string, from: string, to: string): string {
  const i = body.indexOf(from);
  const k = body.indexOf(to, i + from.length);
  assert.ok(i !== -1 && k !== -1, `section ${from} … ${to}`);
  return body.slice(i, k);
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("the body is FIX-1454's plus ONLY the eight hunks (3 lines changed, 55 added), and hashes to the read-back's pin", () => {
  const was = prosrc(BASE());
  const now = prosrc(FILE());
  assert.equal(md5(was), WAS, "the history file's body");
  assert.equal(md5(now), NOW, "this file's body");
  const hs = hunks(was, now);
  const removed = hs.flatMap((h) => h.removed);
  const added = hs.flatMap((h) => h.added);
  assert.deepEqual(removed.map((l) => l.trim()), [
    "SELECT j.job, j.pipeline, j.cap_mb, j.exclusion_group,",
    "FROM (SELECT DISTINCT d.pipeline FROM public.data_sync_log d",
    "v_reason    := v_pick_rule || ' → ' || date_trunc('second', v_pick_ttd)::text;",
  ], "the three changed lines");
  assert.equal(added.length, 55, "cc-357's 41 and cc-362 E3's 14");
  // each hunk's code is present once
  for (const line of [
    "v_req_at      timestamptz;",
    "SELECT j.job, j.pipeline, j.cap_mb, j.exclusion_group, j.anchor_cadence,  -- FIX-1367 (cc-357 D5)",
    "FROM (SELECT DISTINCT d.pipeline, d.metadata->>'cadence' AS cadence FROM public.data_sync_log d",
    "AND (l.cadence IS NULL OR reg.anchor_cadence IS NULL OR reg.anchor_cadence = l.cadence",
    "WHERE ps.key = 'vacuum_request:' || r.job;",
    "v_pick_req    := CASE WHEN v_term = 'request' THEN v_req_at END;  -- cc-357 D2 (i)",
    "|| CASE WHEN v_pick_term = 'request' THEN '; on request ' || v_pick_req::text ELSE '' END;",
    String.raw`lower(regexp_replace(j.unit_call, '^\s+|\s*;?\s*$', '', 'g')) AS unit_stmt,  -- FIX-1367 (cc-362 E3)`,
    "AND (strpos(lower(s.query), reg.unit_stmt) > 0",
  ]) {
    assert.equal(now.split(line).length - 1, 1, `once: ${line}`);
  }
  console.info(`[r20] dispatch_one_unit ${was.split("\n").length} → ${now.split("\n").length} lines; −${removed.length} +${added.length}; ${hs.length} diff hunks at ` +
    hs.map((h) => `+${h.at}(${h.removed.length}/${h.added.length})`).join(" "));
});

test("D2 (i): the request term sits after the floor / pct term, reads vacuum_request:<job>, lives 6 h past the last vacuum, and the rule regex is unchanged", () => {
  const now = prosrc(FILE());
  const d = stripComments(section(now, "ELSIF r.deadline_rule LIKE 'dead_tuples > %' THEN", "v_bad := 'unknown deadline form';"));
  assert.ok(d.includes(String.raw`'^dead_tuples > ([0-9]+(?:\.[0-9]+)?)% of trigger(?:\s*\+\s*floor\s+(.+))?$'`), "the regex is FIX-1454's");
  assert.ok(d.indexOf("v_ttd := LEAST(v_pct_ttd, v_floor_ttd);") < d.indexOf("v_req_at  := NULL;"), "after the floor / pct term");
  assert.match(d, /BEGIN\s+SELECT \(ps\.value->>'requested_at'\)::timestamptz INTO v_req_at\s+FROM public\.pipeline_state ps\s+WHERE ps\.key = 'vacuum_request:' \|\| r\.job;\s+EXCEPTION WHEN OTHERS THEN\s+v_req_at := NULL;\s+END;/);
  assert.match(d, /IF v_req_at > COALESCE\(v_lastvac, '-infinity'::timestamptz\)\s+AND v_req_at > v_now - interval '6 hours' THEN\s+v_req_ttd := interval '-1 second';/);
  assert.match(d, /IF v_req_ttd IS NOT NULL AND \(v_ttd IS NULL OR v_ttd > interval '0'\) THEN\s+v_ttd {2}:= v_req_ttd;\s+v_term := 'request';/);
  // the arm: phase_due_at's CASE is FIX-1454's (a request arm leaves NULL, as pct does)
  assert.ok(now.includes("SET phase_due_at = CASE WHEN v_pick_lock AND v_pick_term IN ('stale_after', 'floor')"));
  assert.equal(prosrc(BASE()).split("v_pick_term IN ('stale_after', 'floor')").length, now.split("v_pick_term IN ('stale_after', 'floor')").length);
});

test("D5 and E3 (FIX-1367): the census maps a running row by cadence and a running statement by unit_call; armed: and vacuum: are FIX-1454's", () => {
  const now = prosrc(FILE());
  const was = prosrc(BASE());
  const obs = (s: string) => section(s, "), obs AS (", "), units AS (");
  const strip = (s: string) => s
    .replace(", d.metadata->>'cadence' AS cadence", "")
    .replace(/ {12}-- FIX-1367 \(cc-357 D5\)[\s\S]*?(?= {12}JOIN reg ON reg\.pipeline = l\.pipeline\n)/, "")
    .replace(/\n {20}AND \(l\.cadence IS NULL[\s\S]*?r2\.anchor_cadence = l\.cadence\)\)/, "")
    .replace(/\n {20}-- FIX-1367 \(cc-362 E3\)[\s\S]*?AND r3\.unit_stmt = r2\.unit_stmt\)\)/, "");
  assert.equal(strip(obs(now)), obs(was), "obs less the cadence clause and the unit_call clause is FIX-1454's");
  assert.match(stripComments(obs(now)), /JOIN reg ON reg\.pipeline = l\.pipeline\s+AND \(l\.cadence IS NULL OR reg\.anchor_cadence IS NULL OR reg\.anchor_cadence = l\.cadence\s+OR NOT EXISTS \(SELECT 1 FROM reg r2\s+WHERE r2\.pipeline = l\.pipeline AND r2\.anchor_cadence = l\.cadence\)\)/);
  const reg = section(now, "WITH reg AS (", "), obs AS (");
  assert.match(reg, /SELECT j\.job, j\.pipeline, j\.cap_mb, j\.exclusion_group, j\.anchor_cadence,/);
  const norm = (s: string) => stripComments(s).replace(/[ \t]+$/gm, "");
  assert.equal(norm(reg).replace(String.raw`
                 lower(regexp_replace(j.unit_call, '^\s+|\s*;?\s*$', '', 'g')) AS unit_stmt,`, ""),
    norm(section(was, "WITH reg AS (", "), obs AS (")).replace("j.exclusion_group,", "j.exclusion_group, j.anchor_cadence,"),
    "reg gains anchor_cadence (D5) and unit_stmt (E3), nothing else");
});

test("E3 (FIX-1367): the routine: observation keeps its join and adds one clause — the row's own unit_call, else every row; a routine whose rows share a unit_call maps as before", () => {
  const routine = stripComments(section(prosrc(FILE()), "SELECT 'routine:' || reg.routine, reg.job", "SELECT 'vacuum:' || p.relid::text, reg.job"));
  assert.match(routine, new RegExp(String.raw`JOIN reg ON reg\.routine IS NOT NULL\s+AND reg\.exclusion_group IS NOT NULL\s+AND s\.query ~\* \('\(CALL\|SELECT\)\\s\+\(public\\\.\)\?' \|\| reg\.routine \|\| '\\s\*\\\('\)\s+` +
    String.raw`AND \(strpos\(lower\(s\.query\), reg\.unit_stmt\) > 0\s+` +
    String.raw`OR NOT EXISTS \(SELECT 1 FROM reg r2\s+WHERE r2\.routine = reg\.routine AND r2\.exclusion_group IS NOT NULL\s+AND strpos\(lower\(s\.query\), r2\.unit_stmt\) > 0\)\s+` +
    String.raw`OR EXISTS \(SELECT 1 FROM reg r2 JOIN reg r3 ON r3\.routine = r2\.routine AND r3\.job > r2\.job\s+WHERE r2\.routine = reg\.routine\s+AND r2\.exclusion_group IS NOT NULL AND r3\.exclusion_group IS NOT NULL\s+AND r3\.unit_stmt = r2\.unit_stmt\)\)\s+` +
    String.raw`WHERE s\.state <> 'idle'`));
  assert.doesNotMatch(routine, /\bLIKE\b/, "strpos, never LIKE: a unit_call's _ is not a wildcard");
});

test("the guard admits FIX-1454's body or this file's, never cc-357's interim; the read-back pins it and the three untouched routines; every v_missing element is ::text", () => {
  const sql = FILE();
  const guard = sql.slice(0, sql.indexOf("CREATE OR REPLACE FUNCTION"));
  assert.ok(guard.includes(`v_d IS DISTINCT FROM '${WAS}' AND v_d IS DISTINCT FROM '${NOW}'`));
  assert.ok(!stripComments(sql).includes(INTERIM), "cc-357's interim md5 is named nowhere in the code");
  assert.match(guard, /A MIGRATION SINCE cc-360\. Written by cc-357 as\n-- supabase\/held\/fix1484_1_/);
  assert.doesNotMatch(guard, /NOT A MIGRATION YET/);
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
  assert.match(rb, /search_path=public, pg_catalog, cron/);
  const outside = stripComments(sql.slice(0, sql.indexOf("CREATE OR REPLACE FUNCTION")) + sql.slice(sql.indexOf("\n$function$;\n")))
    .replace(/'(?:[^']|'')*'/g, "''");
  assert.doesNotMatch(outside, /\bUPDATE\b|\bINSERT\b|\bDELETE\b|\bTRUNCATE\b|\bDROP\b/i, "a body and its grants, nothing else");
});

test("owner and grants as FIX-1454's (its revert is checked with the other three, in the crawl-dials test)", () => {
  const g = (s: string) => s.slice(s.lastIndexOf("ALTER FUNCTION public.dispatch_one_unit(text) OWNER TO postgres;")).split("\n").slice(0, 3).join("\n");
  assert.equal(g(FILE()), g(BASE()));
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

/**
 * Step 6's `io: vacuum live` rung holds every VACUUM row while ANY vacuum runs
 * in the database, and the backend-status read is cached for the transaction.
 * So a case that needs its fabricated vacuum row armed waits, outside its
 * transaction, for no vacuum to be running (an autovacuum on the clone's
 * entity_connections takes minutes after a heavy suite).
 */
async function noVacuumLive(c: Client, maxS = 300): Promise<void> {
  const t0 = Date.now();
  for (;;) {
    const n = (await c.query("SELECT count(*)::int AS n FROM pg_stat_progress_vacuum WHERE datname = current_database()")).rows[0].n;
    if (n === 0) return;
    if ((Date.now() - t0) / 1000 > maxS) throw new Error(`a vacuum is still running on the clone after ${maxS}s — re-run`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/**
 * One rolled-back transaction, the registry's table lock FIRST (r9's reason).
 * cc-435: then FIX-1521's two reverts (fromFix1521), so every case starts from
 * FIX-1484's body as it was written against.
 */
async function inTx(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>): Promise<void> {
  const c = await clone(t);
  if (!c) return;
  try {
    await noVacuumLive(c);
    await c.query("BEGIN");
    try {
      await c.query("LOCK TABLE public.job_registry IN SHARE ROW EXCLUSIVE MODE");
      await fromFix1521(c);
      await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

const VAC = "cc357-vac";
const VAC_T = "cc357_vac_t";

/**
 * r19's stage: prod's dials, no mirror, no session, no hold, an empty
 * dispatch_log, a fresh probe; every looped row parked but `keep`. Plus a
 * fabricated bare dead_tuples row `cc357-vac` over a table made here (no
 * vacuum but the reaped rows a case writes), phase_lock on, rule `rule`.
 */
async function stage(c: Client, o: { keep?: string[]; rule?: string } = {}): Promise<void> {
  await c.query(
    `UPDATE public.platform_dials SET pause = false, rearm_cooldown_seconds = 0, max_live_caps_mb = 100000,
            landing_after_minutes = 30, landing_quiet_factor = 3, stall_hold_minutes = 120, ramp_minutes = 60, max_concurrent_units = 2`,
  );
  await c.query("DELETE FROM public.pipeline_state WHERE key IN ('box_health_mem', 'prod_session', 'dispatcher_hold') OR key LIKE 'gha_dispatch_request_%' OR key LIKE 'vacuum_request:%'");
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
     VALUES ($1, 'pg_cron', NULL, 'bare', 'VACUUM (ANALYZE) public.${VAC_T};', 4, $2, 'io', 64,
             'cc357', 900, '{}', true, true, 'cc-357 r20: a fabricated dead_tuples row; no-band')`,
    [VAC, o.rule ?? "dead_tuples > 100000% of trigger + floor 24 hours"],
  );
  await c.query(
    "UPDATE public.job_registry SET deadline_rule = 'at 0 0 1 1 *' WHERE deadline_rule NOT LIKE 'at %' AND job <> 'dispatcher-tick' AND job <> ALL ($1::text[])",
    [[VAC, ...(o.keep ?? [])]],
  );
}
/** A reaped succeeded one-shot of `job`, `minAgo` minutes ago: the dispatcher's own last vacuum. */
async function vacuumed(c: Client, job: string, minAgo: number): Promise<void> {
  await c.query(
    `INSERT INTO public.dispatch_log (source, job, decision, reason, armed_jobid, armed_jobname, armed_for, ticked_at)
     VALUES ('manual', $1, 'reaped', 'succeeded: 1 row', 990000 + floor(random() * 9999)::int, 'disp-cc357-' || $1,
             clock_timestamp() - make_interval(secs => ($2::float8 + 1) * 60), clock_timestamp() - make_interval(secs => $2::float8 * 60))`,
    [job, minAgo],
  );
}
/** pipeline_state vacuum_request:<job>, requested `minAgo` minutes ago (0 = now). */
async function requested(c: Client, job: string, minAgo: number): Promise<string> {
  return (await c.query(
    `INSERT INTO public.pipeline_state (key, value, updated_at)
     VALUES ('vacuum_request:' || $1, jsonb_build_object('requested_at', clock_timestamp() - make_interval(secs => $2::float8 * 60),
                                                          'by', 'cc-357 r20', 'cycle_started_at', NULL, 'written', 0), now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
     RETURNING (value->>'requested_at')::timestamptz::text AS at`,
    [job, minAgo],
  )).rows[0].at;
}
const apply1 = (c: Client) => c.query(FILE());
type Tick = { id: number; decision: string; job: string | null; reason: string; excluded: string[] };
async function tick(c: Client): Promise<Tick> {
  const id = (await c.query("SELECT public.dispatch_one_unit('manual') AS d")).rows[0].d.id;
  const r = (await c.query("SELECT decision, job, reason, excluded FROM public.dispatch_log WHERE id = $1", [id])).rows[0];
  return { id, decision: r.decision, job: r.job, reason: r.reason, excluded: (r.excluded as string[] | null) ?? [] };
}
const phaseDue = async (c: Client, job: string) =>
  (await c.query("SELECT phase_due_at FROM public.job_registry WHERE job = $1", [job])).rows[0].phase_due_at as Date | null;
const md5Of = async (c: Client, name: string) =>
  (await c.query("SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = $1 AND pronamespace = 'public'::regnamespace", [name])).rows[0].m;
/**
 * cc-435: the clone carries FIX-1521's two files since their push
 * (20261218001000 / 002000): dispatch_one_unit e5fa4a40…, which neither this
 * file's guard nor fix1484-revert-dispatch-one-unit.sql admits. Every case
 * (inTx) first puts FIX-1484's body back inside its own transaction: FIX-1521's
 * two reverts in order, the row then the body, on this raw client. Never
 * through withCurrentPins(): PIN_LINEAGE would rewrite the body revert's target
 * af6f430d… to e5fa4a40… (G3). On a clone without FIX-1521 both are no-ops.
 */
async function fromFix1521(c: Client): Promise<void> {
  for (const f of ["fix1521-revert-odr-row.sql", "fix1521-revert-dispatch-one-unit.sql"]) {
    await c.query(read(path.join(ROOT, "scripts", f)));
  }
  assert.equal(await md5Of(c, "dispatch_one_unit"), NOW, "FIX-1521's reverts put FIX-1484's body back");
}
/**
 * cc-360: the clone carries files 1–3 since their move. A case that reads the
 * OLD body first puts the pre-push clone back inside its own transaction, before
 * any staging: the four reverts in order (pace → dials → bodies → dispatcher),
 * on this raw client. Never through withCurrentPins(): PIN_LINEAGE would rewrite
 * the dispatcher revert's target d0f5bf5b… to af6f430d… (G3).
 * cc-384: FIX-1493's dials and body reverts run first — the clone carries its
 * body (9f795bfc…, 20261208002000), which the bodies revert does not admit.
 */
async function toOld(c: Client): Promise<void> {
  for (const f of ["fix1493-revert-dials.sql", "fix1493-revert-body.sql",
                   "fix1484-revert-pace.sql", "fix1484-revert-crawl-dials.sql", "fix1484-revert-crawl-bodies.sql", "fix1484-revert-dispatch-one-unit.sql"]) {
    await c.query(read(path.join(ROOT, "scripts", f)));
  }
  assert.equal(await md5Of(c, "dispatch_one_unit"), WAS, "the four reverts put FIX-1454's body back");
}
/** The clock out of a reason: `→ -00:00:01` / `in 23:59:58` become `→ T` / `in T`. */
const clockless = (s: string) => s.replace(/(→|in) -?\d\d:\d\d:\d\d/g, "$1 T").replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?\+00/g, "TS");

test("clone (a): a request newer than the last vacuum arms the row, its reason ends `; on request <instant>`, and phase_due_at reads what a pct arm leaves", async (t) => {
  await inTx(t, async (c) => {
    await stage(c);
    await vacuumed(c, VAC, 60);
    await c.query("UPDATE public.job_registry SET phase_due_at = clock_timestamp() - interval '23 hours' WHERE job = $1", [VAC]);
    await apply1(c);
    assert.equal(await md5Of(c, "dispatch_one_unit"), NOW);
    const at = await requested(c, VAC, 0);
    const t1 = await tick(c);
    assert.equal(t1.decision, "armed", t1.reason);
    assert.equal(t1.job, VAC);
    assert.equal(t1.reason, `dead_tuples > 100000% of trigger + floor 24 hours → -00:00:01; on request ${at}`);
    assert.equal(await phaseDue(c, VAC), null, "a request arm clears phase_due_at, as a pct arm does");
  });
  // the same fixture with pct due: pct names the arm, and so does the floor when it is due
  for (const [rule, lastMin, want] of [
    ["dead_tuples > 0% of trigger + floor 24 hours", 60, /^dead_tuples > 0% of trigger \+ floor 24 hours → -00:00:01$/],
    ["dead_tuples > 100000% of trigger + floor 24 hours", 25 * 60, /^dead_tuples > 100000% of trigger \+ floor 24 hours → -01:00:0\d$/],
  ] as const) {
    await inTx(t, async (c) => {
      await stage(c, { rule });
      await vacuumed(c, VAC, lastMin);
      await apply1(c);
      await requested(c, VAC, 0);
      const t1 = await tick(c);
      assert.equal(t1.decision, "armed", t1.reason);
      assert.match(t1.reason, want, `${rule}: the row's own term, no request suffix — ${t1.reason}`);
    });
  }
});

test("clone (b): a request older than the last vacuum, or older than 6 hours, arms nothing", async (t) => {
  for (const [lastMin, reqMin, why] of [[10, 20, "older than the last vacuum"], [8 * 60, 7 * 60, "older than 6 hours"]] as const) {
    await inTx(t, async (c) => {
      await stage(c);
      await vacuumed(c, VAC, lastMin);
      await apply1(c);
      await requested(c, VAC, reqMin);
      const t1 = await tick(c);
      assert.equal(t1.decision, "nothing_due", `${why}: ${t1.reason}`);
      assert.match(t1.reason, new RegExp(`next: ${VAC} in \\d\\d:\\d\\d:\\d\\d`), why);
    });
  }
});

test("clone (c): no request — decision, job, reason, excluded and phase_due_at are the old body's on the same fixture (clock aside)", async (t) => {
  for (const [rule, lastMin] of [
    ["dead_tuples > 100000% of trigger + floor 24 hours", 60],       // not due
    ["dead_tuples > 100000% of trigger + floor 24 hours", 25 * 60],  // floor due
    ["dead_tuples > 0% of trigger + floor 24 hours", 60],            // pct due
  ] as const) {
    await inTx(t, async (c) => {
      await toOld(c);  // cc-360
      await stage(c, { rule });
      await vacuumed(c, VAC, lastMin);
      await c.query("SAVEPOINT old");
      assert.equal(await md5Of(c, "dispatch_one_unit"), WAS, "the clone's live body is FIX-1454's");
      const o = await tick(c);
      const op = await phaseDue(c, VAC);
      await c.query("ROLLBACK TO SAVEPOINT old");
      await apply1(c);
      const n = await tick(c);
      const np = await phaseDue(c, VAC);
      const msg = `${rule} / ${lastMin} min: old ${o.reason} · new ${n.reason}`;
      assert.equal(n.decision, o.decision, msg);
      assert.equal(n.job, o.job, msg);
      assert.equal(clockless(n.reason), clockless(o.reason), msg);
      assert.deepEqual(n.excluded.map(clockless), o.excluded.map(clockless), msg);
      assert.equal(np === null, op === null, `phase_due_at set alike: ${msg}`);
      if (op && np) assert.ok(Math.abs(np.getTime() - op.getTime()) < 5000, msg);
    });
  }
});

test("clone (d): a request on a dead_tuples row with no floor makes it due; a key for a row that is not dead_tuples is ignored", async (t) => {
  await inTx(t, async (c) => {
    await stage(c, { rule: "dead_tuples > 100000% of trigger" });
    await apply1(c);
    const before = await tick(c);
    assert.equal(before.decision, "nothing_due", "no floor, no pct, no request: no deadline applies");
    await c.query("DELETE FROM public.dispatch_log");
    const at = await requested(c, VAC, 0);
    const t1 = await tick(c);
    assert.equal(t1.decision, "armed", t1.reason);
    assert.equal(t1.reason, `dead_tuples > 100000% of trigger → -00:00:01; on request ${at}`);
  });
  await inTx(t, async (c) => {
    await stage(c, { keep: ["refresh-derived-mvs-weekly"] });
    await vacuumed(c, VAC, 60);
    await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 7 days' WHERE job = 'refresh-derived-mvs-weekly'");
    await c.query(
      `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
       VALUES ('refresh_derived_mvs', 'complete', clock_timestamp() - interval '2 hours', clock_timestamp() - interval '1 hour', '{"cadence": "weekly", "cc357": true}')`,
    );
    await apply1(c);
    const o = await tick(c);
    await c.query("DELETE FROM public.dispatch_log WHERE id = $1", [o.id]);
    await requested(c, "refresh-derived-mvs-weekly", 0);
    const n = await tick(c);
    assert.equal(n.decision, "nothing_due", n.reason);
    assert.equal(clockless(n.reason), clockless(o.reason), "the key changes nothing for a stale_after row");
  });
});

test("clone (e) FIX-1367: a running weekly reads only the weekly live; with no cadence both, as before; the crawl's yield names the weekly", async (t) => {
  const keep = ["refresh-derived-mvs-daily", "refresh-derived-mvs-weekly", "ec-crawl"];
  const fixture = async (c: Client, cadence: string | null, files = false): Promise<void> => {
    await toOld(c);  // cc-360: every path starts from the pre-push clone, as cc-362 wrote it
    if (files) {
      // file 1, and ec-crawl's yield_to as file 3 sets it (refresh-derived-mvs-weekly appended)
      await apply1(c);
      await c.query(
        `UPDATE public.job_registry SET yield_to = '{rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly}'::text[]
          WHERE job = 'ec-crawl' AND yield_to = '{rule-taggers-daily,refresh-derived-mvs-daily}'::text[]`,
      );
    }
    await stage(c, { keep });
    await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 1 minute' WHERE job IN ('refresh-derived-mvs-daily', 'refresh-derived-mvs-weekly')");
    await c.query("DELETE FROM public.data_sync_log WHERE pipeline = 'refresh_derived_mvs' AND status = 'running'");
    await c.query("DELETE FROM public.data_sync_log WHERE pipeline = 'entity_connections_rebuild' AND started_at > clock_timestamp() - interval '2 days'");
    await c.query(
      `INSERT INTO public.data_sync_log (pipeline, status, started_at, metadata)
       VALUES ('refresh_derived_mvs', 'running', clock_timestamp() - interval '5 minutes', $1::jsonb)`,
      [JSON.stringify(cadence ? { cadence, cc357: true } : { cc357: true })],
    );
    await c.query(
      `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
       VALUES ('entity_connections_rebuild', 'partial', clock_timestamp() - interval '3 hours', clock_timestamp() - interval '2 hours', '{"cc357": true}')`,
    );
  };
  const ex = (tk: Tick, job: string) => tk.excluded.find((e) => e.endsWith(`(${job})`));
  // the old body: the weekly running reads BOTH live, and the crawl yields to the daily
  await inTx(t, async (c) => {
    await fixture(c, "weekly");
    const o = await tick(c);
    assert.equal(ex(o, "refresh-derived-mvs-weekly"), "live (refresh-derived-mvs-weekly)", o.excluded.join(" | "));
    assert.equal(ex(o, "refresh-derived-mvs-daily"), "live (refresh-derived-mvs-daily)", "the bug FIX-1367 names");
    assert.equal(ex(o, "ec-crawl"), "yield: refresh-derived-mvs-daily live (ec-crawl)");
  });
  // file 1 and file 3's yield_to: the weekly alone is live; the daily waits on the group; the crawl yields to the weekly
  await inTx(t, async (c) => {
    await fixture(c, "weekly", true);
    const n = await tick(c);
    assert.equal(ex(n, "refresh-derived-mvs-weekly"), "live (refresh-derived-mvs-weekly)", n.excluded.join(" | "));
    assert.equal(ex(n, "refresh-derived-mvs-daily"), "group busy: mvs (refresh-derived-mvs-daily)");
    assert.equal(ex(n, "ec-crawl"), "yield: refresh-derived-mvs-weekly live (ec-crawl)");
  });
  // no cadence on the running row: every row on the pipeline, as before
  await inTx(t, async (c) => {
    await fixture(c, null);
    await apply1(c);
    const n = await tick(c);
    assert.equal(ex(n, "refresh-derived-mvs-weekly"), "live (refresh-derived-mvs-weekly)");
    assert.equal(ex(n, "refresh-derived-mvs-daily"), "live (refresh-derived-mvs-daily)");
  });
  // a cadence no row anchors to: every row, as before (never no row)
  await inTx(t, async (c) => {
    await fixture(c, "monthly");
    await apply1(c);
    const n = await tick(c);
    assert.equal(ex(n, "refresh-derived-mvs-weekly"), "live (refresh-derived-mvs-weekly)");
    assert.equal(ex(n, "refresh-derived-mvs-daily"), "live (refresh-derived-mvs-daily)");
  });
});

// ---------------------------------------------------------------------------
// Clone — cc-362 E3: the routine: observation by unit_call
// ---------------------------------------------------------------------------

/**
 * A SECOND client backend whose running statement carries `stmt` (a pg_sleep,
 * with the statement in a comment, so pg_stat_activity.query holds it verbatim:
 * cc-335's two-connection manner), started and seen `active` BEFORE the case's
 * transaction, whose pg_stat_activity snapshot then holds it. `fn` runs inside
 * one rolled-back transaction, the registry lock first; the sleeper is
 * cancelled before the ROLLBACK and always reaped.
 */
async function withRunning(t: { skip: (m: string) => void }, stmt: string, fn: (c: Client) => Promise<void>): Promise<void> {
  const main = await clone(t);
  if (!main) return;
  const sleeper = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await sleeper.connect();
  let p: Promise<string> | null = null;
  let pid = 0;
  try {
    await noVacuumLive(main);
    pid = (await sleeper.query("SELECT pg_backend_pid() AS p")).rows[0].p as number;
    const marker = `cc-362 r20 sleeper ${pid}`;
    p = sleeper.query(`SELECT pg_sleep(120) /* ${marker}: ${stmt} */`).then(() => "slept", (e: { code?: string }) => e.code ?? "?");
    for (let i = 0; ; i++) {
      const r = (await main.query("SELECT state, query FROM pg_stat_activity WHERE pid = $1", [pid])).rows[0];
      if (r?.state === "active" && String(r.query).includes(marker)) break;
      if (i > 100) throw new Error("the sleeper never showed active");
      await new Promise((res) => setTimeout(res, 50));
    }
    await main.query("BEGIN");
    try {
      await main.query("LOCK TABLE public.job_registry IN SHARE ROW EXCLUSIVE MODE");
      await fromFix1521(main);  // cc-435: as inTx
      await fn(main);
    } finally {
      await main.query("SELECT pg_cancel_backend($1)", [pid]);
      await p;
      await main.query("ROLLBACK");
    }
  } finally {
    if (p && pid) {
      await main.query("SELECT pg_cancel_backend($1)", [pid]).catch(() => undefined);
      await p;
    }
    await sleeper.end().catch(() => undefined);
    await main.end().catch(() => undefined);
  }
}

const REFRESH = ["refresh-derived-mvs-daily", "refresh-derived-mvs-weekly", "ec-crawl"];
/**
 * (e)'s stage less its running data_sync_log row: the refresh rows due, nothing
 * running on their pipeline, so the routine: observation alone reads them; and
 * ec-crawl due behind a partial row. `files`: file 1 applied; `yieldTo`: ec-crawl's
 * yield_to as file 3 sets it.
 */
async function refreshStage(c: Client, o: { files: boolean; yieldTo: boolean }): Promise<void> {
  if (o.files) await apply1(c);
  if (o.yieldTo) {
    await c.query(
      `UPDATE public.job_registry SET yield_to = '{rule-taggers-daily,refresh-derived-mvs-daily,refresh-derived-mvs-weekly}'::text[]
        WHERE job = 'ec-crawl' AND yield_to = '{rule-taggers-daily,refresh-derived-mvs-daily}'::text[]`,
    );
  }
  await stage(c, { keep: REFRESH });
  await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 1 minute' WHERE job IN ('refresh-derived-mvs-daily', 'refresh-derived-mvs-weekly')");
  await c.query("DELETE FROM public.data_sync_log WHERE pipeline IN ('refresh_derived_mvs', 'entity_connections_rebuild') AND status = 'running'");
  await c.query("DELETE FROM public.data_sync_log WHERE pipeline = 'entity_connections_rebuild' AND started_at > clock_timestamp() - interval '2 days'");
  await c.query(
    `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
     VALUES ('entity_connections_rebuild', 'partial', clock_timestamp() - interval '3 hours', clock_timestamp() - interval '2 hours', '{"cc362": true}')`,
  );
}
const exOf = (tk: Tick, job: string) => tk.excluded.find((e) => e.endsWith(`(${job})`));
/** The old body's tick and this file's, on one fixture, in one transaction (a savepoint between). */
async function oldNew(c: Client, stageFn: (files: boolean) => Promise<void>): Promise<{ o: Tick; n: Tick }> {
  await toOld(c);  // cc-360: both ticks start from the pre-push clone
  await c.query("SAVEPOINT old");
  await stageFn(false);
  assert.equal(await md5Of(c, "dispatch_one_unit"), WAS, "the clone's live body");
  const o = await tick(c);
  await c.query("ROLLBACK TO SAVEPOINT old");
  await stageFn(true);
  assert.equal(await md5Of(c, "dispatch_one_unit"), NOW);
  const n = await tick(c);
  return { o, n };
}
const same = (o: Tick, n: Tick, why: string) => {
  const msg = `${why}: old ${o.reason} | ${o.excluded.join(" | ")} · new ${n.reason} | ${n.excluded.join(" | ")}`;
  assert.equal(n.decision, o.decision, msg);
  assert.equal(n.job, o.job, msg);
  assert.equal(clockless(n.reason), clockless(o.reason), msg);
  assert.deepEqual(n.excluded.map(clockless), o.excluded.map(clockless), msg);
};

test("clone (g) FIX-1367 E3: a second connection running the weekly's unit_call reads the weekly live and not the daily; the crawl's yield names the weekly", async (t) => {
  await withRunning(t, "CALL public.refresh_derived_mvs('weekly');", async (c) => {
    const { o, n } = await oldNew(c, (files) => refreshStage(c, { files, yieldTo: files }));
    // the old body: the routine: observation maps the weekly's statement to both rows
    assert.equal(exOf(o, "refresh-derived-mvs-weekly"), "live (refresh-derived-mvs-weekly)", o.excluded.join(" | "));
    assert.equal(exOf(o, "refresh-derived-mvs-daily"), "live (refresh-derived-mvs-daily)", "the routine half FIX-1367 names");
    assert.equal(exOf(o, "ec-crawl"), "yield: refresh-derived-mvs-daily live (ec-crawl)");
    // file 1 (and file 3's yield_to): the weekly alone
    assert.equal(exOf(n, "refresh-derived-mvs-weekly"), "live (refresh-derived-mvs-weekly)", n.excluded.join(" | "));
    assert.equal(exOf(n, "refresh-derived-mvs-daily"), "group busy: mvs (refresh-derived-mvs-daily)");
    assert.equal(exOf(n, "ec-crawl"), "yield: refresh-derived-mvs-weekly live (ec-crawl)");
  });
  // the daily's statement, the other way round
  await withRunning(t, "call PUBLIC.refresh_derived_mvs('daily')  ", async (c) => {
    const { n } = await oldNew(c, (files) => refreshStage(c, { files, yieldTo: files }));
    assert.equal(exOf(n, "refresh-derived-mvs-daily"), "live (refresh-derived-mvs-daily)", `any case, no semicolon: ${n.excluded.join(" | ")}`);
    assert.equal(exOf(n, "refresh-derived-mvs-weekly"), "group busy: mvs (refresh-derived-mvs-weekly)");
    assert.equal(exOf(n, "ec-crawl"), "yield: refresh-derived-mvs-daily live (ec-crawl)");
  });
});

test("clone (h) FIX-1367 E3: the routine with an argument no row carries maps to both rows, as today — occupancy identical to the old body's", async (t) => {
  await withRunning(t, "CALL public.refresh_derived_mvs('monthly');", async (c) => {
    const { o, n } = await oldNew(c, (files) => refreshStage(c, { files, yieldTo: true }));
    same(o, n, "monthly");
    assert.equal(exOf(n, "refresh-derived-mvs-weekly"), "live (refresh-derived-mvs-weekly)");
    assert.equal(exOf(n, "refresh-derived-mvs-daily"), "live (refresh-derived-mvs-daily)");
    assert.equal(exOf(n, "ec-crawl"), "yield: refresh-derived-mvs-daily live (ec-crawl)");
  });
});

test("clone (i) FIX-1367 E3: a routine one row names (fe-crawl's run_fe_totals_crawl), its own statement or another argument — occupancy byte-identical to the old body's", async (t) => {
  const feStage = async (c: Client, files: boolean) => {
    if (files) await apply1(c);
    await stage(c, { keep: ["fe-crawl"] });
    await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 1 minute' WHERE job = 'fe-crawl'");
    await c.query("DELETE FROM public.data_sync_log WHERE pipeline = 'financial_entity_totals_refresh' AND status = 'running'");
  };
  for (const stmt of ["CALL public.run_fe_totals_crawl(p_max_units := 1);", "CALL public.run_fe_totals_crawl(p_max_units := 9);"]) {
    await withRunning(t, stmt, async (c) => {
      const { o, n } = await oldNew(c, (files) => feStage(c, files));
      same(o, n, stmt);
      assert.equal(exOf(n, "fe-crawl"), "live (fe-crawl)", `${stmt}: ${n.excluded.join(" | ")}`);
    });
  }
});
