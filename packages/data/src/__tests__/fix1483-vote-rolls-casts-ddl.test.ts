/**
 * FIX-1483 (cc-359 Item 3, D12) — `20261203001000_fix1483_vote_rolls_casts.sql`:
 * the two vote_rolls columns of the Senate casts' stamp and the switch row.
 * Held at `supabase/held/` from Item 3 until Item 7 moved it into the
 * migrations with one `git mv`; this test finds it in either place and
 * requires exactly one copy.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1483-vote-rolls-casts-ddl.test.ts
 *
 * Text (no DB, run in CI): one copy; two nullable ADD COLUMN IF NOT EXISTS
 * with no default; the switch row is the walker's key, ON CONFLICT DO NOTHING;
 * nothing dropped, deleted or updated, no BEGIN / COMMIT; a read-back that
 * RAISEs; the revert sets the switch false and drops nothing; the detail
 * upsert names no casts column.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK: the file applies and
 * reads back; the columns are nullable timestamptz / jsonb; the switch reads
 * on; a second application changes nothing; the revert turns it off and keeps
 * the columns; the walker's switch read follows the row.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";
import { CASTS_SWITCH_KEY, DETAIL_WRITE_COLUMNS, readCastsSwitch } from "../pipelines/congress/vote-rolls";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const STEM = "fix1483_vote_rolls_casts.sql";
const HELD = path.join(ROOT, "supabase", "held");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const REVERT = path.join(ROOT, "scripts", "fix1483-revert-vote-rolls-casts.sql");
const LOCAL_DSN = process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

function copies(): string[] {
  const inDir = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(STEM)).map((f) => path.join(dir, f)) : []);
  return [...inDir(HELD), ...inDir(MIGRATIONS)];
}
const FILE = () => read(copies()[0]!);

test("D12: exactly one copy, held or a migration; a migration is named <version>_fix1483_vote_rolls_casts.sql", () => {
  const all = copies();
  assert.equal(all.length, 1, all.join(", "));
  const name = path.basename(all[0]!);
  if (all[0]!.startsWith(MIGRATIONS)) assert.match(name, /^\d{14}_fix1483_vote_rolls_casts\.sql$/);
  else assert.equal(name, STEM);
});

test("D5 / D2: two nullable columns with no default and the walker's switch row, nothing dropped or rewritten", () => {
  const sql = stripComments(FILE());
  assert.ok(sql.includes("ALTER TABLE public.vote_rolls ADD COLUMN IF NOT EXISTS casts_read_at timestamptz;"));
  assert.ok(sql.includes("ALTER TABLE public.vote_rolls ADD COLUMN IF NOT EXISTS casts_detail jsonb;"));
  assert.equal((sql.match(/ADD COLUMN/g) ?? []).length, 2);
  for (const alter of sql.split("\n").filter((l) => l.startsWith("ALTER TABLE"))) {
    assert.doesNotMatch(alter, /\bDEFAULT\b|\bNOT NULL\b/, "nullable, no default: no rewrite");
  }
  assert.ok(sql.includes(`VALUES ('${CASTS_SWITCH_KEY}', '{"enabled": true}'::jsonb, now())\nON CONFLICT (key) DO NOTHING;`));
  assert.doesNotMatch(sql, /\bDROP\b|\bDELETE\b|\bTRUNCATE\b|^\s*UPDATE\b|\bBEGIN;|\bCOMMIT\b/m);
  assert.match(sql, /RAISE EXCEPTION '\[fix1483\] read-back failed: vote_rolls casts columns/);
  assert.match(sql, /RAISE EXCEPTION '\[fix1483\] read-back failed: pipeline_state vote_rolls_casts/);
});

test("D12: the revert sets the switch false and drops nothing; the detail upsert names no casts column", () => {
  const sql = stripComments(read(REVERT));
  assert.ok(sql.includes("SET value = jsonb_set(value, '{enabled}', 'false'::jsonb, true), updated_at = now()"));
  assert.ok(sql.includes(`WHERE key = '${CASTS_SWITCH_KEY}'`));
  assert.doesNotMatch(sql, /\bDROP\b|\bDELETE\b|\bTRUNCATE\b|ALTER TABLE/);
  assert.equal(DETAIL_WRITE_COLUMNS.some((c) => c.startsWith("casts_")), false);
});

async function inTx(t: { skip: (m: string) => void }, fn: (c: Client, notices: string[]) => Promise<void>): Promise<void> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  try {
    await c.query("BEGIN");
    try {
      await fn(c, notices);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

const switchRow = async (c: Client) =>
  (await c.query<{ value: unknown; updated_at: string }>(`SELECT value, updated_at::text AS updated_at FROM public.pipeline_state WHERE key = $1`, [CASTS_SWITCH_KEY])).rows[0] ?? null;

test("clone: the file applies and reads back; a second application changes nothing; the revert turns the switch off and keeps the columns", async (t) => {
  await inTx(t, async (c, notices) => {
    // As prod is before the push: no switch row. (On a clone the proof already ran on, the columns stay: IF NOT EXISTS.)
    await c.query(`DELETE FROM public.pipeline_state WHERE key = $1`, [CASTS_SWITCH_KEY]);
    assert.equal(await readCastsSwitch(c), false, "no row is off");

    await c.query(FILE());
    assert.match(notices.at(-1)!, /^\[fix1483\] read-back ok: vote_rolls casts_detail jsonb YES, casts_read_at timestamp with time zone YES; pipeline_state vote_rolls_casts \{"enabled": true\}; \d+ roll\(s\) stamped$/);
    const cols = (await c.query<{ c: string }>(
      `SELECT column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '-') AS c
         FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'vote_rolls' AND column_name LIKE 'casts\\_%' ORDER BY 1`,
    )).rows.map((r) => r.c);
    assert.deepEqual(cols, ["casts_detail jsonb YES -", "casts_read_at timestamp with time zone YES -"]);
    assert.equal(await readCastsSwitch(c), true);

    const before = await switchRow(c);
    await c.query(FILE());
    assert.deepEqual(await switchRow(c), before, "a second application changes nothing");

    await c.query(read(REVERT));
    assert.match(notices.at(-1)!, /^\[fix1483 revert\] vote_rolls_casts \{"enabled": true\} -> \{"enabled": false\}$/);
    assert.deepEqual((await switchRow(c))!.value, { enabled: false });
    assert.equal(await readCastsSwitch(c), false);
    assert.equal((await c.query(`SELECT casts_read_at, casts_detail FROM public.vote_rolls LIMIT 1`)).fields.length, 2, "the columns stay");
  });
});

test("clone: the read-back RAISEs on a miss — a switch row that is not on", async (t) => {
  await inTx(t, async (c) => {
    await c.query(`DELETE FROM public.pipeline_state WHERE key = $1`, [CASTS_SWITCH_KEY]);
    await c.query(`INSERT INTO public.pipeline_state (key, value) VALUES ($1, '{"enabled": false}'::jsonb)`, [CASTS_SWITCH_KEY]);
    await assert.rejects(c.query(FILE()), /\[fix1483\] read-back failed: pipeline_state vote_rolls_casts reads \{"enabled": false\}/);
  });
});
