/**
 * FIX-1516 (cc-420) — the canary judges congress_crs_summaries on a 72 h
 * watch cadence: one rollup_watch_overrides row, a stop-gap until the canary
 * reads next_due_at.
 *   supabase/migrations/20261215001000_fix1516_crs_summaries_watch_cadence_72.sql
 *   scripts/fix1516-revert-crs-watch-cadence.sql   (its revert)
 *
 * Runs via:  tsx --test src/__tests__/fix1516-crs-watch-cadence.test.ts
 *
 * Text (no DB, run in CI): the file is under supabase/migrations/, not
 * supabase/held/; the note names FIX-1516 and 72 / 108 / 180, and the walker's
 * REASK_AFTER_DAYS as the file states it; the revert carries the same note and
 * the session's note (SESSION_HOLD_NOTE) byte for byte; the guards admit a
 * session's hold by SESSION_HOLD_PREFIX (cc-253). No case compares this file's
 * version with another file's (the tripwire cc-401 took out).
 *
 * Clone (CIVITICS_CLONE_TESTS=1), each case one REPEATABLE READ transaction it
 * rolls back, which first deletes the pipeline's override row and its
 * data_sync_log rows and plants its own (cc-369), so nothing a rehearsal or a
 * live clone job wrote decides it:
 *   from no row: the entry reads 72 from override, 108.0 / 180.0, and every
 *     other pipeline's entry is the answer before, key for key; with no closure
 *     in the lookback (the clone's own walker rows) both thresholds read NULL;
 *   from a row a session holds: the thresholds read NULL, the hold stands, and
 *     the row survives clearGuardedHolds()'s two statements with its cadence;
 *   a second apply is one NOTICE and writes nothing;
 *   a row with another cadence, a retired row, a person's hold, or a pipeline
 *     the function does not list RAISE and write nothing;
 *   the revert restores each before-state (no row; the session's NULL row),
 *     refuses a row changed since, and is a NOTICE on a second run.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read } from "./lib/migration-text";
import { SESSION_HOLD_NOTE, SESSION_HOLD_PREFIX } from "../lib/prod-session";
import { FILE1_NAME as FIX1516_FILE1_NAME, FILE2_NAME as FIX1516_FILE2_NAME, fix1516ToOld } from "./lib/fix1516-clone";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const HELD = path.join(ROOT, "supabase", "held");
const FILE_NAME = "20261215001000_fix1516_crs_summaries_watch_cadence_72.sql";
const FILE_PATH = path.join(MIGRATIONS, FILE_NAME);
const REVERT_PATH = path.join(ROOT, "scripts", "fix1516-revert-crs-watch-cadence.sql");
const WALKER_SRC = path.join(ROOT, "packages", "data", "src", "scripts", "backfill-crs-summaries.ts");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const FILE = () => read(FILE_PATH);
const REVERT = () => read(REVERT_PATH);
const PIPELINE = "congress_crs_summaries";

/** A `c_<name> CONSTANT text := '…';` literal, unquoted. */
function literal(src: string, name: string): string {
  const m = new RegExp(`${name}\\s+CONSTANT text := '((?:[^']|'')*)';`).exec(src);
  assert.ok(m, `${name} literal`);
  return m![1]!.replace(/''/g, "'");
}

// ── Text ─────────────────────────────────────────────────────────────────────

test("the file is under supabase/migrations/, and supabase/held/ holds no FIX-1516 file", () => {
  assert.ok(fs.existsSync(FILE_PATH), FILE_NAME);
  const held = fs.existsSync(HELD) ? fs.readdirSync(HELD) : [];
  assert.deepEqual(held.filter((f) => /fix1516/i.test(f)), []);
  // cc-442: FIX-1516's repair (cc-440's two files) are migrations above this
  // one, file 1 then file 2; file 2 deletes this file's row.
  assert.deepEqual(fs.readdirSync(MIGRATIONS).filter((f) => /fix1516/i.test(f)).sort(), [FILE_NAME, FIX1516_FILE1_NAME, FIX1516_FILE2_NAME]);
});

test("the note names FIX-1516 and its numbers: 72 h, 108 h, 180 h, and the walker's REASK_AFTER_DAYS (7 d, 168 h)", () => {
  const note = literal(FILE(), "c_note");
  assert.ok(note.startsWith("FIX-1516 (cc-420) — congress_crs_summaries cadence row: 72 h, "), note);
  for (const s of ["past 108 h", "past 180 h", "REASK_AFTER_DAYS (7 d, 168 h)", "next_due_at", "deletes this row"]) {
    assert.ok(note.includes(s), s);
  }
  const reask = /export const REASK_AFTER_DAYS = (\d+);/.exec(read(WALKER_SRC));
  assert.ok(reask, "REASK_AFTER_DAYS in backfill-crs-summaries.ts");
  assert.equal(Number(reask![1]), 7, "the note's 7 d is the walker's constant");
  // 1.5 x and 2.5 x of 72, the function's override arithmetic.
  assert.deepEqual([72 * 1.5, 72 * 2.5], [108, 180]);
});

test("the revert carries the file's note byte for byte, and the session's note as prod-session.ts writes it", () => {
  assert.equal(literal(REVERT(), "c_note"), literal(FILE(), "c_note"));
  assert.equal(literal(REVERT(), "c_session_note"), SESSION_HOLD_NOTE);
  assert.match(REVERT(), /fix1516-revert-crs-watch-cadence\.sql/);
  assert.match(FILE(), /Revert: scripts\/fix1516-revert-crs-watch-cadence\.sql\./);
});

test("cc-253: both guards admit a session's hold by SESSION_HOLD_PREFIX, and the file touches no hold column", () => {
  assert.equal(SESSION_HOLD_PREFIX, "prod session held: ");
  for (const src of [FILE(), REVERT()]) assert.ok(src.includes(`LIKE '${SESSION_HOLD_PREFIX}%'`));
  const write = /INSERT INTO public\.rollup_watch_overrides[\s\S]*?;/.exec(FILE())![0];
  assert.doesNotMatch(write, /held_since|hold_reason/);
});

// ── Clone ────────────────────────────────────────────────────────────────────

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
/**
 * One rolled-back REPEATABLE READ transaction: every read in it sees one
 * snapshot plus its own writes, so a clone job committing mid-case cannot move
 * another pipeline's entry. The pipeline's own rows go first (cc-369).
 *
 * cc-442: a clone that carries FIX-1516's repair (20261219003000 /
 * 20261219004000) is first put back to the bodies this file was written
 * against, by the repair's two reverts in their order on the raw client
 * (fix1516ToOld, as fix1516-clone.ts's own cases do): on the new bodies the
 * walker reads its registry cadence (W3) and a partial row is a closure (W4),
 * which is the repair's to prove (fix1516-canary-clock.test.ts (f)), not this
 * file's.
 */
async function inTx(t: { skip: (m: string) => void }, fn: (c: Client, notices: string[]) => Promise<void>): Promise<void> {
  const c = await clone(t);
  if (!c) return;
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      await fix1516ToOld(c);
      await c.query("DELETE FROM public.rollup_watch_overrides WHERE pipeline = $1", [PIPELINE]);
      await c.query("DELETE FROM public.data_sync_log WHERE pipeline = $1", [PIPELINE]);
      notices.length = 0;
      await fn(c, notices);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}
async function answer(c: Client): Promise<Answer> {
  return (await c.query("SELECT public.list_scheduled_rollup_pipelines() AS r")).rows[0].r as Answer;
}
const entry = (a: Answer, p = PIPELINE) => a.pipelines.find((e) => e.pipeline === p);
/** The answer without this pipeline: what "every other pipeline" compares. */
const others = (a: Answer) => ({ pipelines: a.pipelines.filter((e) => e.pipeline !== PIPELINE), orphans: a.orphans });
/**
 * The walker's runs as GHA rows: complete every 2 h for five runs (median 2,
 * support 4, so the median may escalate), or one partial (no closure).
 */
async function plantWalker(c: Client, shape: "closures" | "partial_only"): Promise<void> {
  const meta = JSON.stringify({ github_workflow: "gha-dispatch.yml", github_run_id: "cc420", cc420: true });
  const rows = shape === "closures" ? [["complete", 1], ["complete", 3], ["complete", 5], ["complete", 7], ["complete", 9]] : [["partial", 30]];
  for (const [status, h] of rows) {
    await c.query(
      `INSERT INTO public.data_sync_log (pipeline, started_at, completed_at, rows_inserted, rows_updated, status, metadata)
       VALUES ($1, now() - make_interval(hours => $2::int), now() - make_interval(hours => $2::int) + interval '2 minutes', 0, 0, $3, $4::jsonb)`,
      [PIPELINE, h, status, meta],
    );
  }
}
const row = async (c: Client) =>
  (await c.query(
    "SELECT pipeline, cadence_hours::text AS h, note, held_since, hold_reason, retired_at, ctid::text AS ctid FROM public.rollup_watch_overrides WHERE pipeline = $1",
    [PIPELINE],
  )).rows[0] as { pipeline: string; h: string | null; note: string; held_since: Date | null; hold_reason: string | null; retired_at: Date | null; ctid: string } | undefined;
/** A statement that must fail, inside a savepoint so the case's transaction survives. */
async function refuses(c: Client, sql: string, want: RegExp): Promise<void> {
  await c.query("SAVEPOINT r");
  let err: Error | null = null;
  try { await c.query(sql); } catch (e) { err = e as Error; }
  await c.query("ROLLBACK TO SAVEPOINT r");
  assert.ok(err, `expected a refusal matching ${want}`);
  assert.match(err!.message, want);
}
const pick = (e: El | undefined) =>
  e && [e["cadence_hours"], e["cadence_source"], e["report_after_hours"], e["escalate_after_hours"], e["held"]];
const NOTE = () => literal(FILE(), "c_note");

test("clone, from no row: the entry reads 72 from override, 108.0 / 180.0; every other pipeline's entry and the orphans are the answer before", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantWalker(c, "closures");
    const before = await answer(c);
    assert.deepEqual(pick(entry(before)), [2, "observed_median", 3, 5, false], "the median judges it before");
    await c.query(FILE());
    assert.ok(notices.some((n) => /^\[fix1516\] guard: congress_crs_summaries listed on observed_median .* its row is absent$/.test(n)), notices.join("\n"));
    assert.ok(notices.some((n) => /^\[fix1516\] read-back ok: .* entry 72 h from override, report 108\.0, escalate 180\.0, has_closures true; \d+ pipelines listed, none other moved$/.test(n)), notices.join("\n"));
    const r = (await row(c))!;
    assert.deepEqual([r.h, r.note, r.held_since, r.hold_reason, r.retired_at], ["72", NOTE(), null, null, null]);
    const after = await answer(c);
    assert.deepEqual(pick(entry(after)), [72, "override", 108, 180, false]);
    assert.deepEqual(others(after), others(before));
  });
});

test("clone, from no row, a walker with no closure in the lookback (the clone's own state): 72 from override, both thresholds NULL", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantWalker(c, "partial_only");
    const before = await answer(c);
    assert.deepEqual(pick(entry(before)), [168, "default", null, null, false]);
    await c.query(FILE());
    assert.ok(notices.some((n) => /^\[fix1516\] read-back ok: .* entry 72 h from override, report NULL, escalate NULL, has_closures false; /.test(n)), notices.join("\n"));
    const after = await answer(c);
    assert.deepEqual(pick(entry(after)), [72, "override", null, null, false]);
    assert.deepEqual(others(after), others(before));
  });
});

test("clone, from a row a session holds: the thresholds read NULL and the hold stands; the release's two statements leave the row with its cadence, and the entry then reads 108.0 / 180.0", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantWalker(c, "closures");
    await c.query(
      "INSERT INTO public.rollup_watch_overrides (pipeline, held_since, hold_reason, note) VALUES ($1, now(), $2, $3)",
      [PIPELINE, `${SESSION_HOLD_PREFIX}cc-420 rehearsal`, SESSION_HOLD_NOTE],
    );
    const before = await answer(c);
    assert.deepEqual(pick(entry(before)), [2, "observed_median", null, null, true]);
    await c.query(FILE());
    assert.ok(notices.some((n) => /^\[fix1516\] guard: .* its row reads no cadence \(held_since /.test(n)), notices.join("\n"));
    assert.ok(notices.some((n) => /^\[fix1516\] read-back ok: .* entry 72 h from override, report NULL, escalate NULL, has_closures true; /.test(n)), notices.join("\n"));
    let r = (await row(c))!;
    assert.deepEqual([r.h, r.note, r.hold_reason], ["72", NOTE(), `${SESSION_HOLD_PREFIX}cc-420 rehearsal`]);
    assert.ok(r.held_since, "the hold stands");
    assert.deepEqual(others(await answer(c)), others(before));
    // The release: clearGuardedHolds()'s UPDATE and deleteInertHoldRows()'s DELETE (prod-session.ts).
    await c.query("UPDATE public.rollup_watch_overrides SET held_since = NULL, hold_reason = NULL, updated_at = now() WHERE hold_reason LIKE $1", [`${SESSION_HOLD_PREFIX}%`]);
    await c.query(
      "DELETE FROM public.rollup_watch_overrides WHERE note = $1 AND held_since IS NULL AND retired_at IS NULL AND cadence_hours IS NULL",
      [SESSION_HOLD_NOTE],
    );
    r = (await row(c))!;
    assert.deepEqual([r.h, r.note, r.held_since, r.hold_reason], ["72", NOTE(), null, null], "the row survives the release with its cadence");
    assert.deepEqual(pick(entry(await answer(c))), [72, "override", 108, 180, false]);
  });
});

test("clone: a second apply is one NOTICE and writes nothing", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantWalker(c, "closures");
    await c.query(FILE());
    const first = (await row(c))!;
    notices.length = 0;
    await c.query(FILE());
    assert.deepEqual(notices.filter((n) => n.startsWith("[fix1516]")).map((n) => n.replace(/ \(entry: .*\)$/, "")),
      ["[fix1516] already applied: congress_crs_summaries reads cadence_hours 72 with this file's note; nothing written"]);
    assert.equal((await row(c))!.ctid, first.ctid, "no new row version");
  });
});

test("clone, the guards: another cadence, a retired row, a person's hold, and a pipeline the function does not list each RAISE and write nothing", async (t) => {
  await inTx(t, async (c) => {
    await plantWalker(c, "closures");
    const cases: Array<[string, unknown[], RegExp]> = [
      ["INSERT INTO public.rollup_watch_overrides (pipeline, cadence_hours, note) VALUES ($1, 24, 'cc-420 rehearsal: another cadence')", [PIPELINE],
       /\[fix1516\] congress_crs_summaries has a row this file may not touch: cadence_hours 24, /],
      ["INSERT INTO public.rollup_watch_overrides (pipeline, retired_at, note) VALUES ($1, now(), 'cc-420 rehearsal: retired')", [PIPELINE],
       /\[fix1516\] congress_crs_summaries has a row this file may not touch: cadence_hours <NULL>, retired_at 20/],
      ["INSERT INTO public.rollup_watch_overrides (pipeline, held_since, hold_reason, note) VALUES ($1, now(), 'Craig: paused by hand', 'cc-420 rehearsal: a person''s hold')", [PIPELINE],
       /\[fix1516\] congress_crs_summaries has a row this file may not touch: .*hold_reason Craig: paused by hand/],
    ];
    for (const [plant, args, want] of cases) {
      await c.query("SAVEPOINT p");
      await c.query(plant, args);
      const was = await row(c);
      await refuses(c, FILE(), want);
      assert.deepEqual(await row(c), was, "nothing written");
      await c.query("ROLLBACK TO SAVEPOINT p");
    }
    await c.query("DELETE FROM public.data_sync_log WHERE pipeline = $1", [PIPELINE]);
    await refuses(c, FILE(), /\[fix1516\] list_scheduled_rollup_pipelines\(\) does not list congress_crs_summaries/);
    assert.equal(await row(c), undefined);
  });
});

test("clone, the revert: from no row it deletes the row and the whole answer is the first one; from a session's hold it gives back the session's NULL row; a second run is a NOTICE", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantWalker(c, "closures");
    const first = await answer(c);
    await c.query(FILE());
    await c.query(REVERT());
    assert.ok(notices.some((n) => /^\[fix1516-revert\] read-back ok: congress_crs_summaries row deleted; entry 2\.00 h from observed_median, report 3\.0, escalate 5\.0; /.test(n)), notices.join("\n"));
    assert.equal(await row(c), undefined);
    assert.deepEqual(await answer(c), first);
    notices.length = 0;
    await c.query(REVERT());
    assert.deepEqual(notices.filter((n) => n.startsWith("[fix1516-revert]")),
      ["[fix1516-revert] nothing to revert: congress_crs_summaries has no row; nothing written"]);
  });
  await inTx(t, async (c, notices) => {
    await plantWalker(c, "closures");
    await c.query(
      "INSERT INTO public.rollup_watch_overrides (pipeline, held_since, hold_reason, note) VALUES ($1, now(), $2, $3)",
      [PIPELINE, `${SESSION_HOLD_PREFIX}cc-420 rehearsal`, SESSION_HOLD_NOTE],
    );
    const was = (await row(c))!;
    const first = await answer(c);
    await c.query(FILE());
    await c.query(REVERT());
    assert.ok(notices.some((n) => /^\[fix1516-revert\] read-back ok: congress_crs_summaries row set to the session's NULL row; /.test(n)), notices.join("\n"));
    const r = (await row(c))!;
    assert.deepEqual([r.h, r.note, r.held_since, r.hold_reason, r.retired_at], [was.h, was.note, was.held_since, was.hold_reason, was.retired_at]);
    assert.deepEqual(await answer(c), first);
    notices.length = 0;
    await c.query(REVERT());
    assert.deepEqual(notices.filter((n) => n.startsWith("[fix1516-revert]")),
      ["[fix1516-revert] nothing to revert: congress_crs_summaries has the session's inert NULL row; nothing written"]);
  });
});

test("clone, the revert's guards: a row changed since the push, or held by a person since, RAISE and write nothing", async (t) => {
  await inTx(t, async (c) => {
    await plantWalker(c, "closures");
    await c.query(FILE());
    await c.query("SAVEPOINT p");
    await c.query("UPDATE public.rollup_watch_overrides SET cadence_hours = 96 WHERE pipeline = $1", [PIPELINE]);
    await refuses(c, REVERT(), /\[fix1516-revert\] congress_crs_summaries does not read the migration's row: cadence_hours 96, /);
    assert.equal((await row(c))!.h, "96");
    await c.query("ROLLBACK TO SAVEPOINT p");
    await c.query("UPDATE public.rollup_watch_overrides SET held_since = now(), hold_reason = 'Craig: paused by hand' WHERE pipeline = $1", [PIPELINE]);
    await refuses(c, REVERT(), /\[fix1516-revert\] congress_crs_summaries is held by a person since the push/);
    assert.equal((await row(c))!.h, "72");
  });
});
