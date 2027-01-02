/**
 * FIX-1563 (cc-517 A, B) — 20270101001000_fix1563_state_campaign_money.sql, the
 * two tables of state campaign money, a migration since cc-524 (written in
 * supabase/held/), and scripts/fix1563-revert-state-campaign-money.sql, its revert.
 *
 * Text (no DB, run in CI): one migration is FIX-1563's and no other names either
 * table; nothing but the two tables is created, and nothing is written.
 * Clone (CIVITICS_CLONE_TESTS=1), all in one transaction that is rolled back:
 * the revert, the file, the file again, the checks and grants by trying them, a
 * deleted official, the revert.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { read, stripComments } from "./lib/migration-text";
import { openClone } from "./lib/clone-db";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const NAME = "20270101001000_fix1563_state_campaign_money.sql";
const REVERT_PATH = "scripts/fix1563-revert-state-campaign-money.sql";
const FILE = read(path.join(MIGRATIONS, NAME));
const REVERT = read(path.join(ROOT, REVERT_PATH));
/** Comments off, string literals blanked, the read-back's DO block out: what the file does. */
const code = (sql: string) => stripComments(sql).replace(/DO \$\$[\s\S]*?END \$\$;/g, "").replace(/'(?:[^']|'')*'/g, "''");

/** FIX-1563's other file, the monthly slot's two rows (cc-544): held until its push, a migration after it. Its own test is fix1563-illinois-slot's. */
const SLOT = /(^|_)fix1563_illinois_monthly_slot(_revert)?\.sql$/;

test("B: one migration makes either table and no other names one; its header says so; supabase/held/ holds no copy (cc-524)", () => {
  const named = fs.readdirSync(MIGRATIONS).filter((f) => !SLOT.test(f) && (/fix1563/i.test(f) || /state_campaign_(totals|donors)/.test(fs.readFileSync(path.join(MIGRATIONS, f), "utf8"))));
  assert.deepEqual(named, [NAME]);
  assert.match(FILE, /^-- A MIGRATION SINCE cc-524\./m);
  assert.doesNotMatch(FILE, /HELD, NOT A MIGRATION/);
  assert.ok(FILE.includes(REVERT_PATH) && REVERT.includes(NAME), "each names the other");
  const held = path.join(ROOT, "supabase", "held");
  assert.deepEqual(fs.existsSync(held) ? fs.readdirSync(held).filter((f) => /fix1563/i.test(f) && !SLOT.test(f)) : [], [], "supabase/held/ holds no copy of it");
});

test("A: two tables and no other; nothing is written, and no table but officials is named", () => {
  const sql = code(FILE);
  assert.deepEqual([...sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.(\w+)/g)].map((m) => m[1]), ["state_campaign_totals", "state_campaign_donors"]);
  assert.equal(sql.match(/CREATE TABLE/g)?.length, 2);
  assert.doesNotMatch(sql, /\b(INSERT INTO|UPDATE public|DELETE FROM|TRUNCATE|CREATE (OR REPLACE )?(FUNCTION|TRIGGER|VIEW))\b/i);
  assert.deepEqual([...new Set([...sql.matchAll(/public\.(\w+)/g)].map((m) => m[1]))].sort(), ["officials", "state_campaign_donors", "state_campaign_totals"]);
  assert.equal(sql.match(/REFERENCES public\.officials \(id\) ON DELETE CASCADE/g)?.length, 2);
  assert.deepEqual(code(REVERT).match(/DROP TABLE IF EXISTS public\.\w+;/g), ["DROP TABLE IF EXISTS public.state_campaign_donors;", "DROP TABLE IF EXISTS public.state_campaign_totals;"]);
  for (const s of [FILE, REVERT]) assert.doesNotMatch(stripComments(s), /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/m);
});

test("clone: the file and its revert, each way, in one transaction rolled back", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  /** Runs `sql` in a savepoint: null, or the error's code. The savepoint is always undone. */
  const fails = async (sql: string, params: unknown[] = []): Promise<string | null> => {
    await c.query("SAVEPOINT s");
    try { await c.query(sql, params); return null; }
    catch (err) { return (err as { code?: string }).code ?? "error"; }
    finally { await c.query("ROLLBACK TO SAVEPOINT s"); }
  };
  const here = async () => (await c.query("SELECT relname FROM pg_class WHERE relname IN ('state_campaign_totals', 'state_campaign_donors') AND relkind = 'r' ORDER BY 1")).rows.map((r) => r.relname);
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL lock_timeout = '10s'");
    await c.query(REVERT);
    assert.deepEqual(await here(), []);
    await c.query(FILE);
    await c.query(FILE);
    assert.deepEqual(await here(), ["state_campaign_donors", "state_campaign_totals"]);

    const id = (await c.query("INSERT INTO public.officials (full_name, role_title, jurisdiction_id) SELECT 'ZZTEST STATEMONEY', 'Governor', id FROM public.jurisdictions LIMIT 1 RETURNING id::text")).rows[0].id;
    const donor = "INSERT INTO public.state_campaign_donors VALUES ($1, $2, $3, $4, 'Example, Pat', $5, 100, 1)";
    const total = "INSERT INTO public.state_campaign_totals VALUES ($1, 'IL', 2026, '[]', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, NULL, 0, 0, 0, true, '2026-12-28')";
    await c.query(total, [id]);
    await c.query(donor, [id, "IL", 2026, 1, "person"]);
    assert.equal(await fails(donor, [id, "IL", 2026, 1, "person"]), "23505", "one row an official, state, cycle and rank");
    for (const [why, row] of Object.entries({ state: ["Illinois", 2026, 2, "person"], "an odd cycle": ["IL", 2025, 2, "person"], "rank 101": ["IL", 2026, 101, "person"], "rank 0": ["IL", 2026, 0, "person"], kind: ["IL", 2026, 2, "pac"] })) {
      assert.equal(await fails(donor, [id, ...row]), "23514", why);
    }

    for (const role of ["anon", "authenticated"]) {
      await c.query(`SET LOCAL ROLE ${role}`);
      assert.equal((await c.query("SELECT count(*)::int AS n FROM public.state_campaign_donors WHERE official_id = $1", [id])).rows[0].n, 1, `${role} reads`);
      for (const tbl of ["state_campaign_totals", "state_campaign_donors"]) {
        assert.equal(await fails(`DELETE FROM public.${tbl}`), "42501", `${role} cannot delete from ${tbl}`);
        assert.equal(await fails(`UPDATE public.${tbl} SET cycle = 2024`), "42501", `${role} cannot update ${tbl}`);
      }
      assert.equal(await fails(donor, [id, "IL", 2026, 2, "person"]), "42501", `${role} cannot insert`);
      await c.query("RESET ROLE");
    }
    await c.query("SET LOCAL ROLE service_role");
    assert.equal(await fails(donor, [id, "IL", 2026, 2, "person"]), null, "service_role writes");
    await c.query("RESET ROLE");

    await c.query("DELETE FROM public.officials WHERE id = $1", [id]);
    assert.equal((await c.query("SELECT (SELECT count(*) FROM public.state_campaign_totals)::int + (SELECT count(*) FROM public.state_campaign_donors)::int AS n")).rows[0].n, 0, "a deleted official takes its rows");
    await c.query(REVERT);
    assert.deepEqual(await here(), []);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
});
