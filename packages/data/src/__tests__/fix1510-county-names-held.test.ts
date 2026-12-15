/**
 * FIX-1510 — `supabase/migrations/20261215003000_fix1510_county_names_utf8.sql`
 * and its revert `scripts/fix1510-revert-county-names-utf8.sql`: the 17 county
 * names and their 17 short names, stored double-encoded, put back to the
 * Census file's text. cc-413 (N4 / N5) built the name half and held it at
 * `supabase/held/`; cc-421 (D2–D4) added the short names and moved it here.
 *
 * Runs via:  pnpm --filter @civitics/data test
 *            CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1510-county-names-held.test.ts
 *
 * Text (no DB, run in CI): one copy of the file, a migration, none held; both
 * files UTF-8 with no byte-order mark; the name list has 17 rows, GEOIDs
 * unique, in order; every old name is its new name's UTF-8 bytes read as
 * Windows-1252, so a soft hyphen an editor dropped fails here and not on prod;
 * the short-name list has the same 17 GEOIDs in the same order, each new short
 * name is its new name less " County" or " Municipio", each old short name is
 * the new one double-encoded; the read-back's GEOIDs are the list's; the
 * revert's two lists are the file's byte for byte, with SET and the key
 * swapped; the file holds exactly two UPDATEs, both on public.jurisdictions,
 * under lock_timeout 5s, and no DDL, DELETE, INSERT, ANALYZE or VACUUM.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK, whichever state the
 * clone is in: each of the 17 GEOIDs holds its old or new text in each
 * column; the revert, then the file (17 and 17, updated_at moved on those 17
 * and on no other row; its wall printed — prod's case), then the file again
 * (0 and 0), then the revert (17 and 17).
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

/** The migration (cc-421's `git mv`); no copy is left held. */
function repairFile(): string {
  assert.ok(!fs.existsSync(HELD_FILE), `supabase/held/ holds no copy of ${NAME}`);
  const migrated = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(`_${NAME}`));
  assert.deepEqual(migrated, [`20261215003000_${NAME}`], `one migration named *_${NAME}`);
  return path.join(MIGRATIONS, migrated[0]!);
}

interface Row { geoid: string; old: string; new: string }

function valuesBlock(sql: string, alias: "v" | "s"): string {
  const cols = alias === "v" ? "census_geoid, old_name, new_name" : "census_geoid, old_short, new_short";
  // Each list ends at its own nearest `) <alias>(<cols>)`; then pick the alias.
  const all = [...stripComments(sql).matchAll(/FROM \(VALUES\n([\s\S]*?)\n\s*\) (\w+)\(([^)]*)\)/g)].filter(
    (m) => m[2] === alias && m[3] === cols,
  );
  assert.equal(all.length, 1, `one VALUES list named ${alias}(${cols})`);
  return all[0]![1]!;
}

function rows(block: string): Row[] {
  const out: Row[] = [];
  for (const line of block.split("\n")) {
    const m = line.match(/^\s*\('(\d{5})', '([^']*)', '([^']*)'\),?$/);
    assert.ok(m, `a row: ${JSON.stringify(line)}`);
    out.push({ geoid: m[1]!, old: m[2]!, new: m[3]! });
  }
  return out;
}

/** What the shapefile package stored: the text's UTF-8 bytes read as Windows-1252. */
const doubleEncoded = (s: string) => new TextDecoder("windows-1252").decode(Buffer.from(s, "utf8"));
const shortOf = (name: string) => name.replace(/ (County|Municipio)$/, "");

test("text: one copy, a migration; UTF-8 with no BOM; 17 names, every old name its new name double-encoded", () => {
  const file = repairFile();
  for (const f of [file, REVERT_FILE]) {
    const bytes = fs.readFileSync(f);
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${f} has no byte-order mark`);
    assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes), `${f} is UTF-8`);
  }
  const list = rows(valuesBlock(read(file), "v"));
  assert.equal(list.length, 17);
  assert.equal(new Set(list.map((r) => r.geoid)).size, 17, "GEOIDs unique");
  assert.deepEqual(list.map((r) => r.geoid), [...list.map((r) => r.geoid)].sort(), "in GEOID order");
  for (const r of list) {
    assert.equal(r.old, doubleEncoded(r.new), r.geoid);
    assert.ok(r.old.includes("Ã") && !r.new.includes("Ã"), r.geoid);
  }
  assert.ok(list.some((r) => r.geoid === "35013" && r.new === "Doña Ana County"));
  assert.equal(list.filter((r) => r.geoid.startsWith("72")).length, 16, "16 Puerto Rico municipios");
});

test("text: the short names — the same 17 GEOIDs in order, each the name less its suffix, each old one double-encoded (six soft hyphens)", () => {
  const sql = read(repairFile());
  const names = rows(valuesBlock(sql, "v"));
  const shorts = rows(valuesBlock(sql, "s"));
  assert.deepEqual(shorts.map((r) => r.geoid), names.map((r) => r.geoid), "the name list's GEOIDs, in its order");
  names.forEach((n, i) => {
    const s = shorts[i]!;
    assert.match(n.new, / (County|Municipio)$/, `${n.geoid} ends in County or Municipio`);
    assert.equal(s.new, shortOf(n.new), `${n.geoid} new_short`);
    assert.equal(s.old, doubleEncoded(s.new), `${n.geoid} old_short is new_short's bytes read as Windows-1252`);
    assert.ok(s.old.includes("Ã") && !s.new.includes("Ã"), n.geoid);
  });
  const soft = shorts.filter((r) => r.old.includes("­")).map((r) => r.geoid);
  assert.deepEqual(soft, ["72045", "72075", "72083", "72087", "72091", "72119"], "the six í rows carry U+00AD");
  const readBack = stripComments(sql).match(/v_geoids\s+text\[\] := ARRAY\[([^\]]*)\]/);
  assert.ok(readBack, "the read-back's GEOID array");
  assert.deepEqual(readBack[1]!.match(/'(\d{5})'/g)!.map((g) => g.slice(1, -1)), names.map((r) => r.geoid), "the read-back reads the 17");
});

test("text: two UPDATEs on public.jurisdictions under lock_timeout 5s, keyed on type, GEOID and exact old text; the revert swaps SET and key over the same lists", () => {
  const raw = read(repairFile());
  const sql = stripComments(raw);
  const revertRaw = read(REVERT_FILE);
  const revert = stripComments(revertRaw);
  assert.equal(valuesBlock(revertRaw, "v"), valuesBlock(raw, "v"), "the name list byte for byte");
  assert.equal(valuesBlock(revertRaw, "s"), valuesBlock(raw, "s"), "the short-name list byte for byte");

  assert.match(sql, /SET name = v\.new_name\b/);
  assert.match(sql, /WHERE j\.type = 'county'\s+AND j\.census_geoid = v\.census_geoid\s+AND j\.name = v\.old_name;/);
  assert.match(sql, /SET short_name = s\.new_short\b/);
  assert.match(sql, /WHERE j\.type = 'county'\s+AND j\.census_geoid = s\.census_geoid\s+AND j\.short_name = s\.old_short;/);
  assert.match(revert, /SET name = v\.old_name\b/);
  assert.match(revert, /WHERE j\.type = 'county'\s+AND j\.census_geoid = v\.census_geoid\s+AND j\.name = v\.new_name;/);
  assert.match(revert, /SET short_name = s\.old_short\b/);
  assert.match(revert, /WHERE j\.type = 'county'\s+AND j\.census_geoid = s\.census_geoid\s+AND j\.short_name = s\.new_short;/);

  assert.match(sql, /RAISE EXCEPTION '\[fix1510\] read-back failed/, "a read-back that RAISEs");
  for (const s of [sql, revert]) {
    assert.match(s, /^SET lock_timeout = '5s';$/m);
    assert.match(s, /\nRESET lock_timeout;\s*$/, "the file ends on RESET lock_timeout");
    assert.ok(s.indexOf("SET lock_timeout") < s.indexOf("DO $$") && s.lastIndexOf("RESET lock_timeout") > s.lastIndexOf("END $$;"), "the pair is around the block");
    assert.doesNotMatch(s, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/m);
    const updates = [...s.matchAll(/\bUPDATE\s+([\w.]+)/g)].map((m) => m[1]);
    assert.deepEqual(updates, ["public.jurisdictions", "public.jurisdictions"], "exactly two UPDATEs, both on public.jurisdictions");
    assert.doesNotMatch(s, /\b(CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE|COMMENT|DELETE|INSERT|ANALYZE|VACUUM|REINDEX|CLUSTER)\b/i);
  }
});

test("clone: revert, file (17 and 17), file again (0 and 0), revert (17 and 17); updated_at only on the 17", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to rehearse the file on the local clone");
    return;
  }
  const file = read(repairFile());
  const revert = read(REVERT_FILE);
  const names = rows(valuesBlock(file, "v"));
  const shorts = rows(valuesBlock(file, "s"));
  const geoids = names.map((r) => r.geoid);
  const c = new Client({ connectionString: LOCAL_DSN });
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  await c.connect();
  const state = async () => {
    const { rows: rs } = await c.query<{ census_geoid: string; name: string; short_name: string }>(
      "SELECT census_geoid, name, short_name FROM public.jurisdictions WHERE type = 'county' AND census_geoid = ANY($1) ORDER BY census_geoid",
      [geoids],
    );
    return new Map(rs.map((r) => [r.census_geoid, r]));
  };
  const lastNotice = () => notices[notices.length - 1] ?? "";
  const expectText = async (which: "old" | "new") => {
    const s = await state();
    names.forEach((n, i) => {
      assert.equal(s.get(n.geoid)?.name, n[which], `${n.geoid} name is its ${which} text`);
      assert.equal(s.get(n.geoid)?.short_name, shorts[i]![which], `${n.geoid} short_name is its ${which} text`);
    });
  };
  try {
    await c.query("BEGIN");
    const before = await state();
    assert.equal(before.size, 17, "the 17 GEOIDs are county rows on the clone");
    names.forEach((n, i) => {
      const b = before.get(n.geoid)!;
      assert.ok([n.old, n.new].includes(b.name), `${n.geoid} name holds its old or its new text`);
      assert.ok([shorts[i]!.old, shorts[i]!.new].includes(b.short_name), `${n.geoid} short_name holds its old or its new text`);
    });

    await c.query(revert);
    assert.match(lastNotice(), /^\[fix1510-revert\] names: \d+ of 17 put back; short names: \d+ of 17 put back$/);
    await expectText("old");

    // An UPDATE writes a new tuple, so the rows the file wrote are the rows whose
    // ctid moved. (now() is the transaction's start and the revert above also
    // fired the trigger, so updated_at alone cannot tell the two writes apart.)
    await c.query("CREATE TEMP TABLE fix1510_ctid ON COMMIT DROP AS SELECT id, ctid::text AS c, updated_at FROM public.jurisdictions");

    const t0 = process.hrtime.bigint();
    await c.query(file);
    const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;
    t.diagnostic(`[fix1510] clone: the 17-and-17 run (prod's case) took ${wallMs.toFixed(1)} ms — ${lastNotice()}`);
    assert.equal(lastNotice(), "[fix1510] names: 17 of 17 updated; short names: 17 of 17 updated; rows still holding U+00C3: name 0, short_name 0");
    await expectText("new");
    const { rows: written } = await c.query<{ type: string; census_geoid: string; at_now: boolean }>(
      `SELECT j.type::text AS type, j.census_geoid, j.updated_at = now() AS at_now
         FROM public.jurisdictions j JOIN fix1510_ctid t USING (id)
        WHERE j.ctid::text <> t.c OR j.updated_at IS DISTINCT FROM t.updated_at ORDER BY j.census_geoid`,
    );
    assert.deepEqual(written.map((w) => `${w.type}:${w.census_geoid}`), geoids.map((g) => `county:${g}`), "the file wrote the 17 and no other row");
    assert.ok(written.every((w) => w.at_now), "updated_at moved on each of the 17");

    await c.query(file);
    assert.equal(lastNotice(), "[fix1510] names: 0 of 17 updated; short names: 0 of 17 updated; rows still holding U+00C3: name 0, short_name 0");

    await c.query(revert);
    assert.equal(lastNotice(), "[fix1510-revert] names: 17 of 17 put back; short names: 17 of 17 put back");
    await expectText("old");
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});

test("clone: the read-back RAISEs when one of the 17 keeps U+00C3 under a text the file does not key on", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to rehearse the file on the local clone");
    return;
  }
  const file = read(repairFile());
  const c = new Client({ connectionString: LOCAL_DSN });
  await c.connect();
  try {
    await c.query("BEGIN");
    await c.query("UPDATE public.jurisdictions SET short_name = 'MayagÃ¼ez (test)' WHERE type = 'county' AND census_geoid = '72097'");
    await c.query("SAVEPOINT f");
    await assert.rejects(c.query(file), /\[fix1510\] read-back failed: 1 of the 17 county rows still hold U\+00C3/);
    await c.query("ROLLBACK TO SAVEPOINT f");
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
