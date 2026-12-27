/**
 * FIX-1520 (cc-504) — the 06:00Z daily refreshes the three page caches and the
 * sitemap's officials set.
 *
 * 20261227002000_fix1520_daily_refreshes_page_stores.sql adds four units to the
 * daily branch of refresh_derived_mvs(text), after rebuild_all_primary_sources
 * and before the three prunes. 13 units become 17; only the two arrays of that
 * branch change.
 *
 * Text (always):
 *   - the body against 20261004075000's (FIX-1124), as a line multiset;
 *   - in both branches labels and commands pair one to one, in order: a
 *     function unit's label is its function's name, a matview unit's label is
 *     the matview's; the four new units sit where cc-504 A puts them;
 *   - the header and grants; the revert's body is 20261004075000's byte for
 *     byte; each md5 is its pin and both files name both;
 *   - neither file writes a row, calls a refresh or carries BEGIN / COMMIT.
 * Clone (CIVITICS_CLONE_TESTS=1), read-only: the live body is this file's,
 * proconfig NULL (the procedure COMMITs), and every daily unit names a routine
 * or a matview that exists.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1520-daily-page-stores.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { body, header, read, stripComments } from "./lib/migration-text";
import { cloneDsn } from "./lib/clone-db";

const REPO = path.join(__dirname, "..", "..", "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "20261227002000_fix1520_daily_refreshes_page_stores.sql");
const FIX1124 = path.join(REPO, "supabase", "migrations", "20261004075000_fix1124_crawl_yield_to_peers.sql");
const REVERT = path.join(REPO, "scripts", "fix1520-revert-daily-page-stores.sql");
const SIG = "CREATE OR REPLACE PROCEDURE public.refresh_derived_mvs(";
const OLD_MD5 = "1779de0bb3db75b4a782b9ea97ffaa4a";
const NEW_MD5 = "c79ebb6c771fc76ccba6e6af1e8e97c6";
const STORES = [
  "refresh_jurisdiction_page_cache", "refresh_agency_page_cache", "refresh_gb_page_cache", "refresh_official_content_ids",
];
const GRANTS = [
  "REVOKE ALL ON PROCEDURE public.refresh_derived_mvs(text) FROM PUBLIC, anon, authenticated;",
  "GRANT EXECUTE ON PROCEDURE public.refresh_derived_mvs(text) TO service_role;",
];

const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");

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

/** Each branch's labels and commands, in the body's order: the daily first, then the weekly. */
function branches(sql: string): { labels: string[]; units: string[] }[] {
  const arrays = (name: string) => [...stripComments(sql).matchAll(new RegExp(`${name}\\s*:= ARRAY\\[([\\s\\S]*?)\\n\\s*\\];`, "g"))]
    .map((m) => [...m[1]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!));
  const labels = arrays("v_labels"), units = arrays("v_units");
  assert.equal(labels.length, 2);
  assert.equal(units.length, 2);
  return labels.map((l, i) => ({ labels: l, units: units[i]! }));
}

/** What a unit's command runs: a function's or a matview's name. */
function target(cmd: string): string {
  const m = cmd.match(/^(?:SELECT public\.(\w+)\(\)|REFRESH MATERIALIZED VIEW (?:CONCURRENTLY )?public\.(\w+))$/);
  assert.ok(m, `not a unit this procedure writes: ${cmd}`);
  return (m[1] ?? m[2])!;
}

// ─── text ───────────────────────────────────────────────────────────────────

test("only the two arrays of the daily branch change: four labels, four commands", () => {
  const { removed, added } = lineDiff(body(read(FIX1124), SIG), body(read(MIGRATION), SIG));
  assert.deepEqual(removed, ["      'rebuild_all_primary_sources', 'prune_platform_usage_snapshot',"]);
  assert.deepEqual(added.sort(), [
    "      'rebuild_all_primary_sources',",
    "      'refresh_jurisdiction_page_cache', 'refresh_agency_page_cache',",
    "      'refresh_gb_page_cache', 'refresh_official_content_ids',",
    "      'prune_platform_usage_snapshot',",
    ...STORES.map((s) => `      'SELECT public.${s}()',`),
  ].sort());
});

test("labels and commands pair one to one in both branches; the four sit after the primary sources and before the prunes", () => {
  const [daily, weekly] = branches(body(read(MIGRATION), SIG));
  for (const b of [daily!, weekly!]) assert.deepEqual(b.units.map(target), b.labels);
  assert.equal(daily!.labels.length, 17);
  assert.equal(new Set(daily!.labels).size, 17);
  assert.deepEqual(daily!.labels.slice(9), [
    "rebuild_all_primary_sources", ...STORES,
    "prune_platform_usage_snapshot", "prune_kill_switch_events", "prune_status_snapshot",
  ]);
  assert.deepEqual(weekly, branches(body(read(FIX1124), SIG))[1], "the weekly branch is 20261004075000's");
});

test("the header and the grants; one procedure, no other routine", () => {
  const mig = read(MIGRATION);
  assert.equal(header(mig, SIG), header(read(FIX1124), SIG));
  assert.doesNotMatch(header(mig, SIG), /\bSET\b|SECURITY DEFINER/);
  for (const g of GRANTS) {
    assert.ok(mig.includes(`\n${g}\n`), `migration: ${g}`);
    assert.ok(read(REVERT).includes(`\n${g}\n`), `revert: ${g}`);
  }
  assert.equal(stripComments(mig).match(/CREATE OR REPLACE (FUNCTION|PROCEDURE)/g)?.length, 1);
});

test("the revert's body is 20261004075000's byte for byte; each body's md5 is its pin; both files name both pins", () => {
  const mig = read(MIGRATION), rev = read(REVERT);
  assert.equal(body(rev, SIG), body(read(FIX1124), SIG));
  assert.equal(md5(body(rev, SIG)), OLD_MD5);
  assert.equal(md5(body(mig, SIG)), NEW_MD5);
  for (const f of [mig, rev]) {
    assert.ok(f.includes(OLD_MD5) && f.includes(NEW_MD5));
    assert.match(f, /RAISE EXCEPTION '\[fix1520(-revert)?\] read-back failed/);
  }
});

test("neither file writes a row, calls a refresh or carries BEGIN / COMMIT", () => {
  for (const f of [MIGRATION, REVERT]) {
    const rest = read(f)
      .replace(/AS \$procedure\$[\s\S]*?\$procedure\$/g, "")
      .replace(/--[^\n]*/g, "")
      .replace(/'[^']*'/g, "''");
    assert.doesNotMatch(rest, /\b(INSERT|UPDATE|DELETE|TRUNCATE|REFRESH)\b/i, f);
    assert.doesNotMatch(rest, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, f);
    assert.doesNotMatch(rest, /\bCALL\b|\b(SELECT|PERFORM)\s+(public\.)?(refresh|rebuild)_\w+\s*\(/i, f);
  }
});

// ─── clone ──────────────────────────────────────────────────────────────────

test("clone: the live body is this file's, proconfig NULL; every unit names something that exists", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: cloneDsn(), connectionTimeoutMillis: 2500 });
  try {
    await c.connect();
  } catch {
    t.skip("local Docker DB unreachable");
    return;
  }
  try {
    const r = (await c.query<{ s: string; cfg: string[] | null; sec: boolean; m: string }>(
      `SELECT prosrc AS s, proconfig AS cfg, prosecdef AS sec, md5(prosrc) AS m
         FROM pg_proc WHERE oid = 'public.refresh_derived_mvs(text)'::regprocedure`)).rows[0]!;
    assert.equal(r.m, NEW_MD5);
    assert.equal(r.s.replace(/\r\n/g, "\n"), body(read(MIGRATION), SIG));
    assert.equal(r.cfg, null, "it COMMITs; proconfig must stay NULL");
    assert.equal(r.sec, false);
    for (const b of branches(r.s)) {
      for (const cmd of b.units) {
        const name = target(cmd);
        const q = cmd.startsWith("SELECT")
          ? "SELECT to_regprocedure('public.' || $1 || '()') IS NOT NULL AS ok"
          : "SELECT EXISTS (SELECT 1 FROM pg_matviews WHERE schemaname = 'public' AND matviewname = $1) AS ok";
        assert.equal((await c.query<{ ok: boolean }>(q, [name])).rows[0]!.ok, true, cmd);
      }
    }
  } finally {
    await c.end();
  }
});
