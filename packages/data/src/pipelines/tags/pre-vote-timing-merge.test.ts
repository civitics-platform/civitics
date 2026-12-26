/**
 * FIX-1178 (a) — the pre-vote-timing MERGE, source anchors + behavioural proof.
 *
 * Runs via:  tsx --test src/pipelines/tags/pre-vote-timing-merge.test.ts
 *
 * TWO HALVES, for the FIX-407 reason. The source anchors assert properties of
 * the migration TEXT that no behavioural test can see — that the PROCEDURE
 * still carries no `SET` clause (FIX-1128: a proconfig'd routine cannot COMMIT,
 * and this one does), and that the planner GUCs sit on `_scan()` and nowhere
 * else. Those are claims about the shipped DDL, so they are tested against the
 * shipped DDL and they run everywhere, CI included.
 *
 * The behavioural half tests the three functions against real rows, because a
 * TypeScript reimplementation of a set difference would test a copy rather than
 * the shipped SQL. It is DOUBLY gated: it skips when the local Docker DB is
 * unreachable (the `detector-coverage.test.ts` shape, so CI is inert), and it
 * additionally requires CIVITICS_DB_HEAVY_TESTS=1 because it runs the FR x votes
 * scan THREE times and that is tens of seconds on a prod clone, not
 * milliseconds. Its own wall is printed so the cost is never a surprise.
 *
 * Every fixture is written inside a transaction that is ALWAYS rolled back.
 *
 * FIX-1505: the cases that open the local clone are in pre-vote-timing-merge.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// `__dirname`, not `import.meta.dirname`: tsx transforms this file to CJS, where
// import.meta.dirname is undefined. The sibling source-anchor suite
// (promote-rpc-precedence.test.ts) resolves it the same way for the same reason.
const MIGRATION = path.join(
  __dirname, "..", "..", "..", "..", "..",
  "supabase", "migrations", "20260920080000_fix1178a_pre_vote_timing_merge.sql",
);

/** The text between a routine's CREATE line and its `AS $function$` / `AS $procedure$`. */
function header(src: string, signature: string): string {
  const i = src.indexOf(signature);
  assert.notEqual(i, -1, `routine header not found: ${signature}`);
  const rest = src.slice(i);
  const end = rest.search(/AS \$(function|procedure)\$/);
  assert.notEqual(end, -1, `no AS $...$ after ${signature}`);
  return rest.slice(0, end);
}

/** A routine's body, between its opening and closing dollar-quote. */
function body(src: string, signature: string): string {
  const i = src.indexOf(signature);
  assert.notEqual(i, -1, `routine not found: ${signature}`);
  const rest = src.slice(i);
  const m = rest.match(/AS \$(function|procedure)\$([\s\S]*?)\$\1\$/);
  assert.ok(m, `no dollar-quoted body after ${signature}`);
  return m[2] as string;
}

// ---------------------------------------------------------------------------
// (i) Source anchors — no database, so these run in CI.
// ---------------------------------------------------------------------------

test("FIX-1178 (a): the PROCEDURE takes no SET clause (FIX-1128 / transaction control)", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  const h = header(src, "CREATE OR REPLACE PROCEDURE public.run_rule_taggers");
  assert.doesNotMatch(
    h,
    /\bSET\s+\w+\s*(=|TO)/,
    "run_rule_taggers COMMITs; ANY proconfig SET makes it atomic and it dies at the first COMMIT",
  );
});

test("FIX-1178 (a): no routine in this migration carries SET statement_timeout", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  for (const sig of [
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_scan",
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_delete",
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_insert",
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags(",
    "CREATE OR REPLACE PROCEDURE public.run_rule_taggers",
  ]) {
    assert.doesNotMatch(
      header(src, sig),
      /SET\s+statement_timeout/i,
      `${sig}: a routine-level statement_timeout is INERT (FIX-1128) — it bounds nothing and reads as if it did`,
    );
  }
});

test("FIX-1178 (a): the planner GUCs are on _scan() and on nothing else", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");

  const scan = header(src, "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_scan");
  assert.match(scan, /SET enable_hashjoin TO 'off'/, "_scan owns the correlated EXISTS over votes");
  assert.match(scan, /SET enable_mergejoin TO 'off'/, "_scan owns the correlated EXISTS over votes");

  for (const sig of [
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_delete",
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_insert",
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags(",
  ]) {
    const h = header(src, sig);
    assert.doesNotMatch(h, /enable_hashjoin/, `${sig}: there is no join here these could help`);
    assert.doesNotMatch(h, /enable_mergejoin/, `${sig}: the anti-join WANTS a hash anti-join`);
    // search_path is still mandatory on every SECURITY DEFINER routine.
    assert.match(h, /SET search_path TO 'public', 'pg_temp'/, `${sig}: SECURITY DEFINER needs a pinned search_path`);
  }
});

test("FIX-1178 (a): _delete carries the shrink guard, and it RAISEs rather than logging", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  const b = body(src, "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_delete");
  assert.match(b, /v_des < v_cur \* 0\.5/, "the 50% floor is the guard");
  assert.match(b, /RAISE EXCEPTION/, "a WARNING would be wrong-but-green — the transaction must roll back");
  assert.match(b, /refusing a shrink past 50/, "the message has to say what it refused and why");
});

test("FIX-1178 (a): every temp-table reference is pg_temp-qualified", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  for (const sig of [
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_scan",
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_delete",
    "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_insert",
  ]) {
    const b = body(src, sig);
    // `CREATE TEMP TABLE pvt_desired` is the one unqualified mention that is
    // correct — TEMP already names the schema. Every OTHER mention must carry
    // pg_temp., or a public.pvt_desired would silently win the search_path.
    const bare = b.match(/(?<!pg_temp\.)(?<!TEMP TABLE )\bpvt_desired\b/g) ?? [];
    assert.equal(
      bare.length,
      0,
      `${sig}: ${bare.length} unqualified pvt_desired reference(s) — search_path is 'public','pg_temp', so public wins`,
    );
  }
});

test("FIX-1178 (a): _insert's anti-join keys on the UNIQUE columns, not on generated_by", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  const b = body(src, "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags_insert");
  const anti = b.slice(b.indexOf("WHERE NOT EXISTS"), b.indexOf("ON CONFLICT"));
  assert.match(anti, /t\.entity_type\s*=\s*'financial_entity'/);
  assert.match(anti, /t\.entity_id\s*=\s*d\.entity_id/);
  assert.match(anti, /t\.tag\s*=\s*'pre_vote_timing'/);
  assert.match(anti, /t\.tag_category\s*=\s*'internal'/);
  assert.doesNotMatch(
    anti,
    /generated_by/,
    "generated_by is NOT in the unique key; including it would make the INSERT collide with a manual row every night",
  );
});

test("FIX-1178 (a): the wrapper calls scan, then delete, then insert, in that order", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  const b = body(src, "CREATE OR REPLACE FUNCTION public.rebuild_pre_vote_timing_tags(");
  const iScan = b.indexOf("_tags_scan()");
  const iDel = b.indexOf("_tags_delete()");
  const iIns = b.indexOf("_tags_insert()");
  assert.ok(iScan > -1 && iDel > -1 && iIns > -1, "all three halves must be called");
  assert.ok(iScan < iDel, "the desired set must exist before the DELETE reads it");
  assert.ok(iDel < iIns, "delete current\\desired before inserting desired\\current");
});

test("FIX-1178 (a): the daily branch stamps three phases and the two set sizes", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  const b = body(src, "CREATE OR REPLACE PROCEDURE public.run_rule_taggers");
  assert.match(b, /'scan',\s*round/, "scan is the phase FIX-1178 (a) adds");
  assert.match(b, /'delete',\s*round/);
  assert.match(b, /'insert',\s*round/);
  // Absent, not null, on a branch that measured nothing — the FIX-1178 (d)
  // discipline, extended rather than re-invented.
  assert.match(
    b,
    /CASE WHEN v_desired IS NULL THEN '\{\}'::jsonb/,
    "the weekly branch must not grow two misleading zeroes",
  );
});
