/**
 * cc-511 — two function bodies, pushed together:
 *   20261227003000  get_officials_breakdown knows a judge by fjc_nid too (FIX-1573)
 *   20261227004000  official_is_content_bearing leaves out the edges the site
 *                   withholds (FIX-1577); its tie to the switch is in
 *                   withheld-edges-sql.test.ts
 *
 * Text (always): each body differs from the one before it by its one change;
 * each revert's body is the old migration's, byte for byte; each md5 is its pin
 * and both files name both; the attributes and grants are restated; neither
 * file writes a row.
 * Clone (CIVITICS_CLONE_TESTS=1), read-only: a row with an fjc_nid alone counts
 * as a judge, and the three groups add up to the active rows; an official with
 * nothing but withheld edges is not content-bearing, and one with a shown edge,
 * a vote or money is.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1573-fix1577-official-functions.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { WITHHELD_EDGE_SQL_PREDICATE } from "@civitics/db";
import { read, stripComments } from "./lib/migration-text";
import { cloneDsn } from "./lib/clone-db";

const REPO = path.join(__dirname, "..", "..", "..", "..");
const mig = (f: string) => read(path.join(REPO, "supabase", "migrations", f));
const script = (f: string) => read(path.join(REPO, "scripts", f));
const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** The dollar-quoted body of the file's one CREATE OR REPLACE FUNCTION public.<fn>. */
function bodyOf(sql: string, fn: string): string {
  const hits = [...sql.matchAll(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?\\bAS (\\$\\w*\\$)([\\s\\S]*?)\\1;`, "g"))];
  assert.equal(hits.length, 1, `one ${fn}`);
  return hits[0]![2]!;
}

const CASES = [
  {
    fn: "get_officials_breakdown",
    file: () => mig("20261227003000_fix1573_officials_breakdown_counts_fjc_judges.sql"),
    revert: () => script("fix1573-revert-officials-breakdown.sql"),
    before: () => mig("20260422000006_restore_officials_rpcs.sql"),
    old: "338710874377878d41d122df0a1e97c7",
    now: "3ca9c106e47e64882fa978ba9d61696e",
    grants: [
      "REVOKE ALL ON FUNCTION public.get_officials_breakdown() FROM PUBLIC, anon, authenticated;",
      "GRANT EXECUTE ON FUNCTION public.get_officials_breakdown() TO service_role;",
    ],
  },
  {
    fn: "official_is_content_bearing",
    file: () => mig("20261227004000_fix1577_content_bearing_without_withheld_edges.sql"),
    revert: () => script("fix1577-revert-content-bearing.sql"),
    before: () => mig("20260627001100_fix683_content_bearing_predicates.sql"),
    old: "982cc3e59385dcf39e9d18e738db6eed",
    now: "854205af33a3a7fdffa202c9bb3ddba6",
    grants: [
      "REVOKE ALL ON FUNCTION public.official_is_content_bearing(uuid) FROM PUBLIC;",
      "GRANT EXECUTE ON FUNCTION public.official_is_content_bearing(uuid) TO anon, authenticated, service_role;",
    ],
  },
] as const;

// ─── text ───────────────────────────────────────────────────────────────────

for (const c of CASES) {
  test(`${c.fn}: the pins, the revert's body, the grants, no row written`, () => {
    const file = c.file(), revert = c.revert();
    assert.equal(md5(bodyOf(file, c.fn)), c.now);
    assert.equal(md5(bodyOf(revert, c.fn)), c.old);
    assert.equal(bodyOf(revert, c.fn), bodyOf(c.before(), c.fn), "the revert is the old migration's body, byte for byte");
    for (const f of [file, revert]) {
      assert.ok(f.includes(c.old) && f.includes(c.now), "both files name both pins");
      for (const g of c.grants) assert.ok(f.includes(`\n${g}\n`), g);
      assert.match(f, /SET lock_timeout = '5s';[\s\S]*CREATE OR REPLACE FUNCTION[\s\S]*RESET lock_timeout;/);
      assert.match(f, /RAISE EXCEPTION '\[fix157[37](-revert)?\] read-back failed/);
      const outside = f.replace(/AS \$function\$[\s\S]*?\$function\$/g, "").replace(/--[^\n]*/g, "").replace(/'[^']*'/g, "''");
      assert.doesNotMatch(outside, /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i);
      assert.doesNotMatch(outside, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
    }
  });
}

test("get_officials_breakdown: the one change is fjc_nid beside courtlistener_person_id", () => {
  const [c] = CASES;
  const now = squash(bodyOf(c.file(), c.fn));
  const was = squash(bodyOf(c.revert(), c.fn));
  assert.equal(now.replace(" OR source_ids ? 'fjc_nid'", ""), was);
  assert.notEqual(now, was);
});

test("official_is_content_bearing: the one change is the withheld rule, word for word", () => {
  const [, c] = CASES;
  const now = squash(stripComments(bodyOf(c.file(), c.fn)));
  const was = squash(bodyOf(c.revert(), c.fn));
  const undone = now
    .replace(` AND ${squash(WITHHELD_EDGE_SQL_PREDICATE)}`, "")
    .replace(/\bec\b/g, "e")
    .replace("WHERE ((e.from_type", "WHERE (e.from_type")
    .replace("e.to_id = p_id)) );", "e.to_id = p_id) );");
  assert.equal(undone, was);
});

// ─── clone ──────────────────────────────────────────────────────────────────

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: cloneDsn(), connectionTimeoutMillis: 2500 });
  try {
    await c.connect();
    return c;
  } catch {
    t.skip("local Docker DB unreachable");
    return null;
  }
}

test("clone: a judge with an fjc_nid alone counts as a judge, and the groups add up", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const groups = Object.fromEntries(
      (await c.query<{ category: string; count: string }>("SELECT category, count FROM public.get_officials_breakdown()")).rows.map((r) => [r.category, Number(r.count)]));
    const want = (await c.query<{ judges: number; fjc_only: number; active: number }>(
      `SELECT count(*) FILTER (WHERE source_ids ?| ARRAY['courtlistener_person_id', 'fjc_nid'])::int AS judges,
              count(*) FILTER (WHERE source_ids ? 'fjc_nid' AND NOT source_ids ? 'courtlistener_person_id')::int AS fjc_only,
              count(*)::int AS active
         FROM public.officials WHERE is_active`)).rows[0]!;
    assert.equal(groups["judges"] ?? 0, want.judges);
    assert.equal(Object.values(groups).reduce((a, b) => a + b, 0), want.active);
    t.diagnostic(`${want.judges} judges, ${want.fjc_only} of them by fjc_nid alone`);
  } finally {
    await c.end();
  }
});

test("clone: nothing but withheld edges is not content; a shown edge, a vote or money is", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    // 300 officials a LittleSis edge touches, and what else each has
    const rows = (await c.query<{ bearing: boolean; other: boolean }>(
      `WITH picked AS (
         SELECT DISTINCT ec.to_id AS id FROM public.entity_connections ec
          WHERE ec.to_type = 'official' AND ec.evidence_source = 'external_relationships'
          UNION
         SELECT DISTINCT ec.from_id FROM public.entity_connections ec
          WHERE ec.from_type = 'official' AND ec.evidence_source = 'external_relationships'
          ORDER BY id LIMIT 300)
       SELECT public.official_is_content_bearing(s.id) AS bearing,
              (EXISTS (SELECT 1 FROM public.votes v WHERE v.official_id = s.id)
               OR EXISTS (SELECT 1 FROM public.financial_relationships f WHERE f.to_type = 'official' AND f.to_id = s.id)
               OR EXISTS (SELECT 1 FROM public.entity_connections e
                           WHERE e.from_type = 'official' AND e.from_id = s.id AND e.evidence_source <> 'external_relationships')
               OR EXISTS (SELECT 1 FROM public.entity_connections e
                           WHERE e.to_type = 'official' AND e.to_id = s.id AND e.evidence_source <> 'external_relationships')) AS other
         FROM picked s`)).rows;
    if (rows.length === 0) { t.skip("the clone holds no LittleSis edge on an official"); return; }
    for (const r of rows) assert.equal(r.bearing, r.other);
    t.diagnostic(`${rows.length} read, ${rows.filter((r) => !r.other).length} with nothing else`);
  } finally {
    await c.end();
  }
});
