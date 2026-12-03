/**
 * cc-357 — HELD file 2 of 3 (supabase/held/, not a migration yet; cc-360 moves it):
 *   fix1484_2_crawl_bodies_waiver_pace_one_probe.sql   (D1, D3, D7)
 *
 * Runs via:  tsx --test src/__tests__/fix1484-crawl-pace.test.ts
 *
 * Text (no DB, run in CI): each body is its live definer's plus ONLY its hunks
 * (a line diff, printed): crawl_gate (20261004075000) one line changed and 14
 * added; run_entity_connections_rebuild (20261023000000) the D7 probe block, the
 * gate's v_fp_prev read, and the terminal transaction's D1 / D3. D4 and D2 (ii)
 * are absent: cc-357's read 6 stopped them.
 * Clone (CIVITICS_CLONE_TESTS=1), each inside BEGIN … ROLLBACK with the held
 * file applied inside it: crawl_gate on one fixture (no open cycle, a close 10
 * minutes ago, a 360-minute minimum) — the waiver equal to the last close →
 * today's `run` / `clear` object; unequal, absent, unreadable, or the dial false
 * / absent → `cycle_cooldown`, as the old body returns it; fe_crawl unchanged.
 * The procedure COMMITs, so its D1 / D3 / D7 run in cc-357's clone rehearsal,
 * not in a transaction here.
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
const HELD = path.join(ROOT, "supabase", "held");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

function one(dir: string, suffix: string): string {
  const hits = fs.readdirSync(dir).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix} in ${dir}, found ${hits.join(", ") || "none"}`);
  return read(path.join(dir, hits[0] as string));
}
const FILE = () => one(HELD, "_2_crawl_bodies_waiver_pace_one_probe.sql");
const GATE_BASE = () => one(MIGRATIONS, "_fix1124_crawl_yield_to_peers.sql");
const PROC_BASE = () => one(MIGRATIONS, "_fix1336_n2_nightly_start_blackout_retired_yield_next_due.sql");

const G_WAS = "9c1c1efbb53d3a20dc1c98730470e956";
const G_NOW = "449f0739f88bc3906336600d23959c3e";
const R_WAS = "3315486c187ce91ae80a33837b72dbc8";
const R_NOW = "d8e7609d0a1ff2e0301a482c7517e19c";
const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");

/** A routine's prosrc: the LAST definition of `head` in the text, between its dollar quotes. */
function prosrc(src: string, head: string): string {
  const i = src.lastIndexOf(head);
  assert.notEqual(i, -1, `${head} is defined`);
  const m = src.slice(i).match(/AS (\$\w*\$)([\s\S]*?)\1/);
  assert.ok(m, "no dollar-quoted body");
  return m[2] as string;
}
const GATE = "CREATE OR REPLACE FUNCTION public.crawl_gate(";
const PROC = "CREATE OR REPLACE PROCEDURE public.run_entity_connections_rebuild(";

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
const summary = (hs: Hunk[]) => hs.map((h) => `+${h.at}(${h.removed.length}/${h.added.length})`).join(" ");

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("crawl_gate: the live body plus ONLY D1 (ii) — one line changed, 14 added — hashing to the read-back's pin", () => {
  const was = prosrc(GATE_BASE(), GATE);
  const now = prosrc(FILE(), GATE);
  assert.equal(md5(was), G_WAS, "20261004075000 is the live definer");
  assert.equal(md5(now), G_NOW);
  const hs = hunks(was, now);
  assert.deepEqual(hs.flatMap((h) => h.removed).map((l) => l.trim()), ["IF v_age_min < v_min_gap THEN"]);
  const added = hs.flatMap((h) => h.added);
  assert.equal(added.length, 14);
  for (const line of [
    "v_waived     timestamptz;  -- cc-357 D1 (ii): ec_crawl.cooldown_waived_close",
    "IF v_cfg->>'waive_cooldown_on_landing' = 'true' AND v_cfg ? 'cooldown_waived_close' THEN",
    "v_waived := (v_cfg->>'cooldown_waived_close')::timestamptz;",
    "IF v_age_min < v_min_gap AND v_waived IS DISTINCT FROM v_last_close THEN",
  ]) {
    assert.equal(now.split(line).length - 1, 1, `once: ${line}`);
  }
  assert.match(now, /RETURN jsonb_build_object\('run', true, 'reason', 'clear'\);\nEND;\n$/, "the waived branch returns today's object");
  console.info(`[crawl-pace] crawl_gate ${was.split("\n").length} → ${now.split("\n").length} lines; −${hs.flatMap((h) => h.removed).length} +${added.length}; ${summary(hs)}`);
});

test("run_entity_connections_rebuild: the live body plus ONLY D7 and the terminal D1 / D3 — 13 lines changed, 87 added; no D4, no D2 (ii)", () => {
  const was = prosrc(PROC_BASE(), PROC);
  const now = prosrc(FILE(), PROC);
  assert.equal(md5(was), R_WAS, "20261023000000 is the live definer");
  assert.equal(md5(now), R_NOW);
  const hs = hunks(was, now);
  const removed = hs.flatMap((h) => h.removed);
  const added = hs.flatMap((h) => h.added);
  assert.equal(removed.length, 13);
  assert.equal(added.length, 87);
  // the removed lines are the probe block (re-indented inside D7's ELSE) and the v_fp_prev test
  const probe = removed.slice(0, 11).map((l) => l.trim());
  assert.deepEqual(probe, [
    "BEGIN", "v_stats_fp := public.ec_arm_source_fingerprint(c_stats_arm);", "EXCEPTION", "WHEN query_canceled THEN",
    "v_canceled := format('%s source fingerprint: %s', c_stats_arm, SQLERRM);", "v_next_arm := c_stats_arm;",
    "RAISE WARNING '  [ec-stats] fingerprint probe CANCELED: %', SQLERRM;", "WHEN OTHERS THEN",
    "RAISE WARNING '  [ec-stats] fingerprint probe FAILED (%) — running the arm', SQLERRM;", "v_stats_fp := NULL;", "END;",
  ]);
  assert.deepEqual(removed.slice(11).map((l) => l.trim()), [
    "IF v_canceled IS NULL AND v_stats_fp IS NOT NULL THEN",
    "WHERE v_cycle_closed AND l.id = v_log_id AND l.status = 'complete' AND c.gap > 0;",
  ]);
  // every removed line comes back (re-indented, or with the hunk's clause)
  for (const l of removed.slice(0, 11)) assert.ok(added.some((a) => a.trim() === l.trim()), `re-indented: ${l.trim()}`);
  const code = stripComments(now);
  assert.doesNotMatch(code, /pg_stat_get_xact|vacuum_request|entity_connections_rebuild_written|'written'/, "D4 and D2 (ii) are not built");
  assert.equal(code.split("public.ec_arm_source_fingerprint(c_stats_arm)").length - 1, 1, "one probe call site");
  assert.match(code, /IF v_canceled IS NULL AND v_stats_fp IS NOT NULL AND NOT v_stats_resume THEN/);
  assert.ok(!/\bSET\b[^;\n]*=/.test(PROC_BASE().slice(PROC_BASE().lastIndexOf(PROC)).split("AS $procedure$")[0]!), "the live header carries no SET");
  console.info(`[crawl-pace] run_entity_connections_rebuild ${was.split("\n").length} → ${now.split("\n").length} lines; −${removed.length} +${added.length}; ${summary(hs)}`);
});

test("D1 (i) and D3 sit in the terminal transaction, after the terminal UPDATE, each in its own subtransaction; the FIX-1330 UPDATE gains only AND NOT v_waived", () => {
  const now = stripComments(prosrc(FILE(), PROC));
  const term = now.slice(now.indexOf("UPDATE public.data_sync_log\n  SET status        = CASE"));
  const i1 = term.indexOf("v_cfg->>'waive_cooldown_on_landing' = 'true'");
  const i2 = term.indexOf("AND NOT v_waived;");
  const i3 = term.indexOf("(v_cfg->>'pace_factor')::numeric > 0");
  assert.ok(i1 > 0 && i2 > i1 && i3 > i2, "D1 → the next-due UPDATE → D3");
  assert.ok(!/\bCOMMIT\b/.test(term.slice(0, term.indexOf("RAISE NOTICE '[rebuild] % in mode=%"))), "no COMMIT between the terminal row and the end");
  // D1: prepare's own target expression, read-only
  assert.match(term, /SELECT MAX\(fr\.updated_at\) INTO v_new_target\s+FROM public\.financial_relationships fr\s+WHERE fr\.relationship_type IN \('donation', 'ie_support', 'ie_oppose'\);\s+v_new_target := LEAST\(COALESCE\(v_new_target, public\.fr_watermark_horizon\(\)\), public\.fr_watermark_horizon\(\)\);/);
  assert.match(term, /SET value = ps\.value \|\| jsonb_build_object\('cooldown_waived_close', l\.completed_at\)/);
  // D3: a crawl unit that does not close; terminal instant + factor x wall, bounded
  assert.match(term, /IF v_crawl AND NOT v_cycle_closed AND \(v_cfg->>'pace_factor'\)::numeric > 0 THEN/);
  assert.match(term, /l\.completed_at \+ make_interval\(secs => LEAST\(GREATEST\(\s+\(v_cfg->>'pace_factor'\)::numeric \* EXTRACT\(epoch FROM \(l\.completed_at - l\.started_at\)\),\s+\(v_cfg->>'pace_min_minutes'\)::numeric \* 60\),\s+\(v_cfg->>'pace_max_minutes'\)::numeric \* 60\)::double precision\)\)/);
  assert.match(term, /WHERE l\.id = v_log_id AND l\.status IN \('complete', 'partial'\);/);
  assert.equal(term.split("EXCEPTION WHEN OTHERS THEN").length - 1, 2, "two subtransactions; a failure leaves the terminal row");
});

test("the guard admits each body's live md5 or its new one; the read-back pins both and refuses a SET on the procedure", () => {
  const sql = FILE();
  const guard = sql.slice(0, sql.indexOf(GATE));
  for (const [a, b] of [[G_WAS, G_NOW], [R_WAS, R_NOW]]) assert.ok(guard.includes(`IS DISTINCT FROM '${a}' AND `) && guard.includes(`IS DISTINCT FROM '${b}' THEN`), `${a} / ${b}`);
  assert.match(guard, /NOT A MIGRATION YET\. HELD in supabase\/held\/ by cc-357/);
  const rb = sql.slice(sql.lastIndexOf("DO $$"));
  assert.ok(rb.includes(`IS DISTINCT FROM '${G_NOW}'`) && rb.includes(`IS DISTINCT FROM '${R_NOW}'`));
  assert.match(rb, /carries a SET clause %L — it COMMITs/);
});

// ---------------------------------------------------------------------------
// Clone — crawl_gate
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
 * One rolled-back transaction, the registry's table lock FIRST (r9's reason):
 * it serializes these cases with fix1484-crawl-dials and the dispatcher suites,
 * which take ec_crawl's row and crawl_gate's pg_proc row in the other order.
 */
async function inTx(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>): Promise<void> {
  const c = await clone(t);
  if (!c) return;
  try {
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

/**
 * No open cycle, no backoff, no peers, no blackout, a 360-minute minimum, and
 * the newest complete entity_connections_rebuild row closed 10 minutes ago.
 * `waiver`: 'equal' (that close), 'earlier' (one second before it), 'garbage',
 * or absent; `dial`: true / false / absent. Returns the close.
 */
async function fixture(c: Client, o: { waiver?: "equal" | "earlier" | "garbage"; dial?: boolean }): Promise<string> {
  await c.query("DELETE FROM public.pipeline_state WHERE key = 'entity_connections_rebuild_cursor'");
  const close = (await c.query(
    `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at, metadata)
     VALUES ('entity_connections_rebuild', 'complete', clock_timestamp() - interval '11 minutes', clock_timestamp() - interval '10 minutes', '{"cc357": true}')
     RETURNING completed_at::text AS at`,
  )).rows[0].at as string;  // text: a JS Date would drop the microseconds the gate compares
  await c.query("DELETE FROM public.data_sync_log WHERE pipeline = 'entity_connections_rebuild' AND status = 'complete' AND completed_at > $1::timestamptz", [close]);
  const cfg: Record<string, unknown> = { backoff_until: null, yield_to: [], blackout: [], min_cycle_interval_minutes: 360 };
  if (o.dial !== undefined) cfg["waive_cooldown_on_landing"] = o.dial;
  await c.query(
    `UPDATE public.pipeline_state
        SET value = (value - 'waive_cooldown_on_landing' - 'cooldown_waived_close') || $1::jsonb
                    || CASE $2::text
                         WHEN 'equal'   THEN jsonb_build_object('cooldown_waived_close', $3::timestamptz)
                         WHEN 'earlier' THEN jsonb_build_object('cooldown_waived_close', $3::timestamptz - interval '1 second')
                         WHEN 'garbage' THEN jsonb_build_object('cooldown_waived_close', 'not-an-instant')
                         ELSE '{}'::jsonb END
      WHERE key = 'ec_crawl'`,
    [JSON.stringify(cfg), o.waiver ?? null, close],
  );
  await c.query("UPDATE public.pipeline_state SET value = value || '{\"backoff_until\": null}'::jsonb WHERE key = 'fe_crawl'");
  return close;
}
const ecGate = async (c: Client) => (await c.query("SELECT public.ec_crawl_gate() AS g")).rows[0].g as Record<string, unknown>;
const feGate = async (c: Client) => (await c.query("SELECT public.crawl_gate('fe_crawl', NULL, NULL, 'ec_crawl') AS g")).rows[0].g as Record<string, unknown>;
const gmd5 = async (c: Client) => (await c.query("SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'crawl_gate' AND pronamespace = 'public'::regnamespace")).rows[0].m;

test("clone: the waiver equal to the last close → run / clear, exactly today's object; the old body refuses the same fixture", async (t) => {
  await inTx(t, async (c) => {
    await fixture(c, { waiver: "equal", dial: true });
    assert.equal(await gmd5(c), G_WAS, "the clone's live crawl_gate");
    const old = await ecGate(c);
    assert.equal(old["reason"], "cycle_cooldown", JSON.stringify(old));
    await c.query(FILE());
    assert.equal(await gmd5(c), G_NOW);
    assert.deepEqual(await ecGate(c), { run: true, reason: "clear" });
  });
});

test("clone: unequal, absent, unreadable, or the dial false / absent → cycle_cooldown, as the old body returns it; fe_crawl unchanged", async (t) => {
  for (const o of [
    { waiver: "earlier", dial: true }, { dial: true }, { waiver: "garbage", dial: true },
    { waiver: "equal", dial: false }, { waiver: "equal" },
  ] as const) {
    await inTx(t, async (c) => {
      await fixture(c, o);
      await c.query("SAVEPOINT old");
      const old = await ecGate(c);
      const oldFe = await feGate(c);
      await c.query("ROLLBACK TO SAVEPOINT old");
      await c.query(FILE());
      const now = await ecGate(c);
      assert.equal(now["reason"], "cycle_cooldown", `${JSON.stringify(o)}: ${JSON.stringify(now)}`);
      assert.deepEqual(now, old, `${JSON.stringify(o)}: the old body's object`);
      assert.deepEqual(await feGate(c), oldFe, `${JSON.stringify(o)}: fe_crawl`);
    });
  }
});
