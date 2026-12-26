/**
 * FIX-1211 — rebuild_ec_donation_edges_for_donors(uuid[]).
 *
 * Runs via:  tsx --test src/__tests__/ec-donation-edges-for-donors.test.ts
 *
 * (v) Drift, against the migration TEXT — no database, so it runs in CI. The
 *     function's two aggregations are a COPY of rebuild_ec_donations_incr_window
 *     with only the predicate changed. If either side's strength expression,
 *     relationship_type list, evidence cap or column list moves, this goes red
 *     rather than letting a scoped repair write a different edge than the crawl
 *     would.
 *     FIX-1504 (cc-445 H3): each side is its function's NEWEST definer under
 *     supabase/migrations/, found by scanning, not a named file (until cc-445 the
 *     window was 20260819030000_fix1069's, which FIX-1441's 20261122000000
 *     replaced, so the check guarded a body prod no longer ran). A tripwire names
 *     both files: a later definer turns it red until someone re-reads this check.
 *     H4: per arm, the agg CTE (predicate lines aside), the INSERT's column list
 *     and its SELECT from agg; the INSERT's target aside (the window builds a temp
 *     set and merges; the repair deletes its donors' edges and inserts).
 *     Pointed at FIX-1441's body, FIX-1211's repair differed in the evidence
 *     order alone: D5's `, fr.id` tie-break, on both arms. FIX-1525 is that
 *     catch-up: held by cc-445, a migration since cc-451 (…_fix1525_1_…) and the
 *     repair's newest definer. The cases compare it with the window, pin the two
 *     lines it moved in 20261003020000's body, and check that it is the one
 *     FIX-1525 migration and supabase/held/ holds no copy.
 *
 * (i) Behavioural, against the local prod-clone, inside one transaction that is
 *     ROLLED BACK — the function does not COMMIT, so nothing persists. Synthetic
 *     donors (random uuids; FR has no FK), so no real edge is touched. DOUBLY
 *     gated like the other heavy files: skips when the local DB is unreachable,
 *     and requires CIVITICS_DB_HEAVY_TESTS=1 (FIX-1263). Every (i) case holds
 *     the entity_connections_rebuild advisory key — the holder case at session
 *     level, the rolled-back cases as the function's transaction-level lock
 *     until ROLLBACK (the drain case for ~25 s) — and prod_session_state()
 *     counts any backend's writer key, so a concurrent file's claim test
 *     (src/lib/prod-session.test.ts) is refused. The heavy run serialises
 *     files (run-tests.mjs, --test-concurrency=1), so they never overlap there.
 *     cc-445 H8, cc-451: the FIX-1525 cases re-apply its migration inside that
 *     transaction, on a clone that already holds it; the old body, where a case
 *     needs it, comes from the revert.
 *
 * The wrong-but-green line (rule 105): after the donation row is deleted the
 *     edge still reads 215399 / 2 — the pre-FIX-1211 state, which no writer
 *     repairs — and the test asserts that BEFORE calling the function.
 *
 * FIX-1505: the cases that open the local clone are in ec-donation-edges-for-donors.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { header, read, stripComments } from "./lib/migration-text";
import {
  ROOT,
  MIGRATIONS,
  OLD_MD5,
  NEW_MD5,
  newestDefiner,
  REPAIR_FILE,
  REPAIR_SRC,
  REVERT_SRC,
} from "./lib/ec-donation-edges-for-donors";

const REPAIR_SIG = "FUNCTION public.rebuild_ec_donation_edges_for_donors(p_from_ids uuid[])";
const WINDOW_SIG = "FUNCTION public.rebuild_ec_donations_incr_window(";

/** FIX-1525 (cc-445 H6): the repair's catch-up; a migration since cc-451, found by its suffix. */
const NEW_FIX = "FIX-1525";
const NEW_SUFFIX = "_fix1525_1_ec_donation_edges_for_donors_tie_break.sql";
const OLD_FILE = "20261003020000_fix1211_scoped_donation_edge_rebuild.sql";

const OLD_ORDER_LINE = "      (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST))[1:100] AS evidence_ids";
const NEW_ORDER_LINE = "      (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST, fr.id))[1:100] AS evidence_ids";

function body(src: string, sig: string): string {
  const i = src.indexOf(sig);
  assert.notEqual(i, -1, `${sig} not found`);
  // fix1069 quotes its body with $$, the newer files with $function$.
  const m = src.slice(i).match(/AS (\$(?:function)?\$)([\s\S]*?)\1/);
  assert.ok(m, "no dollar-quoted body");
  return m[2]!;
}
const WINDOW_FILE = newestDefiner("rebuild_ec_donations_incr_window");
const OLD_SRC = read(path.join(MIGRATIONS, OLD_FILE));
/** The repair as the migrations leave it (FIX-1525's), as 20261003020000 wrote it, and the window. */
const LIVE = body(REPAIR_SRC, REPAIR_SIG);
const OLD = body(OLD_SRC, REPAIR_SIG);
const WINDOW = body(read(path.join(MIGRATIONS, WINDOW_FILE)), WINDOW_SIG);

/** Drop the predicate lines — the one place the copy is allowed to differ. */
function normalised(block: string): string {
  return block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .filter(
      (l) =>
        // incr_window's windowed dirty-set join
        !l.startsWith("INNER JOIN public.ec_donations_incr_dirty d") &&
        !l.startsWith("ON d.from_type = fr.from_type AND d.from_id = fr.from_id") &&
        !l.startsWith("AND d.from_id >= p_lo") &&
        !l.startsWith("AND (p_hi IS NULL OR d.from_id < p_hi)") &&
        // FIX-1211's donor list
        l !== "AND fr.from_type = 'financial_entity'" &&
        l !== "AND fr.from_id = ANY (p_from_ids)",
    )
    .join("\n");
}

/**
 * H4: one arm — the `WITH agg AS ( … )` CTE, the INSERT's column list and its SELECT
 * from agg, the INSERT's target aside (the window inserts into its temp set, the
 * repair into entity_connections through an `inserted` CTE).
 */
const ARM = /WITH agg AS \(\n([\s\S]*?)\n\s*\)(?:, inserted AS \(\n)?\s*INSERT INTO \S+ \(\n([\s\S]*?)\n\s*\)\n\s*SELECT\n([\s\S]*?)\n\s*FROM agg a/g;
type Arm = { agg: string; cols: string; sel: string };
const arms = (b: string): Arm[] =>
  [...b.matchAll(ARM)].map((m) => ({ agg: normalised(m[1]!), cols: normalised(m[2]!), sel: normalised(m[3]!) }));

/** Lines of `b` not in `a` and of `a` not in `b`, as multisets. */
function lineDiff(a: string, b: string): { removed: string[]; added: string[] } {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const l of s.split("\n")) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const ca = count(a), cb = count(b);
  const removed: string[] = [], added: string[] = [];
  for (const [l, n] of ca) for (let i = 0; i < n - (cb.get(l) ?? 0); i++) removed.push(l);
  for (const [l, n] of cb) for (let i = 0; i < n - (ca.get(l) ?? 0); i++) added.push(l);
  return { removed, added };
}

const md5 = (s: string) => crypto.createHash("md5").update(s, "utf8").digest("hex");

// ---------------------------------------------------------------------------
// (v) drift
// ---------------------------------------------------------------------------

test("(v) H3 tripwire: the newest definers are FIX-1441's window and FIX-1525's repair", () => {
  assert.equal(WINDOW_FILE, "20261122000000_fix1441_ec_donations_incr_window_merge.sql",
    "a later file defines the window: re-read this check against it");
  assert.ok(REPAIR_FILE.endsWith(NEW_SUFFIX), `a later file defines the repair (${REPAIR_FILE}): re-read this check against it`);
});

test("(v) the repair's two arms are the window's, predicate and INSERT target aside", () => {
  const a = arms(LIVE);
  const b = arms(WINDOW);
  assert.equal(a.length, 2, "expected the donation and the opposition arm");
  assert.equal(b.length, 2, "rebuild_ec_donations_incr_window changed shape");
  for (const [i, name] of ["donation", "opposition"].entries()) {
    assert.equal(a[i]!.agg, b[i]!.agg, `${name} arm's agg drifted from the crawl's`);
    assert.equal(a[i]!.cols, b[i]!.cols, `${name} arm's column list drifted from the crawl's`);
    assert.equal(a[i]!.sel, b[i]!.sel, `${name} arm's edge row drifted from the crawl's`);
  }
});

test("(v) FIX-1525's body differs from 20261003020000's in exactly the two ORDER BYs; header and grants equal", () => {
  assert.equal(md5(OLD), OLD_MD5);
  assert.equal(md5(LIVE), NEW_MD5);
  assert.deepEqual(lineDiff(OLD, LIVE), { removed: [OLD_ORDER_LINE, OLD_ORDER_LINE], added: [NEW_ORDER_LINE, NEW_ORDER_LINE] });
  assert.equal(header(REPAIR_SRC, REPAIR_SIG), header(OLD_SRC, REPAIR_SIG), "signature, RETURNS, LANGUAGE, SECURITY DEFINER, SET search_path");
  for (const g of [
    "REVOKE ALL ON FUNCTION public.rebuild_ec_donation_edges_for_donors(uuid[]) FROM PUBLIC, anon, authenticated;",
    "GRANT EXECUTE ON FUNCTION public.rebuild_ec_donation_edges_for_donors(uuid[]) TO service_role;",
  ]) {
    assert.ok(OLD_SRC.includes(g) && REPAIR_SRC.includes(g), g);
  }
  // The guard admits both bodies; the read-back wants the new one.
  assert.ok(REPAIR_SRC.includes(`IF v_md5 IS DISTINCT FROM '${OLD_MD5}' AND v_md5 IS DISTINCT FROM '${NEW_MD5}' THEN`));
  assert.ok(REPAIR_SRC.includes(`IF v_md5 IS DISTINCT FROM '${NEW_MD5}'\n`));
  // No SET but the function's own search_path (its CREATE, header compared above), and no transaction of its own.
  const outside = stripComments(REPAIR_SRC).replace(/CREATE OR REPLACE FUNCTION[\s\S]*?\$function\$;/g, "");
  assert.doesNotMatch(outside, /^\s*(SET|RESET|BEGIN;|COMMIT;)/m);
});

test("(v) FIX-1525's file is a migration and the only one that is FIX-1525's; its header says so; supabase/held/ holds no copy (cc-451)", () => {
  const all = fs.readdirSync(MIGRATIONS);
  assert.deepEqual(all.filter((f) => /fix1525/i.test(f)), [REPAIR_FILE], "exactly one migration file is FIX-1525's");
  // FIX-1458's file, pushed with it, names it once in its header.
  assert.deepEqual(all.filter((f) => read(path.join(MIGRATIONS, f)).includes(NEW_FIX) && !/_fix1458_1_/.test(f)), [REPAIR_FILE]);
  assert.match(REPAIR_SRC, /^-- A MIGRATION\. Built and held by cc-445 in supabase\/held\/; cc-451 moved it here$/m);
  assert.doesNotMatch(REPAIR_SRC, /NOT A MIGRATION YET/);
  const held = path.join(ROOT, "supabase", "held");
  assert.deepEqual(fs.existsSync(held) ? fs.readdirSync(held).filter((f) => /fix1525/i.test(f)) : [], [], "supabase/held/ holds no FIX-1525 file");
});

test("(v) the strength expression, the relationship_type lists and the window's evidence cap, on both bodies", () => {
  const strength = /LEAST\(0\.999, GREATEST\(0\.001,\s+LOG\(10, GREATEST\(a\.total_cents \/ 100\.0, 1\.0\)\) \/ 8\.0\s+\)\)::numeric\(4,3\)/g;
  const cap = /\(ARRAY_AGG\(fr\.id ORDER BY fr\.occurred_at DESC NULLS LAST, fr\.id\)\)\[1:100\]/g;
  for (const [name, src] of [["repair", LIVE], ["window", WINDOW]] as const) {
    assert.equal((src.match(strength) ?? []).length, 2, `${name}: strength`);
    assert.equal((src.match(cap) ?? []).length, 2, `${name}: the window's evidence cap`);
    assert.match(src, /WHERE fr\.relationship_type IN \('donation', 'ie_support'\)/);
    assert.match(src, /WHERE fr\.relationship_type = 'ie_oppose'/);
  }
});

test("(v) the lock is the crawl's key, transaction-scoped, 55P03 when held; the delete scope and the grants (both bodies)", () => {
  for (const [b, src] of [[OLD, OLD_SRC], [LIVE, REPAIR_SRC]] as const) {
    assert.match(b, /pg_try_advisory_xact_lock\(hashtext\('entity_connections_rebuild'\)::bigint\)/);
    assert.match(b, /ERRCODE = '55P03'/);
    // The delete is scoped by donor AND by the derived classes it rebuilds.
    assert.match(b, /ec\.from_id = ANY \(p_from_ids\)/);
    assert.match(b, /ec\.connection_type IN \('donation', 'opposition'\)/);
    assert.match(b, /ec\.evidence_source = 'financial_relationships'/);
    // No watermark moves: it is a repair of named donors, not a crawl window.
    assert.doesNotMatch(b, /pipeline_state/);
    assert.match(src, /REVOKE ALL ON FUNCTION public\.rebuild_ec_donation_edges_for_donors\(uuid\[\]\) FROM PUBLIC, anon, authenticated;/);
    assert.match(src, /GRANT EXECUTE ON FUNCTION public\.rebuild_ec_donation_edges_for_donors\(uuid\[\]\) TO service_role;/);
  }
});

test("(v) the revert is 20261003020000's body byte for byte, header too, guarded both ways, and drops nothing", () => {
  assert.equal(body(REVERT_SRC, REPAIR_SIG), OLD);
  assert.equal(header(REVERT_SRC, REPAIR_SIG), header(OLD_SRC, REPAIR_SIG));
  assert.ok(REVERT_SRC.includes(`IF v_md5 IS DISTINCT FROM '${NEW_MD5}' AND v_md5 IS DISTINCT FROM '${OLD_MD5}' THEN`));
  assert.ok(REVERT_SRC.includes(`IF v_md5 IS DISTINCT FROM '${OLD_MD5}'\n`));
  assert.doesNotMatch(stripComments(REVERT_SRC).replace(/AS \$function\$[\s\S]*?\$function\$;/g, ""), /\bDROP\b/i);
  assert.match(REVERT_SRC, /It DROPS NOTHING/);
});
