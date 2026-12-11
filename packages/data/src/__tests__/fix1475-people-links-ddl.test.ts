/**
 * FIX-1475 (cc-350 Item 2, L1–L3; cc-354 D2) —
 * `supabase/migrations/20261202001000_fix1475_people_official_person_links.sql`:
 * the two tables that link role rows to a person. cc-350 held the file at
 * `supabase/held/`; cc-354 moved it into the migrations with one `git mv`.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1475-people-links-ddl.test.ts
 *
 * Text (no DB, run in CI): the file is a migration, `supabase/held/` holds no
 * copy, and no other migration but the link kinds (cc-378) names either
 * table; the columns; the
 * evidence_kind CHECK names the four kinds; all three foreign keys are ON
 * DELETE CASCADE; RLS on with one SELECT policy a table; the REVOKE names all
 * four grantees and the GRANTs are SELECT to anon and authenticated, SELECT /
 * INSERT / UPDATE / DELETE to service_role; no BEGIN / COMMIT and nothing
 * written or dropped outside the read-back.
 * Clone (CIVITICS_CLONE_TESTS=1), the file applied inside BEGIN … ROLLBACK — on
 * a clone that already holds the tables (and, after a linker run, its rows), a
 * second application: the columns, the CHECK and the grants as written;
 * deleting a linked sibling removes its link and keeps the person; deleting a
 * primary removes the person and its links; a delete in either table leaves
 * `officials` untouched; a row links to one person, a person has one primary
 * link; a second application changes nothing. Each case writes only its own
 * ZZTEST rows and leaves nothing behind.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATION_NAME = "20261202001000_fix1475_people_official_person_links.sql";
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const MIGRATION_FILE = path.join(MIGRATIONS, MIGRATION_NAME);
const HELD_DIR = path.join(ROOT, "supabase", "held");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const FILE = () => read(MIGRATION_FILE);

function tableColumns(table: string): string[] {
  const sql = stripComments(FILE());
  const m = new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table} \\(([\\s\\S]*?)\\n\\);`).exec(sql);
  assert.ok(m, `the CREATE TABLE of ${table}`);
  return m[1]!.split("\n").map((l) => /^ {2}([a-z_]+)\s/.exec(l)?.[1]).filter((c): c is string => !!c);
}

// cc-378: the link kinds (cc-377's held file, now a migration) widen this
// file's CHECK and rebuild its one-primary index; it is the one other
// migration that may name either table.
const KINDS_MIGRATION_NAME = "20261208000000_fix1475_person_link_kinds.sql";
// cc-391: FIX-1488's file 2 (cc-386's held file, now a migration) READS both
// tables — person_search_rows() and the sitemap's page-row join — and never
// writes or alters either; the case below holds it to that.
const PERSON_SEARCH_MIGRATION_NAME = "20261210002000_fix1488_2_person_search_rows.sql";

test("L3: the file is a migration, supabase/held holds no copy, and no other migration but the link kinds and FIX-1488's reader names either table", () => {
  assert.ok(fs.existsSync(MIGRATION_FILE));
  assert.ok(!FILE().includes("NOT A MIGRATION YET."));
  const held = fs.existsSync(HELD_DIR) ? fs.readdirSync(HELD_DIR).filter((f) => f.includes("fix1475_people_official_person_links")) : [];
  assert.deepEqual(held, [], "supabase/held/ holds no copy");
  const named = fs.readdirSync(MIGRATIONS).filter((f) => f !== MIGRATION_NAME && /\b(official_person_links|public\.people)\b/.test(fs.readFileSync(path.join(MIGRATIONS, f), "utf8")));
  assert.deepEqual(named, [KINDS_MIGRATION_NAME, PERSON_SEARCH_MIGRATION_NAME]);
  const reader = stripComments(fs.readFileSync(path.join(MIGRATIONS, PERSON_SEARCH_MIGRATION_NAME), "utf8"));
  assert.doesNotMatch(reader, /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|ALTER\s+TABLE|DROP\s+TABLE|TRUNCATE|CREATE\s+(UNIQUE\s+)?INDEX\b[^;]*\bON)\s+(public\.)?(people|official_person_links)\b/i,
    "FIX-1488's file 2 only reads the two tables");
});

test("L1: the columns, the four evidence kinds, a non-empty evidence_ref", () => {
  assert.deepEqual(tableColumns("people"), ["id", "display_name", "primary_official_id", "created_at", "updated_at"]);
  assert.deepEqual(tableColumns("official_person_links"), ["official_id", "person_id", "evidence_kind", "evidence_ref", "linked_at"]);
  const sql = stripComments(FILE());
  assert.ok(sql.includes("CHECK (evidence_kind IN ('primary_bioguide', 'feed_fec_id', 'executive_bioguide', 'reviewed'))"));
  assert.ok(sql.includes("CHECK (btrim(evidence_ref) <> '')"));
  assert.match(sql, /official_id {4}uuid {8}PRIMARY KEY/);
  assert.ok(sql.includes("CONSTRAINT people_primary_official_id_key UNIQUE"));
});

test("L2: every foreign key cascades — the two to officials and the link's to its person", () => {
  const sql = stripComments(FILE());
  const refs = sql.match(/REFERENCES public\.\w+ \(id\) ON DELETE \w+/g);
  assert.deepEqual(refs, [
    "REFERENCES public.officials (id) ON DELETE CASCADE",
    "REFERENCES public.officials (id) ON DELETE CASCADE",
    "REFERENCES public.people (id) ON DELETE CASCADE",
  ]);
});

test("L1: RLS with one SELECT policy a table; SELECT to anon and authenticated, the writes to service_role only", () => {
  const sql = stripComments(FILE());
  for (const t of ["people", "official_person_links"]) {
    assert.ok(sql.includes(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`), t);
    assert.ok(sql.includes(`CREATE POLICY ${t}_select ON public.${t}\n  FOR SELECT TO anon, authenticated USING (true);`), t);
    assert.ok(sql.includes(`DROP POLICY IF EXISTS ${t}_select ON public.${t};`), t);
  }
  assert.equal(sql.match(/CREATE POLICY/g)?.length, 2);
  assert.ok(sql.includes("REVOKE ALL ON TABLE public.people, public.official_person_links FROM PUBLIC, anon, authenticated, service_role;"));
  assert.deepEqual(sql.match(/GRANT [^;]+;/g), [
    "GRANT SELECT ON TABLE public.people, public.official_person_links TO anon, authenticated;",
    "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.people, public.official_person_links TO service_role;",
  ]);
  assert.ok(sql.includes("FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();"));
  assert.equal(sql.match(/CREATE TRIGGER/g)?.length, 1, "no trigger but updated_at's");
  assert.doesNotMatch(sql, /CREATE (OR REPLACE )?FUNCTION/, "no function");
});

test("idempotent shape: no BEGIN / COMMIT, nothing written or dropped outside the read-back, a RAISE on a miss", () => {
  const sql = stripComments(FILE());
  assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/m);
  const outside = sql.replace(/DO \$\$[\s\S]*?END \$\$;/g, "");
  assert.doesNotMatch(outside, /\b(INSERT INTO|UPDATE public\.|DELETE FROM|DROP TABLE|TRUNCATE|ALTER TABLE public\.officials)\b/i);
  assert.equal(outside.match(/CREATE TABLE IF NOT EXISTS/g)?.length, 2);
  assert.equal(outside.match(/CREATE TABLE (?!IF NOT EXISTS)/g), null);
  assert.equal(outside.match(/CREATE (UNIQUE )?INDEX (?!IF NOT EXISTS)/g), null);
  const readBack = sql.slice(sql.lastIndexOf("DO $$"));
  assert.ok(readBack.includes("RAISE EXCEPTION '[fix1475] read-back failed: %'"));
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

/**
 * The file applied inside one transaction that is always rolled back. On a
 * clone that holds the tables already (cc-354) this is a second application:
 * every statement is IF NOT EXISTS, DROP … IF EXISTS then CREATE, or REVOKE then
 * GRANT, and the cases below touch only the ZZTEST rows they insert.
 */
async function withFileApplied(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>): Promise<void> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  try {
    await c.query("BEGIN");
    try {
      await c.query(FILE());
      await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

async function federalId(c: Client): Promise<string> {
  return (await c.query<{ id: string }>(`SELECT id::text FROM public.jurisdictions WHERE fips_code = '00' AND type = 'country'`)).rows[0]!.id;
}

async function insertOfficial(c: Client, jurisdiction: string, tier: string, sourceIds: Record<string, unknown>): Promise<string> {
  return (await c.query<{ id: string }>(
    `INSERT INTO public.officials (full_name, first_name, last_name, role_title, jurisdiction_id, tier, is_active, source_ids)
     VALUES ('ZZTEST PERSONLINK', 'ZZTEST', 'PERSONLINK', 'Candidate for Senator', $1::uuid, $2, true, $3::jsonb)
     RETURNING id::text`,
    [jurisdiction, tier, JSON.stringify(sourceIds)],
  )).rows[0]!.id;
}

/** A person: a primary carrying a bioguide and two candidate siblings, all linked. */
async function makePerson(c: Client): Promise<{ person: string; primary: string; s1: string; s2: string }> {
  const fed = await federalId(c);
  const primary = await insertOfficial(c, fed, "elected", { congress_gov: "Z999901", fec_candidate_id: "S9ZZ00001" });
  const s1 = await insertOfficial(c, fed, "candidate", { fec_candidate_id: "H9ZZ01001" });
  const s2 = await insertOfficial(c, fed, "candidate", { fec_candidate_id: "P90000001" });
  const person = (await c.query<{ id: string }>(
    `INSERT INTO public.people (display_name, primary_official_id) VALUES ('ZZTEST PERSONLINK', $1::uuid) RETURNING id::text`, [primary],
  )).rows[0]!.id;
  await c.query(
    `INSERT INTO public.official_person_links (official_id, person_id, evidence_kind, evidence_ref) VALUES
       ($1::uuid, $4::uuid, 'primary_bioguide', 'Z999901'),
       ($2::uuid, $4::uuid, 'feed_fec_id', 'legislators-current.json Z999901 id.fec H9ZZ01001'),
       ($3::uuid, $4::uuid, 'feed_fec_id', 'legislators-current.json Z999901 id.fec P90000001')`,
    [primary, s1, s2, person],
  );
  return { person, primary, s1, s2 };
}

const count = async (c: Client, sql: string, params: unknown[]): Promise<number> =>
  (await c.query<{ n: number }>(sql, params)).rows[0]!.n;

/** Does `sql` raise? Inside a SAVEPOINT, so the outer transaction survives. */
async function raises(c: Client, sql: string, params: unknown[]): Promise<string | null> {
  await c.query("SAVEPOINT probe");
  try {
    await c.query(sql, params);
    await c.query("RELEASE SAVEPOINT probe");
    return null;
  } catch (err) {
    await c.query("ROLLBACK TO SAVEPOINT probe");
    return (err as { code?: string }).code ?? "error";
  }
}

test("clone: the columns, the CHECK, the cascades and the grants as written", async (t) => {
  await withFileApplied(t, async (c) => {
    const cols = (await c.query<{ c: string }>(
      `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable AS c FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ('people', 'official_person_links') ORDER BY table_name, ordinal_position`,
    )).rows.map((r) => r.c);
    assert.deepEqual(cols, [
      "official_person_links.official_id uuid NO",
      "official_person_links.person_id uuid NO",
      "official_person_links.evidence_kind text NO",
      "official_person_links.evidence_ref text NO",
      "official_person_links.linked_at timestamp with time zone NO",
      "people.id uuid NO",
      "people.display_name text NO",
      "people.primary_official_id uuid NO",
      "people.created_at timestamp with time zone NO",
      "people.updated_at timestamp with time zone NO",
    ]);
    const fks = (await c.query<{ f: string }>(
      `SELECT conname || ' → ' || confrelid::regclass::text || ' ' || confdeltype::text AS f FROM pg_constraint
        WHERE contype = 'f' AND conrelid IN ('public.people'::regclass, 'public.official_person_links'::regclass) ORDER BY conname`,
    )).rows.map((r) => r.f);
    assert.deepEqual(fks, [
      "official_person_links_official_id_fkey → officials c",
      "official_person_links_person_id_fkey → people c",
      "people_primary_official_id_fkey → officials c",
    ]);
    const grants = (await c.query<{ g: string }>(
      `SELECT g || ':' || split_part(tb, '.', 2) || ':' || p AS g
         FROM unnest(ARRAY['anon','authenticated','service_role']) g
        CROSS JOIN unnest(ARRAY['public.people','public.official_person_links']) tb
        CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p
        WHERE has_table_privilege(g, tb, p) ORDER BY 1`,
    )).rows.map((r) => r.g);
    assert.deepEqual(grants, [
      "anon:official_person_links:SELECT", "anon:people:SELECT",
      "authenticated:official_person_links:SELECT", "authenticated:people:SELECT",
      "service_role:official_person_links:DELETE", "service_role:official_person_links:INSERT",
      "service_role:official_person_links:SELECT", "service_role:official_person_links:UPDATE",
      "service_role:people:DELETE", "service_role:people:INSERT", "service_role:people:SELECT", "service_role:people:UPDATE",
    ]);
    const p = await makePerson(c);
    assert.equal(
      await raises(c, `INSERT INTO public.official_person_links (official_id, person_id, evidence_kind, evidence_ref)
                       SELECT id, $1::uuid, 'name', 'x' FROM public.officials WHERE id <> ALL ($2::uuid[]) LIMIT 1`, [p.person, [p.primary, p.s1, p.s2]]),
      "23514", "a name is not an evidence kind",
    );
    assert.equal(
      await raises(c, `UPDATE public.official_person_links SET evidence_ref = '  ' WHERE official_id = $1::uuid`, [p.s1]),
      "23514", "evidence_ref is never blank",
    );
    // anon reads through the policy.
    await c.query("SET LOCAL ROLE anon");
    assert.equal(await count(c, `SELECT count(*)::int AS n FROM public.official_person_links WHERE person_id = $1::uuid`, [p.person]), 3);
    await c.query("RESET ROLE");
  });
});

test("clone: a row belongs to one person, and a person has one primary link", async (t) => {
  await withFileApplied(t, async (c) => {
    const a = await makePerson(c);
    const b = await makePerson(c);
    assert.equal(
      await raises(c, `INSERT INTO public.official_person_links (official_id, person_id, evidence_kind, evidence_ref) VALUES ($1::uuid, $2::uuid, 'reviewed', 'x')`, [a.s1, b.person]),
      "23505", "official_id is the key",
    );
    assert.equal(
      await raises(c, `UPDATE public.official_person_links SET evidence_kind = 'primary_bioguide' WHERE official_id = $1::uuid`, [a.s1]),
      "23505", "one primary link a person",
    );
    assert.equal(
      await raises(c, `INSERT INTO public.people (display_name, primary_official_id) VALUES ('x', $1::uuid)`, [a.primary]),
      "23505", "one person a primary row",
    );
  });
});

test("clone: deleting a linked sibling removes its link and keeps the person", async (t) => {
  await withFileApplied(t, async (c) => {
    const p = await makePerson(c);
    await c.query(`DELETE FROM public.officials WHERE id = $1::uuid`, [p.s1]);
    assert.equal(await count(c, `SELECT count(*)::int AS n FROM public.people WHERE id = $1::uuid`, [p.person]), 1);
    const left = (await c.query<{ id: string }>(`SELECT official_id::text AS id FROM public.official_person_links WHERE person_id = $1::uuid ORDER BY 1`, [p.person])).rows.map((r) => r.id);
    assert.deepEqual(left, [p.primary, p.s2].sort());
  });
});

test("clone: deleting a primary removes the person and every link; the siblings' rows stay", async (t) => {
  await withFileApplied(t, async (c) => {
    const p = await makePerson(c);
    await c.query(`DELETE FROM public.officials WHERE id = $1::uuid`, [p.primary]);
    assert.equal(await count(c, `SELECT count(*)::int AS n FROM public.people WHERE id = $1::uuid`, [p.person]), 0);
    assert.equal(await count(c, `SELECT count(*)::int AS n FROM public.official_person_links WHERE official_id = ANY ($1::uuid[])`, [[p.s1, p.s2]]), 0);
    assert.equal(await count(c, `SELECT count(*)::int AS n FROM public.officials WHERE id = ANY ($1::uuid[])`, [[p.s1, p.s2]]), 2);
  });
});

test("clone: a delete in either table leaves officials untouched", async (t) => {
  await withFileApplied(t, async (c) => {
    const p = await makePerson(c);
    const ids = [p.primary, p.s1, p.s2];
    await c.query(`DELETE FROM public.official_person_links WHERE official_id = $1::uuid`, [p.s2]);
    assert.equal(await count(c, `SELECT count(*)::int AS n FROM public.officials WHERE id = ANY ($1::uuid[])`, [ids]), 3);
    await c.query(`DELETE FROM public.people WHERE id = $1::uuid`, [p.person]);
    assert.equal(await count(c, `SELECT count(*)::int AS n FROM public.official_person_links WHERE official_id = ANY ($1::uuid[])`, [ids]), 0, "the person's links went with it");
    assert.equal(await count(c, `SELECT count(*)::int AS n FROM public.officials WHERE id = ANY ($1::uuid[])`, [ids]), 3);
  });
});

test("clone: a second application in the same transaction changes nothing", async (t) => {
  await withFileApplied(t, async (c) => {
    const p = await makePerson(c);
    const snapshot = async (): Promise<unknown[]> => (await c.query(
      `SELECT 'con' AS k, conname || ' ' || pg_get_constraintdef(oid) AS v FROM pg_constraint
        WHERE conrelid IN ('public.people'::regclass, 'public.official_person_links'::regclass)
       UNION ALL SELECT 'idx', indexname || ' ' || indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('people', 'official_person_links')
       UNION ALL SELECT 'pol', polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text FROM pg_policy
        WHERE polrelid IN ('public.people'::regclass, 'public.official_person_links'::regclass)
       UNION ALL SELECT 'trg', tgname FROM pg_trigger WHERE tgrelid = 'public.people'::regclass AND NOT tgisinternal
       UNION ALL SELECT 'acl', relname || ' ' || relacl::text FROM pg_class WHERE oid IN ('public.people'::regclass, 'public.official_person_links'::regclass)
       UNION ALL SELECT 'row', official_id::text || ' ' || person_id::text || ' ' || evidence_kind FROM public.official_person_links WHERE person_id = $1::uuid
       ORDER BY 1, 2`, [p.person],
    )).rows;
    const before = await snapshot();
    await c.query(FILE());
    assert.deepEqual(await snapshot(), before);
    assert.equal(before.filter((r) => (r as { k: string }).k === "row").length, 3, "the rows survive the second application");
  });
});
