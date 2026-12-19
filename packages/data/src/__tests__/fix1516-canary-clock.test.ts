/**
 * FIX-1516 (cc-440) — the canary judges a pipeline on what starts it. File 1,
 * built and held by cc-440 in supabase/held-fix1516/, moved into the
 * migrations for the push by cc-442:
 *   supabase/migrations/20261219003000_fix1516_1_canary_judges_on_what_starts_a_pipeline.sql
 *   scripts/fix1516-revert-canary-clock.sql    (its revert, the second of two)
 *
 * Runs via:  tsx --test src/__tests__/fix1516-canary-clock.test.ts
 *
 * Text (no DB, run in CI): the file is a migration (its header; files 1 and 2
 * at 20261219003000 / 20261219004000, none in supabase/held-fix1516/ or in
 * supabase/held/, where fix1516-crs-watch-cadence.test.ts reads for FIX-1516
 * files); each body is the one it replaced (the migration that defined it
 * before cc-442) plus exactly the listed hunks, by a line diff whose hunks are
 * pinned here (the line counts print); the revert carries both replaced bodies
 * byte for byte; W1's pattern is one text in both bodies and the read-back.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), each case one rolled-back transaction on rows
 * it planted under its own pipeline names (H2), started from the old bodies:
 *   (a) a walker, newest row complete with next_due_at 6 h ahead: fresh at any
 *       max age, clock_source next_due_at; the old body reads the same rows
 *       stale at 5 h. Both printed side by side.
 *   (b) the stamp 40 h behind: stale at 36, hours_since_complete = hours past due.
 *   (c) newest row partial 1 h old, last complete 50 h old: fresh, walker_run.
 *   (d) a pipeline that is not a walker with (c)'s rows: stale, as on the old
 *       body, every existing key equal.
 *   (e) a stamp 60 days ahead is capped at the row's end + 14 days; a stamp that
 *       is not a timestamp is no stamp, and nothing raises.
 *   (f) a walker with partial rows only: listed, has_closures, 36 / 60 from registry.
 *   (g) a github_actions `by 0 21 * * *` row reads 24 from registry; `at …` nothing.
 *   (h) a hand-run pipeline with two complete rows: report_after_hours NULL,
 *       still listed; with five: both thresholds.
 *   (i) the read-back RAISEs when an entry moves for another reason (an edited
 *       copy of the file that also floors a pg_cron row's stale_after).
 *   (j) the batch equals the loop over every listed pipeline.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { read } from "./lib/migration-text";
import {
  BATCH, FILE1, FILE1_NAME, FILE1_PATH, FILE2_NAME, FRESH_NEW, FRESH_OLD, HELD, LIST_NEW, LIST_OLD, MIGRATIONS, REVERT_CLOCK,
  entry, fresh, heldFix1516, inTx, isoFromNow, md5s, reg, refuses, row, withoutClock,
} from "./lib/fix1516-clone";

const md5 = (s: string) => crypto.createHash("md5").update(s, "utf8").digest("hex");
const FRESH_SIG = "FUNCTION public.check_rollup_freshness(";
const LIST_SIG = "FUNCTION public.list_scheduled_rollup_pipelines(";
const FRESH_LIVE = path.join(MIGRATIONS, "20261004010000_fix1177_1172_freshness_honours_holds.sql");
const LIST_LIVE = path.join(MIGRATIONS, "20261211001000_fix1317_canary_reads_job_registry.sql");
const STALE_RE = String.raw`'^stale_after\s+\d+(\.\d+)?\s*(second|minute|hour|day|week)s?\s*$'`;
const GHA = { github_workflow: "cc440-test.yml", github_run_id: "cc440" };

/** The body (prosrc) of the first `CREATE [OR REPLACE] FUNCTION public.<name>(` after `from`. */
function body(src: string, sig: string, from = 0): string {
  const i = src.indexOf(sig, from);
  assert.notEqual(i, -1, sig);
  const a = src.indexOf("AS $function$", i) + "AS $function$".length;
  return src.slice(a, src.indexOf("$function$", a));
}
function header(src: string, sig: string, from = 0): string {
  const i = src.indexOf(sig, from);
  return src.slice(src.lastIndexOf("CREATE", i), src.indexOf("AS $function$", i)).replace(/\s+/g, " ").trim();
}

/** A line diff's hunks (LCS): the old line before each, its removed lines, its count of added lines. */
type Hunk = { after: string | undefined; removed: string[]; added: number };
function hunks(oldText: string, newText: string): Hunk[] {
  const x = oldText.split("\n");
  const y = newText.split("\n");
  const dp = Array.from({ length: x.length + 1 }, () => new Int32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: Hunk[] = [];
  let cur: Hunk | null = null;
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      if (cur) out.push(cur);
      cur = null;
      i++;
      j++;
      continue;
    }
    cur ??= { after: x[i - 1], removed: [], added: 0 };
    if (j < y.length && (i >= x.length || dp[i]![j + 1]! >= dp[i + 1]![j]!)) {
      cur.added++;
      j++;
    } else {
      cur.removed.push(x[i]!);
      i++;
    }
  }
  if (cur) out.push(cur);
  return out;
}
const total = (h: Hunk[]) => ({ added: h.reduce((s, x) => s + x.added, 0), removed: h.reduce((s, x) => s + x.removed.length, 0) });

/** The listed hunks, as the line diff finds them. */
const FRESH_HUNKS: Hunk[] = [
  { after: "  ),", removed: [], added: 31 },                       // W1 walker, W2 walker_run
  { after: "  clock AS (", removed: [                                // W2 the walker's clock, clock_src
    "    SELECT GREATEST((SELECT completed_at FROM last_good),",
    "                    (SELECT started_at   FROM last_held_skip)) AS at",
    "    WHERE EXISTS (SELECT 1 FROM last_good)",
  ], added: 21 },
  { after: "             WHEN (SELECT held_since FROM ov) IS NOT NULL THEN 'held'", removed: [
    "             WHEN NOT EXISTS (SELECT 1 FROM last_good)    THEN 'missing'",
  ], added: 2 },                                                     // W2 missing
  { after: "    'last_held_skip_at',   (SELECT started_at FROM last_held_skip),", removed: [], added: 4 }, // clock_at, clock_source
];
const LIST_HUNKS: Hunk[] = [
  { after: "  v_min_support      int     := 4;", removed: [], added: 7 },  // W3 v_walker_floor_h
  { after: "    -- a `stale_after <n> <unit>` rule its interval in hours; several rows give", removed: [
    "    -- the smallest. An `at …` or `dead_tuples …` rule, a stale_after this",
    "    -- pattern does not read, and every github_actions row give nothing: a",
    "    -- request-gated walker rests on next_due_at by design (FIX-1460), and a",
    "    -- cadence derived from its 2-hour rule would page on a correct rest.",
  ], added: 7 },                                                      // W3 the comment
  { after: `                 WHEN j.deadline_rule ~* ${STALE_RE}`, removed: [], added: 4 }, // W3 the github_actions floor
  { after: "      FROM public.job_registry j", removed: ["      WHERE j.runner = 'pg_cron' AND j.pipeline IS NOT NULL"], added: 1 },
  { after: "    ),", removed: [], added: 8 },                           // W1 walkers
  { after: "    -- check_rollup_freshness judges. Unanchored count first, for report scope.", removed: [], added: 2 },
  { after: "      SELECT pipeline, count(*) AS n_closures", removed: ["      FROM all_runs WHERE status = 'complete' GROUP BY 1"], added: 4 }, // W4
  { after: "                 CASE WHEN retired IS TRUE OR held IS TRUE OR NOT has_closures THEN NULL", removed: [], added: 5 }, // M1
];

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

// cc-442 inverted the HELD case: the file is a migration, file 1 below file 2,
// and neither held directory holds a FIX-1516 file.
test("the file is a migration since cc-442: its header says so, files 1 and 2 at 20261219003000 / 004000, and no FIX-1516 file is held", () => {
  const sql = FILE1();
  assert.doesNotMatch(sql, /NOT A MIGRATION YET/);
  assert.match(sql, /A MIGRATION SINCE cc-442\. Written by cc-440/);
  assert.ok(fs.existsSync(FILE1_PATH));
  assert.deepEqual(fs.readdirSync(MIGRATIONS).filter((f) => /fix1516_[12]_/.test(f)), [FILE1_NAME, FILE2_NAME]);
  assert.ok(FILE1_NAME.slice(0, 14) < FILE2_NAME.slice(0, 14), "file 1 below file 2");
  const held = fs.existsSync(HELD) ? fs.readdirSync(HELD) : [];
  assert.deepEqual(held.filter((f) => /fix1516/i.test(f)), [], "fix1516-crs-watch-cadence.test.ts reads supabase/held/ for /fix1516/i");
  assert.deepEqual(heldFix1516(), [], "supabase/held-fix1516/ holds nothing");
});

test("each body is the live one plus the listed hunks and nothing else; the line counts", () => {
  const freshLive = body(read(FRESH_LIVE), FRESH_SIG);
  const listLive = body(read(LIST_LIVE), LIST_SIG);
  assert.equal(md5(freshLive), FRESH_OLD, "the live check_rollup_freshness is 20261004010000's");
  assert.equal(md5(listLive), LIST_OLD, "the live list_scheduled_rollup_pipelines is 20261211001000's");
  const freshNew = body(FILE1(), FRESH_SIG);
  const listNew = body(FILE1(), LIST_SIG);
  assert.equal(md5(freshNew), FRESH_NEW);
  assert.equal(md5(listNew), LIST_NEW);
  const fh = hunks(freshLive, freshNew);
  const lh = hunks(listLive, listNew);
  console.info(`[fix1516] check_rollup_freshness: +${total(fh).added} / -${total(fh).removed} lines in ${fh.length} hunks; ` +
    `list_scheduled_rollup_pipelines: +${total(lh).added} / -${total(lh).removed} lines in ${lh.length} hunks`);
  assert.deepEqual(fh, FRESH_HUNKS);
  assert.deepEqual(lh, LIST_HUNKS);
  assert.deepEqual(total(fh), { added: 58, removed: 4 });
  assert.deepEqual(total(lh), { added: 38, removed: 6 });
});

test("the headers are the live ones (pg_get_functiondef's); the file restates both grants; the batch is not redefined", () => {
  const sql = FILE1();
  assert.equal(header(sql, FRESH_SIG),
    "CREATE OR REPLACE FUNCTION public.check_rollup_freshness(p_pipeline text DEFAULT 'donor_rollup_refresh'::text, p_max_age_hours integer DEFAULT 48) RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public'");
  assert.equal(header(sql, LIST_SIG), header(read(LIST_LIVE), LIST_SIG));
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.check_rollup_freshness\(text, integer\) FROM PUBLIC, anon, authenticated;\nGRANT EXECUTE ON FUNCTION public\.check_rollup_freshness\(text, integer\) TO service_role;/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.list_scheduled_rollup_pipelines\(int\) FROM PUBLIC, anon, authenticated;\nGRANT EXECUTE ON FUNCTION public\.list_scheduled_rollup_pipelines\(int\) TO service_role;/);
  assert.doesNotMatch(sql, /FUNCTION public\.check_rollup_freshness_batch\(/);
  assert.equal((sql.match(/CREATE OR REPLACE FUNCTION/g) ?? []).length, 2);
});

test("the revert carries both live bodies byte for byte, refuses while file 2's row stands, and is one DO block", () => {
  const rev = REVERT_CLOCK();
  assert.equal(body(rev, FRESH_SIG), body(read(FRESH_LIVE), FRESH_SIG));
  assert.equal(body(rev, LIST_SIG), body(read(LIST_LIVE), LIST_SIG));
  assert.equal(header(rev, LIST_SIG), header(FILE1(), LIST_SIG));
  assert.equal(header(rev, FRESH_SIG), header(FILE1(), FRESH_SIG));
  assert.match(rev, /file 2''s fec_bulk row stands — run scripts\/fix1516-revert-watch-rows\.sql first/);
  assert.equal((rev.match(/^DO \$revert\$$/gm) ?? []).length, 1);
  assert.equal((rev.match(/^END \$revert\$;$/gm) ?? []).length, 1);
  // Its run line, the gated form, the order.
  assert.ok(rev.includes("--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-watch-rows.sql"));
  assert.ok(rev.includes("--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-canary-clock.sql"));
  for (const m of [FRESH_OLD, FRESH_NEW, LIST_OLD, LIST_NEW]) assert.ok(rev.includes(`'${m}'`), m);
});

test("W1 is one text: the stale_after pattern in both bodies and the read-back; the walker floor is 24 in the body and the read-back", () => {
  const sql = FILE1();
  const fb = body(sql, FRESH_SIG);
  const lb = body(sql, LIST_SIG);
  assert.ok(fb.includes(`AND j.deadline_rule ~* ${STALE_RE}`), "check_rollup_freshness's walker");
  assert.equal(lb.split(STALE_RE).length - 1, 3, "the registry's two stale_after arms and walkers");
  assert.ok(sql.includes(`c_stale_re   CONSTANT text    := ${STALE_RE};`), "the read-back's");
  assert.match(lb, /v_walker_floor_h {3}numeric := 24;/);
  assert.match(sql, /c_floor_h {4}CONSTANT numeric := 24; {3}-- the list body's v_walker_floor_h/);
  assert.match(lb, /WHERE j\.runner IN \('pg_cron', 'github_actions'\) AND j\.pipeline IS NOT NULL/);
  assert.match(fb, /pg_input_is_valid\(l\.metadata->>'next_due_at', 'timestamptz'\)/, "a stamp that does not parse is no stamp");
  assert.match(fb, /l\.completed_at \+ interval '14 days'/, "the cap");
  // The guard reads each live md5 or the file's own.
  assert.ok(sql.includes(`v_l IS DISTINCT FROM '${LIST_OLD}' AND v_l IS DISTINCT FROM '${LIST_NEW}'`));
  assert.ok(sql.includes(`v_f IS DISTINCT FROM '${FRESH_OLD}' AND v_f IS DISTINCT FROM '${FRESH_NEW}'`));
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

const W = "zz_cc440_walker";

/** A walker: its own github_actions row, `stale_after 2 hours`. */
async function walker(c: Parameters<typeof reg>[0], p: string): Promise<void> {
  await reg(c, `cc440-${p}`, p, "github_actions", "stale_after 2 hours");
}

test("clone (a): a walker whose newest row is complete with next_due_at 6 h ahead reads fresh at any max age; the old body reads it stale at 5 h", async (t) => {
  await inTx(t, async (c) => {
    const p = `${W}_a`;
    await walker(c, p);
    await row(c, p, "complete", 6, { ...GHA, next_due_at: await isoFromNow(c, 6) });
    const old5 = await fresh(c, p, 5);
    assert.equal(old5.stale, true, "the fixture stages FIX-1516's case: the old body reads the rest stale");
    assert.equal(old5.status, "stale");
    await c.query(FILE1());
    const now: Record<number, Awaited<ReturnType<typeof fresh>>> = {};
    for (const h of [1, 5, 36, 48]) {
      now[h] = await fresh(c, p, h);
      assert.equal(now[h]!.stale, false, `max age ${h}`);
      assert.equal(now[h]!.status, "fresh");
      assert.equal(now[h]!.clock_source, "next_due_at");
    }
    assert.ok(Number(now[5]!.hours_since_complete) < -5.9 && Number(now[5]!.hours_since_complete) > -6.1, String(now[5]!.hours_since_complete));
    console.info(`[fix1516 (a)] old body at 5 h: stale ${old5.stale}, status ${old5.status}, hours_since_complete ${old5.hours_since_complete}` +
      ` | new body at 5 h: stale ${now[5]!.stale}, status ${now[5]!.status}, hours_since_complete ${now[5]!.hours_since_complete}, clock ${now[5]!.clock_source}`);
  });
});

test("clone (b): the same stamp 40 h behind reads stale at 36, and hours_since_complete is the hours past due", async (t) => {
  await inTx(t, async (c) => {
    const p = `${W}_b`;
    await walker(c, p);
    await row(c, p, "complete", 52, { ...GHA, next_due_at: await isoFromNow(c, -40) });
    await c.query(FILE1());
    const f = await fresh(c, p, 36);
    assert.equal(f.stale, true);
    assert.equal(f.status, "stale");
    assert.equal(f.clock_source, "next_due_at");
    assert.ok(Math.abs(Number(f.hours_since_complete) - 40) <= 0.01, `hours past due ${f.hours_since_complete}`);
    assert.equal((await fresh(c, p, 48)).stale, false, "under 48 h past due is fresh at 48");
  });
});

test("clone (c): a walker whose newest row is partial, 1 h old, with its last complete 50 h old, reads fresh on walker_run", async (t) => {
  await inTx(t, async (c) => {
    const p = `${W}_c`;
    await walker(c, p);
    await row(c, p, "complete", 50, GHA);
    await row(c, p, "partial", 1, GHA);
    assert.equal((await fresh(c, p, 36)).stale, true, "the old body reads the walker stale on its last complete");
    await c.query(FILE1());
    const f = await fresh(c, p, 36);
    assert.equal(f.stale, false);
    assert.equal(f.clock_source, "walker_run");
    assert.ok(Number(f.hours_since_complete) <= 1.01);
    assert.ok(Number(f["hours_since_data"]) >= 49.99, "the data age still reads the last complete");
  });
});

test("clone (d): a pipeline that is not a walker, with (c)'s rows, reads stale as on the old body, every existing key equal", async (t) => {
  await inTx(t, async (c) => {
    const pw = `${W}_c`;
    const p = "zz_cc440_not_a_walker";
    await walker(c, pw);
    for (const q of [pw, p]) {
      await row(c, q, "complete", 50, GHA);
      await row(c, q, "partial", 1, GHA);
    }
    const oldW = await fresh(c, pw, 36);
    const old = await fresh(c, p, 36);
    await c.query(FILE1());
    const nowW = await fresh(c, pw, 36);
    const now = await fresh(c, p, 36);
    assert.equal(now.stale, true);
    assert.equal(now.status, "stale");
    assert.equal(now.clock_source, "complete");
    assert.deepEqual(withoutClock(now), old, "every key of the old answer, equal");
    const at = await c.query(
      `SELECT max(completed_at) = $2::timestamptz AS ok FROM data_sync_log WHERE pipeline = $1 AND status = 'complete'`, [p, now.clock_at]);
    assert.equal(at.rows[0].ok, true, `clock_at ${now.clock_at} is the last complete's end`);
    console.info(`[fix1516 (a)/(d) side by side, rows: complete 50 h ago, partial 1 h ago, max age 36]` +
      ` walker  old: stale ${oldW.stale}, ${oldW.hours_since_complete} h | new: stale ${nowW.stale}, ${nowW.hours_since_complete} h, ${nowW.clock_source}` +
      ` || not a walker  old: stale ${old.stale}, ${old.hours_since_complete} h | new: stale ${now.stale}, ${now.hours_since_complete} h, ${now.clock_source}`);
  });
});

test("clone (e): a stamp 60 days ahead is capped at the row's end + 14 days; a stamp that is not a timestamp is no stamp and nothing raises", async (t) => {
  await inTx(t, async (c) => {
    const p = `${W}_e`;
    await walker(c, p);
    await row(c, p, "complete", 2, { ...GHA, next_due_at: await isoFromNow(c, 60 * 24) });
    await c.query(FILE1());
    const f = await fresh(c, p, 36);
    assert.equal(f.clock_source, "next_due_at");
    const cap = (await c.query(
      `SELECT (max(completed_at) + interval '14 days') = $2::timestamptz AS ok FROM data_sync_log WHERE pipeline = $1`, [p, f.clock_at])).rows[0].ok;
    assert.equal(cap, true, `clock_at ${f.clock_at} is the row's end + 14 days`);
    assert.ok(Math.abs(Number(f.hours_since_complete) + (14 * 24 - 2)) <= 0.01, String(f.hours_since_complete));
    const bad: unknown[] = ["soon", "tomorrow", "now", "2026-02-31T00:00:00.000Z", "2026-12-20", "", "2026-12-20 08:00:00+00", 12345, { at: "x" }];
    for (const [k, stamp] of bad.entries()) {
      const q = `${W}_e${k}`;
      await walker(c, q);
      await row(c, q, "complete", 2, { ...GHA, next_due_at: stamp });
      const g = await fresh(c, q, 36);
      assert.equal(g.clock_source, "walker_run", `${JSON.stringify(stamp)} is no stamp`);
      assert.ok(Math.abs(Number(g.hours_since_complete) - 2) <= 0.01);
    }
  });
});

test("clone (f): a walker with partial rows only is listed with has_closures true and 36 / 60 from registry", async (t) => {
  await inTx(t, async (c) => {
    const p = `${W}_f`;
    await walker(c, p);
    for (const h of [3, 27]) await row(c, p, "partial", h, GHA);
    const old = await entry(c, p);
    assert.ok(old, "listed on the old body");
    assert.equal(old["has_closures"], false);
    assert.equal(old["report_after_hours"], null);
    assert.equal((await fresh(c, p, 48)).status, "missing", "the old body: no complete row is missing");
    await c.query(FILE1());
    const e = await entry(c, p);
    assert.ok(e);
    assert.equal(e["has_closures"], true);
    assert.equal(e["cadence_source"], "registry");
    assert.equal(e["cadence_hours"], 24);
    assert.equal(e["report_after_hours"], 36);
    assert.equal(e["escalate_after_hours"], 60);
    const f = await fresh(c, p, 36);
    assert.equal(f.status, "fresh");
    assert.equal(f.clock_source, "walker_run");
  });
});

test("clone (g): a github_actions `by 0 21 * * *` row reads 24 from the registry; an `at …` row reads nothing", async (t) => {
  await inTx(t, async (c) => {
    const pBy = "zz_cc440_by";
    const pAt = "zz_cc440_at";
    await reg(c, "cc440-by", pBy, "github_actions", "by 0 21 * * *");
    await reg(c, "cc440-at", pAt, "github_actions", "at 0 15 * * 2");
    for (const q of [pBy, pAt]) for (const h of [1, 23, 47, 71, 95]) await row(c, q, "complete", h, GHA);
    const oldBy = await entry(c, pBy);
    const oldAt = await entry(c, pAt);
    assert.equal(oldBy?.["cadence_source"], "observed_median");
    await c.query(FILE1());
    const by = await entry(c, pBy);
    const at = await entry(c, pAt);
    assert.deepEqual([by?.["cadence_hours"], by?.["cadence_source"], by?.["report_after_hours"], by?.["escalate_after_hours"]], [24, "registry", 36, 60]);
    assert.deepEqual(at, oldAt, "an `at …` row gives no cadence: the entry is as it was");
    assert.notEqual(at?.["cadence_source"], "registry");
    assert.equal(at?.["cadence_source"], oldAt?.["cadence_source"]);
    assert.ok(oldBy);
    // Neither is a walker: a `by` row is judged on its complete rows, as before.
    assert.equal((await fresh(c, pBy, 36)).clock_source, "complete");
  });
});

test("clone (h): a hand-run pipeline with two complete rows reads report_after_hours NULL and stays listed; one with five keeps both thresholds", async (t) => {
  await inTx(t, async (c) => {
    const two = "zz_cc440_hand_two";
    const five = "zz_cc440_hand_five";
    for (const h of [1, 25]) await row(c, two, "complete", h);
    for (const h of [1, 25, 49, 73, 97]) await row(c, five, "complete", h);
    const old2 = await entry(c, two);
    assert.ok(old2?.["report_after_hours"] != null, "the old body reports on a guessed cadence");
    await c.query(FILE1());
    const e2 = await entry(c, two);
    const e5 = await entry(c, five);
    assert.ok(e2, "still listed");
    assert.deepEqual([e2["cadence_source"], e2["cadence_support"], e2["report_after_hours"], e2["escalate_after_hours"]], ["observed_median", 1, null, null]);
    assert.deepEqual([e5?.["cadence_source"], e5?.["cadence_support"], e5?.["report_after_hours"], e5?.["escalate_after_hours"]], ["observed_median", 4, 36, 60]);
  });
});

test("clone (i): the read-back RAISEs when an entry moves for another reason — an edited copy that also floors a pg_cron row's stale_after", async (t) => {
  await inTx(t, async (c) => {
    const p = "zz_cc440_pg_cron";
    await reg(c, "cc440-pg-cron", p, "pg_cron", "stale_after 6 hours");
    for (const h of [1, 7]) await row(c, p, "complete", h, { source: "pg_cron" });
    assert.deepEqual([(await entry(c, p))?.["cadence_hours"], (await entry(c, p))?.["cadence_source"]], [6, "registry"]);
    const sql = FILE1();
    const arm = "                 WHEN j.deadline_rule ~* '^stale_after\\s+\\d+(\\.\\d+)?\\s*(second|minute|hour|day|week)s?\\s*$'\n" +
      "                   THEN EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\\s+(.+)$')::interval) / 3600.0\n" +
      "               END)::numeric, 2)) AS registry_h\n      FROM public.job_registry j\n      WHERE j.runner IN";
    assert.equal(sql.split(arm).length - 1, 1, "the body's pg_cron arm, once");
    // Function replacers: the SQL carries `$'`, a pattern in a replacement string.
    const floored = arm.replace("THEN EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\\s+(.+)$')::interval) / 3600.0",
      () => "THEN GREATEST(EXTRACT(epoch FROM substring(j.deadline_rule FROM '^stale_after\\s+(.+)$')::interval) / 3600.0, v_walker_floor_h)");
    assert.notEqual(floored, arm);
    const edited = sql.replace(arm, () => floored);
    assert.notEqual(edited, sql);
    const msg = await refuses(c, edited, /\[fix1516\] read-back failed: .*zz_cc440_pg_cron moved for a reason that is not W1, W3, W4 or M1: cadence_hours 6 -> 24/);
    assert.match(msg, /list_scheduled_rollup_pipelines md5 \w+, expected 93f5950ca08e747cbdd130455ef7ec25/);
    // The file itself, over the same rows, reads back.
    await c.query(sql);
    assert.deepEqual([(await entry(c, p))?.["cadence_hours"], (await entry(c, p))?.["cadence_source"]], [6, "registry"]);
  });
});

test("clone (j): the batch equals the loop over every listed pipeline (the batch's own guard), and a second apply moves nothing", async (t) => {
  await inTx(t, async (c, notices) => {
    const p = `${W}_j`;
    await walker(c, p);
    await row(c, p, "complete", 10, { ...GHA, next_due_at: await isoFromNow(c, 2) });
    await c.query(FILE1());
    const m = await md5s(c);
    assert.deepEqual(m, { fresh: FRESH_NEW, list: LIST_NEW, batch: BATCH }, "the batch is not touched");
    const listed = (await c.query("SELECT public.list_scheduled_rollup_pipelines() AS r")).rows[0].r.pipelines as Array<{ pipeline: string }>;
    const items = listed.map((e) => ({ pipeline: e.pipeline, cadence_hours: 36 }));
    const batch = (await c.query("SELECT public.check_rollup_freshness_batch($1::jsonb) AS b", [JSON.stringify(items)])).rows[0].b as unknown[];
    assert.equal(batch.length, items.length);
    for (const [i, it] of items.entries()) {
      assert.deepEqual(batch[i], await fresh(c, it.pipeline, 36), it.pipeline);
    }
    assert.ok(notices.some((n) => new RegExp(`^\\[fix1516\\] read-back ok: .*batch matches the loop on all ${listed.length} pipelines$`).test(n)), notices.join("\n"));
    notices.length = 0;
    await c.query(FILE1());
    assert.ok(notices.some((n) => /^\[fix1516\] read-back ok: .*; \d+ pipelines listed, 0 moved \(\), every other entry equal/.test(n)), notices.join("\n"));
  });
});
