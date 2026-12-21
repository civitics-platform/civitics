/**
 * cc-450 — FIX-1488's switch, as two committed files:
 *   scripts/fix1488-switch-on.sql            the one INSERT, behind the five pins
 *   scripts/fix1488-switch-off.sql           its rollback, the one DELETE, no pin
 * and the read that runs before and after them:
 *   scripts/fix1488-read-switch-premises.sql
 *
 * Runs via:  tsx --test src/__tests__/fix1488-switch.test.ts
 *
 * Text (no DB, run in CI): each file holds exactly one write, on exactly that
 * key; its own BEGIN / lock_timeout / COMMIT; the on file's guard pins the five
 * bodies the migrations' read-backs assert, the off file has none; both
 * read-backs carry rebuild_entity_search_index's own line verbatim; neither
 * calls the rebuild or names another key. The premises read is one read-only
 * statement that calls person_search_rows() once.
 * Clone (CIVITICS_CLONE_TESTS=1), inside BEGIN … ROLLBACK, each file's own
 * BEGIN / COMMIT taken off: off (the clone starts ON) → on → on again is
 * "already on" → a foreign value makes both RAISE → off twice; a wrong pin
 * makes the on file RAISE with nothing written. The clone ends as it began.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const ON = () => read(path.join(ROOT, "scripts", "fix1488-switch-on.sql"));
const OFF = () => read(path.join(ROOT, "scripts", "fix1488-switch-off.sql"));
const PREMISES = () => read(path.join(ROOT, "scripts", "fix1488-read-switch-premises.sql"));
const MIG = (f: string) => read(path.join(ROOT, "supabase", "migrations", f));
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const KEY = "search_index_person_rows";
const ON_VALUE = { enabled: true };
/** The five bodies the switch was proven on, and the migration whose read-back asserts each. */
const PINS: Record<string, [string, string]> = {
  rebuild_entity_search_index: ["fd45f82fb5d014406960f8a3bcf9ec33", "20261212001000_fix1496_search_index_state_from_jurisdiction.sql"],
  get_browse_page: ["6320e49367ba2974002972a40f5c3eb4", "20261210002000_fix1488_2_person_search_rows.sql"],
  get_browse_facets: ["1030417516c32da9fd6b603bf670cce9", "20261210002000_fix1488_2_person_search_rows.sql"],
  get_sitemap_official_ids: ["e82d829396e65e25afc3ed514010cf7e", "20261210002000_fix1488_2_person_search_rows.sql"],
  person_search_rows: ["ff84f2122b4b6d7a6b55b62e61eb0430", "20261210002000_fix1488_2_person_search_rows.sql"],
};

/** Comments off, every string literal blanked: what the file executes, by shape. */
const code = (sql: string) => stripComments(sql).replace(/'(?:[^']|'')*'/g, "''").replace(/\bFOR UPDATE\b/g, "FOR_ROW_LOCK");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/** rebuild_entity_search_index's own read of the key, from the live body's migration. */
function bodyLine(): string {
  const m = MIG(PINS["rebuild_entity_search_index"]![1]).match(/v_person_rows := (COALESCE\(\(SELECT ps\.value[\s\S]*?, false\));/);
  assert.ok(m, "the body's line");
  return squash(m[1]!);
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("each file: its own BEGIN / lock_timeout 5s / COMMIT, one DO block, and the gated prod line", () => {
  for (const [name, sql, file] of [["on", ON(), "fix1488-switch-on.sql"], ["off", OFF(), "fix1488-switch-off.sql"]] as const) {
    const c = stripComments(sql);
    assert.equal([...c.matchAll(/^BEGIN;$/gm)].length, 1, `${name}: one BEGIN`);
    assert.equal([...c.matchAll(/^COMMIT;$/gm)].length, 1, `${name}: one COMMIT`);
    assert.equal([...c.matchAll(/^SET LOCAL lock_timeout = '5s';$/gm)].length, 1, `${name}: lock_timeout 5s`);
    assert.equal([...c.matchAll(/^DO \$\$$/gm)].length, 1, `${name}: one DO block`);
    assert.ok(c.indexOf("BEGIN;") < c.indexOf("SET LOCAL lock_timeout") && c.lastIndexOf("COMMIT;") > c.lastIndexOf("$$;"));
    assert.ok(sql.includes(`--   node scripts/db-query.mjs --prod --call --yes-i-mean-prod --timeout 30s --file scripts/${file}`));
    assert.ok(sql.includes(`--file ../../scripts/${file}"`), `${name}: the gated --then from packages/data`);
  }
});

test("on: exactly one write — the INSERT of that key, with the switch's value; present-and-on is no write, any other value RAISEs", () => {
  const c = code(ON());
  assert.equal([...c.matchAll(/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE|GRANT|REVOKE|MERGE|COPY|VACUUM|ANALYZE)\b/gi)].map((m) => m[1]!.toUpperCase()).join(","), "INSERT");
  assert.match(c, /INSERT INTO public\.pipeline_state \(key, value\) VALUES \(c_key, c_on\);/);
  const s = stripComments(ON());
  assert.ok(s.includes(`c_key  CONSTANT text  := '${KEY}';`));
  assert.ok(s.includes(`c_on   CONSTANT jsonb := '{"enabled": true}'::jsonb;`));
  assert.match(s, /IF NOT v_found THEN\s+INSERT INTO/);
  assert.match(s, /ELSIF v_cur = c_on THEN\s+RAISE NOTICE '\[fix1488\] search_index_person_rows already on \(%\): no write'/);
  assert.match(s, /ELSE\s+RAISE EXCEPTION '\[fix1488\] switch-on: search_index_person_rows reads %, not % — refusing, nothing written'/);
  assert.match(s, /IF v_n <> 1 THEN\s+RAISE EXCEPTION '\[fix1488\] switch-on: % row\(s\) inserted, expected 1'/);
  assert.ok(s.includes("RAISE NOTICE '[fix1488] search_index_person_rows on; people %, links %; applies at the next rebuild_entity_search_index'"));
});

test("off: exactly one write — the DELETE of that key when it reads the switch's value; absent is no write, any other value RAISEs", () => {
  const c = code(OFF());
  assert.equal([...c.matchAll(/\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE|GRANT|REVOKE|MERGE|COPY|VACUUM|ANALYZE)\b/gi)].map((m) => m[1]!.toUpperCase()).join(","), "DELETE");
  assert.match(c, /DELETE FROM public\.pipeline_state WHERE key = c_key AND value = c_on;/);
  const s = stripComments(OFF());
  assert.ok(s.includes(`c_key  CONSTANT text  := '${KEY}';`));
  assert.ok(s.includes(`c_on   CONSTANT jsonb := '{"enabled": true}'::jsonb;`));
  assert.match(s, /IF NOT FOUND THEN\s+RAISE NOTICE '\[fix1488\] search_index_person_rows already off \(absent\): no write';/);
  assert.match(s, /ELSIF v_cur = c_on THEN\s+DELETE FROM/);
  assert.match(s, /ELSE\s+RAISE EXCEPTION '\[fix1488\] switch-off: search_index_person_rows reads %, not % — refusing, nothing written'/);
  assert.doesNotMatch(c, /pg_proc|md5|prosrc/, "no md5 guard: it runs whatever the bodies are");
});

test("on: the guard pins the five bodies the migrations' read-backs assert, one function a name, and RAISEs before the row is touched", () => {
  const s = stripComments(ON());
  for (const [fn, [md5, mig]] of Object.entries(PINS)) {
    assert.match(s, new RegExp(`'${fn}', +'${md5}'`), `${fn}'s pin`);
    assert.ok(MIG(mig).includes(md5), `${mig} asserts ${fn} ${md5}`);
  }
  assert.equal([...s.matchAll(/'[0-9a-f]{32}'/g)].length, 5, "five pins, no other");
  assert.match(s, /IF v_n <> 1 OR v_md5 IS DISTINCT FROM c_pins->>v_name THEN/);
  assert.ok(s.indexOf("switch-on guard") < s.indexOf("FOR UPDATE"), "the guard RAISEs before the row is read");
});

test("both read-backs: the row (on: exactly the switch's value; off: absent) and rebuild_entity_search_index's own line, verbatim", () => {
  const line = bodyLine();
  assert.equal(line, `COALESCE((SELECT ps.value = '{"enabled": true}'::jsonb FROM public.pipeline_state ps WHERE ps.key = '${KEY}'), false)`);
  for (const sql of [ON(), OFF()]) {
    const m = stripComments(sql).match(/v_on := (COALESCE\(\(SELECT ps\.value[\s\S]*?, false\));/);
    assert.ok(m);
    assert.equal(squash(m[1]!), line);
  }
  assert.match(stripComments(ON()), /IF v_n <> 1 OR v_cur IS DISTINCT FROM c_on OR v_on IS NOT TRUE THEN\s+RAISE EXCEPTION '\[fix1488\] switch-on read-back/);
  assert.match(stripComments(OFF()), /IF v_n <> 0 OR v_on IS NOT FALSE THEN\s+RAISE EXCEPTION '\[fix1488\] switch-off read-back/);
});

test("neither file calls the rebuild or names another key", () => {
  for (const sql of [ON(), OFF()]) {
    const c = code(sql);
    assert.doesNotMatch(c, /rebuild_entity_search_index|refresh_derived_mvs|\bCALL\b|\bPERFORM\b/i, "no call");
    // every key the file reads or writes is c_key, or the body line's own literal
    const keys = [...stripComments(sql).matchAll(/\bkey\s*=\s*([^\s,;)]+)/g)].map((m) => m[1]);
    assert.ok(keys.length >= 2);
    assert.deepEqual([...new Set(keys)].sort(), ["'search_index_person_rows'", "c_key"].sort());
    assert.equal([...stripComments(sql).matchAll(/\bpipeline_state\b/g)].length,
      [...stripComments(sql).matchAll(/\bpublic\.pipeline_state\b/g)].length);
  }
});

test("the premises read: one read-only statement; person_search_rows() called once; the nine named bioguides", () => {
  const sql = PREMISES();
  const c = code(sql);
  assert.equal([...c.matchAll(/;/g)].length, 1, "one statement");
  assert.doesNotMatch(c, /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP|CREATE|GRANT|REVOKE|MERGE|COPY|VACUUM|ANALYZE|CALL)\b/i);
  assert.equal([...c.matchAll(/person_search_rows\(\)/g)].length, 1);
  assert.match(c, /^WITH psr AS MATERIALIZED \(/m);
  assert.match(c, /^SELECT jsonb_pretty\(jsonb_build_object\(/m);
  for (const b of ["S001150", "V000137", "G000574", "R000595", "I000024", "M001190", "R000615", "S001191", "H001080"]) {
    assert.ok(sql.includes(`'${b}'`), b);
  }
  assert.ok(sql.includes("--   node scripts/db-query.mjs --prod  --raw --timeout 30s --file scripts/fix1488-read-switch-premises.sql"));
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

/** A file without its own BEGIN / COMMIT, to run inside the case's transaction. */
const inner = (sql: string) => sql.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");

type Row = { value: unknown; updated_at: string } | null;
const row = async (c: Client): Promise<Row> =>
  ((await c.query("SELECT value, updated_at::text FROM public.pipeline_state WHERE key = $1", [KEY])).rows[0] as Row) ?? null;
const notices = (c: Client) => {
  const out: string[] = [];
  c.on("notice", (n) => out.push(String(n.message)));
  return out;
};

test("clone: off → on → already on → a foreign value RAISEs in both → off twice; a wrong pin RAISEs with nothing written; the clone ends as it began", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  try {
    const began = await row(c);
    assert.deepEqual(began?.value, ON_VALUE, "the clone starts ON (cc-400)");
    const counts = (await c.query(
      "SELECT (SELECT count(*) FROM public.people)::int AS people, (SELECT count(*) FROM public.official_person_links)::int AS links",
    )).rows[0] as { people: number; links: number };
    const said = notices(c);
    const since = (n: number) => said.slice(n).join(" | ");
    await c.query("BEGIN");
    try {
      // off: the one DELETE
      let n = said.length;
      await c.query(inner(OFF()));
      assert.equal(await row(c), null, "off: absent");
      assert.match(since(n), /\[fix1488\] search_index_person_rows off; the next rebuild_entity_search_index writes every row back/);
      // on: the one INSERT, and its NOTICE's counts
      n = said.length;
      await c.query(inner(ON()));
      const on = await row(c);
      assert.deepEqual(on?.value, ON_VALUE, "on: the switch's value");
      assert.ok(since(n).includes(`[fix1488] search_index_person_rows on; people ${counts.people}, links ${counts.links}; applies at the next rebuild_entity_search_index`), since(n));
      assert.doesNotMatch(since(n), /already on/);
      // on again: no write
      n = said.length;
      await c.query(inner(ON()));
      assert.match(since(n), /already on \(\{"enabled": true\}\): no write/);
      assert.deepEqual(await row(c), on, "on again: the row untouched");
      // a foreign value: both RAISE, nothing moves
      await c.query("UPDATE public.pipeline_state SET value = '{\"enabled\": false}'::jsonb WHERE key = $1", [KEY]);
      const foreign = await row(c);
      for (const [name, sql, re] of [
        ["on", ON(), /switch-on: search_index_person_rows reads \{"enabled": false\}, not \{"enabled": true\} — refusing, nothing written/],
        ["off", OFF(), /switch-off: search_index_person_rows reads \{"enabled": false\}, not \{"enabled": true\} — refusing, nothing written/],
      ] as const) {
        await c.query("SAVEPOINT foreign_value");
        await assert.rejects(c.query(inner(sql)), re, `${name} refuses a foreign value`);
        await c.query("ROLLBACK TO SAVEPOINT foreign_value");
        assert.deepEqual(await row(c), foreign, `${name}: nothing moved`);
      }
      // a wrong pin: the on file RAISEs at its guard, nothing written
      await c.query("DELETE FROM public.pipeline_state WHERE key = $1", [KEY]);
      await c.query("SAVEPOINT pin");
      const wrong = inner(ON()).replace("'ff84f2122b4b6d7a6b55b62e61eb0430'", "'00000000000000000000000000000000'");
      assert.notEqual(wrong, inner(ON()));
      await assert.rejects(c.query(wrong),
        /switch-on guard: person_search_rows: 1 function\(s\), md5 ff84f2122b4b6d7a6b55b62e61eb0430, expected 0{32} — nothing written/);
      await c.query("ROLLBACK TO SAVEPOINT pin");
      assert.equal(await row(c), null, "a wrong pin writes nothing");
      // off twice: the DELETE, then "already off"
      await c.query("INSERT INTO public.pipeline_state (key, value) VALUES ($1, '{\"enabled\": true}'::jsonb)", [KEY]);
      n = said.length;
      await c.query(inner(OFF()));
      assert.equal(await row(c), null);
      assert.match(since(n), /search_index_person_rows off;/);
      n = said.length;
      await c.query(inner(OFF()));
      assert.match(since(n), /already off \(absent\): no write/);
      assert.equal(await row(c), null);
    } finally {
      await c.query("ROLLBACK");
    }
    assert.deepEqual(await row(c), began, "the clone ends as it began");
  } finally {
    await c.end();
  }
});

test("clone: the premises read runs in its bound and reads the clone's own counts", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  try {
    await c.query("BEGIN READ ONLY");
    try {
      await c.query("SET LOCAL statement_timeout = '30s'");
      const r = (await c.query(PREMISES())).rows[0] as { jsonb_pretty: string };
      const j = JSON.parse(r.jsonb_pretty) as {
        people: number; links: number; md5s: Record<string, string>;
        person_rows: Record<string, number>; index: Record<string, number>;
        switch_on: Record<string, number>; named: Record<string, unknown>;
      };
      const want = (await c.query(
        `SELECT (SELECT count(*) FROM public.people)::int AS people,
                (SELECT count(*) FROM public.official_person_links)::int AS links,
                (SELECT count(*) FROM public.person_search_rows())::int AS rows,
                (SELECT count(*) FROM public.entity_search_index WHERE kind = 'official')::int AS officials`,
      )).rows[0] as Record<string, number>;
      assert.equal(j["people"], want["people"]);
      assert.equal(j["links"], want["links"]);
      assert.equal(j["person_rows"]["rows"], want["rows"]);
      assert.equal(j["index"]["officials"], want["officials"]);
      for (const [fn, [md5]] of Object.entries(PINS)) assert.equal(j["md5s"][fn], md5, fn);
      const sw = j["switch_on"];
      assert.equal(sw["officials_after"], j["index"]["officials"] - sw["leave"] + sw["enter"]);
      assert.equal(sw["in_place"] + sw["enter"], j["person_rows"]["qualifies_true"]);
      assert.ok(Object.keys(j["named"]).length === 9);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
});
