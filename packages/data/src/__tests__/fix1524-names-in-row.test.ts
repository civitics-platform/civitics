/**
 * cc-441 — FIX-1524, built and held: a jurisdiction's name stays in its row.
 * cc-443 — metadata joins: three columns, one rewrite.
 * cc-447 — both files are migrations (one `git mv` each out of supabase/held/,
 * the SQL from BEGIN; on unchanged), found here by suffix:
 *   supabase/migrations/20261220001000_fix1524_1_jurisdiction_names_storage_main.sql   (N1 / M1, file 1)
 *   supabase/migrations/20261220002000_fix1524_2_jurisdiction_names_back_in_row.sql    (N2 / M2, file 2)
 *   scripts/fix1524-revert-names-storage.sql                                           (N4 / M3, file 1's revert)
 *
 * Runs via:  tsx --test src/__tests__/fix1524-names-in-row.test.ts
 *
 * Text (no DB, run in CI): file 1 holds exactly the three SET STORAGE MAIN
 * (name, short_name, metadata) and no other DDL; file 2 holds one UPDATE, keyed
 * on the three TOAST predicates and setting name, short_name and metadata alone
 * (metadata through metadata::text::jsonb, never ||), the trigger disabled
 * before it and enabled after it, and the read-back's conditions (0, 0 and 0
 * out of line, the md5 of five fields, max(updated_at), the row count, the
 * trigger enabled); the revert names all three columns. Both files are
 * migrations: exactly two migrations name FIX-1524, file 1's version below file
 * 2's, and supabase/held/ holds no FIX-1524 file.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK, from whichever state
 * the clone is in (each file's own BEGIN / COMMIT is taken off so it runs inside
 * the test's transaction):
 *   (a) the bug, made on purpose: the revert (EXTENDED); five district rows with
 *       a name of 25 bytes or more and a boundary over 8 kB get a new boundary
 *       datum of the same shape (a round trip through EWKB),
 *       name = name || '' and metadata = metadata::text::jsonb; all five names
 *       and all five metadata read out of line. The write runs with the trigger
 *       disabled, so the five keep the clone's updated_at and (b) can tell
 *       whether file 2 moved it (now() is the transaction's, so a fired trigger
 *       would read now()).
 *   (b) the files: file 1, then file 2; 0 names, 0 short names and 0 metadata
 *       out of line on the whole table; the table's md5 of id / name /
 *       short_name / updated_at / metadata equal to before file 2; the five
 *       rows' updated_at the clone's, not now(); the trigger enabled; file 1
 *       again the same NOTICE, file 2 again rewrites 0.
 *   (c) the next write: the same five rows get a new boundary datum again, the
 *       trigger enabled (a loader's write); their names and metadata stay in
 *       the row and their boundaries go out.
 *   (d) an UPDATE of one other row's timezone after the files moves its
 *       updated_at to now() (the trigger is back).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const SUFFIX1 = "_fix1524_1_jurisdiction_names_storage_main.sql";
const SUFFIX2 = "_fix1524_2_jurisdiction_names_back_in_row.sql";
// cc-447: migrations, found by suffix (they were supabase/held/fix1524_1_… and supabase/held/fix1524_2_…)
function one(suffix: string): string {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
}
const FILE1 = () => one(SUFFIX1);
const FILE2 = () => one(SUFFIX2);
const REVERT = () => read(path.join(ROOT, "scripts", "fix1524-revert-names-storage.sql"));
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

/** `--` comments and string literals removed, so an anchor never matches prose or a message. */
const bare = (s: string) => stripComments(s).replace(/'(?:[^']|'')*'/g, "''");
const count = (s: string, re: RegExp) => [...s.matchAll(re)].length;

/** The file without its own BEGIN; / COMMIT; lines, so it runs inside the test's transaction. */
function inner(sql: string): string {
  assert.equal(count(sql, /^BEGIN;$/gm), 1, "one BEGIN;");
  assert.equal(count(sql, /^COMMIT;$/gm), 1, "one COMMIT;");
  return sql.replace(/^BEGIN;\n/m, "").replace(/^COMMIT;\n/m, "");
}

/** cc-447: exactly two migrations name FIX-1524, file 1's then file 2's; supabase/held/ holds no FIX-1524 file. */
function assertMigrated(sql: string): void {
  assert.match(sql, /^-- A MIGRATION\. Built and held by cc-441 and cc-443 in supabase\/held\/; cc-447$/m, "the header says it is a migration");
  assert.doesNotMatch(sql, /NOT A MIGRATION YET/);
  const mine = fs.readdirSync(MIGRATIONS).filter((f) => /fix1524/i.test(f)).sort();
  assert.equal(mine.length, 2, `exactly two migrations name FIX-1524 (${mine.join(", ")})`);
  assert.ok(mine[0]!.endsWith(SUFFIX1) && mine[1]!.endsWith(SUFFIX2), "file 1's version below file 2's");
  const held = path.join(ROOT, "supabase", "held");
  assert.deepEqual(fs.existsSync(held) ? fs.readdirSync(held).filter((f) => /fix1524/i.test(f)) : [], [], "supabase/held/ holds no FIX-1524 file");
}

/** The md5 of the five fields, as file 2 writes it before and after. */
const MD5_FIVE =
  /md5\(string_agg\(format\('%s\|%s\|%s\|%s\|%s', j\.id, j\.name, j\.short_name, j\.updated_at, j\.metadata::text\), E'\\n' ORDER BY j\.id\)\)/g;

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("file 1: one transaction, exactly the three SET STORAGE MAIN and no other DDL, lock_timeout 5s, the read-back; a migration (cc-447)", () => {
  const sql = FILE1();
  const code = bare(sql);
  assertMigrated(sql);
  assert.match(
    stripComments(sql),
    /^BEGIN;\n\nSET LOCAL lock_timeout = '5s';\n\nALTER TABLE public\.jurisdictions\n {2}ALTER COLUMN name SET STORAGE MAIN,\n {2}ALTER COLUMN short_name SET STORAGE MAIN,\n {2}ALTER COLUMN metadata SET STORAGE MAIN;\n/m,
  );
  assert.equal(count(code, /\bALTER TABLE\b/g), 1, "one ALTER TABLE");
  assert.equal(count(code, /\bSET STORAGE\b/g), 3, "three SET STORAGE");
  assert.equal(count(code, /\bSET STORAGE MAIN\b/g), 3);
  assert.doesNotMatch(code, /boundary_geometry SET STORAGE|centroid SET STORAGE/, "the boundary's storage is not changed");
  assert.doesNotMatch(code, /\b(CREATE|DROP|GRANT|REVOKE|COMMENT ON|UPDATE|INSERT|DELETE|TRUNCATE|VACUUM|ANALYZE|TRIGGER|CLUSTER|REINDEX)\b/i, "no other DDL, no row written");
  assert.match(code, /IF v_name IS DISTINCT FROM '' OR v_short IS DISTINCT FROM '' OR v_meta IS DISTINCT FROM '' THEN\s+RAISE EXCEPTION/, "the read-back RAISEs");
  assert.ok(
    stripComments(sql).includes("IF v_name IS DISTINCT FROM 'm' OR v_short IS DISTINCT FROM 'm' OR v_meta IS DISTINCT FROM 'm' THEN"),
    "all three must read m",
  );
  assert.ok(stripComments(sql).includes("RAISE NOTICE '[fix1524_1] storage: name %, short_name %, metadata %, boundary_geometry %'"));
  assert.match(code, /\nCOMMIT;\n$/);
});

test("file 2: one UPDATE keyed on the three TOAST predicates, name / short_name / metadata alone, the trigger disabled around it, the read-back conditions; a migration (cc-447)", () => {
  const sql = FILE2();
  const code = bare(sql);
  const raw = stripComments(sql);
  assertMigrated(sql);
  assert.match(raw, /^BEGIN;\n\nSET LOCAL lock_timeout = '5s';\nSET LOCAL statement_timeout = '120s';\n\nDO \$\$/m);
  assert.equal(count(code, /^DO \$\$/gm), 1, "one DO block");
  // the UPDATE
  assert.equal(count(code, /\bUPDATE\b/gi), 1, "one UPDATE");
  assert.match(
    raw,
    /UPDATE public\.jurisdictions j\n\s+SET name = j\.name \|\| '',\n\s+short_name = j\.short_name \|\| '',\n\s+metadata = j\.metadata::text::jsonb\n\s+WHERE pg_column_toast_chunk_id\(j\.name\) IS NOT NULL\n\s+OR pg_column_toast_chunk_id\(j\.short_name\) IS NOT NULL\n\s+OR pg_column_toast_chunk_id\(j\.metadata\) IS NOT NULL;/,
    "a new datum each, keyed on the three TOAST predicates",
  );
  const u0 = raw.indexOf("UPDATE public.jurisdictions j");
  const set = raw.slice(u0, raw.indexOf("WHERE pg_column_toast_chunk_id(j.name)", u0));
  assert.ok(set.length > 0);
  assert.deepEqual([...set.matchAll(/\b(\w+) = /g)].map((m) => m[1]), ["name", "short_name", "metadata"], "no other column is named");
  assert.doesNotMatch(code, /metadata\s*=[^,;]*\|\|/, "metadata never through || (it changes a value that is not an object)");
  assert.doesNotMatch(code, /metadata\s*\|\|/, "no || on metadata anywhere");
  // the trigger, around it
  const dis = code.indexOf("ALTER TABLE public.jurisdictions DISABLE TRIGGER jurisdictions_updated_at;");
  const upd = code.indexOf("UPDATE public.jurisdictions j");
  const ena = code.indexOf("ALTER TABLE public.jurisdictions ENABLE TRIGGER jurisdictions_updated_at;");
  assert.ok(dis > 0 && dis < upd && upd < ena, "DISABLE, then the UPDATE, then ENABLE");
  assert.equal(count(code, /\bALTER TABLE\b/g), 2, "the two trigger ALTERs and no other");
  assert.equal(count(code, /\bDISABLE TRIGGER\b/g), 1);
  assert.equal(count(code, /\bENABLE TRIGGER\b/g), 1);
  // the guard, file 1 first (all three), the trigger enabled before
  assert.ok(raw.includes("IF v_name_st IS DISTINCT FROM 'm' OR v_short_st IS DISTINCT FROM 'm' OR v_meta_st IS DISTINCT FROM 'm' THEN"));
  assert.ok(raw.includes("IF v_tg0 IS DISTINCT FROM 'O' THEN"));
  assert.ok(raw.indexOf("IF v_tg0 IS DISTINCT FROM 'O' THEN") < raw.indexOf("DISABLE TRIGGER"));
  // the read-back's conditions
  const rb = sql.slice(sql.indexOf("  -- 6. The read-back."));
  assert.ok(rb.length < sql.length);
  for (const cond of [
    "v_names1 <> 0",
    "v_shorts1 <> 0",
    "v_metas1 <> 0",
    "v_md5_1 IS DISTINCT FROM v_md5_0",
    "v_max1 IS DISTINCT FROM v_max0",
    "v_rows1 <> v_rows0",
    "v_tg1 IS DISTINCT FROM 'O'",
  ]) {
    assert.ok(rb.includes(cond), `read-back: ${cond}`);
  }
  assert.ok(rb.indexOf("RAISE EXCEPTION") < rb.indexOf("RAISE NOTICE"), "it RAISEs before the NOTICE");
  assert.equal(count(raw, MD5_FIVE), 2, "the before and the after, the same expression of five fields");
  assert.equal(
    count(raw, /count\(\*\) FILTER \(WHERE pg_column_toast_chunk_id\(j\.metadata\) IS NOT NULL\)/g),
    2,
    "metadata out of line, before and after",
  );
  assert.ok(
    raw.includes(
      "RAISE NOTICE '[fix1524] rows rewritten %; names out of line % → 0; short names % → 0; metadata % → 0; updated_at unmoved'",
    ),
  );
  // nothing else
  assert.doesNotMatch(code, /\b(INSERT|DELETE|TRUNCATE|VACUUM|ANALYZE|CREATE|DROP|GRANT|REVOKE|SET STORAGE)\b/i);
  assert.doesNotMatch(code, /session_replication_role/i);
  assert.match(code, /\nCOMMIT;\n$/);
});

test("the revert: all three columns back to EXTENDED, its read-back; it moves no row", () => {
  const sql = REVERT();
  const code = bare(sql);
  assert.match(
    code,
    /ALTER TABLE public\.jurisdictions\n {2}ALTER COLUMN name SET STORAGE EXTENDED,\n {2}ALTER COLUMN short_name SET STORAGE EXTENDED,\n {2}ALTER COLUMN metadata SET STORAGE EXTENDED;/,
  );
  assert.equal(count(code, /\bSET STORAGE\b/g), 3);
  assert.doesNotMatch(code, /\b(UPDATE|INSERT|DELETE|TRUNCATE|VACUUM|TRIGGER)\b/i);
  assert.ok(stripComments(sql).includes("IF v_name IS DISTINCT FROM 'x' OR v_short IS DISTINCT FROM 'x' OR v_meta IS DISTINCT FROM 'x' THEN"));
  assert.match(stripComments(sql), /SET LOCAL lock_timeout = '5s';/);
  assert.match(sql, /IT MOVES NO ROW/);
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

type Ctx = { c: Client; notices: string[]; last: () => string };

async function inTx(t: { skip: (m: string) => void }, fn: (x: Ctx) => Promise<void>): Promise<void> {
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
      await fn({ c, notices, last: () => notices[notices.length - 1] ?? "" });
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}

type Five = { id: string; updated_at: string; ewkb: string; meta: string };

/** Five district rows: a name of 25 bytes or more and a boundary over 8 kB, by id. */
async function pickFive(c: Client): Promise<Five[]> {
  const { rows } = await c.query<Five>(
    `SELECT j.id, j.updated_at::text AS updated_at, md5(extensions.ST_AsEWKB(j.boundary_geometry)) AS ewkb,
            md5(j.metadata::text) AS meta
       FROM public.jurisdictions j
      WHERE j.type = 'district'
        AND octet_length(j.name) >= 25 AND pg_column_size(j.boundary_geometry) > 8192
      ORDER BY j.id LIMIT 5`,
  );
  assert.equal(rows.length, 5, "five district rows with a long name and a boundary over 8 kB");
  return rows;
}

/** A new boundary datum of the same shape (a round trip through EWKB) on the given rows. */
const NEW_BOUNDARY = `UPDATE public.jurisdictions j
    SET boundary_geometry = extensions.ST_GeomFromEWKB(extensions.ST_AsEWKB(j.boundary_geometry))`;

async function where(c: Client, ids: string[]) {
  const { rows } = await c.query<{
    id: string; name_out: boolean; short_out: boolean; meta_out: boolean; geom_out: boolean;
    updated_at: string; at_now: boolean; ewkb: string; meta: string;
    name_bytes: number; meta_bytes: number; geom_bytes: number;
  }>(
    `SELECT j.id,
            pg_column_toast_chunk_id(j.name) IS NOT NULL AS name_out,
            pg_column_toast_chunk_id(j.short_name) IS NOT NULL AS short_out,
            pg_column_toast_chunk_id(j.metadata) IS NOT NULL AS meta_out,
            pg_column_toast_chunk_id(j.boundary_geometry) IS NOT NULL AS geom_out,
            j.updated_at::text AS updated_at, j.updated_at = now() AS at_now,
            md5(extensions.ST_AsEWKB(j.boundary_geometry)) AS ewkb,
            md5(j.metadata::text) AS meta,
            octet_length(j.name) AS name_bytes, pg_column_size(j.metadata) AS meta_bytes,
            pg_column_size(j.boundary_geometry) AS geom_bytes
       FROM public.jurisdictions j WHERE j.id = ANY($1::uuid[]) ORDER BY j.id`,
    [ids],
  );
  return rows;
}

const tableOut = async (c: Client) =>
  (
    await c.query<{ names: number; shorts: number; metas: number; rows: number }>(
      `SELECT count(*) FILTER (WHERE pg_column_toast_chunk_id(name) IS NOT NULL)::int AS names,
              count(*) FILTER (WHERE pg_column_toast_chunk_id(short_name) IS NOT NULL)::int AS shorts,
              count(*) FILTER (WHERE pg_column_toast_chunk_id(metadata) IS NOT NULL)::int AS metas,
              count(*) FILTER (WHERE pg_column_toast_chunk_id(name) IS NOT NULL
                                  OR pg_column_toast_chunk_id(short_name) IS NOT NULL
                                  OR pg_column_toast_chunk_id(metadata) IS NOT NULL)::int AS rows
         FROM public.jurisdictions`,
    )
  ).rows[0]!;

const tableMd5 = async (c: Client) =>
  (
    await c.query<{ m: string; mx: string; n: number }>(
      `SELECT md5(string_agg(format('%s|%s|%s|%s|%s', id, name, short_name, updated_at, metadata::text), E'\\n' ORDER BY id)) AS m,
              max(updated_at)::text AS mx, count(*)::int AS n
         FROM public.jurisdictions`,
    )
  ).rows[0]!;

const storage = async (c: Client) =>
  (
    await c.query<{ name: string; short_name: string; metadata: string }>(
      `SELECT max(attstorage::text) FILTER (WHERE attname = 'name') AS name,
              max(attstorage::text) FILTER (WHERE attname = 'short_name') AS short_name,
              max(attstorage::text) FILTER (WHERE attname = 'metadata') AS metadata
         FROM pg_attribute WHERE attrelid = 'public.jurisdictions'::regclass AND NOT attisdropped`,
    )
  ).rows[0]!;

const tgenabled = async (c: Client) =>
  (
    await c.query<{ e: string }>(
      `SELECT tgenabled::text AS e FROM pg_trigger
        WHERE tgrelid = 'public.jurisdictions'::regclass AND tgname = 'jurisdictions_updated_at'`,
    )
  ).rows[0]?.e;

const ALL5 = (v: boolean) => [v, v, v, v, v];

/** (a): the revert, then the five rows' names and metadata pushed out by a new boundary datum under EXTENDED. */
async function makeTheBug(x: Ctx, t: { diagnostic: (m: string) => void }): Promise<Five[]> {
  const { c } = x;
  await c.query(inner(REVERT()));
  assert.equal(x.last(), "[fix1524-revert] storage: name x, short_name x, metadata x, boundary_geometry m");
  assert.deepEqual(await storage(c), { name: "x", short_name: "x", metadata: "x" });
  const five = await pickFive(c);
  const ids = five.map((f) => f.id);
  await c.query("ALTER TABLE public.jurisdictions DISABLE TRIGGER jurisdictions_updated_at");
  const r = await c.query(
    `${NEW_BOUNDARY}, name = j.name || '', metadata = j.metadata::text::jsonb WHERE j.id = ANY($1::uuid[])`,
    [ids],
  );
  await c.query("ALTER TABLE public.jurisdictions ENABLE TRIGGER jurisdictions_updated_at");
  assert.equal(r.rowCount, 5);
  const after = await where(c, ids);
  t.diagnostic(
    `[fix1524] (a) under EXTENDED: ${after
      .map((w) => `${w.id.slice(0, 8)} name ${w.name_bytes} B ${w.name_out ? "out" : "IN"}, metadata ${w.meta_bytes} B ${w.meta_out ? "out" : "IN"}, boundary ${w.geom_bytes} B ${w.geom_out ? "out" : "in"}`)
      .join("; ")}`,
  );
  assert.deepEqual(after.map((w) => w.name_out), ALL5(true), "all five names out of line under EXTENDED");
  assert.deepEqual(after.map((w) => w.meta_out), ALL5(true), "all five metadata out of line under EXTENDED");
  assert.deepEqual(after.map((w) => w.ewkb), five.map((f) => f.ewkb), "the same shape");
  assert.deepEqual(after.map((w) => w.meta), five.map((f) => f.meta), "the same metadata");
  assert.deepEqual(after.map((w) => w.updated_at), five.map((f) => f.updated_at), "the bug's write kept updated_at");
  return five;
}

test("clone (a): under EXTENDED a new boundary datum pushes a long name and its metadata out of line", async (t) => {
  await inTx(t, async (x) => {
    await makeTheBug(x, t);
  });
});

test("clone (b)–(d): file 1 then file 2 put every name and metadata back in the row with updated_at unmoved; the next write keeps them in; the trigger is back", async (t) => {
  await inTx(t, async (x) => {
    const { c } = x;
    const five = await makeTheBug(x, t);
    const ids = five.map((f) => f.id);

    // (b) the files
    await c.query(inner(FILE1()));
    assert.equal(x.last(), "[fix1524_1] storage: name m, short_name m, metadata m, boundary_geometry m");
    assert.deepEqual(await storage(c), { name: "m", short_name: "m", metadata: "m" });
    const out0 = await tableOut(c);
    const md50 = await tableMd5(c);
    assert.ok(out0.names >= 5, `at least the five names out of line before file 2 (${out0.names})`);
    assert.ok(out0.metas >= 5, `at least the five metadata out of line before file 2 (${out0.metas})`);

    const t0 = process.hrtime.bigint();
    await c.query(inner(FILE2()));
    const wallMs = Number(process.hrtime.bigint() - t0) / 1e6;
    t.diagnostic(`[fix1524] (b) file 2: ${wallMs.toFixed(0)} ms — ${x.last()}`);
    assert.equal(
      x.last(),
      `[fix1524] rows rewritten ${out0.rows}; names out of line ${out0.names} → 0; short names ${out0.shorts} → 0; metadata ${out0.metas} → 0; updated_at unmoved`,
    );
    assert.deepEqual(
      await tableOut(c),
      { names: 0, shorts: 0, metas: 0, rows: 0 },
      "no name, short name or metadata out of line on the whole table",
    );
    assert.deepEqual(await tableMd5(c), md50, "id / name / short_name / updated_at / metadata unchanged on every row");
    const b = await where(c, ids);
    assert.deepEqual(b.map((w) => w.updated_at), five.map((f) => f.updated_at), "the five keep their updated_at");
    assert.ok(b.every((w) => !w.at_now), "none reads now(): the trigger did not fire");
    assert.ok(b.every((w) => !w.name_out && !w.meta_out));
    assert.deepEqual(b.map((w) => w.meta), five.map((f) => f.meta), "the five keep their metadata");
    assert.equal(await tgenabled(c), "O", "the trigger enabled");

    await c.query(inner(FILE1()));
    assert.equal(x.last(), "[fix1524_1] storage: name m, short_name m, metadata m, boundary_geometry m", "file 1 again: the same NOTICE");
    await c.query(inner(FILE2()));
    assert.equal(
      x.last(),
      "[fix1524] rows rewritten 0; names out of line 0 → 0; short names 0 → 0; metadata 0 → 0; updated_at unmoved",
      "file 2 again rewrites 0",
    );

    // (c) the next write: a loader's new boundary datum, the trigger enabled
    const r = await c.query(`${NEW_BOUNDARY} WHERE j.id = ANY($1::uuid[])`, [ids]);
    assert.equal(r.rowCount, 5);
    const cc = await where(c, ids);
    t.diagnostic(
      `[fix1524] (c) under MAIN: ${cc
        .map((w) => `${w.id.slice(0, 8)} name ${w.name_out ? "OUT" : "in"}, metadata ${w.meta_bytes} B ${w.meta_out ? "OUT" : "in"}, boundary ${w.geom_bytes} B ${w.geom_out ? "out" : "in"}`)
        .join("; ")}`,
    );
    assert.deepEqual(cc.map((w) => w.name_out), ALL5(false), "all five names stay in the row under MAIN");
    assert.deepEqual(cc.map((w) => w.meta_out), ALL5(false), "all five metadata stay in the row under MAIN");
    assert.deepEqual(cc.map((w) => w.geom_out), ALL5(true), "the boundary is what moves out");
    assert.deepEqual(cc.map((w) => w.ewkb), five.map((f) => f.ewkb), "the same shape");
    assert.deepEqual(cc.map((w) => w.meta), five.map((f) => f.meta), "the same metadata");

    // (d) the trigger is back: one other row's timezone
    const other = (
      await c.query<{ id: string; at_now: boolean }>(
        `SELECT id, updated_at = now() AS at_now FROM public.jurisdictions WHERE NOT (id = ANY($1::uuid[])) ORDER BY id LIMIT 1`,
        [ids],
      )
    ).rows[0]!;
    assert.equal(other.at_now, false);
    await c.query("UPDATE public.jurisdictions SET timezone = timezone WHERE id = $1", [other.id]);
    const moved = (await c.query<{ at_now: boolean }>("SELECT updated_at = now() AS at_now FROM public.jurisdictions WHERE id = $1", [other.id])).rows[0]!;
    assert.equal(moved.at_now, true, "an UPDATE after the files moves updated_at");
  });
});
