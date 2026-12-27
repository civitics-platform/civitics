/**
 * FIX-1558 (cc-504) — in search, the District and the territories have a level.
 *
 * 20261227001000_fix1558_search_level_dc_and_territories.sql adds one line to
 * each CASE of rebuild_entity_search_index that turns a jurisdiction's type
 * into jurisdiction_level: 'federal_district' and 'unincorporated_territory'
 * read 'state', where they fell to ELSE NULL. Nothing else in the body moves.
 *
 * Text (always):
 *   - the body against FIX-1496's, as a line multiset: four lines added, none
 *     removed, and every CASE of the body that maps 'state' to 'state' carries
 *     the new line right after it (found by the pattern, not by a list);
 *   - the header and grants are FIX-1496's; the revert's body is FIX-1496's
 *     byte for byte; each body's md5 is its pin and both files name both;
 *   - neither file writes a row, calls the rebuild or carries BEGIN / COMMIT.
 * Clone (CIVITICS_CLONE_TESTS=1): each of the four CASEs, cut from the file's
 * text, evaluated over every jurisdiction_type; read-only.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1558-search-level.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { body, header, read, stripComments } from "./lib/migration-text";
import { cloneDsn } from "./lib/clone-db";

const REPO = path.join(__dirname, "..", "..", "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "20261227001000_fix1558_search_level_dc_and_territories.sql");
const FIX1496 = path.join(REPO, "supabase", "migrations", "20261212001000_fix1496_search_index_state_from_jurisdiction.sql");
const REVERT = path.join(REPO, "scripts", "fix1558-revert-search-level.sql");
const SIG = "CREATE OR REPLACE FUNCTION public.rebuild_entity_search_index(";
const OLD_MD5 = "fd45f82fb5d014406960f8a3bcf9ec33";
const NEW_MD5 = "534ce69ec76ad79c98c9523f0a9807a1";
const LINE = "WHEN 'federal_district' THEN 'state' WHEN 'unincorporated_territory' THEN 'state'";
const GRANTS = [
  "REVOKE ALL ON FUNCTION public.rebuild_entity_search_index() FROM PUBLIC, anon, authenticated;",
  "GRANT EXECUTE ON FUNCTION public.rebuild_entity_search_index() TO service_role;",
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

/** Every CASE … END of the body that turns a type into a level: its subject and its text. */
function levelCases(): { subject: string; sql: string }[] {
  const out: { subject: string; sql: string }[] = [];
  for (const m of body(read(MIGRATION), SIG).matchAll(/CASE lower\(([^\n]+)\)\n[\s\S]*?\bEND\b/g)) {
    if (/WHEN 'state'\s+THEN 'state'/.test(m[0])) out.push({ subject: m[1]!, sql: m[0] });
  }
  return out;
}

// ─── text ───────────────────────────────────────────────────────────────────

test("the body is FIX-1496's plus one line in each level CASE, and nothing else", () => {
  const { removed, added } = lineDiff(body(read(FIX1496), SIG), body(read(MIGRATION), SIG));
  assert.deepEqual(removed, []);
  assert.equal(added.length, 4);
  for (const l of added) assert.equal(l.trim(), LINE);
});

test("every CASE that maps 'state' to 'state' carries the line right after it", () => {
  const lines = body(read(MIGRATION), SIG).split("\n");
  const at = lines.flatMap((l, i) => (/WHEN 'state'\s+THEN 'state'/.test(l) ? [i] : []));
  assert.equal(at.length, 4);
  for (const i of at) assert.equal(lines[i + 1]!.trim(), LINE);
  assert.deepEqual(levelCases().map((c) => c.subject), [
    "coalesce(j.type::text, oj.type::text)", "coalesce(j.type::text, oj.type::text)", "jr.type::text", "gj.type::text",
  ]);
});

test("the header and the grants are FIX-1496's; one function, no other routine", () => {
  const mig = read(MIGRATION);
  assert.equal(header(mig, SIG), header(read(FIX1496), SIG));
  for (const g of GRANTS) {
    assert.ok(mig.includes(`\n${g}\n`), `migration: ${g}`);
    assert.ok(read(REVERT).includes(`\n${g}\n`), `revert: ${g}`);
  }
  assert.equal(stripComments(mig).match(/CREATE OR REPLACE FUNCTION/g)?.length, 1);
});

test("the revert's body is FIX-1496's byte for byte; each body's md5 is its pin; both files name both pins", () => {
  const mig = read(MIGRATION), rev = read(REVERT);
  assert.equal(body(rev, SIG), body(read(FIX1496), SIG));
  assert.equal(md5(body(rev, SIG)), OLD_MD5);
  assert.equal(md5(body(mig, SIG)), NEW_MD5);
  for (const f of [mig, rev]) {
    assert.ok(f.includes(OLD_MD5) && f.includes(NEW_MD5));
    assert.match(f, /RAISE EXCEPTION '\[fix1558(-revert)?\] read-back failed/);
  }
});

test("neither file writes a row, calls the rebuild or carries BEGIN / COMMIT", () => {
  for (const f of [MIGRATION, REVERT]) {
    const rest = read(f)
      .replace(/AS \$function\$[\s\S]*?\$function\$/g, "")
      .replace(/--[^\n]*/g, "")
      .replace(/'[^']*'/g, "''");
    assert.doesNotMatch(rest, /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i, f);
    assert.doesNotMatch(rest, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, f);
    assert.doesNotMatch(rest, /\b(SELECT|PERFORM|CALL)\s+(public\.)?rebuild_entity_search_index\s*\(/i, f);
  }
});

// ─── clone ──────────────────────────────────────────────────────────────────

const WANT: Record<string, string | null> = {
  global: null, supranational: null, country: "federal", state: "state", county: "local", city: "local",
  district: "local", precinct: "local", other: "local", school_district: null, special_district: null,
  federal_district: "state", unincorporated_territory: "state",
};

test("clone: each level CASE, over every jurisdiction type", async (t) => {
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
    const cases = levelCases();
    assert.equal(cases.length, 4);
    for (const { subject, sql } of cases) {
      const expr = sql.replace(subject, "x.type::text");
      const rows = (await c.query<{ type: string; level: string | null }>(
        `SELECT x.type::text AS type, ${expr} AS level FROM unnest(enum_range(NULL::public.jurisdiction_type)) AS x(type)`)).rows;
      assert.deepEqual(Object.fromEntries(rows.map((r) => [r.type, r.level])), WANT, subject);
    }
  } finally {
    await c.end();
  }
});
