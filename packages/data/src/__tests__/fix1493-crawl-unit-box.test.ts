/**
 * cc-383 — FIX-1493, file 1 of 2 (held by cc-383, moved and pushed by cc-384):
 *   supabase/migrations/20261208002000_fix1493_1_crawl_unit_box_probe_after_vacuum.sql   (M1–M7)
 *
 * Runs via:  tsx --test src/__tests__/fix1493-crawl-unit-box.test.ts
 *
 * Text (no DB, run in CI): the body is its live definer's (20261203003000,
 * c7d7bacc…) plus ONLY FIX-1493's hunks, a line diff, printed: 2 lines changed
 * (the two window caps) and 117 added, in 10 hunks; no SET on the procedure;
 * the box clause on the two window loops and not on the generic arm; M3 / M4
 * between D7's progress read and the probe; E2 byte-identical; the guard and
 * the read-back.
 *
 * Clone (CIVITICS_CLONE_TESTS=1). The procedure COMMITs, so a case runs a
 * pg_temp copy of a body whose 24 COMMIT statements are no-ops, inside one
 * rolled-back transaction (the registry lock first, r9's reason): `old` is
 * c7d7bacc, `new` is file 1's. Nothing else in a copy differs. A landing is 50
 * one-cent rows of five donors in windows 1/4/7/10/13, takeable at once
 * (civitics.watermark_lag_seconds 0); the throughput sensor is parked unless a
 * case trips it.
 *   (a) no dial: one cycle's unit sequence equals the old body's (M5)
 *   (b) box 60: the donations windows run in one unit, which starts no arm (M2)
 *   (c) box 0.001: one window a unit, the old body's sequence
 *   (d) a unit that ran a generic arm caps before stats window 1, box on
 *   (e) M3: accumulator ≥ the dial → no fingerprint call, the request stamped,
 *       the accumulator 0; below the dial → the probe, as today
 *   (f) M4: requested and unconsumed → an empty unit; requested 16 minutes back
 *       → it goes on; after VACUUM (ANALYZE) public.entity_connections → it
 *       probes and takes windows
 *   (g) a tripped backoff ends a boxed unit at that window
 * The body as applied (CREATE OR REPLACE inside a rolled-back transaction) reads
 * back its md5 and no proconfig. Item 3's rehearsal ran the real body, COMMITs
 * and all.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { atCurrentPins, read, stripComments } from "./lib/migration-text";
import { proofGate } from "./lib/proof-gate";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const HELD = path.join(ROOT, "supabase", "held");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/** Exactly one file ending in `suffix` across `dirs` (held now; a migration after cc-384's move). */
function one(dirs: string[], suffix: string): string {
  // cc-394: git drops supabase/held/ once it holds no file (FIX-1317's move emptied it), so a missing dir is empty.
  const hits = dirs.flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d) : []).filter((f) => f.endsWith(suffix)).map((f) => path.join(d, f)));
  assert.equal(hits.length, 1, `expected exactly one *${suffix}, found ${hits.join(", ") || "none"}`);
  return read(hits[0] as string);
}
const FILE = () => one([HELD, MIGRATIONS], "fix1493_1_crawl_unit_box_probe_after_vacuum.sql");
const BASE = () => one([MIGRATIONS], "_fix1484_2_crawl_bodies_waiver_pace_one_probe.sql");

const WAS = "c7d7bacc253e50a7e18e4b33fc7bb6aa";
const NOW = "9f795bfc94c13afdf67f2ad624f5b4f8";
const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");
const PROC = "CREATE OR REPLACE PROCEDURE public.run_entity_connections_rebuild(";
const STATS = "entity_connection_stats_windows";
const DON = "donations_incr_windows";

/** A routine's prosrc: the LAST definition of `head` in the text, between its dollar quotes. */
function prosrc(src: string, head = PROC): string {
  const i = src.lastIndexOf(head);
  assert.notEqual(i, -1, `${head} is defined`);
  const m = src.slice(i).match(/AS (\$\w*\$)([\s\S]*?)\1/);
  assert.ok(m, "no dollar-quoted body");
  return m[2] as string;
}

type Hunk = { at: number; removed: string[]; added: string[] };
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

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("run_entity_connections_rebuild: the live body plus ONLY FIX-1493's hunks — 2 lines changed, 117 added, 10 hunks — hashing to the read-back's pin", () => {
  const was = prosrc(BASE());
  const now = prosrc(FILE());
  assert.equal(md5(was), WAS, "20261203003000 is the live definer");
  assert.equal(md5(now), NOW);
  const hs = hunks(was, now);
  const removed = hs.flatMap((h) => h.removed);
  const added = hs.flatMap((h) => h.added);
  assert.deepEqual(removed.map((l) => l.trim()), ["IF v_crawl AND v_units_run >= p_max_units THEN", "IF v_crawl AND v_units_run >= p_max_units THEN"],
    "the only changed lines are the two window loops' caps");
  assert.equal(added.length, 117);
  assert.equal(hs.length, 10);
  console.info(`[unit-box] run_entity_connections_rebuild ${was.split("\n").length} → ${now.split("\n").length} prosrc lines; −${removed.length} +${added.length}; ${hs.map((h) => `+${h.at}(${h.removed.length}/${h.added.length})`).join(" ")}`);
});

test("M1: the box clause sits on the donations and stats window caps, never on the generic arm's; a failure, a cancel, the budget and a backoff exit as before", () => {
  const code = stripComments(prosrc(FILE()));
  const BOX = /IF v_crawl AND v_units_run >= p_max_units\s+AND NOT \(v_box IS NOT NULL AND v_arm_units0 = 0\s+AND COALESCE\(array_length\(v_failures, 1\), 0\) = 0\s+AND clock_timestamp\(\) - v_started < make_interval\(secs => v_box::double precision\)\) THEN\s+v_unit_capped := true;\s+v_next_arm\s+:= format\('%s \(window %s\/16\)', (v_don_arm|c_stats_arm), i\);/g;
  assert.deepEqual([...code.matchAll(BOX)].map((m) => m[1]), ["v_don_arm", "c_stats_arm"]);
  assert.match(code, /IF v_crawl AND v_units_run >= p_max_units THEN\s+v_unit_capped := true;\s+v_next_arm\s+:= v_fn;/, "the generic arm's cap is the live one");
  assert.equal(code.split("v_arm_units0  := v_units_run;").length - 1, 2, "set at the donations arm's and the stats arm's entry");
  assert.match(code, /IF NOT \(v_don_arm = ANY\(v_done_arms\)\) THEN\s+v_arm_started := clock_timestamp\(\);\s+v_arm_units0 {2}:= v_units_run;/);
  assert.match(code, /ELSIF v_canceled IS NULL AND NOT v_budget_out AND NOT v_unit_capped THEN\s+v_arm_started := clock_timestamp\(\);\s+v_arm_units0 {2}:= v_units_run;/);
  // the exits that come first are untouched: each still sits where c7d7bacc has it
  for (const exit of [
    /IF clock_timestamp\(\) - v_started >= c_budget THEN\s+v_budget_out := true;\s+v_next_arm := format\('%s \(window %s\/16\)', v_don_arm, i\);/,
    /IF v_crawl AND v_backoff_set THEN\s+v_unit_capped := true;\s+v_next_arm\s+:= format\('%s \(window %s\/16\)', v_don_arm, LEAST\(i \+ 1, 16\)\);\s+EXIT;/,
    /IF v_crawl AND v_backoff_set THEN\s+v_unit_capped := true;\s+v_next_arm\s+:= format\('%s \(window %s\/16\)', c_stats_arm, LEAST\(i \+ 1, 16\)\);\s+EXIT;/,
    /EXIT WHEN v_canceled IS NOT NULL;/,
  ]) {
    assert.match(code, exit);
    assert.match(stripComments(prosrc(BASE())), exit);
  }
});

test("M5: the dials are read once, crawl mode only; absent or 0 is off, negative / NaN / infinite / unparseable is off with a WARNING; the terminal row gains its keys only when set", () => {
  const code = stripComments(prosrc(FILE()));
  const dials = code.slice(code.indexOf("IF v_crawl THEN\n    SELECT value INTO v_dials"), code.indexOf("v_don_arm := CASE WHEN v_full"));
  assert.ok(dials.length > 0 && code.indexOf("SELECT value INTO v_dials") < code.indexOf("v_don_arm := CASE WHEN v_full"), "before the donations arm");
  assert.equal(code.split("SELECT value INTO v_dials FROM public.pipeline_state WHERE key = 'ec_crawl';").length - 1, 1);
  assert.match(dials, /v_box := \(v_dials->>'unit_box_seconds'\)::numeric;\s+EXCEPTION WHEN OTHERS THEN\s+v_box := 'NaN';\s+END;\s+IF v_box = 0 THEN\s+v_box := NULL;\s+ELSIF NOT \(v_box > 0 AND v_box < 'Infinity'::numeric\) THEN\s+RAISE WARNING/);
  assert.match(dials, /v_defer_probe := COALESCE\(v_dials->>'defer_stats_probe_on_request' = 'true', false\);/);
  assert.match(dials, /v_probe_wait := \(v_dials->>'probe_wait_minutes'\)::numeric;\s+EXCEPTION WHEN OTHERS THEN\s+v_probe_wait := 'NaN';/);
  assert.doesNotMatch(dials, /\bCOMMIT\b/);
  assert.match(code, /\)\s+\|\| jsonb_strip_nulls\(jsonb_build_object\('unit_box_seconds', v_box, 'stats_hold', v_stats_hold\)\)\s+WHERE id = v_log_id;/);
});

test("M3 / M4: between D7's progress read and the probe, its own subtransaction (a cancel caught by name); a hold skips the probe and caps at window 1; E2 is byte-identical", () => {
  const code = stripComments(prosrc(FILE()));
  const i0 = code.indexOf("IF v_crawl AND v_defer_probe AND NOT v_stats_resume THEN");
  const i1 = code.indexOf("v_stats_fp := public.ec_arm_source_fingerprint(c_stats_arm);");
  const d7 = code.indexOf("v_stats_resume := COALESCE(v_stats_prog IS NOT NULL");
  assert.ok(d7 > 0 && i0 > d7 && i1 > i0, "D7's read → M3 / M4 → the probe");
  assert.equal(code.split("public.ec_arm_source_fingerprint(c_stats_arm)").length - 1, 1, "one probe call site");
  const block = code.slice(i0, code.indexOf("IF v_stats_resume THEN", i0));
  assert.match(block, /IF v_defer_min > 0 THEN\s+SELECT \(value->>'written'\)::bigint INTO v_acc\s+FROM public\.pipeline_state WHERE key = 'entity_connections_rebuild_written';\s+IF COALESCE\(v_acc, 0\) \+ v_wr_call >= v_defer_min THEN\s+v_stats_hold := 'request';/);
  assert.match(block, /IF v_stats_hold IS NULL AND v_probe_wait IS NOT NULL THEN\s+SELECT value INTO v_req FROM public\.pipeline_state WHERE key = 'vacuum_request:ec-vacuum-analyze';\s+v_lastvac := GREATEST\(pg_stat_get_last_vacuum_time\(c_ec\), pg_stat_get_last_autovacuum_time\(c_ec\)\);/);
  assert.match(block, /IF \(v_req->>'cycle_started_at'\)::timestamptz = v_cycle_started\s+AND \(v_req->>'requested_at'\)::timestamptz > clock_timestamp\(\) - make_interval\(secs => \(v_probe_wait \* 60\)::double precision\)\s+AND COALESCE\(v_lastvac < \(v_req->>'requested_at'\)::timestamptz, true\) THEN\s+v_stats_hold := 'wait';/);
  assert.match(block, /EXCEPTION\s+WHEN query_canceled THEN\s+v_canceled := format\('%s deferred-probe read: %s', c_stats_arm, SQLERRM\);\s+v_next_arm := c_stats_arm;/);
  assert.match(block, /WHEN OTHERS THEN\s+v_stats_hold := NULL;/);
  assert.doesNotMatch(block, /\bCOMMIT\b/);
  assert.match(code, /RAISE NOTICE ' {2}\[ec-stats\] fingerprint probe skipped[^;]+;\s+ELSIF v_stats_hold IS NOT NULL OR v_canceled IS NOT NULL THEN\s+NULL;\s+ELSE\s+BEGIN\s+v_stats_fp := public\.ec_arm_source_fingerprint\(c_stats_arm\);/);
  assert.match(code, /IF v_canceled IS NOT NULL THEN\s+NULL;\s+ELSIF v_stats_hold IS NOT NULL THEN\s+v_unit_capped := true;\s+v_next_arm\s+:= format\('%s \(window %s\/16\)', c_stats_arm, 1\);/);
  // E2, the stamp: the same text in both bodies
  const e2 = (s: string) => s.slice(s.indexOf("v_wr_min := (v_cfg->>'vacuum_request_min_writes')::bigint;"), s.indexOf("RAISE NOTICE '[rebuild] % in mode=%"));
  assert.equal(e2(prosrc(FILE())), e2(prosrc(BASE())));
});

test("the guard admits c7d7bacc or this file's md5; the read-back pins it, refuses a SET, and names the bodies it does not touch; the header carries no SET", () => {
  const sql = FILE();
  const guard = sql.slice(0, sql.indexOf(PROC));
  assert.ok(guard.includes(`IS DISTINCT FROM '${WAS}' AND v_r IS DISTINCT FROM '${NOW}' THEN`));
  const rb = sql.slice(sql.lastIndexOf("DO $$"));
  assert.ok(rb.includes(`IS DISTINCT FROM '${NOW}'`));
  assert.match(rb, /carries a SET clause %L — it COMMITs/);
  for (const m of ["449f0739f88bc3906336600d23959c3e", "af6f430d6bfe9805eed5a14e2ca837fa", "24bd78e9bd95e3e850ceb390d83119f7"]) assert.ok(rb.includes(m), m);
  const head = sql.slice(sql.lastIndexOf(PROC), sql.indexOf("AS $procedure$", sql.lastIndexOf(PROC)));
  assert.doesNotMatch(head, /\bSET\b/);
  assert.equal(head, prosrcHead(BASE()), "signature and header as live");
});
function prosrcHead(src: string): string {
  const i = src.lastIndexOf(PROC);
  return src.slice(i, src.indexOf("AS $procedure$", i));
}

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
/** One rolled-back transaction, the registry's table lock FIRST (r9's reason). */
async function inTx(t: { skip: (m: string) => void }, fn: (c: Client, notices: string[]) => Promise<void>): Promise<void> {
  const c = await clone(t);
  if (!c) return;
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  try {
    await c.query("BEGIN");
    try {
      await c.query("LOCK TABLE public.job_registry IN SHARE ROW EXCLUSIVE MODE");
      await fn(c, notices);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

/** pg_temp.<name>: a body with its COMMIT statements made no-ops, so it runs inside the case's transaction. */
function tempCopy(src: string, name: string): string {
  const body = prosrc(src);
  assert.equal((body.match(/^\s*COMMIT;$/gm) ?? []).length, 24, "the 24 COMMIT statements");
  const copy = body.replace(/^(\s*)COMMIT;$/gm, "$1NULL;  -- cc-383 test copy: COMMIT");
  assert.doesNotMatch(stripComments(copy), /\bCOMMIT\b/);
  return `CREATE PROCEDURE pg_temp.${name}(IN p_mode text DEFAULT 'incremental'::text, IN p_max_units integer DEFAULT NULL::integer)\n LANGUAGE plpgsql\nAS $procedure$${copy}$procedure$`;
}
async function copies(c: Client): Promise<void> {
  await c.query(tempCopy(BASE(), "cc383_old"));
  await c.query(tempCopy(FILE(), "cc383_new"));
}

/**
 * The crawl with nothing in its way: no cooldown (min_cycle_interval_minutes 0),
 * no blackout, no yield, no backoff, the throughput sensor parked; no cursor, no
 * stats progress, no accumulator, no request, nothing parked; FIX-1493's dials
 * off unless `dials` sets them. track_functions 'all' so a case can count the
 * fingerprint probe's calls in this transaction.
 */
async function quiet(c: Client, dials: Record<string, unknown> = {}): Promise<void> {
  await c.query("SET LOCAL civitics.watermark_lag_seconds = '0'");
  await c.query("SET LOCAL track_functions = 'all'");
  await c.query(
    `UPDATE public.pipeline_state
        SET value = (value - 'unit_box_seconds' - 'defer_stats_probe_on_request' - 'probe_wait_minutes' - 'backoff_until')
                    || '{"min_cycle_interval_minutes": 0, "backoff_multiple": 1000000, "backoff_abs_seconds": 1000000, "blackout": [], "yield_to": []}'::jsonb
                    || $1::jsonb
      WHERE key = 'ec_crawl'`,
    [JSON.stringify(dials)],
  );
  await c.query("UPDATE public.pipeline_state SET value = value - 'backoff_until' WHERE key = 'fe_crawl'");
  await c.query(
    `DELETE FROM public.pipeline_state
      WHERE key IN ('entity_connections_rebuild_cursor', 'entity_connection_stats_progress', 'entity_connections_rebuild_written',
                    'vacuum_request:ec-vacuum-analyze', 'ec_arm_parked', 'entity_connections_window_inflight')`,
  );
}
/** 50 one-cent rows of five donors, one in each of windows 1/4/7/10/13 (cc-357's plant), +1 cent. */
async function landing(c: Client): Promise<void> {
  const r = await c.query(
    `WITH d AS (
       SELECT d.from_id
         FROM (VALUES ('00000000-0000-0000-0000-000000000000'::uuid, '10000000-0000-0000-0000-000000000000'::uuid),
                      ('30000000-0000-0000-0000-000000000000', '40000000-0000-0000-0000-000000000000'),
                      ('60000000-0000-0000-0000-000000000000', '70000000-0000-0000-0000-000000000000'),
                      ('90000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-000000000000'),
                      ('c0000000-0000-0000-0000-000000000000', 'd0000000-0000-0000-0000-000000000000')) p(lo, hi)
        CROSS JOIN LATERAL (
          SELECT s.from_id
            FROM (SELECT fr.from_id FROM public.financial_relationships fr
                   WHERE fr.relationship_type = 'donation' AND fr.from_id >= p.lo AND fr.from_id < p.hi
                   ORDER BY fr.from_id LIMIT 20000) s
           GROUP BY s.from_id HAVING count(*) >= 10
           ORDER BY s.from_id LIMIT 1) d
     ), r AS (
       SELECT x.id FROM d CROSS JOIN LATERAL (
         SELECT fr.id FROM public.financial_relationships fr
          WHERE fr.relationship_type = 'donation' AND fr.from_id = d.from_id
          ORDER BY fr.id LIMIT 10) x
     )
     UPDATE public.financial_relationships f SET amount_cents = f.amount_cents + 1 FROM r WHERE f.id = r.id`,
  );
  assert.equal(r.rowCount, 50, "50 rows of five donors");
}
/** A cycle open with every arm in `banked` banked (the cursor), started now. */
async function cursor(c: Client, banked: string[]): Promise<string> {
  return (await c.query(
    `INSERT INTO public.pipeline_state (key, value, updated_at)
     VALUES ('entity_connections_rebuild_cursor',
             jsonb_build_object('mode', 'incremental', 'cycle_started_at', clock_timestamp(), 'completed_arms', to_jsonb($1::text[])), now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
     RETURNING value->>'cycle_started_at' AS at`,
    [banked],
  )).rows[0].at;
}
const GENERIC = [
  "rebuild_entity_connections_votes", "rebuild_entity_connections_cosponsors", "rebuild_entity_connections_appointments",
  "rebuild_entity_connections_oversight", "rebuild_entity_connections_holds", "rebuild_entity_connections_gifts",
  "rebuild_entity_connections_contracts", "rebuild_entity_connections_lobbying", "rebuild_entity_connections_external",
  "rebuild_entity_connections_investigation",
];
/** Forget an arm's stored fingerprint, so its gate cannot read it unchanged (FIX-1117 fails open). */
const forget = (c: Client, arm: string) =>
  c.query("UPDATE public.pipeline_state SET value = jsonb_set(value, '{arms}', (value->'arms') - $1::text) WHERE key = 'ec_arm_source_fingerprints'", [arm]);
const probes = async (c: Client) =>
  Number((await c.query("SELECT COALESCE(sum(calls), 0) AS n FROM pg_stat_xact_user_functions WHERE funcname = 'ec_arm_source_fingerprint'")).rows[0].n);

type U = {
  status: string; next: string | null; run: number; capped: boolean; objs: string[];
  timings: Record<string, number>; md: Record<string, unknown>; notices: string[]; fp: number;
};
/** One unit: CALL the copy with p_max_units 1 and read the row it wrote (and the probes it made). */
async function unit(c: Client, notices: string[], proc: "cc383_old" | "cc383_new"): Promise<U> {
  const n0 = Number((await c.query("SELECT count(*) AS n FROM public.data_sync_log WHERE pipeline = 'entity_connections_rebuild'")).rows[0].n);
  const p0 = await probes(c);
  const k = notices.length;
  await c.query(`CALL pg_temp.${proc}('incremental', 1)`);
  const n1 = Number((await c.query("SELECT count(*) AS n FROM public.data_sync_log WHERE pipeline = 'entity_connections_rebuild'")).rows[0].n);
  assert.equal(n1, n0 + 1, `one row a unit: ${notices.slice(k).join(" | ")}`);
  const r = (await c.query(
    "SELECT status, metadata FROM public.data_sync_log WHERE pipeline = 'entity_connections_rebuild' ORDER BY completed_at DESC NULLS LAST LIMIT 1",
  )).rows[0];
  const md = r.metadata as Record<string, unknown>;
  return {
    status: r.status, next: (md["next_arm"] as string | null) ?? null, run: Number(md["units_run"] ?? 0),
    capped: md["unit_capped"] === true,
    objs: ((md["units"] as { unit: string }[] | undefined) ?? []).map((o) => o.unit),
    timings: (md["arm_timings"] as Record<string, number>) ?? {}, md, notices: notices.slice(k), fp: (await probes(c)) - p0,
  };
}
const closed = (u: U) => u.status === "complete" && u.next === null;
async function cycle(c: Client, notices: string[], proc: "cc383_old" | "cc383_new", max = 60): Promise<U[]> {
  const out: U[] = [];
  for (let i = 0; i < max; i++) {
    const u = await unit(c, notices, proc);
    out.push(u);
    if (closed(u)) return out;
  }
  assert.fail(`no close in ${max} units: ${out.map((u) => u.next).join(" → ")}`);
}
const seq = (us: U[]) => us.map((u) => `${u.status} | run ${u.run} | ${u.objs.join(", ")} | next ${u.next}`);
const isWin = (arm: string) => (o: string) => o.startsWith(`${arm} window `);

test("clone: file 1 as applied reads back its md5 and no proconfig, and the rollback restores c7d7bacc", async (t) => {
  await inTx(t, async (c, notices) => {
    // cc-435: the read-back names dispatch_one_unit's pin af6f430d…, which FIX-1521
    // moved to e5fa4a40… (20261218001000): applied at the current pins (PIN_LINEAGE).
    // G3: safe — there af6f430d… is the live dispatcher the read-back confirms, not a revert's target.
    await c.query(atCurrentPins(FILE()));
    const r = (await c.query("SELECT md5(prosrc) AS m, proconfig FROM pg_proc WHERE proname = 'run_entity_connections_rebuild' AND pronamespace = 'public'::regnamespace")).rows[0];
    assert.equal(r.m, NOW);
    assert.equal(r.proconfig, null);
    assert.ok(notices.some((n) => n.startsWith("[fix1493-1] read-back ok")), notices.join(" | "));
    await c.query(atCurrentPins(FILE()));
    assert.ok(notices.some((n) => /\[fix1493-1\] guard: run_entity_connections_rebuild is already this file's/.test(n)), "the second run is a no-op by its NOTICE");
  });
});

test("clone (a) M5: with no dial, one cycle on the new body reads the same unit sequence as the old body on the same landing", { skip: proofGate("fix1493 (a) M5") }, async (t) => {
  await inTx(t, async (c, notices) => {
    await copies(c);
    await quiet(c);
    await landing(c);
    await c.query("SAVEPOINT a");
    const old = await cycle(c, notices, "cc383_old");
    await c.query("ROLLBACK TO SAVEPOINT a");
    const neu = await cycle(c, notices, "cc383_new");
    assert.deepEqual(seq(neu), seq(old));
    assert.ok(neu.every((u) => !("unit_box_seconds" in u.md) && !("stats_hold" in u.md)), "no FIX-1493 key on a row");
    assert.deepEqual(neu.map((u) => u.fp), old.map((u) => u.fp), "the same probes, unit by unit");
    const don = neu.filter((u) => u.objs.some(isWin(DON))).length;
    const st = neu.filter((u) => u.objs.some(isWin(STATS))).length;
    assert.ok(neu.every((u) => u.objs.filter((o) => isWin(DON)(o) || isWin(STATS)(o)).length <= 1), "one window a unit");
    console.info(`[unit-box] (a) ${neu.length} units both ways: ${don} donations, ${st} stats, ${neu.length - don - st} other; probes ${neu.reduce((s, u) => s + u.fp, 0)}`);
  });
});

test("clone (b) M2: box 60 — the unit that opens the landing takes the donations windows while under the box, and the unit that finishes them starts no arm", async (t) => {
  await inTx(t, async (c, notices) => {
    await copies(c);
    await quiet(c, { unit_box_seconds: 60 });
    await landing(c);
    await forget(c, "rebuild_entity_connections_gifts");  // at least one generic arm will run
    const us: U[] = [];
    for (let i = 0; i < 16; i++) {
      const u = await unit(c, notices, "cc383_new");
      us.push(u);
      if (((u.md["arms_banked"] as string[]) ?? []).includes(DON)) break;
    }
    const last = us[us.length - 1]!;
    assert.ok(((last.md["arms_banked"] as string[]) ?? []).includes(DON), "the donations arm banked");
    assert.ok(us[0]!.objs.filter(isWin(DON)).length > 1, `the first unit took more than one window: ${us[0]!.objs.join(", ")}`);
    for (const u of us) {
      assert.equal(u.md["unit_box_seconds"], 60);
      assert.ok(u.objs.every((o) => isWin(DON)(o) || o.endsWith(" (gated)")), `donation windows only (and gate marks): ${u.objs.join(", ")}`);
      const secs = ((u.md["units"] as { unit: string; seconds: number }[]) ?? []).filter((o) => isWin(DON)(o.unit)).map((o) => Number(o.seconds));
      assert.ok(secs.slice(0, -1).reduce((s, x) => s + x, 0) < 60, "every window but the last started under the box");
    }
    assert.ok(last.next !== null && GENERIC.includes(last.next), `the finishing unit capped at a generic arm: ${last.next}`);
    assert.ok(!last.objs.some((o) => GENERIC.includes(o)), "and ran none");
    assert.equal(us.reduce((s, u) => s + u.objs.filter(isWin(DON)).length, 0), 16, "sixteen windows");
    console.info(`[unit-box] (b) box 60: windows per unit ${us.map((u) => u.objs.filter(isWin(DON)).length).join(" / ")}; the last capped at ${last.next}`);
  });
});

test("clone (c): box 0.001 — every unit takes exactly one window, the old body's sequence", async (t) => {
  await inTx(t, async (c, notices) => {
    await copies(c);
    await quiet(c, { unit_box_seconds: 0.001 });
    await landing(c);
    await c.query("SAVEPOINT c");
    const old: U[] = [];
    for (let i = 0; i < 3; i++) old.push(await unit(c, notices, "cc383_old"));
    await c.query("ROLLBACK TO SAVEPOINT c");
    const neu: U[] = [];
    for (let i = 0; i < 3; i++) neu.push(await unit(c, notices, "cc383_new"));
    assert.deepEqual(seq(neu), seq(old));
    assert.deepEqual(neu.map((u) => u.objs.filter(isWin(DON)).length), [1, 1, 1]);
    assert.ok(neu.every((u) => u.md["unit_box_seconds"] === 0.001));
  });
});

test("clone (d): box 60 — a unit that ran a generic arm reaches the stats arm and caps before window 1, as the old body does", async (t) => {
  await inTx(t, async (c, notices) => {
    await copies(c);
    await quiet(c, { unit_box_seconds: 60 });
    await cursor(c, [DON, ...GENERIC.filter((a) => a !== "rebuild_entity_connections_gifts")]);
    await forget(c, "rebuild_entity_connections_gifts");
    await forget(c, STATS);  // the stats gate cannot bank the arm unprobed-unchanged
    await c.query("SAVEPOINT d");
    const old = await unit(c, notices, "cc383_old");
    await c.query("ROLLBACK TO SAVEPOINT d");
    const neu = await unit(c, notices, "cc383_new");
    assert.deepEqual(neu.objs, ["rebuild_entity_connections_gifts"]);
    assert.equal(neu.next, `${STATS} (window 1/16)`);
    assert.ok(neu.capped);
    assert.deepEqual(seq([neu]), seq([old]));
    assert.equal(neu.fp, old.fp);
  });
});

test("clone (e) M3: the accumulator at the dial → the unit caps at the stats arm's entry with no fingerprint call, stamps the request and zeroes the total; below the dial → it probes, as today", async (t) => {
  for (const written of [50, 10]) {
    await inTx(t, async (c, notices) => {
      await copies(c);
      // no box: below the dial the unit runs window 1 and caps, so the accumulator is read as it stands
      await quiet(c, { defer_stats_probe_on_request: true, probe_wait_minutes: 15, vacuum_request_min_writes: 40 });
      const cyc = await cursor(c, [DON, ...GENERIC]);
      await forget(c, STATS);
      await c.query(
        `INSERT INTO public.pipeline_state (key, value, updated_at)
         VALUES ('entity_connections_rebuild_written', jsonb_build_object('cycle_started_at', $1::timestamptz, 'written', $2::int), now())`,
        [cyc, written],
      );
      const u = await unit(c, notices, "cc383_new");
      const req = (await c.query("SELECT value FROM public.pipeline_state WHERE key = 'vacuum_request:ec-vacuum-analyze'")).rows[0]?.value;
      const acc = (await c.query("SELECT value FROM public.pipeline_state WHERE key = 'entity_connections_rebuild_written'")).rows[0]?.value;
      if (written === 50) {
        assert.equal(u.fp, 0, "no ec_arm_source_fingerprint call in the unit");
        assert.ok(!(STATS in u.timings), `no stats arm timing: ${JSON.stringify(u.timings)}`);
        assert.ok(!u.notices.some((n) => /fingerprint/i.test(n)), u.notices.join(" | "));
        assert.equal(u.md["stats_hold"], "request");
        assert.equal(u.next, `${STATS} (window 1/16)`);
        assert.ok(u.capped);
        assert.ok(u.notices.some((n) => /UNIT CAP at the arm's entry, no probe \(this unit stamps the vacuum request; 0 unit\(s\) run\)/.test(n)));
        assert.ok(u.notices.some((n) => /vacuum requested \(ec-vacuum-analyze\) — 50 entity_connections writes this cycle >= 40/.test(n)));
        assert.equal(req?.written, 50);
        assert.equal(new Date(req?.cycle_started_at).getTime(), new Date(cyc).getTime());
        assert.equal(acc?.written, 0, "zeroed by the stamp");
      } else {
        assert.equal(u.fp, 1, "the probe ran");
        assert.ok(STATS in u.timings);
        assert.ok(!("stats_hold" in u.md));
        assert.equal(req, undefined, "nothing stamped");
        assert.equal(acc?.written, 10);
      }
    });
  }
});

/** The newest of entity_connections' last_vacuum / last_autovacuum, as M4 reads it. */
const lastVac = async (c: Client) =>
  (await c.query("SELECT GREATEST(pg_stat_get_last_vacuum_time(t), pg_stat_get_last_autovacuum_time(t)) AS v FROM (SELECT 'public.entity_connections'::regclass AS t) x")).rows[0].v as Date | null;
async function m4(c: Client, notices: string[], requestedAt: string, waitMinutes: number): Promise<U> {
  await copies(c);
  await quiet(c, { unit_box_seconds: 60, defer_stats_probe_on_request: true, probe_wait_minutes: waitMinutes, vacuum_request_min_writes: 40 });
  const cyc = await cursor(c, [DON, ...GENERIC]);
  await forget(c, STATS);
  await c.query(
    `INSERT INTO public.pipeline_state (key, value, updated_at)
     VALUES ('vacuum_request:ec-vacuum-analyze', jsonb_build_object('requested_at', $1::timestamptz, 'by', 'cc-383 test', 'cycle_started_at', $2::timestamptz, 'written', 50), now())`,
    [requestedAt, cyc],
  );
  return unit(c, notices, "cc383_new");
}

test("clone (f) M4: this cycle's request, young and unconsumed → an empty unit; requested past the wait → it goes on; after VACUUM (ANALYZE) → it probes and takes windows", { skip: proofGate("fix1493 (f) M4") }, async (t) => {
  const c0 = await clone(t);
  if (!c0) return;
  let t1 = "";
  try {
    // f1 — requested now: after any vacuum of the table, inside the 15 minutes
    await inTx(t, async (c, notices) => {
      t1 = (await c.query("SELECT clock_timestamp()::text AS at")).rows[0].at;
      const u = await m4(c, notices, t1, 15);
      assert.equal(u.md["stats_hold"], "wait");
      assert.equal(u.fp, 0, "no probe");
      assert.equal(u.run, 0);
      assert.deepEqual(u.objs, []);
      assert.ok(u.capped);
      assert.equal(u.next, `${STATS} (window 1/16)`);
      assert.ok(u.notices.some((n) => /UNIT CAP at the arm's entry, no probe \(waiting for the requested vacuum; 0 unit\(s\) run\)/.test(n)));
      assert.ok(!u.notices.some((n) => /vacuum requested/.test(n)), "no second stamp");
    });
    // f3 — the wait has passed with no vacuum since the request
    await inTx(t, async (c, notices) => {
      const lv = await lastVac(c);
      const literal = lv === null || lv.getTime() < Date.now() - 17 * 60_000;
      // a vacuum inside the last 16 minutes would consume a 16-minute-old request: scale the case down instead
      const at = (await c.query(`SELECT (clock_timestamp() - interval '${literal ? "16 minutes" : "4 seconds"}')::text AS at`)).rows[0].at;
      if (!literal) t.diagnostic(`f3 scaled: the clone's last vacuum ${lv?.toISOString()} is inside 16 minutes — requested 4 s back, wait 0.05 min`);
      const u = await m4(c, notices, at, literal ? 15 : 0.05);
      assert.ok(lv === null || lv.getTime() < new Date(at).getTime(), "unconsumed");
      assert.ok(!("stats_hold" in u.md), JSON.stringify(u.md["stats_hold"]));
      assert.equal(u.fp, 1, "it probed");
      assert.ok(u.objs.some(isWin(STATS)), `it took windows: ${u.objs.join(", ")}`);
    });
    // f2 — the requested vacuum ran
    await c0.query("VACUUM (ANALYZE) public.entity_connections");
    await inTx(t, async (c, notices) => {
      const lv = await lastVac(c);
      assert.ok(lv !== null && lv.getTime() > new Date(t1).getTime(), "vacuumed after the request");
      const u = await m4(c, notices, t1, 15);
      assert.ok(!("stats_hold" in u.md));
      assert.equal(u.fp, 1, "it probed");
      const w = u.objs.filter(isWin(STATS)).length;
      assert.ok(w >= 1, `it took windows: ${u.objs.join(", ")}`);
      console.info(`[unit-box] (f) after the vacuum: the probe, then ${w} stats window(s) in one boxed unit`);
    });
  } finally {
    await c0.end();
  }
});

test("clone (g): a backoff tripped inside a boxed unit ends the unit at that window", async (t) => {
  await inTx(t, async (c, notices) => {
    await copies(c);
    await quiet(c, { unit_box_seconds: 60, backoff_abs_seconds: 0 });
    await landing(c);
    const u = await unit(c, notices, "cc383_new");
    assert.deepEqual(u.objs, [`${DON} window 1/16`]);
    assert.equal(u.md["backoff_tripped"], true);
    assert.ok(u.capped);
    assert.equal(u.next, `${DON} (window 2/16)`);
  });
});
