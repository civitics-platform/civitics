/**
 * FIX-1516 (cc-440) — file 2: fec_bulk's cadence is declared (F1) and
 * cc-420's congress_crs_summaries stop-gap row goes (F2). Built and held by
 * cc-440 in supabase/held-fix1516/, moved into the migrations by cc-442:
 *   supabase/migrations/20261219004000_fix1516_2_fec_bulk_declared_crs_row_deleted.sql
 *   scripts/fix1516-revert-watch-rows.sql      (its revert, the first of two)
 *
 * Runs via:  tsx --test src/__tests__/fix1516-watch-rows.test.ts
 *
 * Text (no DB, run in CI): the file is a migration above file 1; F1's note says what starts
 * fec_bulk (shouldRunFecBulk, fec-hold.ts:58-65, which the tree still has
 * there), its Saturday-then-Sunday pattern, the two medians, and that it is a
 * declaration; F2 matches cc-420's row on its cadence, hold, retirement and
 * note prefix, never an md5; file 2 refuses until file 1's two bodies are
 * live; the revert carries cc-420's note and file 2's byte for byte; the crs
 * revert's header says it finds no row after file 2.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), each case one rolled-back transaction that
 * first sets the two rows as prod holds them before the push (crs: cc-420's
 * row; fec_bulk: none) and plants both pipelines' data_sync_log rows (cc-369):
 *   the file moves the two rows and no other; a second apply is two NOTICEs;
 *   a crs row with another cadence (or a hold) RAISEs and deletes nothing; a
 *   fec_bulk row with other values RAISEs; it refuses before file 1; the
 *   revert restores both, and the clock revert waits for it; after files 1 and
 *   2 a planted walker, fec_bulk and crs read as cc-440's table says.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { read } from "./lib/migration-text";
import {
  FILE1, FILE1_NAME, FILE2, FILE2_NAME, FILE2_PATH, FRESH_NEW, FRESH_OLD, HELD, LIST_NEW, LIST_OLD, MIGRATIONS, REVERT_CLOCK, REVERT_ROWS, ROOT,
  entry, heldFix1516, inTx, isoFromNow, md5s, reg, refuses, row,
} from "./lib/fix1516-clone";

const CC420 = path.join(MIGRATIONS, "20261215001000_fix1516_crs_summaries_watch_cadence_72.sql");
const CRS_REVERT = path.join(ROOT, "scripts", "fix1516-revert-crs-watch-cadence.sql");
const FEC_HOLD = path.join(ROOT, "packages", "data", "src", "pipelines", "fec-hold.ts");
const CRS = "congress_crs_summaries";
const FEC = "fec_bulk";
const GHA = { github_workflow: "cc440-test.yml", github_run_id: "cc440" };

/** A `<name> CONSTANT text … := '…';` literal, unquoted. */
function literal(src: string, name: string): string {
  const m = new RegExp(`${name}\\s+CONSTANT text\\s+:= '((?:[^']|'')*)';`).exec(src);
  assert.ok(m, `${name} literal`);
  return m![1]!.replace(/''/g, "'");
}
const CC420_NOTE = () => literal(read(CC420), "c_note");
const FEC_NOTE = () => literal(FILE2(), "c_fec_note");

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

// cc-442 inverted the HELD case: file 2 is a migration above file 1, and
// neither held directory holds a FIX-1516 file.
test("file 2 is a migration since cc-442: its header says so, it is above file 1, and no FIX-1516 file is held", () => {
  const sql = FILE2();
  assert.doesNotMatch(sql, /NOT A MIGRATION YET/);
  assert.match(sql, /A MIGRATION SINCE cc-442\. Written by cc-440/);
  assert.ok(fs.existsSync(FILE2_PATH));
  assert.deepEqual(fs.readdirSync(MIGRATIONS).filter((f) => /fix1516_[12]_/.test(f)), [FILE1_NAME, FILE2_NAME]);
  assert.ok(FILE1_NAME.slice(0, 14) < FILE2_NAME.slice(0, 14), "file 2 above file 1");
  assert.deepEqual((fs.existsSync(HELD) ? fs.readdirSync(HELD) : []).filter((f) => /fix1516/i.test(f)), []);
  assert.deepEqual(heldFix1516(), [], "supabase/held-fix1516/ holds nothing");
});

test("F1's note says what starts fec_bulk, its pattern, the two medians, and that it is a declaration; fec-hold.ts:58-65 is shouldRunFecBulk", () => {
  const note = FEC_NOTE();
  assert.ok(note.startsWith("FIX-1516 (cc-440) — fec_bulk declaration row: 168 h"), note);
  for (const s of ["shouldRunFecBulk", "the nominal Sunday, a resume state, a drop pending",
    "packages/data/src/pipelines/fec-hold.ts:58-65", "Saturday-then-Sunday", "24.22 h", "83.11 h",
    "A declaration, not a stop-gap: nothing in the database names a code gate's cadence",
    "252 h", "420 h", "Revert: scripts/fix1516-revert-watch-rows.sql"]) {
    assert.ok(note.includes(s), s);
  }
  const lines = fs.readFileSync(FEC_HOLD, "utf8").replace(/\r\n/g, "\n").split("\n");
  assert.match(lines[57]!, /^export function shouldRunFecBulk\($/, "line 58");
  assert.equal(lines[64], "}", "line 65 closes it");
  assert.match(lines.slice(57, 65).join("\n"), /return i\.isWeekly \|\| resumeStatePresent \|\| dropPending;/);
});

test("F2 matches cc-420's row on cadence, hold, retirement and its note's prefix, never an md5; file 2 refuses until file 1 is live; one DO block", () => {
  const sql = FILE2();
  assert.ok(sql.includes("c_crs_lead  CONSTANT text    := 'FIX-1516 (cc-420) — ';"));
  assert.ok(CC420_NOTE().startsWith("FIX-1516 (cc-420) — "), "cc-420's note carries the prefix");
  assert.match(sql, /DELETE FROM public\.rollup_watch_overrides\n\s+WHERE pipeline = c_crs AND cadence_hours = 72 AND held_since IS NULL AND retired_at IS NULL AND starts_with\(note, c_crs_lead\);/);
  const del = sql.slice(sql.indexOf("-- 4. F2"), sql.indexOf("IF NOT v_fec_wrote"));
  assert.doesNotMatch(del, /md5\(v_row\.note\) =|md5\(note\) =/, "no md5 of a note guards F2");
  assert.ok(sql.includes(`c_list_new  CONSTANT text    := '${LIST_NEW}';`));
  assert.ok(sql.includes(`c_fresh_new CONSTANT text    := '${FRESH_NEW}';`));
  assert.match(sql, /INSERT INTO public\.rollup_watch_overrides \(pipeline, cadence_hours, note\) VALUES \(c_fec, c_fec_h, c_fec_note\);/);
  assert.equal((sql.match(/^DO \$\$$/gm) ?? []).length, 1);
});

test("the revert carries cc-420's note and file 2's byte for byte, and the gated run lines in order; the clock revert and the crs revert name file 2", () => {
  const rev = REVERT_ROWS();
  assert.equal(literal(rev, "c_crs_note"), CC420_NOTE(), "the crs row back as 20261215001000 wrote it");
  assert.equal(literal(rev, "c_fec_note"), FEC_NOTE());
  assert.equal(literal(REVERT_CLOCK(), "c_fec_note"), FEC_NOTE(), "the clock revert recognises file 2's row");
  assert.match(rev, /INSERT INTO public\.rollup_watch_overrides \(pipeline, cadence_hours, note\) VALUES \(c_crs, 72, c_crs_note\);/);
  const one = "--   1. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-watch-rows.sql";
  const two = "--   2. node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1516-revert-canary-clock.sql";
  for (const s of [rev, FILE2(), FILE1(), REVERT_CLOCK()]) {
    assert.ok(s.includes(one) && s.includes(two) && s.indexOf(one) < s.indexOf(two));
  }
  assert.ok(read(CRS_REVERT).includes("-- After FIX-1516's file 2 (cc-440, fix1516_2_fec_bulk_declared_crs_row_deleted.sql) it finds no row."));
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

/** The two rows as prod holds them before the push, and both pipelines' rows planted. */
async function stage(c: Client): Promise<void> {
  await c.query("DELETE FROM public.rollup_watch_overrides WHERE pipeline IN ($1, $2)", [CRS, FEC]);
  await c.query("INSERT INTO public.rollup_watch_overrides (pipeline, cadence_hours, note) VALUES ($1, 72, $2)", [CRS, CC420_NOTE()]);
  await c.query("DELETE FROM public.data_sync_log WHERE pipeline IN ($1, $2)", [CRS, FEC]);
  // fec_bulk's Saturday-then-Sunday pairs: gaps 24, 144, 24, 144, 24.
  for (const h of [1, 25, 169, 193, 337, 361]) await row(c, FEC, "complete", h, { github_workflow: "nightly-sync" });
  // crs: a burst, then a complete with nothing left that rests 40 h more.
  await row(c, CRS, "partial", 30, GHA);
  await row(c, CRS, "complete", 3, { ...GHA, next_due_at: await isoFromNow(c, 40) });
}
type Row = { pipeline: string; cadence_hours: string | null; held_since: string | null; hold_reason: string | null; retired_at: string | null; note: string; updated_at: string };
async function rows(c: Client): Promise<Map<string, Row>> {
  const r = await c.query("SELECT pipeline, cadence_hours::text, held_since::text, hold_reason, retired_at::text, note, updated_at::text FROM public.rollup_watch_overrides ORDER BY pipeline");
  return new Map((r.rows as Row[]).map((x) => [x.pipeline, x]));
}

test("clone: the file moves the two rows and no other; a second apply is two NOTICEs and writes nothing", async (t) => {
  await inTx(t, async (c, notices) => {
    await stage(c);
    await c.query(FILE1());
    const before = await rows(c);
    notices.length = 0;
    await c.query(FILE2());
    const after = await rows(c);
    assert.ok(notices.some((n) => /^\[fix1516-2\] read-back ok: fec_bulk row inserted .*; congress_crs_summaries row deleted;/.test(n)), notices.join("\n"));
    assert.equal(after.has(CRS), false, "the crs row is gone");
    const fec = after.get(FEC);
    assert.deepEqual([fec?.cadence_hours, fec?.held_since, fec?.retired_at, fec?.note], ["168", null, null, FEC_NOTE()]);
    for (const p of new Set([...before.keys(), ...after.keys()])) {
      if (p === CRS || p === FEC) continue;
      assert.deepEqual(after.get(p), before.get(p), p);
    }
    notices.length = 0;
    await c.query(FILE2());
    assert.deepEqual(notices, [
      "[fix1516-2] F1 already applied: fec_bulk reads cadence_hours 168 with this file's note; nothing written",
      "[fix1516-2] F2 already applied: congress_crs_summaries has no row; nothing deleted",
    ]);
    assert.deepEqual(await rows(c), after);
  });
});

test("clone: a crs row with another cadence, or held, RAISEs and deletes nothing; a fec_bulk row with other values RAISEs", async (t) => {
  await inTx(t, async (c) => {
    await stage(c);
    await c.query(FILE1());
    const start = await rows(c);
    await c.query("UPDATE public.rollup_watch_overrides SET cadence_hours = 96 WHERE pipeline = $1", [CRS]);
    await refuses(c, FILE2(), /\[fix1516-2\] F2: congress_crs_summaries has a row that is not cc-420's stop-gap: cadence_hours 96/);
    assert.equal((await rows(c)).get(CRS)?.cadence_hours, "96", "nothing deleted");
    assert.equal((await rows(c)).has(FEC), false, "nothing inserted");
    await c.query("UPDATE public.rollup_watch_overrides SET cadence_hours = 72, held_since = now(), hold_reason = 'a person''s hold' WHERE pipeline = $1", [CRS]);
    await refuses(c, FILE2(), /\[fix1516-2\] F2: .*held_since/);
    assert.ok((await rows(c)).has(CRS));
    await c.query("UPDATE public.rollup_watch_overrides SET held_since = NULL, hold_reason = NULL WHERE pipeline = $1", [CRS]);
    for (const [h, note] of [[24, "someone's 24 h"], [168, "another note"]] as const) {
      await c.query("INSERT INTO public.rollup_watch_overrides (pipeline, cadence_hours, note) VALUES ($1, $2, $3)", [FEC, h, note]);
      await refuses(c, FILE2(), /\[fix1516-2\] F1: fec_bulk has a row this file did not write/);
      assert.equal((await rows(c)).get(CRS)?.cadence_hours, "72", "the crs row stands");
      await c.query("DELETE FROM public.rollup_watch_overrides WHERE pipeline = $1", [FEC]);
    }
    const end = await rows(c);
    assert.deepEqual([...end.keys()], [...start.keys()]);
  });
});

test("clone: file 2 refuses before file 1, writing nothing", async (t) => {
  await inTx(t, async (c) => {
    await stage(c);
    const start = await rows(c);
    await refuses(c, FILE2(), /\[fix1516-2\] file 1 is not live: list_scheduled_rollup_pipelines b0cf44e0\w+, check_rollup_freshness 49aaca4f\w+/);
    assert.deepEqual(await rows(c), start);
  });
});

test("clone: the revert restores both rows (a second run is two NOTICEs); the clock revert refuses until it has run, then both bodies are the old ones", async (t) => {
  await inTx(t, async (c, notices) => {
    await stage(c);
    const start = await rows(c);
    await c.query(FILE1());
    await c.query(FILE2());
    await refuses(c, REVERT_CLOCK(), /file 2's fec_bulk row stands — run scripts\/fix1516-revert-watch-rows\.sql first/);
    notices.length = 0;
    await c.query(REVERT_ROWS());
    assert.ok(notices.some((n) => /^\[fix1516-revert-watch-rows\] read-back ok: fec_bulk row deleted; congress_crs_summaries row inserted \(72 h/.test(n)), notices.join("\n"));
    const back = await rows(c);
    assert.deepEqual([...back.keys()], [...start.keys()]);
    for (const [p, r] of start) {
      if (p === CRS) {
        const { updated_at: _u, ...was } = r;
        const { updated_at: _v, ...now } = back.get(p)!;
        assert.deepEqual(now, was, "the crs row as 20261215001000 wrote it, but updated_at");
      } else {
        assert.deepEqual(back.get(p), r, p);
      }
    }
    notices.length = 0;
    await c.query(REVERT_ROWS());
    assert.deepEqual(notices, [
      "[fix1516-revert-watch-rows] fec_bulk has no row; nothing deleted",
      "[fix1516-revert-watch-rows] congress_crs_summaries already reads cc-420's row; nothing written",
    ]);
    await c.query(REVERT_CLOCK());
    const m = await md5s(c);
    assert.deepEqual([m.fresh, m.list], [FRESH_OLD, LIST_OLD]);
    notices.length = 0;
    await c.query(REVERT_CLOCK());
    assert.ok(notices.some((n) => /^\[fix1516-revert-canary-clock\] nothing to revert/.test(n)));
  });
});

test("clone: after files 1 and 2 a planted walker, fec_bulk and crs read as cc-440's table says", async (t) => {
  await inTx(t, async (c) => {
    await stage(c);
    const w = "zz_cc440_walker_t";
    await reg(c, "cc440-walker-t", w, "github_actions", "stale_after 2 hours");
    await row(c, w, "complete", 20, { ...GHA, next_due_at: await isoFromNow(c, -1) });
    for (const h of [8, 6, 4]) await row(c, w, "partial", h, GHA);
    const old = { w: await entry(c, w), fec: await entry(c, FEC), crs: await entry(c, CRS) };
    assert.equal(old.fec?.["cadence_source"], "observed_median");
    assert.deepEqual([old.crs?.["cadence_hours"], old.crs?.["cadence_source"]], [72, "override"]);
    await c.query(FILE1());
    await c.query(FILE2());
    const pick = (e: Record<string, unknown> | undefined) =>
      [e?.["cadence_hours"], e?.["cadence_source"], e?.["report_after_hours"], e?.["escalate_after_hours"]];
    assert.deepEqual(pick(await entry(c, w)), [24, "registry", 36, 60], "the walker");
    assert.deepEqual(pick(await entry(c, FEC)), [168, "override", 252, 420], "fec_bulk");
    assert.deepEqual(pick(await entry(c, CRS)), [24, "registry", 36, 60], "crs");
    const f = (await c.query("SELECT public.check_rollup_freshness($1, 36) AS f", [CRS])).rows[0].f;
    assert.equal(f.clock_source, "next_due_at", "crs on the walker's clock: its stamp 40 h ahead");
    assert.equal(f.stale, false);
  });
});
