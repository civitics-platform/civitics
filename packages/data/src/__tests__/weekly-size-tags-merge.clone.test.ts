/**
 * The clone cases of weekly-size-tags-merge.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { PRIOR, read, body, workMemProblems, gateProblems } from "./lib/weekly-size-tags-merge";
import { openClone } from "./lib/clone-db";

const TRIO = ["scan", "delete", "insert"] as const;

// ---------------------------------------------------------------------------
// The local DB — skipped when unreachable.
// ---------------------------------------------------------------------------

type Live = { d: string; cfg: string[] | null };
const live = async (c: Client): Promise<Live> =>
  (await c.query<Live>(
    `SELECT pg_get_functiondef('public.run_rule_taggers(text)'::regprocedure) AS d, proconfig AS cfg
       FROM pg_proc WHERE oid = 'public.run_rule_taggers(text)'::regprocedure`)).rows[0]!;

test("FIX-1284 local (1): the live weekly branch SETs work_mem 64MB before the _scan call; the daily is 64MB (cc-210 M1)", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    assert.deepEqual(workMemProblems((await live(c)).d), []);
  } finally {
    await c.end();
  }
});

test("FIX-1284 local (2): the live procedure calls box_backoff_gate('rule-taggers-weekly', 600) before the lock", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    assert.deepEqual(gateProblems((await live(c)).d), []);
  } finally {
    await c.end();
  }
});

test("FIX-1284 local (3)-(5): proconfig IS NULL; the trio is the 1248 file's; the job's slot and command", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    assert.equal((await live(c)).cfg, null, "(3) a COMMITting procedure carries no proconfig");
    const prior = read(PRIOR);
    for (const f of TRIO) {
      const sig = `public.rebuild_financial_entity_size_tags_${f}()`;
      const src: string = (await c.query<{ s: string }>(
        `SELECT prosrc AS s FROM pg_proc WHERE oid = '${sig}'::regprocedure`)).rows[0]!.s;
      assert.equal(src, body(prior, `CREATE OR REPLACE FUNCTION ${sig.slice(0, -1)}`), `(4) ${sig} is the 1248 body`);
    }
    const job = (await c.query<{ schedule: string; command: string }>(
      "SELECT schedule, command FROM cron.job WHERE jobname = 'rule-taggers-weekly'")).rows[0];
    if (job) {
      assert.equal(job.schedule, "0 16 * * 2", "(5) Tuesday 16:00 UTC");
      assert.equal(job.command, "CALL public.run_rule_taggers('weekly');");
    }
  } finally {
    await c.end();
  }
});
