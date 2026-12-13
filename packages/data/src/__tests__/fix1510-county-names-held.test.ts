/**
 * FIX-1510 (cc-413 N4 / N5) — `supabase/held/fix1510_county_names_utf8.sql`
 * and its revert `scripts/fix1510-revert-county-names-utf8.sql`: the 17 county
 * names stored double-encoded, put back to the Census file's names.
 *
 * Runs via:  pnpm --filter @civitics/data test
 *            CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1510-county-names-held.test.ts
 *
 * Text (no DB, run in CI): one copy of the file, held or (after its push) a
 * migration; both files UTF-8 with no byte-order mark; 17 rows, GEOIDs unique;
 * every old name is its new name's UTF-8 bytes read as Windows-1252, so a soft
 * hyphen an editor dropped fails here and not on prod; the revert's VALUES list
 * is the held file's byte for byte, with SET and the key swapped.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK, whichever state the
 * clone is in: each of the 17 GEOIDs holds its old name or its new one; the
 * revert, then the file (17 updated, updated_at moved on those 17 and on no
 * other row), then the file again (0), then the revert (17).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const NAME = "fix1510_county_names_utf8.sql";
const HELD_FILE = path.join(ROOT, "supabase", "held", NAME);
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const REVERT_FILE = path.join(ROOT, "scripts", "fix1510-revert-county-names-utf8.sql");
const LOCAL_DSN = process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/** The held file, or the migration it became (the push prompt's `git mv`). */
function repairFile(): string {
  const migrated = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(`_${NAME}`)).map((f) => path.join(MIGRATIONS, f));
  const all = [...(fs.existsSync(HELD_FILE) ? [HELD_FILE] : []), ...migrated];
  assert.equal(all.length, 1, `one copy of ${NAME}, held or migrated: ${all.join(", ")}`);
  return all[0]!;
}

interface Row { geoid: string; oldName: string; newName: string }

function valuesBlock(sql: string): string {
  const m = stripComments(sql).match(/FROM \(VALUES\n([\s\S]*?)\n\s*\) v\(census_geoid, old_name, new_name\)/);
  assert.ok(m, "a VALUES list named v(census_geoid, old_name, new_name)");
  return m[1]!;
}

function rows(block: string): Row[] {
  const out: Row[] = [];
  for (const line of block.split("\n")) {
    const m = line.match(/^\s*\('(\d{5})', '([^']*)', '([^']*)'\),?$/);
    assert.ok(m, `a row: ${JSON.stringify(line)}`);
    out.push({ geoid: m[1]!, oldName: m[2]!, newName: m[3]! });
  }
  return out;
}

/** What the shapefile package stored: the name's UTF-8 bytes read as Windows-1252. */
const doubleEncoded = (s: string) => new TextDecoder("windows-1252").decode(Buffer.from(s, "utf8"));

test("text: one copy, UTF-8 with no BOM; 17 rows; every old name is its new name double-encoded", () => {
  const file = repairFile();
  for (const f of [file, REVERT_FILE]) {
    const bytes = fs.readFileSync(f);
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${f} has no byte-order mark`);
    assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes), `${f} is UTF-8`);
  }
  const list = rows(valuesBlock(read(file)));
  assert.equal(list.length, 17);
  assert.equal(new Set(list.map((r) => r.geoid)).size, 17, "GEOIDs unique");
  assert.deepEqual(list.map((r) => r.geoid), [...list.map((r) => r.geoid)].sort(), "in GEOID order");
  for (const r of list) {
    assert.equal(r.oldName, doubleEncoded(r.newName), r.geoid);
    assert.ok(r.oldName.includes("Ã") && !r.newName.includes("Ã"), r.geoid);
  }
  assert.ok(list.some((r) => r.geoid === "35013" && r.newName === "Doña Ana County"));
  assert.equal(list.filter((r) => r.geoid.startsWith("72")).length, 16, "16 Puerto Rico municipios");
});

test("text: keyed on type, GEOID and the exact old name; the revert is the same list with the names swapped", () => {
  const sql = stripComments(read(repairFile()));
  const revert = stripComments(read(REVERT_FILE));
  assert.equal(valuesBlock(revert), valuesBlock(sql), "the VALUES list byte for byte");
  assert.match(sql, /SET name = v\.new_name\b/);
  assert.match(sql, /WHERE j\.type = 'county'\s+AND j\.census_geoid = v\.census_geoid\s+AND j\.name = v\.old_name;/);
  assert.match(revert, /SET name = v\.old_name\b/);
  assert.match(revert, /WHERE j\.type = 'county'\s+AND j\.census_geoid = v\.census_geoid\s+AND j\.name = v\.new_name;/);
  for (const s of [sql, revert]) {
    assert.doesNotMatch(s, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/m);
    assert.equal(s.match(/\bUPDATE\b/g)?.length, 1, "one UPDATE");
    assert.doesNotMatch(s, /\b(DELETE|INSERT|ALTER|DROP|TRUNCATE)\b/);
  }
});

test("clone: revert, file (17), file again (0), revert (17); updated_at only on the 17", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to rehearse the file on the local clone");
    return;
  }
  const file = read(repairFile());
  const revert = read(REVERT_FILE);
  const list = rows(valuesBlock(file));
  const geoids = list.map((r) => r.geoid);
  const c = new Client({ connectionString: LOCAL_DSN });
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  await c.connect();
  const names = async () => {
    const { rows: rs } = await c.query<{ census_geoid: string; name: string }>(
      "SELECT census_geoid, name FROM public.jurisdictions WHERE type = 'county' AND census_geoid = ANY($1) ORDER BY census_geoid",
      [geoids],
    );
    return new Map(rs.map((r) => [r.census_geoid, r.name]));
  };
  const lastNotice = () => notices[notices.length - 1] ?? "";
  try {
    await c.query("BEGIN");
    const before = await names();
    assert.equal(before.size, 17, "the 17 GEOIDs are county rows on the clone");
    for (const r of list) assert.ok([r.oldName, r.newName].includes(before.get(r.geoid)!), `${r.geoid} holds its old or its new name`);

    await c.query(revert);
    assert.match(lastNotice(), /put back$/);
    for (const r of list) assert.equal((await names()).get(r.geoid), r.oldName);

    // An UPDATE writes a new tuple, so the rows the file wrote are the rows whose
    // ctid moved. (now() is the transaction's start and the revert above also
    // fired the trigger, so updated_at alone cannot tell the two writes apart.)
    await c.query("CREATE TEMP TABLE fix1510_ctid ON COMMIT DROP AS SELECT id, ctid::text AS c FROM public.jurisdictions");

    await c.query(file);
    assert.match(lastNotice(), /^\[fix1510\] county names: 17 of 17 updated; /);
    const after = await names();
    for (const r of list) assert.equal(after.get(r.geoid), r.newName);
    const { rows: written } = await c.query<{ type: string; census_geoid: string; at_now: boolean }>(
      `SELECT j.type::text AS type, j.census_geoid, j.updated_at = now() AS at_now
         FROM public.jurisdictions j JOIN fix1510_ctid t USING (id)
        WHERE j.ctid::text <> t.c ORDER BY j.census_geoid`,
    );
    assert.deepEqual(written.map((w) => `${w.type}:${w.census_geoid}`), geoids.map((g) => `county:${g}`), "the file wrote the 17 and no other row");
    assert.ok(written.every((w) => w.at_now), "updated_at moved on each of the 17");

    await c.query(file);
    assert.match(lastNotice(), /^\[fix1510\] county names: 0 of 17 updated; /);

    await c.query(revert);
    assert.match(lastNotice(), /: 17 of 17 put back$/);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
