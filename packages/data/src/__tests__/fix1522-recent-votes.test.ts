/**
 * cc-433 — FIX-1522, a migration since cc-436 (written in supabase/held/;
 * cc-436 moved it with one `git mv` and pushed it class P with FIX-1523's):
 *   supabase/migrations/20261219001000_fix1522_recent_votes_congress_only.sql   (G1–G3, G7)
 *   scripts/fix1522-revert-recent-votes.sql                 (its revert)
 *
 * Runs via:  tsx --test src/__tests__/fix1522-recent-votes.test.ts
 *
 * Text (no DB, run in CI): the DROP (over the old body only) and the CREATE,
 * the grants restated, lock_timeout 5s; the body reads vote_rolls for the
 * U.S. House and Senate only and reads votes for the measure alone — no
 * count, no party_line, no unanimous; each body's md5 is its pin; the revert's
 * body is 20260529150000's, character for character.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK with the file
 * applied inside: a state chamber returns 0 rows (it returned 10 before); the
 * U.S. House and Senate return 10 each with yea / nay equal to vote_rolls' own;
 * an id that is no body returns 0 (governing_bodies.jurisdiction_id is NOT NULL
 * with an FK, so no body lacks a jurisdiction); every other chamber returns 0;
 * one state-chamber call scans neither vote_rolls nor votes, and its buffers
 * (54 on the clone, warm: 6 executing, the rest the SQL function's per-call
 * planning; the prompt expected under 50) sit under 100, against the old
 * body's 63,076; get_gb_page_live passes the rows through in the function's
 * order.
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
const SUFFIX = "_fix1522_recent_votes_congress_only.sql";
// cc-436: a migration, found by its suffix (it was supabase/held/fix1522_recent_votes_congress_only.sql)
function one(suffix: string): string {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
}
const FILE = () => one(SUFFIX);
const REVERT = () => read(path.join(ROOT, "scripts", "fix1522-revert-recent-votes.sql"));
const MIGRATION = () =>
  read(path.join(ROOT, "supabase", "migrations", "20260529150000_institution_recent_votes_rpc_v2.sql"));
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const OLD_MD5 = "6035440931d48c07e0860ad28e3daa7c";
const NEW_MD5 = "5d0e6b5c85548aa79352d6fc9f04f69f";
const SIG = "public.get_institution_recent_votes(uuid, integer)";
const US_SENATE = "14ed162d-19c6-436a-8991-f4506c48de4a";
const US_HOUSE = "6dc41b0b-98c9-4d06-9148-cc911b67b718";
const ACL = "=X/postgres,anon=X/postgres,authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres";

/** Every `CREATE … FUNCTION public.get_institution_recent_votes … AS $$<body>$$` body in a file. */
function bodies(sql: string): string[] {
  return [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.get_institution_recent_votes\([\s\S]*?\bAS \$\$([\s\S]*?)\$\$;/g)].map(
    (m) => m[1] as string,
  );
}
const md5 = (s: string) => createHash("md5").update(s).digest("hex");

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("the file: the DROP over the old body only, the CREATE, the grants restated, lock_timeout 5s; a migration (cc-436)", () => {
  const sql = FILE();
  const code = stripComments(sql);
  // cc-436: moved by one `git mv`; the header says so, and supabase/held/ holds no copy
  assert.match(sql, /-- A MIGRATION SINCE cc-436\. Written by cc-433 as\n-- supabase\/held\/fix1522_recent_votes_congress_only\.sql/);
  assert.doesNotMatch(sql, /NOT A MIGRATION YET/);
  assert.deepEqual(
    fs.readdirSync(MIGRATIONS).filter((f) => /fix1522/.test(f)),
    ["20261219001000_fix1522_recent_votes_congress_only.sql"],
    "exactly one migration, the version before FIX-1523's",
  );
  const held = path.join(ROOT, "supabase", "held");
  assert.deepEqual(fs.existsSync(held) ? fs.readdirSync(held).filter((f) => /fix1522/.test(f)) : [], [], "supabase/held/ holds no FIX-1522 file");
  assert.equal([...code.matchAll(/\bDROP FUNCTION\b/g)].length, 1, "one DROP");
  assert.match(
    code,
    /= '6035440931d48c07e0860ad28e3daa7c' THEN\s+DROP FUNCTION public\.get_institution_recent_votes\(uuid, integer\);/,
    "the DROP runs over the old body only",
  );
  assert.equal(bodies(sql).length, 1, "one CREATE");
  assert.match(code, /SET lock_timeout = '5s';[\s\S]*DROP FUNCTION[\s\S]*CREATE OR REPLACE FUNCTION[\s\S]*RESET lock_timeout;/);
  assert.match(
    code,
    /GRANT EXECUTE ON FUNCTION public\.get_institution_recent_votes\(uuid, integer\)\s+TO PUBLIC, anon, authenticated, service_role;/,
  );
  assert.match(code, /LANGUAGE sql STABLE SECURITY DEFINER\s+SET search_path = public, extensions\s+AS \$\$/);
  assert.ok(code.includes(`v_acl IS DISTINCT FROM '${ACL}'`), "the read-back holds the grants");
  assert.match(code, /RAISE NOTICE '\[fix1522\] read-back ok: get_institution_recent_votes md5\(prosrc\) %/);
  // the file writes no row and edits nothing else
  assert.doesNotMatch(code.replace(/'(?:[^']|'')*'/g, "''"), /\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bTRUNCATE\b|\bALTER\b/i);
  assert.doesNotMatch(code, /FUNCTION public\.get_gb_page_live/, "get_gb_page_live is not edited");
});

test("the body: Congress only, from vote_rolls; votes read for the measure alone — no count, no party_line, no unanimous; md5 is the pin", () => {
  const [b] = bodies(FILE());
  assert.ok(b);
  assert.equal(md5(b), NEW_MD5);
  const code = stripComments(b);
  assert.match(code, /AND gb\.type IN \('legislature_upper', 'legislature_lower'\)\s+AND j\.type = 'country'/, "G1");
  assert.match(code, /JOIN public\.jurisdictions j ON j\.id = gb\.jurisdiction_id/);
  assert.match(code, /WHERE \(SELECT b\.chamber FROM body b\) IS NOT NULL/, "a one-time filter: no other body reads vote_rolls");
  assert.match(code, /FROM public\.vote_rolls vr/);
  assert.match(code, /vr\.yea,\s+vr\.nay,\s+vr\.present,\s+vr\.not_voting,/, "the source's own counts");
  assert.doesNotMatch(code, /\bcount\s*\(/i, "no count of stored rows");
  assert.doesNotMatch(code, /party_line|unanimous|\bv\.vote\b|officials/, "no mark, no cast read");
  assert.equal([...code.matchAll(/public\.votes v\b/g)].length, 1, "votes read once");
  assert.match(code, /SELECT v\.bill_proposal_id\s+FROM public\.votes v\s+WHERE v\.roll_call_id = r\.roll_call_id\s+LIMIT 1/);
  assert.match(code, /ORDER BY sort_at DESC NULLS LAST, vr\.congress DESC, vr\.session DESC, vr\.roll_number DESC\s+LIMIT GREATEST\(p_limit, 0\)/);
  assert.match(code, /COALESCE\(vr\.voted_at, vr\.vote_date::timestamp AT TIME ZONE 'America\/New_York'\) AS sort_at/);
});

test("the revert: 20260529150000's body character for character, the DROP over the new body only, the old grants and result read back", () => {
  const sql = REVERT();
  const code = stripComments(sql);
  const [b] = bodies(sql);
  const [m] = bodies(MIGRATION());
  assert.ok(b && m);
  assert.equal(b, m, "the migration's body, verbatim");
  assert.equal(md5(b), OLD_MD5);
  assert.match(code, /= '5d0e6b5c85548aa79352d6fc9f04f69f' THEN\s+DROP FUNCTION public\.get_institution_recent_votes\(uuid, integer\);/);
  assert.match(code, /TO PUBLIC, anon, authenticated, service_role;/);
  assert.ok(code.includes(`v_acl IS DISTINCT FROM '${ACL}'`));
  assert.ok(code.includes("party_line boolean, unanimous boolean)'"), "the read-back holds the old result columns");
  assert.doesNotMatch(code, /SET statement_timeout/, "the clone's proconfig is search_path only");
  for (const s of [FILE(), REVERT()]) {
    assert.ok(s.includes("node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/fix1522-revert-recent-votes.sql"));
  }
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

async function inTx(t: { skip: (m: string) => void }, fn: (c: Client) => Promise<void>): Promise<void> {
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

const liveMd5 = async (c: Client) =>
  (await c.query(`SELECT md5(prosrc) AS m FROM pg_proc WHERE oid = '${SIG}'::regprocedure`)).rows[0]?.m as string;

/** Shared buffers (hit + read) of one call, its plan's top node, after a warm-up call on this connection. */
async function buffersOf(c: Client, id: string): Promise<number> {
  await c.query("SELECT count(*) FROM public.get_institution_recent_votes($1, 10)", [id]);
  const r = await c.query(
    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM public.get_institution_recent_votes('${id}'::uuid, 10)`,
  );
  const plan = (r.rows[0]["QUERY PLAN"] as Array<{ Plan: Record<string, number> }>)[0]!.Plan;
  return (plan["Shared Hit Blocks"] ?? 0) + (plan["Shared Read Blocks"] ?? 0);
}

test("clone: Congress gets the newest 10 rolls with vote_rolls' own counts; every other body none; a state chamber's call reads neither vote_rolls nor votes", async (t) => {
  await inTx(t, async (c) => {
    // start from the old body (the clone holds it, or this file's once Item 5 ran)
    await c.query(REVERT());
    assert.equal(await liveMd5(c), OLD_MD5);
    const alabama = (
      await c.query(
        `SELECT gb.id FROM public.governing_bodies gb JOIN public.jurisdictions j ON j.id = gb.jurisdiction_id
          WHERE j.type = 'state' AND gb.type = 'legislature_upper' AND gb.is_active ORDER BY gb.name LIMIT 1`,
      )
    ).rows[0]!.id as string;
    const before = (await c.query("SELECT count(*)::int AS n FROM public.get_institution_recent_votes($1, 10)", [alabama])).rows[0].n;
    const buffersBefore = await buffersOf(c, alabama);

    await c.query(FILE());
    assert.equal(await liveMd5(c), NEW_MD5);

    // G1: exactly the two Congress chambers get rows
    const bodies = (
      await c.query(
        `SELECT gb.id, gb.name, j.type::text AS jtype
           FROM public.governing_bodies gb JOIN public.jurisdictions j ON j.id = gb.jurisdiction_id
          WHERE gb.type IN ('legislature_upper', 'legislature_lower')`,
      )
    ).rows as Array<{ id: string; name: string; jtype: string }>;
    const withRows: string[] = [];
    for (const b of bodies) {
      const n = (await c.query("SELECT count(*)::int AS n FROM public.get_institution_recent_votes($1, 10)", [b.id])).rows[0].n;
      if (n > 0) withRows.push(`${b.name} (${b.jtype})`);
    }
    assert.deepEqual(withRows.sort(), ["United States House of Representatives (country)", "United States Senate (country)"]);
    const none = (await c.query("SELECT count(*)::int AS n FROM public.get_institution_recent_votes(gen_random_uuid(), 10)")).rows[0].n;
    assert.equal(none, 0, "an id that is no body");

    // G2: 10 each, the source's counts, newest first
    for (const [id, chamber] of [[US_HOUSE, "House"], [US_SENATE, "Senate"]] as const) {
      const rows = (
        await c.query(
          `SELECT f.*, vr.chamber, vr.yea AS vr_yea, vr.nay AS vr_nay, vr.present AS vr_present, vr.not_voting AS vr_nv,
                  vr.result AS vr_result
             FROM public.get_institution_recent_votes($1, 10) WITH ORDINALITY f
             JOIN public.vote_rolls vr ON vr.roll_call_id = f.roll_call_id
            ORDER BY f.ordinality`,
          [id],
        )
      ).rows;
      assert.equal(rows.length, 10, `${chamber}: 10 rows, each a vote_rolls row`);
      for (const r of rows) {
        assert.equal(r.chamber, chamber);
        assert.equal(r.yea, r.vr_yea);
        assert.equal(r.nay, r.vr_nay);
        assert.equal(r.present, r.vr_present);
        assert.equal(r.not_voting, r.vr_nv);
        assert.equal(r.result, r.vr_result);
      }
      for (let i = 1; i < rows.length; i++) {
        assert.ok(rows[i - 1].voted_at.getTime() >= rows[i].voted_at.getTime(), `${chamber}: newest first`);
      }
      // the newest 10 by the same key, read straight off vote_rolls
      const want = (
        await c.query(
          `SELECT roll_call_id FROM public.vote_rolls WHERE chamber = $1
            ORDER BY COALESCE(voted_at, vote_date::timestamp AT TIME ZONE 'America/New_York') DESC NULLS LAST,
                     congress DESC, session DESC, roll_number DESC LIMIT 10`,
          [chamber],
        )
      ).rows.map((r) => r.roll_call_id);
      assert.deepEqual(rows.map((r) => r.roll_call_id), want);
    }

    // get_gb_page_live passes them through, in the function's order; a state chamber's list is []
    for (const id of [US_HOUSE, US_SENATE]) {
      const fn = (await c.query("SELECT roll_call_id FROM public.get_institution_recent_votes($1, 10)", [id])).rows.map((r) => r.roll_call_id);
      const page = (await c.query("SELECT public.get_gb_page_live($1) -> 'recent_votes' AS rv", [id])).rows[0].rv as Array<Record<string, unknown>>;
      assert.deepEqual(page.map((r) => r["roll_call_id"]), fn);
      assert.ok(page.every((r) => !("yes_count" in r) && !("party_line" in r) && !("unanimous" in r)));
    }
    const statePage = (await c.query("SELECT public.get_gb_page_live($1) -> 'recent_votes' AS rv", [alabama])).rows[0].rv;
    assert.deepEqual(statePage, []);

    // One state-chamber call reads neither vote_rolls nor votes: the guard is a
    // one-time filter. Its buffers are the two primary-key reads (6 on the
    // clone) plus the SQL function's own per-call planning (48): 54 on the
    // clone, warm; the prompt expected under 50, the ceiling here is 100.
    const scans = async () =>
      (
        await c.query(
          `SELECT relname, seq_scan + COALESCE(idx_scan, 0) AS n FROM pg_stat_xact_user_tables
            WHERE schemaname = 'public' AND relname IN ('vote_rolls', 'votes') ORDER BY relname`,
        )
      ).rows.map((r) => `${r.relname}:${r.n}`);
    const buffersAfter = await buffersOf(c, alabama);
    const s0 = await scans();
    await c.query("SELECT count(*) FROM public.get_institution_recent_votes($1, 10)", [alabama]);
    assert.deepEqual(await scans(), s0, "a state chamber's call scans neither vote_rolls nor votes");
    t.diagnostic(`state chamber ${alabama}: ${before} rows / ${buffersBefore} buffers on the old body → 0 rows / ${buffersAfter} buffers`);
    assert.ok(before > 0, "the old body listed Congress's rolls for a state chamber (the finding)");
    assert.ok(buffersAfter < 100, `one state-chamber call: ${buffersAfter} buffers`);
  });
});
