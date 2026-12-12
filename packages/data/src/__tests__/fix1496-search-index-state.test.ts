/**
 * FIX-1496 (cc-400) — the search index reads an official's state from the
 * jurisdiction.
 *
 * 20261212001000_fix1496_search_index_state_from_jurisdiction.sql replaces
 * rebuild_entity_search_index's two state lines — `o.metadata->>'state'` in the
 * officials statement and `h.metadata->>'state'` in FIX-1488's person statement
 * — with Craig's rule (12-10): the jurisdiction's short_name when its type is
 * state, federal_district or unincorporated_territory and it is not synthetic
 * (cc-400 Q2), else metadata state, else metadata state_abbr, each trimmed, an
 * empty string as NULL. apps/civitics/src/lib/official-state.ts
 * officialState() is the same order, less the synthetic clause. Nothing else
 * in the body moves.
 *
 * Text (always):
 *   - the file's body against file 2's (20261210002000_fix1488_2_person_search_rows.sql),
 *     as a line multiset: exactly the two state lines removed and the rule's
 *     lines added; the header (LANGUAGE, SECURITY DEFINER, search_path) is
 *     file 2's;
 *   - the revert's body is file 2's byte for byte; each body's md5 is its pin
 *     and both files name both pins;
 *   - neither file writes a row, calls the rebuild or carries BEGIN / COMMIT;
 *     the read file is one read-only statement and counts the file's own rule.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK, on rows the case
 * writes: officials on a state jurisdiction with `{}` metadata, on a country
 * row with metadata.state, on a state jurisdiction with a different
 * metadata.state, on a synthetic state jurisdiction, on a city with a
 * two-letter short_name, and on a country row with a blank state and a
 * state_abbr; the rule as the file's text has it, in both statements' aliases.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1496-search-index-state.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { Client } from "pg";
import { body, header, read, stripComments } from "./lib/migration-text";

const REPO = path.join(__dirname, "..", "..", "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "20261212001000_fix1496_search_index_state_from_jurisdiction.sql");
const FILE2 = path.join(REPO, "supabase", "migrations", "20261210002000_fix1488_2_person_search_rows.sql");
const REVERT = path.join(REPO, "scripts", "fix1496-revert-search-index-state.sql");
const READ = path.join(REPO, "scripts", "fix1496-read-state-change.sql");
const SIG = "CREATE OR REPLACE FUNCTION public.rebuild_entity_search_index(";
const LOCAL_DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const OLD_MD5 = "57b6eef51b93ae08f4d5d71e83797d27";
const NEW_MD5 = "fd45f82fb5d014406960f8a3bcf9ec33";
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

/** The rule as Q1 writes it, at an indent, over a row alias. */
const rule = (ind: string, a: string) => [
  `${ind}COALESCE(`,
  `${ind}  CASE WHEN oj.type::text IN ('state', 'federal_district', 'unincorporated_territory')`,
  `${ind}            AND oj.is_synthetic IS NOT TRUE`,
  `${ind}       THEN NULLIF(btrim(oj.short_name), '') END,`,
  `${ind}  NULLIF(btrim(${a}.metadata->>'state'), ''),`,
  `${ind}  NULLIF(btrim(${a}.metadata->>'state_abbr'), '')),`,
];

/** The file's two state expressions, from its own text: officials (o) first, then the person's (h). */
function expressions(): { o: string; h: string } {
  const lines = body(read(MIGRATION), SIG).split("\n");
  const found: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*COALESCE\($/.test(lines[i]!) && (lines[i + 1] ?? "").includes("oj.type::text IN")) {
      found.push(lines.slice(i, i + 6).join("\n").replace(/,\s*$/, ""));
    }
  }
  assert.equal(found.length, 2, "two state expressions in the body");
  assert.match(found[0]!, /\bo\.metadata->>'state'/);
  assert.match(found[1]!, /\bh\.metadata->>'state'/);
  return { o: found[0]!, h: found[1]! };
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// ─── text ───────────────────────────────────────────────────────────────────

test("the file's body is file 2's with the two state lines replaced by the rule, and nothing else", () => {
  const { removed, added } = lineDiff(body(read(FILE2), SIG), body(read(MIGRATION), SIG));
  assert.deepEqual(removed, [
    "    o.metadata->>'state',",
    "      h.metadata->>'state',",
  ]);
  assert.deepEqual(added, [...rule("    ", "o"), ...rule("      ", "h")]);
});

test("the header and the grants are file 2's; one function, no other routine", () => {
  const mig = read(MIGRATION), f2 = read(FILE2);
  assert.equal(header(mig, SIG), header(f2, SIG));
  assert.match(header(mig, SIG), /\n LANGUAGE plpgsql\n SECURITY DEFINER\n SET search_path TO 'public', 'extensions'\n/);
  for (const g of GRANTS) {
    assert.ok(mig.includes(`\n${g}\n`), `migration: ${g}`);
    assert.ok(read(REVERT).includes(`\n${g}\n`), `revert: ${g}`);
  }
  assert.equal(stripComments(mig).match(/CREATE OR REPLACE FUNCTION/g)?.length, 1);
});

test("the revert's body is file 2's byte for byte; each body's md5 is its pin; both files name both pins", () => {
  const mig = read(MIGRATION), rev = read(REVERT);
  assert.equal(body(rev, SIG), body(read(FILE2), SIG));
  assert.equal(md5(body(rev, SIG)), OLD_MD5);
  assert.equal(md5(body(mig, SIG)), NEW_MD5);
  for (const f of [mig, rev]) assert.ok(f.includes(OLD_MD5) && f.includes(NEW_MD5));
  assert.match(mig, /RAISE NOTICE '\[fix1496\] rebuild_entity_search_index %', v_md5;/);
  assert.match(mig, /RAISE EXCEPTION '\[fix1496\] read-back failed/);
  assert.match(rev, /RAISE EXCEPTION '\[fix1496-revert\] read-back failed/);
});

test("neither file writes a row, calls the rebuild or carries BEGIN / COMMIT; the read file is one read-only statement over the file's rule", () => {
  const outside = (sql: string) => sql
    .replace(/AS \$function\$[\s\S]*?\$function\$/g, "")
    .replace(/--[^\n]*/g, "")
    .replace(/'[^']*'/g, "''");
  for (const f of [MIGRATION, REVERT]) {
    const rest = outside(read(f));
    assert.doesNotMatch(rest, /\b(INSERT|UPDATE|DELETE|TRUNCATE)\b/i, f);
    assert.doesNotMatch(rest, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im, f);
    assert.doesNotMatch(rest, /\b(SELECT|PERFORM|CALL)\s+(public\.)?rebuild_entity_search_index\s*\(/i, f);
    assert.doesNotMatch(rest, /\b(ALTER|DROP|CREATE)\s+(TABLE|INDEX)\b/i, f);
  }
  const r = read(READ).replace(/--[^\n]*/g, "").replace(/'[^']*'/g, "''");
  assert.equal(r.split(";").filter((s) => s.trim() !== "").length, 1, "one statement");
  assert.doesNotMatch(r, /\b(INSERT|UPDATE|DELETE|TRUNCATE|CREATE|ALTER|DROP)\b/i);
  assert.ok(squash(read(READ)).includes(`${squash(expressions().o)} AS new_state`),
    "the read file counts the file's own officials expression");
});

// ─── clone ──────────────────────────────────────────────────────────────────

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  try {
    await c.connect();
    return c;
  } catch {
    t.skip("local Docker DB unreachable");
    return null;
  }
}

const id = (n: number) => `f1496000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const J_STATE = id(0x01), J_COUNTRY = id(0x02), J_SYN = id(0x03), J_CITY = id(0x04);
const CASES: { id: string; what: string; j: string; meta: Record<string, string>; want: string | null }[] = [
  { id: id(0x11), what: "a state jurisdiction, {} metadata", j: J_STATE, meta: {}, want: "QA" },
  { id: id(0x12), what: "the country row, metadata.state", j: J_COUNTRY, meta: { state: "QB" }, want: "QB" },
  { id: id(0x13), what: "a state jurisdiction, a different metadata.state", j: J_STATE, meta: { state: "QD" }, want: "QA" },
  { id: id(0x14), what: "a synthetic state jurisdiction", j: J_SYN, meta: {}, want: null },
  { id: id(0x15), what: "a city with a two-letter short_name", j: J_CITY, meta: {}, want: null },
  { id: id(0x16), what: "the country row, a blank state and a state_abbr", j: J_COUNTRY, meta: { state: "  ", state_abbr: "QF" }, want: "QF" },
];

test("clone: the file's rule, in both statements' aliases, over rows the case plants", async (t) => {
  const c = await clone(t);
  if (!c) return;
  const { o, h } = expressions();
  try {
    await c.query("BEGIN");
    try {
      for (const [jid, type, short, synthetic] of [
        [J_STATE, "state", "QA", false],
        [J_COUNTRY, "country", "QU", false],
        [J_SYN, "state", "QS", true],
        [J_CITY, "city", "QC", false],
      ] as const) {
        await c.query(
          `INSERT INTO public.jurisdictions (id, type, name, short_name, is_synthetic)
           VALUES ($1::uuid, $2::jurisdiction_type, $3, $4, $5)`,
          [jid, type, `ZZTEST FIX1496 ${type} ${short}`, short, synthetic],
        );
      }
      for (const k of CASES) {
        await c.query(
          `INSERT INTO public.officials (id, full_name, role_title, jurisdiction_id, tier, is_active, metadata, source_ids)
           VALUES ($1::uuid, $2, 'Representative', $3::uuid, 'elected', true, $4::jsonb, '{}'::jsonb)`,
          [k.id, `ZZTEST FIX1496 ${k.what}`, k.j, JSON.stringify(k.meta)],
        );
      }
      const ids = CASES.map((k) => k.id);
      const byO = new Map((await c.query<{ id: string; state: string | null }>(
        `SELECT o.id::text AS id, ${o} AS state
           FROM public.officials o LEFT JOIN public.jurisdictions oj ON oj.id = o.jurisdiction_id
          WHERE o.id = ANY($1::uuid[])`, [ids])).rows.map((r) => [r.id, r.state]));
      const byH = new Map((await c.query<{ id: string; state: string | null }>(
        `SELECT h.id::text AS id, ${h} AS state
           FROM public.officials h LEFT JOIN public.jurisdictions oj ON oj.id = h.jurisdiction_id
          WHERE h.id = ANY($1::uuid[])`, [ids])).rows.map((r) => [r.id, r.state]));
      for (const k of CASES) {
        assert.equal(byO.get(k.id), k.want, `officials statement: ${k.what}`);
        assert.equal(byH.get(k.id), k.want, `person statement: ${k.what}`);
      }
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});
