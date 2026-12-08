/**
 * FIX-1475 (cc-377 Item 2, D10; cc-378 Item 1) —
 * `supabase/migrations/20261208000000_fix1475_person_link_kinds.sql` and its
 * revert `scripts/fix1475-revert-person-link-kinds.sql`: the six evidence
 * kinds and one page-row link a person over both page-row kinds. cc-377 held
 * the file at `supabase/held/`; cc-378 moved it into the migrations with one
 * `git mv`.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1475-person-link-kinds-ddl.test.ts
 *
 * Text (no DB, run in CI): the file is a migration, `supabase/held/` holds no
 * copy, and no other migration names the two new kinds; the CHECK lists the
 * six kinds in the planner's order (EVIDENCE_KINDS); the index covers both
 * page-row kinds; no BEGIN / COMMIT, no row written; the read-back RAISEs;
 * the revert names the four kinds and the one.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK, on the migrated
 * clone: the six-kind definitions as migrated; the clone's own new-kind links
 * set aside and the revert run, so the four-kind definitions are the before;
 * the file applied — the migrated definitions exactly, the six kinds insert and
 * a seventh does not; two page-row links of either kind on one person do not;
 * a second application changes nothing; the revert refuses while a new-kind
 * row exists, then restores the four-kind definitions exactly. Only ZZTEST
 * rows are written, and the ROLLBACK takes them and restores the rest.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";
import { EVIDENCE_KINDS } from "../pipelines/congress/person-links";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATION_NAME = "20261208000000_fix1475_person_link_kinds.sql";
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const MIGRATION_FILE = path.join(MIGRATIONS, MIGRATION_NAME);
const HELD_DIR = path.join(ROOT, "supabase", "held");
const REVERT_FILE = path.join(ROOT, "scripts", "fix1475-revert-person-link-kinds.sql");
const LOCAL_DSN = process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const kindList = (kinds: readonly string[]) => kinds.map((k) => `'${k}'`).join(", ");

test("D10 (cc-378): the file is a migration, supabase/held holds no copy, and no other migration names the two new kinds", () => {
  assert.ok(fs.existsSync(MIGRATION_FILE));
  assert.ok(!read(MIGRATION_FILE).includes("NOT A MIGRATION YET."));
  const held = fs.existsSync(HELD_DIR) ? fs.readdirSync(HELD_DIR).filter((f) => f.includes("fix1475_person_link_kinds")) : [];
  assert.deepEqual(held, [], "supabase/held/ holds no copy");
  const named = fs.readdirSync(MIGRATIONS).filter((f) => f !== MIGRATION_NAME && /feed_wikidata_id|primary_reviewed/.test(fs.readFileSync(path.join(MIGRATIONS, f), "utf8")));
  assert.deepEqual(named, []);
});

test("D10: the CHECK names the six kinds in EVIDENCE_KINDS' order; the one-primary index covers both page-row kinds", () => {
  const sql = stripComments(read(MIGRATION_FILE));
  assert.deepEqual([...EVIDENCE_KINDS], ["primary_bioguide", "feed_fec_id", "executive_bioguide", "reviewed", "feed_wikidata_id", "primary_reviewed"]);
  assert.ok(sql.includes(`CHECK (evidence_kind IN (${kindList(EVIDENCE_KINDS)}))`));
  assert.ok(sql.includes("ON public.official_person_links (person_id) WHERE evidence_kind IN ('primary_bioguide', 'primary_reviewed');"));
  assert.ok(sql.includes("DROP CONSTRAINT IF EXISTS official_person_links_evidence_kind_check;"));
  assert.ok(sql.includes("DROP INDEX IF EXISTS public.official_person_links_one_primary;"));
  assert.equal(sql.match(/COMMENT ON TABLE public\.(people|official_person_links) IS/g)?.length, 2);
  const revert = stripComments(read(REVERT_FILE));
  assert.ok(revert.includes(`CHECK (evidence_kind IN (${kindList(EVIDENCE_KINDS.slice(0, 4))}))`));
  assert.ok(revert.includes("ON public.official_person_links (person_id) WHERE evidence_kind = 'primary_bioguide';"));
});

test("D10: no BEGIN / COMMIT and no row written in either file; each read-back RAISEs on a miss", () => {
  for (const f of [MIGRATION_FILE, REVERT_FILE]) {
    const sql = stripComments(read(f));
    assert.doesNotMatch(sql, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/m, f);
    const outside = sql.replace(/DO \$\$[\s\S]*?END \$\$;/g, "");
    assert.doesNotMatch(outside, /\b(INSERT INTO|UPDATE public\.|DELETE FROM|DROP TABLE|TRUNCATE)\b/i, f);
    assert.match(sql.slice(sql.lastIndexOf("DO $$")), /RAISE EXCEPTION '\[fix1475 kinds( revert)?\] read-back failed: %'/, f);
  }
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

async function inTransaction(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>): Promise<void> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  try {
    await c.query("BEGIN");
    try {
      await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

const definitions = async (c: Client): Promise<{ check: string; index: string; comments: string[] }> => {
  const r = (await c.query<{ check: string; index: string; people: string; links: string }>(
    `SELECT (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'official_person_links_evidence_kind_check'
              AND conrelid = 'public.official_person_links'::regclass) AS check,
            pg_get_indexdef('public.official_person_links_one_primary'::regclass) AS index,
            obj_description('public.people'::regclass, 'pg_class') AS people,
            obj_description('public.official_person_links'::regclass, 'pg_class') AS links`,
  )).rows[0]!;
  return { check: r.check, index: r.index, comments: [r.people, r.links] };
};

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

/** Seven ZZTEST officials rows and one person on the first. */
async function fixture(c: Client): Promise<{ person: string; ids: string[] }> {
  const fed = (await c.query<{ id: string }>(`SELECT id::text FROM public.jurisdictions WHERE fips_code = '00' AND type = 'country'`)).rows[0]!.id;
  const ids: string[] = [];
  for (let i = 0; i < 7; i++) {
    ids.push((await c.query<{ id: string }>(
      `INSERT INTO public.officials (full_name, first_name, last_name, role_title, jurisdiction_id, tier, is_active, source_ids)
       VALUES ('ZZTEST PERSONKIND', 'ZZTEST', 'PERSONKIND', 'Candidate for President', $1::uuid, 'candidate', true, '{}'::jsonb) RETURNING id::text`,
      [fed],
    )).rows[0]!.id);
  }
  const person = (await c.query<{ id: string }>(
    `INSERT INTO public.people (display_name, primary_official_id) VALUES ('ZZTEST PERSONKIND', $1::uuid) RETURNING id::text`, [ids[0]],
  )).rows[0]!.id;
  return { person, ids };
}

const INSERT = `INSERT INTO public.official_person_links (official_id, person_id, evidence_kind, evidence_ref) VALUES ($1::uuid, $2::uuid, $3, 'zztest')`;

test("clone: the six kinds insert and a seventh does not; one page-row link a person of either kind; the revert restores the definitions exactly", async (t) => {
  await inTransaction(t, async (c) => {
    // cc-378: the clone is migrated, so the six kinds are in place. Its own
    // new-kind links are set aside for this transaction and the revert run,
    // so the four-kind definitions are the before the file is applied from.
    const migrated = await definitions(c);
    assert.match(migrated.check, /'feed_wikidata_id'::text, 'primary_reviewed'::text\]/, "the clone is migrated");
    await c.query(`DELETE FROM public.official_person_links WHERE evidence_kind IN ('feed_wikidata_id', 'primary_reviewed')`);
    await c.query(read(REVERT_FILE));
    const before = await definitions(c);
    assert.equal(before.check, "CHECK ((evidence_kind = ANY (ARRAY['primary_bioguide'::text, 'feed_fec_id'::text, 'executive_bioguide'::text, 'reviewed'::text])))");
    assert.equal(before.index, "CREATE UNIQUE INDEX official_person_links_one_primary ON public.official_person_links USING btree (person_id) WHERE (evidence_kind = 'primary_bioguide'::text)");
    const f = await fixture(c);
    // Before: the new kinds are refused.
    assert.equal(await raises(c, INSERT, [f.ids[1], f.person, "feed_wikidata_id"]), "23514");

    await c.query(read(MIGRATION_FILE));
    const after = await definitions(c);
    assert.deepEqual(after, migrated, "the file gives the migrated definitions exactly");
    await c.query(read(MIGRATION_FILE));
    assert.deepEqual(await definitions(c), after, "a second application changes nothing");

    // The six kinds: one page-row link (primary_reviewed) and the five others.
    assert.equal(await raises(c, INSERT, [f.ids[0], f.person, "primary_reviewed"]), null);
    for (const [i, k] of ["feed_fec_id", "executive_bioguide", "reviewed", "feed_wikidata_id"].entries()) {
      assert.equal(await raises(c, INSERT, [f.ids[i + 1], f.person, k]), null, k);
    }
    assert.equal(await raises(c, INSERT, [f.ids[5], f.person, "name"]), "23514", "a seventh kind");
    assert.equal(await raises(c, INSERT, [f.ids[5], f.person, "primary_bioguide"]), "23505", "a second page-row link, of the other kind");
    assert.equal(await raises(c, INSERT, [f.ids[6], f.person, "primary_reviewed"]), "23505", "a second page-row link, of the same kind");
    // And the other way round: primary_bioguide first.
    await c.query(`DELETE FROM public.official_person_links WHERE official_id = $1::uuid`, [f.ids[0]]);
    assert.equal(await raises(c, INSERT, [f.ids[0], f.person, "primary_bioguide"]), null);
    assert.equal(await raises(c, INSERT, [f.ids[5], f.person, "primary_reviewed"]), "23505");

    // The revert refuses while a new-kind row stands, then restores the definitions read before.
    assert.equal(await raises(c, read(REVERT_FILE), []), "23514");
    await c.query(`DELETE FROM public.official_person_links WHERE evidence_kind IN ('feed_wikidata_id', 'primary_reviewed')`);
    await c.query(read(REVERT_FILE));
    assert.deepEqual(await definitions(c), before);
  });
});
