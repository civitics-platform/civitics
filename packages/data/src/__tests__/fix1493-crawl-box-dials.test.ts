/**
 * cc-383 — FIX-1493 + FIX-1492, file 2 of 2 (held by cc-383, moved and pushed
 * by cc-384) and the package's three reverts:
 *   supabase/migrations/20261208003000_fix1493_2_crawl_box_and_blackout_dials.sql   (M8)
 *   scripts/fix1493-revert-box.sql · -revert-dials.sql · -revert-body.sql   (M9)
 *
 * Runs via:  tsx --test src/__tests__/fix1493-crawl-box-dials.test.ts
 *
 * Text (no DB, run in CI): file 2 writes three ec_crawl keys, the blackout and
 * `blackout` in both crawls' gates, each matched on its old value, behind file
 * 1's md5, and touches no rule or yield_to; check-job-registry reads its gates
 * UPDATE as naming both crawls (so the live snapshot's change is explained once
 * it is a migration); the box revert touches one key; the dials revert the
 * three keys, the blackout and the gates; the body revert is c7d7bacc verbatim,
 * guarded, and refuses while any key is set.
 * Clone (CIVITICS_CLONE_TESTS=1), each inside BEGIN … ROLLBACK, the registry
 * lock first (r9's reason): file 2 refuses on the old body; files 1 → 2 twice
 * each (the second a NOTICE); each guard RAISEs on a hand-set value; the box
 * revert alone leaves every other key; the reverts in order (the body refuses
 * first, then dials → body) put the clone back as it was. The blackout on the
 * tick: with a window around the transaction's own instant and `blackout` on
 * both rows, one dispatch_one_unit('manual') reads `gated: blackout` for each
 * crawl and arms neither; with the window an hour away it reads neither, and
 * crawl_gate refuses `blackout` inside the window only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";
import { atCurrentPins, read, stripComments } from "./lib/migration-text";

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
/**
 * cc-435: file 1's read-back names dispatch_one_unit's pin af6f430d…, which
 * FIX-1521 moved to e5fa4a40… (20261218001000), so it applies at the current
 * pins (PIN_LINEAGE). G3: safe — there af6f430d… is the live dispatcher the
 * read-back confirms, never a revert's target; F1 is only ever applied here.
 */
const F1 = () => atCurrentPins(one([HELD, MIGRATIONS], "fix1493_1_crawl_unit_box_probe_after_vacuum.sql"));
const F2 = () => one([HELD, MIGRATIONS], "fix1493_2_crawl_box_and_blackout_dials.sql");
const BASE = () => one([MIGRATIONS], "_fix1484_2_crawl_bodies_waiver_pace_one_probe.sql");
const script = (f: string) => read(path.join(ROOT, "scripts", f));
const R_BOX = () => script("fix1493-revert-box.sql");
const R_DIALS = () => script("fix1493-revert-dials.sql");
const R_BODY = () => script("fix1493-revert-body.sql");

const WAS = "c7d7bacc253e50a7e18e4b33fc7bb6aa";
const NOW = "9f795bfc94c13afdf67f2ad624f5b4f8";
const DIALS = { unit_box_seconds: 60, defer_stats_probe_on_request: true, probe_wait_minutes: 15 };
const WINDOW = [{ from: "11:10", to: "12:00" }];
const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");
const PROC = "CREATE OR REPLACE PROCEDURE public.run_entity_connections_rebuild(";
function prosrc(src: string): string {
  const i = src.lastIndexOf(PROC);
  assert.notEqual(i, -1, "the procedure is defined");
  const m = src.slice(i).match(/AS (\$\w*\$)([\s\S]*?)\1/);
  assert.ok(m, "no dollar-quoted body");
  return m[2] as string;
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("file 2: three keys and the blackout merged on their old values, `blackout` appended to both crawls' gates from {prod_session}, behind file 1's md5; no rule, yield_to or other key", () => {
  const code = stripComments(F2());
  assert.ok(code.includes(`c_body   CONSTANT text  := '${NOW}';`));
  assert.ok(code.includes(`c_dials  CONSTANT jsonb := '${JSON.stringify(DIALS).replace(/":/g, '": ').replace(/,"/g, ', "')}';`), "the three keys, as M8 lists them");
  assert.ok(code.includes(`c_window CONSTANT jsonb := '[{"from": "11:10", "to": "12:00"}]';`));
  assert.match(code, /IF v_r IS DISTINCT FROM c_body THEN\s+RAISE EXCEPTION '\[fix1493-2\] run_entity_connections_rebuild md5 % is not file 1''s %/);
  assert.match(code, /IF v_cfg \? v_k AND v_cfg->v_k IS DISTINCT FROM v_v THEN\s+RAISE EXCEPTION/);
  assert.match(code, /IF v_cfg->'blackout' IS DISTINCT FROM '\[\]'::jsonb AND v_cfg->'blackout' IS DISTINCT FROM c_window THEN\s+RAISE EXCEPTION/);
  assert.match(code, /ELSIF v_gates IS DISTINCT FROM '\{prod_session\}'::text\[\] AND NOT \('blackout' = ANY \(COALESCE\(v_gates, '\{\}'\)\)\) THEN\s+RAISE EXCEPTION/);
  assert.match(code, /UPDATE public\.job_registry\s+SET gates\s+= '\{prod_session,blackout\}'::text\[\],\s+updated_at = now\(\)\s+WHERE job IN \('ec-crawl', 'fe-crawl'\)\s+AND gates = '\{prod_session\}'::text\[\];/);
  assert.doesNotMatch(code, /deadline_rule\s*=|yield_to\s*=|pace_factor|vacuum_request_min_writes/, "nothing else moves");
  assert.equal((code.match(/\bUPDATE public\.(pipeline_state|job_registry)\b/g) ?? []).length, 2, "two writes");
  assert.match(code, /RAISE EXCEPTION '\[fix1493-2\] read-back failed: %'/);
  assert.ok(code.includes("IS DISTINCT FROM 'ec-crawl | {prod_session,blackout} ; fe-crawl | {prod_session,blackout}' THEN"));
});

test("check-job-registry reads file 2's UPDATE as setting gates on ec-crawl and fe-crawl (the live snapshot's change is explained once it is a migration)", async () => {
  const mod = (await import(pathToFileURL(path.join(ROOT, "scripts", "check-job-registry.mjs")).href)) as {
    registryUpdates: (text: string, file: string, jobs: string[]) => Array<{ file: string; cols: Set<string>; jobs: string[] }>;
  };
  const ups = mod.registryUpdates(F2(), "fix1493_2", ["ec-crawl", "fe-crawl", "ec-vacuum-analyze"]);
  assert.equal(ups.length, 1);
  assert.deepEqual([...ups[0]!.cols].sort(), ["gates", "updated_at"]);
  assert.deepEqual(ups[0]!.jobs.sort(), ["ec-crawl", "fe-crawl"]);
});

test("the reverts: box removes unit_box_seconds alone; dials the three keys, the blackout (on file 2's window) and both gates (on {prod_session,blackout}); the body is c7d7bacc verbatim, guarded on either md5, refusing while a key is set", () => {
  const box = stripComments(R_BOX());
  assert.match(box, /SET value = value - 'unit_box_seconds', updated_at = now\(\)\s+WHERE key = 'ec_crawl' AND value \? 'unit_box_seconds';/);
  assert.doesNotMatch(box, /defer_stats_probe_on_request|probe_wait_minutes|blackout|job_registry/);
  const dials = stripComments(R_DIALS());
  assert.match(dials, /c_keys {3}CONSTANT text\[\] := ARRAY\['unit_box_seconds', 'defer_stats_probe_on_request', 'probe_wait_minutes'\];/);
  assert.match(dials, /SET value = jsonb_set\(value, '\{blackout\}', '\[\]'::jsonb\), updated_at = now\(\)\s+WHERE key = 'ec_crawl' AND value->'blackout' = c_window;/);
  assert.match(dials, /SET gates\s+= '\{prod_session\}'::text\[\],\s+updated_at = now\(\)\s+WHERE job IN \('ec-crawl', 'fe-crawl'\)\s+AND gates = '\{prod_session,blackout\}'::text\[\];/);
  assert.doesNotMatch(dials, /DELETE FROM/, "E2's rows are cc-362's, not this package's");
  const body = R_BODY();
  assert.equal(md5(prosrc(body)), WAS);
  assert.equal(prosrc(body), prosrc(BASE()), "verbatim");
  const guard = stripComments(body.slice(0, body.indexOf(PROC)));
  assert.ok(guard.includes(`IF v_r IS DISTINCT FROM '${NOW}' AND v_r IS DISTINCT FROM '${WAS}' THEN`));
  assert.match(guard, /unnest\(ARRAY\['unit_box_seconds', 'defer_stats_probe_on_request', 'probe_wait_minutes'\]\) k\s+WHERE key = 'ec_crawl' AND value \? k;\s+IF v_keys IS NOT NULL THEN\s+RAISE EXCEPTION '\[fix1493-revert-body\] ec_crawl carries % — run scripts\/fix1493-revert-dials\.sql first/);
  for (const [s, tag] of [[R_BOX(), "box"], [R_DIALS(), "dials"], [body, "body"]] as const) {
    assert.match(s, new RegExp(`RAISE EXCEPTION '\\[fix1493-revert-${tag}\\] read-back failed`), `${tag} reads back`);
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
/** A statement that must fail, inside a savepoint so the case's transaction survives. */
async function refuses(c: Client, sql: string, want: RegExp): Promise<void> {
  await c.query("SAVEPOINT r");
  let err: Error | null = null;
  try { await c.query(sql); } catch (e) { err = e as Error; }
  await c.query("ROLLBACK TO SAVEPOINT r");
  assert.ok(err, `expected a refusal matching ${want}`);
  assert.match(err!.message, want);
}
const bodyMd5 = async (c: Client) =>
  (await c.query("SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'run_entity_connections_rebuild' AND pronamespace = 'public'::regnamespace")).rows[0].m as string;
const state = async (c: Client) => {
  const cfg = (await c.query("SELECT value FROM public.pipeline_state WHERE key = 'ec_crawl'")).rows[0].value as Record<string, unknown>;
  const reg = (await c.query("SELECT job, gates, deadline_rule, yield_to FROM public.job_registry WHERE job IN ('ec-crawl', 'fe-crawl') ORDER BY job")).rows;
  return { cfg, reg, md5: await bodyMd5(c) };
};

/**
 * cc-384: the clone carries both files since their move (20261208002000 /
 * 003000). A case written against the pre-push clone first puts it back inside
 * its own transaction — the dials revert, then the body revert — and clears
 * their NOTICEs, so its own checks count only its own statements.
 */
async function toPrePush(c: Client, notices: string[]): Promise<void> {
  await c.query(R_DIALS());
  await c.query(R_BODY());
  assert.equal(await bodyMd5(c), WAS, "FIX-1493's reverts put c7d7bacc back");
  notices.length = 0;
}

test("clone: file 2 refuses on the old body, naming file 1's md5, and writes nothing", async (t) => {
  await inTx(t, async (c, notices) => {
    await toPrePush(c, notices);  // cc-384
    assert.equal(await bodyMd5(c), WAS, "the clone carries the live body");
    const before = await state(c);
    await refuses(c, F2(), new RegExp(`md5 ${WAS} is not file 1's ${NOW} — apply supabase/held/fix1493_1_`));
    assert.deepEqual(await state(c), before);
  });
});

test("clone: files 1 → 2 twice each (the second a NOTICE); the body revert refuses while a key is set; dials → body puts the clone back as it was", async (t) => {
  await inTx(t, async (c, notices) => {
    await toPrePush(c, notices);  // cc-384
    const before = await state(c);
    assert.deepEqual(before.reg.map((r) => r.gates), [["prod_session"], ["prod_session"]]);
    assert.deepEqual(before.cfg["blackout"], []);
    for (let k = 0; k < 2; k++) { await c.query(F1()); await c.query(F2()); }
    assert.ok(notices.some((n) => /\[fix1493-1\] guard: run_entity_connections_rebuild is already this file's/.test(n)));
    assert.ok(notices.some((n) => /\[fix1493-2\] ec_crawl \|\| .* — 0 row\(s\) \(already set\)/.test(n)), notices.join(" | "));
    assert.ok(notices.some((n) => /\[fix1493-2\] ec-crawl, fe-crawl gates .* — 0 row\(s\) \(already carrying blackout\)/.test(n)));
    assert.equal(notices.filter((n) => n.startsWith("[fix1493-2] read-back ok")).length, 2);
    const on = await state(c);
    assert.equal(on.md5, NOW);
    for (const [k, v] of Object.entries(DIALS)) assert.deepEqual(on.cfg[k], v, k);
    assert.deepEqual(on.cfg["blackout"], WINDOW);
    assert.deepEqual(on.reg.map((r) => r.gates), [["prod_session", "blackout"], ["prod_session", "blackout"]]);
    assert.deepEqual(on.reg.map((r) => [r.deadline_rule, r.yield_to]), before.reg.map((r) => [r.deadline_rule, r.yield_to]), "rules and yield_to unchanged");
    const { unit_box_seconds: _a, defer_stats_probe_on_request: _b, probe_wait_minutes: _c, blackout: _d, ...rest } = on.cfg;
    const { blackout: _e, ...restBefore } = before.cfg;
    assert.deepEqual(rest, restBefore, "no other ec_crawl key moved");

    await refuses(c, R_BODY(), /\[fix1493-revert-body\] ec_crawl carries \{defer_stats_probe_on_request,probe_wait_minutes,unit_box_seconds\} — run scripts\/fix1493-revert-dials\.sql first/);
    notices.length = 0;
    await c.query(R_DIALS());
    await c.query(R_BODY());
    assert.ok(notices.some((n) => n.startsWith("[fix1493-revert-dials] read-back ok")));
    assert.ok(notices.some((n) => n.startsWith("[fix1493-revert-body] read-back ok")));
    const after = await state(c);
    assert.deepEqual(after, before, "the clone as it was");
    await c.query(R_DIALS());  // idempotent
    await c.query(R_BODY());
    assert.deepEqual(await state(c), before);
  });
});

test("clone: each guard RAISEs on a hand-set value", async (t) => {
  await inTx(t, async (c) => {
    await c.query(F1());
    const cases: Array<[string, RegExp]> = [
      ["UPDATE public.pipeline_state SET value = value || '{\"unit_box_seconds\": 30}' WHERE key = 'ec_crawl'", /ec_crawl\.unit_box_seconds is 30 — expected absent or 60/],
      ["UPDATE public.pipeline_state SET value = value || '{\"defer_stats_probe_on_request\": false}' WHERE key = 'ec_crawl'", /ec_crawl\.defer_stats_probe_on_request is false — expected absent or true/],
      ["UPDATE public.pipeline_state SET value = value || '{\"probe_wait_minutes\": 10}' WHERE key = 'ec_crawl'", /ec_crawl\.probe_wait_minutes is 10 — expected absent or 15/],
      ["UPDATE public.pipeline_state SET value = value || '{\"blackout\": [{\"from\": \"05:45\", \"to\": \"09:00\"}]}' WHERE key = 'ec_crawl'", /ec_crawl\.blackout is .*05:45.* — expected \[\] or/],
      ["UPDATE public.job_registry SET gates = '{}' WHERE job = 'ec-crawl'", /ec-crawl gates = \{\}, expected \{prod_session\} \(or carrying blackout\)/],
      ["UPDATE public.job_registry SET gates = '{prod_session,peer}' WHERE job = 'fe-crawl'", /fe-crawl gates = \{prod_session,peer\}, expected \{prod_session\}/],
    ];
    for (const [hand, want] of cases) {
      await c.query("SAVEPOINT g");
      await c.query(hand);
      await refuses(c, F2(), want);
      await c.query("ROLLBACK TO SAVEPOINT g");
    }
  });
});

test("clone: the box revert alone removes unit_box_seconds and leaves every other key, the blackout, both gates and file 1's body", async (t) => {
  await inTx(t, async (c, notices) => {
    await c.query(F1());
    await c.query(F2());
    const on = await state(c);
    await c.query(R_BOX());
    assert.ok(notices.some((n) => n.startsWith("[fix1493-revert-box] read-back ok")));
    const off = await state(c);
    assert.ok(!("unit_box_seconds" in off.cfg));
    const { unit_box_seconds: _x, ...rest } = on.cfg;
    assert.deepEqual(off.cfg, rest);
    assert.deepEqual(off.reg, on.reg);
    assert.equal(off.md5, NOW);
    await c.query(R_BOX());
    assert.ok(notices.some((n) => /\[fix1493-revert-box\] ec_crawl − unit_box_seconds \(was absent\) — 0 row\(s\)/.test(n)), "a re-run is a NOTICE");
  });
});

/**
 * r20's stage, less its fabricated row: prod's dials, no mirror, no session, no
 * hold, no request, an empty dispatch_log, a fresh probe; every looped row parked
 * but the two crawls, which are due (stale_after 1 minute) and yield to nothing.
 */
async function stage(c: Client): Promise<void> {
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
  await c.query("UPDATE public.job_registry SET deadline_rule = 'at 0 0 1 1 *' WHERE deadline_rule NOT LIKE 'at %' AND job <> 'dispatcher-tick' AND job NOT IN ('ec-crawl', 'fe-crawl')");
  await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 1 minute', yield_to = '{}' WHERE job IN ('ec-crawl', 'fe-crawl')");
}
/** ec_crawl.blackout = one window from `fromMin` to `toMin` minutes off the clock, HH:MM UTC (wraps midnight as in_blackout does). */
const plantWindow = (c: Client, fromMin: number, toMin: number) =>
  c.query(
    `UPDATE public.pipeline_state
        SET value = jsonb_set(value, '{blackout}', jsonb_build_array(jsonb_build_object(
              'from', to_char((clock_timestamp() + make_interval(mins => $1::int)) AT TIME ZONE 'UTC', 'HH24:MI'),
              'to',   to_char((clock_timestamp() + make_interval(mins => $2::int)) AT TIME ZONE 'UTC', 'HH24:MI'))))
      WHERE key = 'ec_crawl'`,
    [fromMin, toMin],
  );
type Tick = { decision: string; job: string | null; reason: string; excluded: string[] };
async function tick(c: Client): Promise<Tick> {
  const id = (await c.query("SELECT public.dispatch_one_unit('manual') AS d")).rows[0].d.id;
  const r = (await c.query("SELECT decision, job, reason, excluded FROM public.dispatch_log WHERE id = $1", [id])).rows[0];
  return { decision: r.decision, job: r.job, reason: r.reason, excluded: (r.excluded as string[] | null) ?? [] };
}
const gateReason = async (c: Client) => ((await c.query("SELECT public.ec_crawl_gate() AS g")).rows[0].g as Record<string, unknown>)["reason"];

test("clone: the blackout on the tick — a window around the tick's instant reads `gated: blackout` for both crawls and arms neither; an hour away it reads neither; crawl_gate refuses `blackout` inside the window only", async (t) => {
  await inTx(t, async (c) => {
    await stage(c);
    await c.query(F1());
    await c.query(F2());
    await c.query("UPDATE public.pipeline_state SET value = (value - 'backoff_until') || '{\"yield_to\": [], \"min_cycle_interval_minutes\": 0}'::jsonb WHERE key = 'ec_crawl'");
    await c.query("UPDATE public.pipeline_state SET value = value - 'backoff_until' WHERE key = 'fe_crawl'");
    await c.query("DELETE FROM public.pipeline_state WHERE key = 'entity_connections_rebuild_cursor'");

    await c.query("SAVEPOINT w");
    await plantWindow(c, -10, 10);
    const inside = await tick(c);
    assert.ok(inside.excluded.includes("gated: blackout (ec-crawl)"), JSON.stringify(inside));
    assert.ok(inside.excluded.includes("gated: blackout (fe-crawl)"), JSON.stringify(inside));
    assert.notEqual(inside.decision, "armed", JSON.stringify(inside));
    assert.equal(await gateReason(c), "blackout");
    await c.query("ROLLBACK TO SAVEPOINT w");

    await plantWindow(c, 60, 80);
    const away = await tick(c);
    assert.ok(!away.excluded.some((e) => e.startsWith("gated: blackout")), JSON.stringify(away));
    assert.equal(away.decision, "armed", JSON.stringify(away));
    assert.ok(away.job === "ec-crawl" || away.job === "fe-crawl", JSON.stringify(away));
    assert.notEqual(await gateReason(c), "blackout");
    console.info(`[box-dials] inside: ${inside.decision} — ${inside.reason}; an hour away: armed ${away.job}`);
  });
});
