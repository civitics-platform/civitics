/**
 * FIX-1563 (cc-544 G) — Illinois's state campaign money gets its monthly slot:
 * one job_registry row and one rollup_watch_overrides row, in
 * supabase/held/fix1563_illinois_monthly_slot.sql until the push moves it
 * (held-function.ts finds it in either place), with its revert beside it.
 *
 * Text (always): the one fenced row parses with check:job-registry's reader and
 * says what the workflow says; the two INSERTs are the file's only writes.
 * Clone (CIVITICS_CLONE_TESTS=1), one REPEATABLE READ transaction that is rolled
 * back, over runs it plants itself (cc-369): applied twice, read back as the
 * canary and the dispatcher read it, refused over a row that is not its own,
 * reverted; no other row of either table moves.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1563-illinois-slot.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Client } from "pg";
import { openClone } from "./lib/clone-db";
import { entry, list, refuses } from "./lib/fix1516-clone";
import { heldFile, revertFile } from "./lib/held-function";
import { read, stripComments } from "./lib/migration-text";
import { classifyGhaDispatch, GHA_DISPATCH_UNIT_PREFIX, type DispatchRegistryRow } from "../scripts/canary-gha-dispatch";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const H = { name: "fix1563_illinois_monthly_slot" };
const JOB = "state-campaign-il", PIPELINE = "state_campaign_il";

/** The row, but for its note. */
const ROW = {
  job: JOB, runner: "github_actions", pipeline: PIPELINE, unit_shape: "atomic", unit_call: `gha-dispatch:${JOB}`, priority: 5,
  deadline_rule: "at 0 16 5 * *", cost_class: "cpu", cap_mb: 16, exclusion_group: null, budget_seconds: 5400, idempotent_refire: true,
};

test("the fenced row is the slot's, its budget the workflow's own, and its note declares no-band", async () => {
  const { parseSeedFences } = (await import(pathToFileURL(path.join(ROOT, "scripts", "check-job-registry.mjs")).href)) as {
    parseSeedFences: (src: string, file: string) => { rows: Array<Record<string, unknown>>; problems: string[] };
  };
  const { rows, problems } = parseSeedFences(heldFile(H), H.name);
  assert.deepEqual(problems, []);
  assert.equal(rows.length, 1);
  const { note, gates, ...rest } = rows[0]!;
  // the reader adds the file and the line to a row
  assert.deepEqual(Object.fromEntries(Object.keys(ROW).map((k) => [k, rest[k]])), ROW);
  assert.equal(String(gates), "{}");
  assert.match(String(note), /^FIX-1563 \(cc-544\): .*no-band/);
  const workflow = read(path.join(ROOT, ".github", "workflows", `${JOB}.yml`));
  assert.equal(Number(/timeout-minutes: (\d+)/.exec(workflow)?.[1]) * 60, ROW.budget_seconds);
  assert.ok(workflow.includes(`--pipeline=${PIPELINE}`), "the workflow closes this pipeline's row");
});

test("the file writes its two rows and nothing else; the revert deletes the same two", () => {
  const file = stripComments(heldFile(H)), revert = stripComments(revertFile(H));
  const outside = file.replace(/DO \$\$[\s\S]*?END \$\$;/g, "").replace(/'(?:[^']|'')*'/g, "''");
  assert.deepEqual([...outside.matchAll(/INSERT INTO (\S+)/g)].map((m) => m[1]), ["public.job_registry", "public.rollup_watch_overrides"]);
  assert.equal(outside.match(/ON CONFLICT \(\w+\) DO NOTHING;/g)?.length, 2);
  const words = file.replace(/'(?:[^']|'')*'/g, "''");
  assert.doesNotMatch(words, /\b(UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE)\b/i);
  for (const f of [words, revert]) assert.doesNotMatch(f, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  const rows = [...file.matchAll(/c_job\s+CONSTANT text := '([^']+)';/g)].map((m) => m[1]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0], rows[1], "the guard and the read-back hold one row");
  assert.ok(rows[0]!.startsWith(/c_job\s+CONSTANT text := '([^']+)';/.exec(revert)![1]!), "and the revert its first four columns");
  assert.deepEqual([...revert.matchAll(/DELETE FROM (\S+) WHERE (.*);/g)].map((m) => [m[1], m[2]]), [
    ["public.job_registry", `job = '${JOB}'`], ["public.rollup_watch_overrides", `pipeline = '${PIPELINE}'`]]);
  assert.doesNotMatch(revert.replace(/'(?:[^']|'')*'/g, "''"), /\b(INSERT|UPDATE|DROP|ALTER|CREATE|TRUNCATE)\b/i);
});

/** Every row of both tables, as stored. */
const stored = async (c: Client): Promise<Record<string, unknown>[]> =>
  (await c.query(`SELECT to_jsonb(j) AS r FROM public.job_registry j UNION ALL SELECT to_jsonb(o) FROM public.rollup_watch_overrides o`)).rows
    .map((x) => x.r as Record<string, unknown>).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const ours = (r: Record<string, unknown>) => r["pipeline"] === PIPELINE;

/** A finished run that ended `h` hours ago. */
const run = (c: Client, h: number) => c.query(
  `INSERT INTO public.data_sync_log (pipeline, status, started_at, completed_at)
   VALUES ($1, 'complete', now() - make_interval(hours => $2) - interval '24 minutes', now() - make_interval(hours => $2))`, [PIPELINE, h]);

test("clone: the two rows, twice; the canary judges the pipeline on 744 h and the stem on 745; no other row or entry moves; the revert", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  try {
    const found = (await stored(c)).filter(ours);
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      await c.query("LOCK TABLE public.job_registry, public.rollup_watch_overrides IN SHARE ROW EXCLUSIVE MODE");
      await c.query("SET LOCAL statement_timeout = '60s'");
      await c.query(revertFile(H)); // a clone the push has reached has them
      await c.query("DELETE FROM public.data_sync_log WHERE pipeline = $1", [PIPELINE]);

      // no run in the canary's window: the file applies, and the pipeline is not judged
      await c.query("SAVEPOINT none");
      await c.query(heldFile(H));
      const quiet = await entry(c, PIPELINE);
      assert.ok(!quiet || (quiet["report_after_hours"] === null && quiet["escalate_after_hours"] === null), JSON.stringify(quiet));
      await c.query("ROLLBACK TO SAVEPOINT none");

      await run(c, 106);
      await run(c, 44);
      const rows = await stored(c), before = await list(c), status = async () => (await c.query("SELECT public.get_dispatcher_status() AS s")).rows[0].s.registry.eligible as number;
      const eligible = await status(), was = before.pipelines.find(ours)!;
      assert.deepEqual([was["cadence_source"], was["cadence_hours"], was["report_after_hours"]], ["observed_median", 62, null], "today: the gap between two runs");

      await c.query(heldFile(H));
      const after = await stored(c), now = await list(c);
      assert.deepEqual(after.filter((r) => !ours(r)), rows, "no other row of either table");
      const [job, watch] = [after.find((r) => r["job"] === JOB)!, after.find((r) => ours(r) && !("job" in r))!];
      assert.deepEqual(Object.fromEntries(Object.keys(ROW).map((k) => [k, job[k]])), ROW);
      assert.deepEqual([job["gates"], job["yield_to"], job["phase_lock"], job["by_window_minutes"], job["anchor_cadence"]], [[], [], false, null, null]);
      assert.deepEqual([watch["cadence_hours"], watch["held_since"], watch["hold_reason"], watch["retired_at"]], [744, null, null, null]);

      const is = now.pipelines.find(ours)!;
      assert.deepEqual(is, { ...was, cadence_hours: 744, cadence_source: "override", report_after_hours: 1116, escalate_after_hours: 1860 });
      assert.deepEqual(now.pipelines.filter((e) => !ours(e)), before.pipelines.filter((e) => !ours(e)), "no other pipeline's entry");
      assert.deepEqual(now.orphans, before.orphans);
      assert.equal(await status(), eligible, "the dispatcher never picks it");

      const registry = (await c.query<DispatchRegistryRow>(
        "SELECT job, unit_call, deadline_rule, updated_at::text AS updated_at FROM public.job_registry WHERE unit_call LIKE $1 ORDER BY job", [`${GHA_DISPATCH_UNIT_PREFIX}%`])).rows;
      const stem = classifyGhaDispatch({}, new Date(), registry, []).stamps.find((s) => s.stem === JOB)!;
      assert.deepEqual([stem.judged, stem.limit_hours, stem.stale], ["slot", 745, false], "before its first slot: judged, and not late");

      await c.query(heldFile(H));
      assert.deepEqual(await stored(c), after, "a second application writes nothing");

      // a row that is not the file's is left alone, by the file and by the revert
      for (const [change, want] of [
        [`UPDATE public.job_registry SET deadline_rule = 'at 0 16 6 * *' WHERE job = '${JOB}'`, /state-campaign-il/],
        [`UPDATE public.rollup_watch_overrides SET cadence_hours = 168 WHERE pipeline = '${PIPELINE}'`, /watch row/],
        [`UPDATE public.rollup_watch_overrides SET held_since = now(), hold_reason = 'a person' WHERE pipeline = '${PIPELINE}'`, /watch row/],
      ] as const) {
        await c.query("SAVEPOINT changed");
        await c.query(change);
        const held = await stored(c);
        await refuses(c, heldFile(H), want);
        await refuses(c, revertFile(H), want);
        assert.deepEqual(await stored(c), held, change);
        await c.query("ROLLBACK TO SAVEPOINT changed");
      }
      await refuses(c, `INSERT INTO public.job_registry (job, runner, pipeline, unit_shape, unit_call, priority, deadline_rule, cost_class, note)
        VALUES ('another', 'github_actions', '${PIPELINE}', 'atomic', 'gha:another.yml', 5, 'at 0 1 * * *', 'cpu', 'x'); ${heldFile(H)}`, /another job already names state_campaign_il: another/);

      await c.query(revertFile(H));
      assert.deepEqual(await stored(c), rows, "the revert leaves both tables as they were");
      assert.deepEqual(await list(c), before);
      notices.length = 0;
      await c.query(revertFile(H));
      assert.deepEqual(notices.map((n) => /: 0 row\(s\) deleted$/.test(n)), [true, true], "a second revert deletes nothing");
    } finally {
      await c.query("ROLLBACK");
    }
    assert.deepEqual((await stored(c)).filter(ours), found, "the clone has the rows it had");
  } finally {
    await c.end();
  }
});
