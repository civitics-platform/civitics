/**
 * FIX-1212 — the donor-party full rebuild in sixteen bounded, resumable windows.
 *
 * Runs via:  tsx --test src/__tests__/donor-party-full-rebuild.test.ts
 *
 * TWO HALVES, for the FIX-407 reason (the pre-vote-timing-merge shape).
 *
 * (v) Source anchors against the shipped migration TEXT — no database, so they
 *     run in CI: the procedure carries no SET clause (it COMMITs; FIX-1128), no
 *     statement_timeout is set anywhere, every EXCEPTION block names
 *     query_canceled before OTHERS (FIX-1028), parallel is off, and the window
 *     bound sits on all THREE sources. That last one is the trap measured in
 *     cc-146 read 4: bounding only financial_relationships leaves the planner
 *     hashing ALL of financial_entities (305,720 kB on the clone) in every
 *     window — the peak the windows exist to remove, sixteen times over.
 *
 * (i)-(iv) Behavioural, against the real procedure on the local prod-clone.
 *     The procedure COMMITs, so nothing here can be wrapped in a rolled-back
 *     transaction: each phase moves the watermark back, CALLs, reads what
 *     landed, and the `finally` restores pipeline_state exactly as found. The
 *     MV is left freshly rebuilt, which is what the cron would have done.
 *     DOUBLY gated: skips when the local DB is unreachable, and requires
 *     CIVITICS_DB_HEAVY_TESTS=1 because it runs four full rebuilds plus one
 *     whole-table aggregate (minutes on a clone, not milliseconds). Every
 *     phase prints its numbers.
 *
 * FIX-1505: the cases that open the local clone are in donor-party-full-rebuild.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// `__dirname`, not `import.meta.dirname`: tsx transforms this file to CJS.
const MIGRATION = path.join(
  __dirname, "..", "..", "..", "..",
  "supabase", "migrations", "20260920100000_fix1212_donor_party_full_rebuild_windowed.sql",
);

const SIG = "CREATE OR REPLACE PROCEDURE public.refresh_donor_party_rollup_incremental()";

/** The text between the CREATE line and `AS $procedure$`. */
function header(src: string): string {
  const i = src.indexOf(SIG);
  assert.notEqual(i, -1, "procedure not found in the migration");
  const rest = src.slice(i);
  const end = rest.indexOf("AS $procedure$");
  assert.notEqual(end, -1, "no AS $procedure$");
  return rest.slice(0, end);
}

/** The procedure body, between its dollar-quotes. */
function body(src: string): string {
  const i = src.indexOf(SIG);
  const m = src.slice(i).match(/AS \$procedure\$([\s\S]*?)\$procedure\$/);
  assert.ok(m, "no dollar-quoted body");
  return m[1] as string;
}

/** SQL with `--` comments removed, so an anchor cannot be satisfied by prose. */
function code(sql: string): string {
  return sql
    .split("\n")
    .map((l) => l.replace(/--.*$/, ""))
    .join("\n");
}

// ---------------------------------------------------------------------------
// (v) Source anchors — no database.
// ---------------------------------------------------------------------------

test("FIX-1212 (v): the procedure takes no SET clause — it COMMITs, and a proconfig'd routine cannot", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  assert.doesNotMatch(header(src), /\bSET\s+\w+/i);
});

test("FIX-1212 (v): no statement_timeout is SET anywhere in the migration (FIX-1128: inert in a routine)", () => {
  const src = code(fs.readFileSync(MIGRATION, "utf8"));
  assert.doesNotMatch(src, /SET\s+(LOCAL\s+)?statement_timeout/i);
  assert.doesNotMatch(src, /set_config\s*\(\s*'statement_timeout'/i);
});

test("FIX-1212 (v): every EXCEPTION block names query_canceled BEFORE OTHERS (FIX-1028)", () => {
  const b = code(body(fs.readFileSync(MIGRATION, "utf8")));
  const blocks = b.split(/\bEXCEPTION\b/).slice(1);
  assert.ok(blocks.length >= 2, `expected the window block and the slice block, found ${blocks.length}`);
  for (const [n, blk] of blocks.entries()) {
    const qc = blk.search(/WHEN\s+query_canceled\s+THEN/);
    const others = blk.search(/WHEN\s+OTHERS\s+THEN/);
    assert.ok(qc > -1, `EXCEPTION block ${n + 1} has no query_canceled handler`);
    assert.ok(others > -1, `EXCEPTION block ${n + 1} has no OTHERS handler`);
    assert.ok(qc < others, `EXCEPTION block ${n + 1}: WHEN OTHERS does not match 57014, so it must come second`);
  }
});

test("FIX-1212 (v): parallel is off, as a plain SET beside work_mem (survives the per-window COMMITs)", () => {
  const b = code(body(fs.readFileSync(MIGRATION, "utf8")));
  assert.match(b, /^\s*SET max_parallel_workers_per_gather = 0;/m);
  assert.match(b, /^\s*SET work_mem = '256MB';/m);
  assert.doesNotMatch(b, /SET LOCAL max_parallel_workers_per_gather/, "SET LOCAL would reset at the first COMMIT");
});

test("FIX-1212 (v): the window bound is on financial_relationships, entity_tags AND financial_entities", () => {
  const b = code(body(fs.readFileSync(MIGRATION, "utf8")));
  // The three bound fragments are built once each…
  assert.match(b, /v_fr_w := format\('fr\.from_id >= %L::uuid'/);
  assert.match(b, /v_et_w := format\('et\.entity_id >= %L::uuid'/);
  assert.match(b, /v_fe_w := format\('fe\.id >= %L::uuid'/);
  // …and each lands in its own source inside the stage.
  const stage = b.slice(b.indexOf("CREATE TEMP TABLE dpr_stage_w"), b.indexOf("$stage$, v_fr_w"));
  assert.match(stage, /AND fr\.from_type = 'financial_entity'\s+AND %1\$s/);
  assert.match(stage, /AND et\.tag_category = 'industry'\s+AND %2\$s/);
  assert.match(stage, /ON fe\.id = a\.donor_id AND %3\$s/, "unbounded, this join hashes ALL of financial_entities per window");
  assert.doesNotMatch(b, /CREATE TEMP TABLE dpr_stage AS/, "the whole-table stage is gone");
});

test("FIX-1212 (v): the cursor is written inside the window's block, after its apply — same transaction", () => {
  const b = code(body(fs.readFileSync(MIGRATION, "utf8")));
  const loop = b.slice(b.indexOf("FOR i IN 1..16 LOOP"), b.indexOf("END LOOP;"));
  const iInsert = loop.indexOf("INSERT INTO public.donor_party_rollup_mv");
  const iCursor = loop.indexOf("VALUES (c_cursor_key");
  const iExc = loop.indexOf("EXCEPTION");
  const iLocals = loop.indexOf("v_done     := v_done || i;");
  assert.ok(iInsert > -1 && iCursor > -1 && iExc > -1 && iLocals > -1);
  assert.ok(iInsert < iCursor, "the cursor may only name a window after its rows are in");
  assert.ok(iCursor < iLocals, "locals are not rolled back — they update only after every DB write");
  assert.ok(iLocals < iExc, "all of it inside the window's subtransaction");
});

test("FIX-1212 (v): the grants are restated — service_role only", () => {
  const src = fs.readFileSync(MIGRATION, "utf8");
  assert.match(src, /REVOKE ALL ON PROCEDURE public\.refresh_donor_party_rollup_incremental\(\) FROM PUBLIC, anon, authenticated;/);
  assert.match(src, /GRANT EXECUTE ON PROCEDURE public\.refresh_donor_party_rollup_incremental\(\) TO service_role;/);
});
