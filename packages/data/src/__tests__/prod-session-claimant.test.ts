/**
 * FIX-1213 — prod_session_state() honours a claimant GUC.
 *
 * Runs via:  tsx --test src/__tests__/prod-session-claimant.test.ts
 *
 * TWO HALVES, for the FIX-407 reason (the donor-party-full-rebuild shape).
 *
 * Source anchors against the shipped migration TEXT — no database, so they run
 * in CI: `defer` carries `v_claimant IS NULL`, `held` is the bare lock, the
 * search_path SET clause is restated (rule 34), and the bypass branch comes
 * FIRST in reason_text.
 *
 * Behavioural, against the real reader and a real guarded procedure on the
 * local prod-clone, with three connections:
 *   A — holds pg_advisory_lock(hashtext('prod_supervised_session')), the claim.
 *   B — the CALLer.
 *   C — a bystander (what every pg_cron firing looks like).
 * (i)   B CALLs without the GUC → `skipped`, skip_reason 'prod session held:…'
 *       — the FIX-1213 defect, reproduced (cc-146 §4).
 * (ii)  B SETs the GUC, then CALLs → the terminal row is NOT skipped; from B the
 *       reader says held=true defer=false claimant_bypass=true; from C it still
 *       says defer=true claimant=null.
 * (iii) the GUC set with NO lock → defer=false, claimant_bypass=false.
 * The procedure is refresh_donor_party_rollup_incremental(), with its watermark
 * pinned to max(financial_relationships.updated_at) for the duration so the
 * un-deferred CALL is a caught-up crawl (seconds) rather than the clone's
 * 14-day-lag full rebuild — and restored exactly in `finally`.
 * DOUBLY gated like its sibling: skips when the local DB is unreachable, and
 * requires CIVITICS_DB_HEAVY_TESTS=1.
 *
 * FIX-1505: the cases that open the local clone are in prod-session-claimant.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// `__dirname`, not `import.meta.dirname`: tsx transforms this file to CJS.
const MIGRATION = path.join(
  __dirname, "..", "..", "..", "..",
  "supabase", "migrations", "20260920110000_fix1213_prod_session_claimant_opt_in.sql",
);

const SIG = "CREATE OR REPLACE FUNCTION public.prod_session_state()";

/** The text between the CREATE line and `AS $function$`. */
function header(src: string): string {
  const i = src.indexOf(SIG);
  assert.notEqual(i, -1, "function not found in the migration");
  const rest = src.slice(i);
  const end = rest.indexOf("AS $function$");
  assert.notEqual(end, -1, "no AS $function$");
  return rest.slice(0, end);
}

/** The function body with `--` comments removed, so prose cannot satisfy an anchor. */
function code(src: string): string {
  const i = src.indexOf(SIG);
  const m = src.slice(i).match(/AS \$function\$([\s\S]*?)\$function\$/);
  assert.ok(m, "no dollar-quoted body");
  return (m[1] as string).split("\n").map((l) => l.replace(/--.*$/, "")).join("\n");
}

// ---------------------------------------------------------------------------
// Source anchors — no database.
// ---------------------------------------------------------------------------

test("FIX-1213: defer = held AND the claimant GUC is unset", () => {
  const b = code(fs.readFileSync(MIGRATION, "utf8"));
  assert.match(b, /'defer',\s+v_held AND v_claimant IS NULL,/);
  assert.match(b, /v_claimant := NULLIF\(current_setting\('civitics\.prod_session_claimant', true\), ''\);/);
});

test("FIX-1213: held is still the bare lock — the claim preflight must keep refusing a second claim", () => {
  const b = code(fs.readFileSync(MIGRATION, "utf8"));
  assert.match(b, /'held',\s+v_held,/);
});

test("FIX-1213: the new keys and the bypass branch, first in reason_text", () => {
  const b = code(fs.readFileSync(MIGRATION, "utf8"));
  assert.match(b, /'claimant',\s+v_claimant,/);
  assert.match(b, /'claimant_bypass',\s+v_held AND v_claimant IS NOT NULL,/);
  const rt = b.slice(b.indexOf("'reason_text'"));
  const bypass = rt.indexOf("WHEN v_held AND v_claimant IS NOT NULL");
  const held = rt.indexOf("WHEN v_held AND v_label IS NOT NULL");
  assert.ok(bypass > -1 && held > -1 && bypass < held, "the bypass branch must come before the plain held branch");
  assert.match(rt, /'prod session held by this claimant: ' \|\| v_claimant/);
});

test("FIX-1213: the SET search_path clause is restated (rule 34) and nothing else is SET", () => {
  const h = header(fs.readFileSync(MIGRATION, "utf8"));
  assert.match(h, /SET search_path TO 'public', 'pg_catalog'/);
  assert.doesNotMatch(h, /statement_timeout/);
});
