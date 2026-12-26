/**
 * FIX-1240 — the two donor rollups' industry labels follow a tag change.
 *
 * Runs via:  tsx --test src/__tests__/rollup-industry-labels.test.ts
 *
 * TWO HALVES, the FIX-1212 shape.
 *
 * (v) Source anchors against the shipped migration TEXT — no database, so they
 *     run in CI. The redefinition of refresh_sector_affinity_from_tag_changes()
 *     is +N/-0 against the body it replaces (rule 34: built on the prod body,
 *     byte-equal to 20260927020000_fix918:2461-2739 on 2026-10-03), carries no
 *     SET clause (it COMMITs — FIX-1128), and places the Path 3 hook after the
 *     chunk loop and BEFORE the shadow gate, guarded on v_n_donors, with
 *     query_canceled named before OTHERS (FIX-1028).
 *
 * (i)-(ii) Behavioural, against the local prod-clone. (i) is the function alone
 *     in a rolled-back transaction. (ii) is the real procedure, which COMMITs,
 *     so it changes one donor's tags, CALLs, reads, and the `finally` puts the
 *     tags back and CALLs again so the shadow ends where it started. DOUBLY
 *     gated: skips when the local DB is unreachable, and requires
 *     CIVITICS_DB_HEAVY_TESTS=1 (four CALLs of the nightly procedure).
 *
 * (ii) is the wrong-but-green test (rule 105): against the pre-FIX-1240 body
 *     the CALL completes, the stamp reads complete, and the donor's rows in
 *     both tables still carry the OLD label — the assertions below are what go
 *     red.
 *
 * FIX-1505: the cases that open the local clone are in rollup-industry-labels.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// `__dirname`, not `import.meta.dirname`: tsx transforms this file to CJS.
const MIGRATIONS = path.join(__dirname, "..", "..", "..", "..", "supabase", "migrations");
const MIGRATION = path.join(MIGRATIONS, "20261003010000_fix1240_rollup_industry_labels_follow_tags.sql");
const PRIOR = path.join(MIGRATIONS, "20260927020000_fix918_primary_industry_tag.sql");

const PROC_SIG = "CREATE OR REPLACE PROCEDURE public.refresh_sector_affinity_from_tag_changes()";
const FN_SIG = "CREATE OR REPLACE FUNCTION public.sync_rollup_industry_labels(p_donors uuid[])";

/** The whole CREATE ... $procedure$; statement for the sector-affinity refresh. */
function procedure(src: string): string {
  const i = src.lastIndexOf(PROC_SIG);
  assert.notEqual(i, -1, "procedure not found");
  const rest = src.slice(i);
  const end = rest.indexOf("$procedure$;");
  assert.notEqual(end, -1, "no closing $procedure$;");
  return rest.slice(0, end + "$procedure$;".length);
}

function fn(src: string): string {
  const i = src.indexOf(FN_SIG);
  assert.notEqual(i, -1, "sync_rollup_industry_labels not found in the migration");
  const rest = src.slice(i);
  const end = rest.indexOf("$function$;");
  return rest.slice(0, end + "$function$;".length);
}

const SRC = fs.readFileSync(MIGRATION, "utf8");
const NEW = procedure(SRC);
const OLD = procedure(fs.readFileSync(PRIOR, "utf8"));

// ---------------------------------------------------------------------------
// (v) source anchors
// ---------------------------------------------------------------------------

test("(v) the redefinition is +N/-0 against the body it replaces (rule 34)", () => {
  // Every line of the prior body appears, in order, in the new one: nothing was
  // edited or dropped, only added. A subsequence check, not a diff library.
  const oldLines = OLD.split(/\r?\n/);
  const newLines = NEW.split(/\r?\n/);
  let j = 0;
  for (const line of oldLines) {
    while (j < newLines.length && newLines[j] !== line) j++;
    assert.ok(j < newLines.length, `prior line missing or reordered: ${JSON.stringify(line)}`);
    j++;
  }
  assert.ok(newLines.length > oldLines.length, "the hook added no lines");
});

test("(v) the procedure carries no SET clause and keeps its SET work_mem statement", () => {
  const header = NEW.slice(0, NEW.indexOf("AS $procedure$"));
  assert.doesNotMatch(header, /\bSET\b/, "a SET clause makes the procedure atomic; its COMMITs would fail");
  assert.match(NEW, /^ {2}SET work_mem = '128MB';$/m);
  assert.match(NEW, /pg_try_advisory_lock\(c_lock_key\)/);
  assert.match(NEW, /prod_session_state\(\)->>'defer'/);
});

test("(v) Path 3 syncs the changed donors after the chunk loop and before the shadow gate", () => {
  const loopEnd = NEW.indexOf("  END LOOP;");
  const hook = NEW.indexOf("sync_rollup_industry_labels(v_donors)");
  const gate = NEW.indexOf("IF v_canceled IS NULL AND COALESCE(array_length(v_failures, 1), 0) = 0 THEN");
  assert.ok(loopEnd > 0 && hook > 0 && gate > 0);
  assert.ok(loopEnd < hook && hook < gate, "the hook must sit between the chunk loop and the shadow gate");

  const block = NEW.slice(loopEnd, gate);
  // v_donors is NULL when nothing changed, and NULL means "every row" to the sync.
  assert.match(block, /IF v_canceled IS NULL AND v_n_donors > 0 THEN/);
  const canceled = block.indexOf("WHEN query_canceled THEN");
  const others = block.indexOf("WHEN OTHERS THEN");
  assert.ok(canceled > 0 && others > canceled, "query_canceled must be named before OTHERS (FIX-1028)");
  assert.match(block.slice(canceled, others), /v_canceled := /);
  assert.match(block.slice(others), /v_failures := v_failures \|\| /);
});

test("(v) Path 2 syncs every row after the backfill and before the shadow is seeded", () => {
  const backfill = NEW.indexOf("CALL public.backfill_official_sector_affinity_rollup();");
  const sync = NEW.indexOf("sync_rollup_industry_labels(NULL)");
  const seed = NEW.indexOf("DELETE FROM public.donor_industry_tag_state;");
  assert.ok(backfill > 0 && sync > backfill && seed > sync);
});

test("(v) both stamps carry rollup_labels_updated", () => {
  assert.equal((NEW.match(/'rollup_labels_updated', v_labels/g) ?? []).length, 2);
});

test("(v) the sync function: definer, pinned search_path, no timeout, cron/service grants only", () => {
  const f = fn(SRC);
  const header = f.slice(0, f.indexOf("AS $function$"));
  assert.match(header, /SECURITY DEFINER/);
  assert.match(header, /SET search_path = public/);
  assert.doesNotMatch(header, /statement_timeout/);
  assert.match(SRC, /REVOKE ALL ON FUNCTION public\.sync_rollup_industry_labels\(uuid\[\]\) FROM PUBLIC, anon, authenticated;/);
  assert.match(SRC, /GRANT EXECUTE ON FUNCTION public\.sync_rollup_industry_labels\(uuid\[\]\) TO service_role;/);
  // Both arms touch only what differs, and only donor rows (201 is the tail).
  assert.equal((f.match(/IS DISTINCT FROM \((?:pit|x)\.tag, (?:pit|x)\.display_label\)/g) ?? []).length, 4);
  assert.equal((f.match(/rank <= 200/g) ?? []).length, 2);
  // Only the two label columns are ever SET.
  for (const m of f.matchAll(/SET ([^\n]+)\n\s+FROM x/g)) {
    assert.equal(m[1]!.trim(), "industry_tag = x.tag, industry_label = x.display_label");
  }
});
