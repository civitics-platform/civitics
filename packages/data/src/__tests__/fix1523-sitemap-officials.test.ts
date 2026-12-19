/**
 * cc-433 — FIX-1523, a migration since cc-436 (written in supabase/held/;
 * cc-436 moved it with one `git mv` and pushed it class P with FIX-1522's):
 *   supabase/migrations/20261219002000_fix1523_sitemap_officials_former_members.sql   (G5–G7)
 *   scripts/fix1523-revert-sitemap-officials.sql                  (its revert)
 *
 * Runs via:  tsx --test src/__tests__/fix1523-sitemap-officials.test.ts
 *
 * Text (no DB, run in CI): no TRUNCATE; G5's predicate; one statement deletes,
 * inserts and stamps; the grants; each body's md5 is its pin; the revert's body
 * is 20260627001200's, character for character.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK with the file applied
 * inside: after one refresh the set holds every content-bearing former id and
 * no inactive elected or candidate id, and the refresher returns its size; a
 * second call changes no membership; and while the first transaction holds
 * its refresh open, a second connection reads the old set whole — through the
 * table and through get_sitemap_official_ids — without waiting (lock_timeout
 * 2s), where the old body's TRUNCATE makes the same read wait until its
 * lock_timeout fires.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const SUFFIX = "_fix1523_sitemap_officials_former_members.sql";
// cc-436: a migration, found by its suffix (it was supabase/held/fix1523_sitemap_officials_former_members.sql)
function one(suffix: string): string {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
}
const FILE = () => one(SUFFIX);
const REVERT = () => read(path.join(ROOT, "scripts", "fix1523-revert-sitemap-officials.sql"));
const MIGRATION = () => read(path.join(ROOT, "supabase", "migrations", "20260627001200_fix685_official_content_ids.sql"));
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const OLD_MD5 = "27c2ddff3c9cfc3eeda24095d785a4c7";
const NEW_MD5 = "63a10ad30c0777f1b86ae4d224653d92";

function bodies(sql: string): string[] {
  return [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.refresh_official_content_ids\(\)[\s\S]*?\bAS \$\$([\s\S]*?)\$\$;/g)].map(
    (m) => m[1] as string,
  );
}
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("the file: no TRUNCATE; G5's predicate; one statement deletes the ids that left, inserts the ids that joined, stamps the rest; a migration (cc-436)", () => {
  const sql = FILE();
  // cc-436: moved by one `git mv` at the version after FIX-1522's; the header says so, supabase/held/ holds no copy
  assert.match(sql, /-- A MIGRATION SINCE cc-436\. Written by cc-433 as\n-- supabase\/held\/fix1523_sitemap_officials_former_members\.sql/);
  assert.doesNotMatch(sql, /NOT A MIGRATION YET/);
  assert.deepEqual(
    fs.readdirSync(MIGRATIONS).filter((f) => /fix152[23]/.test(f)).sort(),
    ["20261219001000_fix1522_recent_votes_congress_only.sql", "20261219002000_fix1523_sitemap_officials_former_members.sql"],
    "exactly one migration each, FIX-1522's then FIX-1523's",
  );
  const held = path.join(ROOT, "supabase", "held");
  assert.deepEqual(fs.existsSync(held) ? fs.readdirSync(held).filter((f) => /fix1523/.test(f)) : [], [], "supabase/held/ holds no FIX-1523 file");
  const [b] = bodies(sql);
  assert.ok(b);
  assert.equal(md5(b), NEW_MD5);
  const code = stripComments(b);
  assert.doesNotMatch(stripComments(sql), /\bTRUNCATE\b/i, "no TRUNCATE anywhere in the file");
  assert.match(
    code,
    /WHERE \(o\.is_active OR o\.tier = 'former'\)\s+AND public\.official_is_content_bearing\(o\.id\)/,
    "G5",
  );
  assert.match(code, /DELETE FROM public\.official_content_ids c\s+WHERE NOT EXISTS \(SELECT 1 FROM want w WHERE w\.id = c\.official_id\)/);
  assert.match(code, /ON CONFLICT \(official_id\) DO UPDATE\s+SET refreshed_at = EXCLUDED\.refreshed_at/);
  const block = code.slice(code.indexOf("BEGIN"));
  assert.equal([...block.matchAll(/;/g)].length, 3, "the WITH statement, RETURN, END: one writing statement");
  assert.match(code, /SELECT count\(\*\) INTO v_count FROM kept;\s+RETURN v_count;/, "it returns the set's size");
  assert.match(sql, /RETURNS integer\s+LANGUAGE plpgsql\s+SECURITY DEFINER\s+SET search_path = public, extensions\s+AS \$\$/);
  assert.doesNotMatch(stripComments(sql), /statement_timeout/);
  assert.match(stripComments(sql), /REVOKE ALL ON FUNCTION public\.refresh_official_content_ids\(\) FROM PUBLIC, anon, authenticated;\s+GRANT EXECUTE ON FUNCTION public\.refresh_official_content_ids\(\) TO service_role;/);
  assert.match(stripComments(sql), /SET lock_timeout = '5s';[\s\S]*CREATE OR REPLACE FUNCTION[\s\S]*RESET lock_timeout;/);
  assert.doesNotMatch(stripComments(sql), /FUNCTION public\.(get_sitemap_official_ids|official_is_content_bearing)/, "neither moves");
});

test("the revert: 20260627001200's body character for character, proconfig search_path alone, the old grants read back", () => {
  const sql = REVERT();
  const [b] = bodies(sql);
  const [m] = bodies(MIGRATION());
  assert.ok(b && m);
  assert.equal(b, m, "the migration's body, verbatim");
  assert.equal(md5(b), OLD_MD5);
  assert.doesNotMatch(stripComments(sql), /SET statement_timeout/);
  assert.ok(sql.includes("v_acl IS DISTINCT FROM 'postgres=X/postgres,service_role=X/postgres'"));
  for (const s of [FILE(), REVERT()]) {
    assert.ok(s.includes("node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1523-revert-sitemap-officials.sql"));
  }
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

const cloneOff = () => process.env["CIVITICS_CLONE_TESTS"] !== "1";
const SKIP = "set CIVITICS_CLONE_TESTS=1 to run against the migrated clone";

async function connect(): Promise<Client> {
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  return c;
}

/** The set's size and a fingerprint of its membership. */
const setOf = async (c: Client) =>
  (
    await c.query(
      "SELECT count(*)::int AS n, md5(COALESCE(string_agg(official_id::text, ',' ORDER BY official_id), '')) AS ids FROM public.official_content_ids",
    )
  ).rows[0] as { n: number; ids: string };

/** A second connection's read of the set while the first holds its transaction open. */
async function readFromSecond(): Promise<{ n: number; sitemap: number }> {
  const b = await connect();
  try {
    await b.query("SET lock_timeout = '2s'");
    const n = (await b.query("SELECT count(*)::int AS n FROM public.official_content_ids")).rows[0].n as number;
    const sitemap = (await b.query("SELECT jsonb_array_length(public.get_sitemap_official_ids(1000000)) AS n")).rows[0].n as number;
    return { n, sitemap };
  } finally {
    await b.end();
  }
}

test("clone: the set keeps every content-bearing former id and no inactive elected or candidate id; a second call moves nothing; a second connection never waits and never reads it empty", async (t) => {
  if (cloneOff()) return void t.skip(SKIP);
  const a = await connect();
  try {
    await a.query("BEGIN");
    try {
      await a.query(REVERT());
      await a.query(FILE());
      const md = (await a.query("SELECT md5(prosrc) AS m FROM pg_proc WHERE oid = 'public.refresh_official_content_ids()'::regprocedure")).rows[0].m;
      assert.equal(md, NEW_MD5);
      // the set as committed: what any other connection reads until a.COMMIT
      const committed = await readFromSecond();
      assert.ok(committed.n > 0, "the clone's set is not empty to begin with");

      const returned = (await a.query("SELECT public.refresh_official_content_ids() AS n")).rows[0].n as number;
      const first = await setOf(a);
      assert.equal(returned, first.n, "it returns the set's size");

      // G6: mid-refresh, a second connection reads the old set whole, without waiting
      const mid = await readFromSecond();
      // (get_sitemap_official_ids lists a linked row's page row once, FIX-1488,
      // so its length is the set's distinct pages, not the set's size)
      assert.deepEqual(mid, committed, "a reader sees the committed set, never an empty one");
      assert.ok(mid.sitemap > 0, "get_sitemap_official_ids reads it too");

      // G5 over the new set
      const missingFormer = (
        await a.query(
          `SELECT count(*)::int AS n FROM public.officials o
            WHERE o.tier = 'former' AND public.official_is_content_bearing(o.id)
              AND NOT EXISTS (SELECT 1 FROM public.official_content_ids c WHERE c.official_id = o.id)`,
        )
      ).rows[0].n;
      assert.equal(missingFormer, 0, "every content-bearing former id is in the set");
      const inactiveOther = (
        await a.query(
          `SELECT count(*)::int AS n FROM public.official_content_ids c JOIN public.officials o ON o.id = c.official_id
            WHERE NOT o.is_active AND o.tier IN ('elected', 'candidate')`,
        )
      ).rows[0].n;
      assert.equal(inactiveOther, 0, "no inactive elected or candidate id");
      const unstamped = (await a.query("SELECT count(*)::int AS n FROM public.official_content_ids WHERE refreshed_at IS DISTINCT FROM now()")).rows[0].n;
      assert.equal(unstamped, 0, "every id carries this transaction's stamp");

      // a second call changes no membership
      const again = (await a.query("SELECT public.refresh_official_content_ids() AS n")).rows[0].n as number;
      assert.deepEqual(await setOf(a), first);
      assert.equal(again, first.n);
      t.diagnostic(`set ${committed.n} committed → ${first.n} after the new body; second call ${again}`);
    } finally {
      await a.query("ROLLBACK");
    }
  } finally {
    await a.end();
  }
});

test("clone: the old body's TRUNCATE makes the same second-connection read wait until its lock_timeout fires", async (t) => {
  if (cloneOff()) return void t.skip(SKIP);
  const a = await connect();
  try {
    await a.query("BEGIN");
    try {
      await a.query(REVERT());
      await a.query("SELECT public.refresh_official_content_ids()");
      await assert.rejects(readFromSecond(), /lock timeout/, "the reader waits on the TRUNCATE's lock");
    } finally {
      await a.query("ROLLBACK");
    }
  } finally {
    await a.end();
  }
});
