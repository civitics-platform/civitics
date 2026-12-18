/**
 * cc-357, cc-362 — file 3 of 3, a migration since cc-360 (written in
 * supabase/held/; cc-360 moved all three), and the four reverts (scripts/):
 *   20261203004000_fix1484_3_crawl_dials_on.sql            (D6 and E4: five ec_crawl keys, ec-crawl's
 *                                           rule 25 → 4 minutes, two yield_to appends)
 *   fix1484-revert-pace.sql                 (pace_factor 0, ec-crawl back to 25 minutes)
 *   fix1484-revert-crawl-dials.sql          (file 3 whole, and E2's two pipeline_state rows)
 *   fix1484-revert-crawl-bodies.sql         (file 2's two bodies → 9c1c1efb… / 3315486c…)
 *   fix1484-revert-dispatch-one-unit.sql    (file 1 → d0f5bf5b…)
 *
 * Runs via:  tsx --test src/__tests__/fix1484-crawl-dials.test.ts
 *
 * Text (no DB): file 3 writes only its five keys (cc-362 E4 added
 * vacuum_request_min_writes 10000), one rule matched on its old text and two
 * arrays matched on theirs; each UPDATE names its job (check:job-registry's
 * UPDATED rule reads them once file 3 is a migration); its guard names the
 * rebuilt bodies' md5s, never cc-357's interim ones.
 * Clone (CIVITICS_CLONE_TESTS=1), each inside BEGIN … ROLLBACK, on a clone that
 * carries the three files since cc-360 (the cases that need the old bodies run
 * the four reverts first, inside the same transaction, on a raw client): file 3 refuses
 * on the old bodies, naming the new md5s; files 1 → 2 → 3, then the pace revert
 * alone leaves the other four keys and both yield_to arrays; the bodies revert
 * refuses under the 4-minute rule; the dials revert removes the five keys and
 * deletes E2's two rows; each revert in order restores its md5 or rows and
 * reads back.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const HELD = path.join(ROOT, "supabase", "held");
const SCRIPTS = path.join(ROOT, "scripts");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

function one(dir: string, suffix: string): string {
  const hits = fs.readdirSync(dir).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix} in ${dir}, found ${hits.join(", ") || "none"}`);
  return read(path.join(dir, hits[0] as string));
}
const F1 = () => one(MIGRATIONS, "_1_dispatch_one_unit_vacuum_request_fix1367.sql");
const F2 = () => one(MIGRATIONS, "_2_crawl_bodies_waiver_pace_one_probe.sql");
const F3 = () => one(MIGRATIONS, "_3_crawl_dials_on.sql");
const R_PACE = () => one(SCRIPTS, "-revert-pace.sql");
const R_DIALS = () => one(SCRIPTS, "-revert-crawl-dials.sql");
const R_BODIES = () => one(SCRIPTS, "-revert-crawl-bodies.sql");
// cc-431: by its whole name — FIX-1521's scripts/fix1521-revert-dispatch-one-unit.sql shares the suffix
const R_DISP = () => one(SCRIPTS, "fix1484-revert-dispatch-one-unit.sql");

const OLD = { d: "d0f5bf5b59120716ab15e73c805435d2", g: "9c1c1efbb53d3a20dc1c98730470e956", r: "3315486c187ce91ae80a33837b72dbc8" };
const NEW = { d: "af6f430d6bfe9805eed5a14e2ca837fa", g: "449f0739f88bc3906336600d23959c3e", r: "c7d7bacc253e50a7e18e4b33fc7bb6aa" };
const INTERIM = { d: "43a69b363145cd14f78319391af16e02", r: "d8e7609d0a1ff2e0301a482c7517e19c" };  // cc-357's builds: never accepted
const DIALS = { pace_factor: 10, pace_min_minutes: 4, pace_max_minutes: 25, waive_cooldown_on_landing: true, vacuum_request_min_writes: 10000 };
const E2_ROWS = ["entity_connections_rebuild_written", "vacuum_request:ec-vacuum-analyze"];
const YOLD = ["rule-taggers-daily", "refresh-derived-mvs-daily"];
const YNEW = [...YOLD, "refresh-derived-mvs-weekly"];

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("file 3: five keys merged, one rule and two arrays each matched on its old value, the three new md5s guarded and cc-357's interim ones named nowhere", () => {
  const sql = F3();
  const code = stripComments(sql);
  assert.ok(sql.includes(`c_dials CONSTANT jsonb := '${JSON.stringify(DIALS).replace(/,/g, ", ").replace(/:/g, ": ")}';`), "the five dials");
  assert.equal(code.split("c_dials CONSTANT jsonb := ").length - 1, 2, "the write and the read-back carry the same five");
  for (const m of Object.values(NEW)) assert.ok(code.includes(`'${m}'`), m);
  for (const m of Object.values(INTERIM)) assert.ok(!sql.includes(m), `cc-357's ${m}`);
  const ups = [...code.matchAll(/UPDATE public\.(\w+)([\s\S]*?);/g)].map((m) => ({ table: m[1], stmt: m[2]! }));
  assert.deepEqual(ups.map((u) => u.table), ["pipeline_state", "job_registry", "job_registry", "job_registry"]);
  assert.match(ups[0]!.stmt, /SET value = value \|\| c_dials, updated_at = now\(\)\s+WHERE key = 'ec_crawl' AND NOT \(value @> c_dials\)/);
  assert.match(ups[1]!.stmt, /SET deadline_rule = 'stale_after 4 minutes',\s+updated_at {4}= now\(\)\s+WHERE job = 'ec-crawl'\s+AND deadline_rule = 'stale_after 25 minutes'/);
  for (const [k, job] of [[2, "ec-crawl"], [3, "fe-crawl"]] as const) {
    assert.match(ups[k]!.stmt, new RegExp(`SET yield_to {3}= '\\{${YNEW.join(",")}\\}'::text\\[\\],[\\s\\S]*WHERE job = '${job}'\\s+AND yield_to = '\\{${YOLD.join(",")}\\}'::text\\[\\]`));
  }
  assert.doesNotMatch(code.replace(/'(?:[^']|'')*'/g, "''"), /\bINSERT\b|\bDELETE\b|\bTRUNCATE\b|\bDROP\b|CREATE OR REPLACE|platform_dials|\bnote\b\s*=/i);
  assert.match(sql, /A MIGRATION SINCE cc-360\. Written by cc-357 as\n-- supabase\/held\/fix1484_3_/);
  assert.doesNotMatch(sql, /NOT A MIGRATION YET/);
});

test("cc-360: the three files are migrations, 1 → 2 → 3 at consecutive versions above 20261203001000, and supabase/held holds no copy", () => {
  const names = fs.readdirSync(MIGRATIONS).filter((f) => /_fix1484_[123]_/.test(f)).sort();
  assert.deepEqual(names, [
    "20261203002000_fix1484_1_dispatch_one_unit_vacuum_request_fix1367.sql",
    "20261203003000_fix1484_2_crawl_bodies_waiver_pace_one_probe.sql",
    "20261203004000_fix1484_3_crawl_dials_on.sql",
  ]);
  const held = fs.existsSync(HELD) ? fs.readdirSync(HELD).filter((f) => f.includes("fix1484")) : [];
  assert.deepEqual(held, [], "supabase/held/ holds no copy");
});

test("the reverts: pace touches pace_factor and the rule only; dials removes the five keys and the waiver key, deletes E2's two rows and restores both arrays; each reads back", () => {
  const pace = stripComments(R_PACE());
  assert.deepEqual([...pace.matchAll(/UPDATE public\.(\w+)/g)].map((m) => m[1]), ["pipeline_state", "job_registry"]);
  assert.match(pace, /SET value = value \|\| '\{"pace_factor": 0\}'::jsonb/);
  assert.match(pace, /WHERE job = 'ec-crawl'\s+AND deadline_rule = 'stale_after 4 minutes'/);
  assert.doesNotMatch(pace, /yield_to|pace_min_minutes|pace_max_minutes|waive_cooldown_on_landing|vacuum_request/);
  assert.match(R_PACE(), /prod: {2}node scripts\/db-query\.mjs --prod --call --yes-i-mean-prod --file scripts\/fix\w+-revert-pace\.sql/);
  const dials = stripComments(R_DIALS());
  assert.match(dials, /ARRAY\['pace_factor', 'pace_min_minutes', 'pace_max_minutes',\s+'waive_cooldown_on_landing', 'vacuum_request_min_writes', 'cooldown_waived_close'\]/);
  assert.match(dials, /c_rows CONSTANT text\[\] := ARRAY\['entity_connections_rebuild_written', 'vacuum_request:ec-vacuum-analyze'\];[\s\S]*DELETE FROM public\.pipeline_state WHERE key = ANY \(c_rows\);/);
  for (const job of ["ec-crawl", "fe-crawl"]) {
    assert.match(dials, new RegExp(`SET yield_to {3}= '\\{${YOLD.join(",")}\\}'::text\\[\\],[\\s\\S]*?WHERE job = '${job}'\\s+AND yield_to = '\\{${YNEW.join(",")}\\}'::text\\[\\]`));
  }
  for (const r of [R_PACE(), R_DIALS(), R_BODIES(), R_DISP()]) assert.match(r, /read-back (failed|ok)/);
});

/** A routine's prosrc: the LAST definition of `head` in the text, between its dollar quotes. */
function prosrc(src: string, head: string): string {
  const i = src.lastIndexOf(head);
  assert.notEqual(i, -1, `${head} is defined`);
  const m = src.slice(i).match(/AS (\$\w*\$)([\s\S]*?)\1/);
  assert.ok(m, "no dollar-quoted body");
  return m[2] as string;
}

test("the body reverts are the live definers' bodies verbatim, each guarded on the rebuilt held body or the old one, never cc-357's interim; the bodies revert refuses under the 4-minute rule", () => {
  const D = "CREATE OR REPLACE FUNCTION public.dispatch_one_unit";
  const G = "CREATE OR REPLACE FUNCTION public.crawl_gate(";
  const P = "CREATE OR REPLACE PROCEDURE public.run_entity_connections_rebuild(";
  const mig = (suffix: string) => one(path.join(ROOT, "supabase", "migrations"), suffix);
  assert.equal(prosrc(R_DISP(), D), prosrc(mig("_fix1454_fix1455_gha_one_row_reap_and_crs_walker_row.sql"), D), "dispatch_one_unit = FIX-1454's");
  assert.equal(prosrc(R_BODIES(), G), prosrc(mig("_fix1124_crawl_yield_to_peers.sql"), G), "crawl_gate = 20261004075000's");
  assert.equal(prosrc(R_BODIES(), P), prosrc(mig("_fix1336_n2_nightly_start_blackout_retired_yield_next_due.sql"), P), "the procedure = 20261023000000's");
  assert.ok(R_DISP().includes(`IF v_d IS DISTINCT FROM '${NEW.d}' AND v_d IS DISTINCT FROM '${OLD.d}' THEN`));
  assert.ok(R_DISP().includes(`IF v_d IS DISTINCT FROM '${OLD.d}' THEN`), "its read-back");
  for (const [a, b] of [[NEW.g, OLD.g], [NEW.r, OLD.r]]) assert.ok(R_BODIES().includes(`IS DISTINCT FROM '${a}' AND `) && R_BODIES().includes(`IS DISTINCT FROM '${b}' THEN`), `${a} / ${b}`);
  for (const r of [R_DISP(), R_BODIES()]) for (const m of Object.values(INTERIM)) assert.ok(!r.includes(m), `cc-357's ${m}`);
  assert.match(R_BODIES(), /IF v_rule = 'stale_after 4 minutes' THEN\s+RAISE EXCEPTION/);
  assert.match(R_DISP(), /The LAST of the four\n-- reverts \(pace → dials → bodies → dispatcher\)/);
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
const md5s = async (c: Client) => {
  const r = (await c.query(
    "SELECT proname, md5(prosrc) AS m FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('dispatch_one_unit', 'crawl_gate', 'run_entity_connections_rebuild')",
  )).rows as Array<{ proname: string; m: string }>;
  const by = Object.fromEntries(r.map((x) => [x.proname, x.m]));
  return { d: by["dispatch_one_unit"], g: by["crawl_gate"], r: by["run_entity_connections_rebuild"] };
};
const state = async (c: Client) => {
  const cfg = (await c.query("SELECT value FROM public.pipeline_state WHERE key = 'ec_crawl'")).rows[0].value as Record<string, unknown>;
  const reg = (await c.query("SELECT job, deadline_rule, yield_to FROM public.job_registry WHERE job IN ('ec-crawl', 'fe-crawl') ORDER BY job")).rows as Array<{ job: string; deadline_rule: string; yield_to: string[] }>;
  return { cfg, reg };
};
/**
 * cc-360: the clone carries files 1–3 since their move. These cases were written
 * against the old bodies, so each first puts the pre-push clone back inside its
 * own transaction: the four reverts in order, on this raw client (never through
 * withCurrentPins(): PIN_LINEAGE would rewrite file 1's guard and the dispatcher
 * revert's target d0f5bf5b… to af6f430d…, G3). Their NOTICEs are cleared, so a
 * case's own read-back checks count only its own reverts.
 * cc-384: the clone also carries FIX-1493's two files (20261208002000 / 003000),
 * whose body (9f795bfc…) the bodies revert does not admit, so FIX-1493's dials
 * and body reverts run first and put c7d7bacc… (NEW.r) back.
 * cc-435: the clone also carries FIX-1521's two files (20261218001000 / 002000),
 * whose dispatch_one_unit (e5fa4a40…) the dispatcher revert does not admit, so
 * FIX-1521's two reverts run before FIX-1493's, the row then the body, and put
 * af6f430d… (NEW.d) back. Raw client, as above (G3: PIN_LINEAGE would rewrite
 * their target af6f430d… to e5fa4a40…).
 */
const R_FIX1493 = "9f795bfc94c13afdf67f2ad624f5b4f8";
const D_FIX1521 = "e5fa4a400dffff3b0eb0a0a4c63d68b7";
async function toOld(c: Client, notices: string[]): Promise<void> {
  assert.deepEqual(await md5s(c), { ...NEW, d: D_FIX1521, r: R_FIX1493 },
    "the clone carries the three files (cc-360), FIX-1493's body (cc-384) and FIX-1521's (cc-435)");
  for (const f of ["fix1521-revert-odr-row.sql", "fix1521-revert-dispatch-one-unit.sql"]) await c.query(read(path.join(SCRIPTS, f)));
  assert.deepEqual(await md5s(c), { ...NEW, r: R_FIX1493 }, "FIX-1521's reverts put FIX-1484 file 1's body back");
  for (const f of ["fix1493-revert-dials.sql", "fix1493-revert-body.sql"]) await c.query(read(path.join(SCRIPTS, f)));
  assert.deepEqual(await md5s(c), NEW, "FIX-1493's reverts put FIX-1484 file 2's body back");
  for (const f of [R_PACE(), R_DIALS(), R_BODIES(), R_DISP()]) await c.query(f);
  assert.deepEqual(await md5s(c), OLD, "the four reverts put the old bodies back");
  notices.length = 0;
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

test("clone: file 3 refuses on the old bodies, naming the new md5s, and writes nothing", async (t) => {
  await inTx(t, async (c, notices) => {
    await toOld(c, notices);  // cc-360
    assert.deepEqual(await md5s(c), OLD, "the old bodies");
    const before = await state(c);
    await refuses(c, F3(), new RegExp(`the new bodies are not live .*expected ${NEW.d} / ${NEW.g} / ${NEW.r}`));
    assert.deepEqual(await state(c), before);
  });
});

test("clone: files 1 → 2 → 3 (each twice), then the four reverts in order, each restoring its md5 or rows; the pace revert alone leaves the other keys and both arrays; the dials revert deletes E2's rows", async (t) => {
  await inTx(t, async (c, notices) => {
    await toOld(c, notices);  // cc-360: from the pre-push clone, as cc-362 wrote it
    const before = await state(c);
    for (const f of [F1(), F1(), F2(), F2(), F3(), F3()]) await c.query(f);
    assert.ok(notices.some((n) => /\[fix\w+-1\] guard: dispatch_one_unit is already this file's body/.test(n)), "file 1's second run is a no-op by its NOTICE");
    assert.ok(notices.some((n) => /\[fix\w+-2\] guard: both bodies are already this file's/.test(n)), "file 2's");
    assert.ok(notices.some((n) => /\[fix\w+-3\] ec-crawl already stale_after 4 minutes — 0 rows/.test(n)), "file 3's");
    assert.deepEqual(await md5s(c), NEW);
    const on = await state(c);
    for (const [k, v] of Object.entries(DIALS)) assert.deepEqual(on.cfg[k], v, k);
    assert.equal(on.cfg["vacuum_request_min_writes"], 10000);
    assert.deepEqual(on.reg.map((r) => [r.job, r.deadline_rule, r.yield_to]), [["ec-crawl", "stale_after 4 minutes", YNEW], ["fe-crawl", before.reg[1]!.deadline_rule, YNEW]]);

    await refuses(c, R_BODIES(), /ec-crawl reads stale_after 4 minutes — run scripts\/fix\w+-revert-pace\.sql first/);

    await c.query(R_PACE());
    const pace = await state(c);
    assert.equal(pace.cfg["pace_factor"], 0);
    for (const k of ["pace_min_minutes", "pace_max_minutes", "waive_cooldown_on_landing", "vacuum_request_min_writes"] as const) assert.deepEqual(pace.cfg[k], DIALS[k], `${k} stays`);
    assert.deepEqual(pace.reg.map((r) => [r.job, r.deadline_rule, r.yield_to]), [["ec-crawl", "stale_after 25 minutes", YNEW], ["fe-crawl", before.reg[1]!.deadline_rule, YNEW]]);
    assert.deepEqual(await md5s(c), NEW, "the pace revert moves no body");

    await c.query(`UPDATE public.pipeline_state SET value = value || jsonb_build_object('cooldown_waived_close', clock_timestamp()) WHERE key = 'ec_crawl'`);
    // E2's two rows, as the crawl writes them
    await c.query(
      `INSERT INTO public.pipeline_state (key, value, updated_at)
       VALUES ('entity_connections_rebuild_written', jsonb_build_object('cycle_started_at', clock_timestamp(), 'written', 7), now()),
              ('vacuum_request:ec-vacuum-analyze', jsonb_build_object('requested_at', clock_timestamp(), 'by', 'cc-362 dials test', 'cycle_started_at', clock_timestamp(), 'written', 12345), now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    );
    await c.query(R_DIALS());
    await c.query(R_DIALS());
    const left = (await c.query("SELECT array_agg(key ORDER BY key) AS k FROM public.pipeline_state WHERE key = ANY ($1::text[])", [E2_ROWS])).rows[0].k;
    assert.equal(left, null, `E2's rows deleted: ${left}`);
    const dials = await state(c);
    assert.deepEqual(dials.reg, before.reg, "both rows as they were");
    for (const k of [...Object.keys(DIALS), "cooldown_waived_close"]) assert.equal(k in dials.cfg, false, `${k} removed`);
    assert.deepEqual(dials.cfg, Object.fromEntries(Object.entries(before.cfg).filter(([k]) => !["cooldown_waived_close"].includes(k))), "ec_crawl as it was");

    await c.query(R_BODIES());
    assert.deepEqual(await md5s(c), { d: NEW.d, g: OLD.g, r: OLD.r });
    await c.query(R_DISP());
    assert.deepEqual(await md5s(c), OLD);
    for (const tag of ["revert-pace", "revert-crawl-dials", "revert-crawl-bodies", "revert-dispatch-one-unit"]) {
      assert.ok(notices.some((n) => new RegExp(`\\[fix\\w+-${tag}\\] read-back ok`).test(n)), `${tag} read back`);
    }
  });
});
