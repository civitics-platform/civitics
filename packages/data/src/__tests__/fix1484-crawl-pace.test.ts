/**
 * cc-357, rebuilt by cc-362 — file 2 of 3, a migration since cc-360 (written in
 * supabase/held/; cc-360 moved it):
 *   20261203003000_fix1484_2_crawl_bodies_waiver_pace_one_probe.sql   (D1, D3, D7; E1, E2)
 *
 * Runs via:  tsx --test src/__tests__/fix1484-crawl-pace.test.ts
 *
 * Text (no DB, run in CI): each body is its live definer's plus ONLY its hunks
 * (a line diff, printed): crawl_gate (20261004075000) one line changed and 14
 * added, as cc-357 built it; run_entity_connections_rebuild (20261023000000)
 * cc-357's D7 probe block, the gate's v_fp_prev read and the terminal
 * transaction's D1 / D3, plus cc-362's E1 (entity_connections' xact counts read
 * before and after each writing transaction; `written` on each unit object) and
 * E2 (the accumulator and the vacuum request, after D3). cc-357's interim
 * d8e7609d… is accepted nowhere.
 * Clone (CIVITICS_CLONE_TESTS=1), each inside BEGIN … ROLLBACK with the file
 * applied inside it (the clone carries it since cc-360; a case that reads the
 * old crawl_gate first runs the pace and bodies reverts inside the same
 * transaction): crawl_gate on one fixture (no open cycle, a close 10
 * minutes ago, a 360-minute minimum) — the waiver equal to the last close →
 * today's `run` / `clear` object; unequal, absent, unreadable, or the dial false
 * / absent → `cycle_cooldown`, as the old body returns it; fe_crawl unchanged.
 * The procedure COMMITs, so its D1 / D3 / D7 / E1 / E2 run in the clone
 * rehearsals (cc-357's, cc-362's), not in a transaction here.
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
const FILE = () => one(MIGRATIONS, "_2_crawl_bodies_waiver_pace_one_probe.sql");
const GATE_BASE = () => one(MIGRATIONS, "_fix1124_crawl_yield_to_peers.sql");
const PROC_BASE = () => one(MIGRATIONS, "_fix1336_n2_nightly_start_blackout_retired_yield_next_due.sql");

const G_WAS = "9c1c1efbb53d3a20dc1c98730470e956";
const G_NOW = "449f0739f88bc3906336600d23959c3e";
const R_WAS = "3315486c187ce91ae80a33837b72dbc8";
const R_NOW = "c7d7bacc253e50a7e18e4b33fc7bb6aa";
const R_INTERIM = "d8e7609d0a1ff2e0301a482c7517e19c";  // cc-357's build: live only in its clone rehearsal, never accepted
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

test("run_entity_connections_rebuild: the live body plus ONLY D7, the terminal D1 / D3 (cc-357) and E1 / E2 (cc-362) — 16 lines changed, 156 added", () => {
  const was = prosrc(PROC_BASE(), PROC);
  const now = prosrc(FILE(), PROC);
  assert.equal(md5(was), R_WAS, "20261023000000 is the live definer");
  assert.equal(md5(now), R_NOW);
  const hs = hunks(was, now);
  const all = hs.flatMap((h) => h.removed);
  const added = hs.flatMap((h) => h.added);
  assert.equal(all.length, 16, "cc-357's 13 and E1's three unit-object lines");
  assert.equal(added.length, 156, "cc-357's 87 and cc-362's 69");
  // E1: the three changed unit-object lines (a donations window, a generic arm, a stats window)
  const LOG = "v_unit_log := v_unit_log || jsonb_build_array(v_rec);";
  assert.equal(all.filter((l) => l.trim() === LOG).length, 3);
  assert.equal(added.filter((l) => l.trim() === "v_unit_log := v_unit_log || jsonb_build_array(v_rec || jsonb_build_object('written', v_written));  -- cc-362 E1").length, 3);
  const removed = all.filter((l) => l.trim() !== LOG);
  // cc-357's: the probe block (re-indented inside D7's ELSE) and the v_fp_prev test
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
  assert.equal(code.split("pg_stat_get_xact_tuples_inserted(c_ec)").length - 1, 6, "E1: three brackets, a read before and a read after each");
  assert.equal(code.split("'vacuum_request:ec-vacuum-analyze'").length - 1, 1, "E2: one stamp");
  assert.equal(code.split("public.ec_arm_source_fingerprint(c_stats_arm)").length - 1, 1, "one probe call site");
  assert.match(code, /IF v_canceled IS NULL AND v_stats_fp IS NOT NULL AND NOT v_stats_resume THEN/);
  assert.ok(!/\bSET\b[^;\n]*=/.test(PROC_BASE().slice(PROC_BASE().lastIndexOf(PROC)).split("AS $procedure$")[0]!), "the live header carries no SET");
  console.info(`[crawl-pace] run_entity_connections_rebuild ${was.split("\n").length} → ${now.split("\n").length} lines; −${all.length} +${added.length} (cc-357's build: −13 +87); ${summary(hs)}`);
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
  assert.equal(term.split("EXCEPTION WHEN OTHERS THEN").length - 1, 3, "three subtransactions (D1, D3, E2); a failure leaves the terminal row");
});

test("E1: each writing transaction — a donations window, a generic arm, a stats window — is read before its writer and before its COMMIT, with no COMMIT between; the unit object carries the difference", () => {
  const now = stripComments(prosrc(FILE(), PROC));
  const READ = "ARRAY[pg_stat_get_xact_tuples_inserted(c_ec), pg_stat_get_xact_tuples_updated(c_ec), pg_stat_get_xact_tuples_deleted(c_ec)];";
  assert.match(now, /c_ec\s+oid\s+:= 'public\.entity_connections'::regclass;/);
  const at = (s: string, from = 0) => now.indexOf(s, from);
  const w0s = [...now.matchAll(/v_w0\s+:= ARRAY\[/g)].map((m) => m.index!);
  const w1s = [...now.matchAll(/v_w1\s+:= ARRAY\[/g)].map((m) => m.index!);
  assert.equal(w0s.length, 3);
  assert.equal(w1s.length, 3);
  const writers = [
    /public\.rebuild_ec_donations_full_window\(v_lo, v_hi\)[\s\S]*public\.rebuild_ec_donations_incr_window\(i - 1, v_lo, v_hi, v_incr_target\)/,
    /EXECUTE format\('SELECT COALESCE\(SUM\(edges_upserted\), 0\) FROM public\.%I\(\)', v_fn\)/,
    /public\.rebuild_entity_connection_stats_window\(v_lo, v_hi\)/,
  ];
  for (let k = 0; k < 3; k++) {
    const w0 = w0s[k]!, w1 = w1s[k]!;
    assert.ok(w0 < w1 && (k === 2 || w1 < w0s[k + 1]!), `bracket ${k + 1} is ordered`);
    assert.ok(now.slice(w0, w0 + 200).includes(READ) && now.slice(w1, w1 + 200).includes(READ), `bracket ${k + 1} reads the three counts`);
    const inside = now.slice(w0, w1);
    assert.match(inside, writers[k]!, `bracket ${k + 1} holds its writer`);
    assert.doesNotMatch(inside, /\bCOMMIT\b/, `bracket ${k + 1}: no COMMIT between the reads`);
    // the after-read sits just before the transaction's COMMIT
    const tail = now.slice(w1, at("COMMIT;", w1));
    assert.match(tail, /^v_w1\s+:= ARRAY\[[^;]+\];\s+v_written := jsonb_build_object\('ins', v_w1\[1\] - v_w0\[1\], 'upd', v_w1\[2\] - v_w0\[2\], 'del', v_w1\[3\] - v_w0\[3\]\);\s+v_wr_call := v_wr_call \+ \(v_w1\[1\] - v_w0\[1\]\) \+ \(v_w1\[2\] - v_w0\[2\]\) \+ \(v_w1\[3\] - v_w0\[3\]\);\s+$/, `bracket ${k + 1}: the after-read, then COMMIT`);
    // and the before-read comes after the transaction's opening COMMIT, with no writer between
    const open = now.lastIndexOf("COMMIT;", w0);
    assert.doesNotMatch(now.slice(open, w0), /rebuild_ec_donations_\w+_window|EXECUTE format|rebuild_entity_connection_stats_window/, `bracket ${k + 1}: nothing writes between its COMMIT and the before-read`);
  }
  // every entity_connections writer the body calls sits inside a bracket
  for (const re of [/rebuild_ec_donations_full_window\(/g, /rebuild_ec_donations_incr_window\(/g, /EXECUTE format\(/g, /rebuild_entity_connection_stats_window\(/g]) {
    for (const m of now.matchAll(re)) assert.ok(w0s.some((w0, k) => m.index! > w0 && m.index! < w1s[k]!), `${re} at ${m.index} is bracketed`);
  }
});

test("E2: after D3 in the terminal transaction, its own subtransaction: dial-gated accumulation, the stamp when the stats arm is next and no stats window banked, zeroed on the stamp and on a close", () => {
  const now = stripComments(prosrc(FILE(), PROC));
  const term = now.slice(now.indexOf("(v_cfg->>'pace_factor')::numeric > 0"));
  const e2 = term.slice(term.indexOf("v_wr_min := (v_cfg->>'vacuum_request_min_writes')::bigint;"), term.indexOf("RAISE NOTICE '[rebuild] % in mode=%"));
  assert.ok(e2.length > 0, "E2 follows D3");
  assert.match(e2, /^v_wr_min := \(v_cfg->>'vacuum_request_min_writes'\)::bigint;\s+IF v_wr_min > 0 THEN\s+SELECT value INTO v_wr_acc FROM public\.pipeline_state WHERE key = 'entity_connections_rebuild_written';\s+v_wr_total := COALESCE\(\(v_wr_acc->>'written'\)::bigint, 0\) \+ v_wr_call;/);
  assert.match(e2, /IF starts_with\(COALESCE\(v_next_arm, ''\), c_stats_arm\) AND v_wr_total >= v_wr_min\s+AND NOT EXISTS \(SELECT 1 FROM public\.pipeline_state ps\s+WHERE ps\.key = c_stats_key\s+AND \(ps\.value->>'cycle_started_at'\)::timestamptz = v_cycle_started\s+AND jsonb_array_length\(COALESCE\(ps\.value->'done', '\[\]'::jsonb\)\) > 0\) THEN/);
  assert.match(e2, /VALUES \('vacuum_request:ec-vacuum-analyze',\s+jsonb_build_object\('requested_at', clock_timestamp\(\),\s+'by', format\('run_entity_connections_rebuild %s', v_log_id\),\s+'cycle_started_at', v_cycle_started, 'written', v_wr_total\), now\(\)\)/);
  assert.match(e2, /v_wr_total := 0;\s+ELSIF v_cycle_closed THEN\s+v_wr_total := 0;\s+END IF;/, "zeroed on the stamp, and by the unit that closes a cycle");
  assert.match(e2, /VALUES \('entity_connections_rebuild_written',\s+jsonb_build_object\('cycle_started_at', v_cycle_started, 'written', v_wr_total\), now\(\)\)/);
  assert.match(e2, /END IF;\s+EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING '\[rebuild\/crawl\] the write count \/ vacuum request failed \(the terminal row stands\): %', SQLERRM;\s+END;\s+$/);
  assert.doesNotMatch(e2, /\bCOMMIT\b/);
});

test("the guard admits each body's live md5 or its new one, never cc-357's interim; the read-back pins both and refuses a SET on the procedure", () => {
  const sql = FILE();
  const guard = sql.slice(0, sql.indexOf(GATE));
  for (const [a, b] of [[G_WAS, G_NOW], [R_WAS, R_NOW]]) assert.ok(guard.includes(`IS DISTINCT FROM '${a}' AND `) && guard.includes(`IS DISTINCT FROM '${b}' THEN`), `${a} / ${b}`);
  assert.ok(!stripComments(sql).includes(R_INTERIM), "cc-357's interim md5 is named nowhere in the code");
  assert.match(guard, /A MIGRATION SINCE cc-360\. Written by cc-357 as\n-- supabase\/held\/fix1484_2_/);
  assert.doesNotMatch(guard, /NOT A MIGRATION YET/);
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
/**
 * cc-360: the clone carries files 1–3 since their move. Each case reads the OLD
 * crawl_gate, so it first puts the pre-push clone back inside its own
 * transaction, before its fixture: the pace, dials and bodies reverts in order
 * (the bodies revert refuses under the 4-minute rule), on this raw client.
 * cc-384: FIX-1493's dials and body reverts run first — the clone carries its
 * body (9f795bfc…, 20261208002000), which the bodies revert does not admit.
 */
async function toOld(c: Client): Promise<void> {
  for (const f of ["fix1493-revert-dials.sql", "fix1493-revert-body.sql",
                   "fix1484-revert-pace.sql", "fix1484-revert-crawl-dials.sql", "fix1484-revert-crawl-bodies.sql"]) {
    await c.query(read(path.join(ROOT, "scripts", f)));
  }
  assert.equal(await gmd5(c), G_WAS, "the reverts put the old crawl_gate back");
}
const ecGate = async (c: Client) => (await c.query("SELECT public.ec_crawl_gate() AS g")).rows[0].g as Record<string, unknown>;
const feGate = async (c: Client) => (await c.query("SELECT public.crawl_gate('fe_crawl', NULL, NULL, 'ec_crawl') AS g")).rows[0].g as Record<string, unknown>;
const gmd5 = async (c: Client) => (await c.query("SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'crawl_gate' AND pronamespace = 'public'::regnamespace")).rows[0].m;

test("clone: the waiver equal to the last close → run / clear, exactly today's object; the old body refuses the same fixture", async (t) => {
  await inTx(t, async (c) => {
    await toOld(c);  // cc-360
    await fixture(c, { waiver: "equal", dial: true });
    assert.equal(await gmd5(c), G_WAS, "the old crawl_gate");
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
      await toOld(c);  // cc-360: else "old" would read the new body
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
