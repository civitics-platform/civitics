/**
 * FIX-1469 (cc-546 D) — the officers the 990 import had tied to an official by
 * name are untied: supabase/held/fix1469_officers_tied_by_name.sql until the push
 * moves it (held-function.ts finds it in either place), with its revert beside it.
 *
 * Text (always): each file is one DO block with one UPDATE, of irs990_officers.
 * Clone (CIVITICS_CLONE_TESTS=1), one REPEATABLE READ transaction that is rolled
 * back, over a filing and officers it plants itself (cc-369): applied twice, read
 * back, a tie made afterwards is taken by the next application, refused over what
 * it was not written for, reverted; no other row and no other column moves.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1469-officers-tied-by-name.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "pg";
import { openClone } from "./lib/clone-db";
import { refuses } from "./lib/fix1516-clone";
import { heldFile, revertFile } from "./lib/held-function";
import { stripComments } from "./lib/migration-text";

const H = { name: "fix1469_officers_tied_by_name" };
const KEY = "name_tie_removed";

/** What a file does, with its comments and its strings' text gone. */
const words = (sql: string) => stripComments(sql).replace(/'(?:[^']|'')*'/g, "''");

test("the file and its revert are one DO block each, and one UPDATE of irs990_officers is all either writes", () => {
  for (const f of [words(heldFile(H)), words(revertFile(H))]) {
    assert.match(f.trim(), /^DO \$\$\nDECLARE[\s\S]*END \$\$;$/);
    assert.equal(f.match(/\bDO \$\$/g)?.length, 1);
    assert.deepEqual([...f.matchAll(/\bUPDATE (\S+)/g)].map((m) => m[1]), ["public.irs990_officers"]);
    assert.doesNotMatch(f, /\b(INSERT|DELETE|DROP|ALTER|CREATE|TRUNCATE|COMMIT|ROLLBACK)\b/i);
  }
});

test("the file takes the ties to an official and nothing else, keeps them under one key, and stops over 200", () => {
  const file = stripComments(heldFile(H));
  const update = /UPDATE public\.irs990_officers\s+SET ([\s\S]*?)\s+WHERE (.*);/.exec(file)!;
  assert.deepEqual([...update[1]!.matchAll(/^\s*(\w+)\s+= /gm)].map((m) => m[1]), ["metadata", "matched_entity_type", "matched_entity_id", "match_confidence"]);
  assert.equal(update[2], "matched_entity_type = 'official'");
  assert.match(file, /c_max\s+CONSTANT int := 200;/);
  for (const f of [file, stripComments(revertFile(H))]) {
    assert.ok(f.includes(`'${KEY}'`));
    assert.match(f, /RAISE EXCEPTION '\[fix1469-officers(-revert)?\] read-back failed/);
  }
  assert.match(stripComments(revertFile(H)), new RegExp(`\\n   WHERE metadata \\? '${KEY}';`), "the revert takes the rows that hold the key");
});

type Row = Record<string, unknown> & { id: string; person_name: string; metadata: Record<string, unknown> };
/** Every row of a table, whole, by id. */
const rowsOf = async (c: Client, table: string): Promise<Row[]> =>
  (await c.query(`SELECT to_jsonb(x) AS r FROM public.${table} x ORDER BY x.id`)).rows.map((x) => x.r as Row);
const officers = (c: Client) => rowsOf(c, "irs990_officers");

/** What a tied row reads once its tie is off: the same row, but for the four columns. */
const untied = (r: Row): Row => ({
  ...r, matched_entity_type: null, matched_entity_id: null, match_confidence: null,
  metadata: { ...r.metadata, [KEY]: { official_id: r["matched_entity_id"], confidence: r["match_confidence"] } },
});
const isTied = (r: Row) => r["matched_entity_type"] === "official";

const A = "00000000-0000-4000-8000-0000000546a1", B = "00000000-0000-4000-8000-0000000546b2";

test("clone: every tie to an official goes onto its own row, twice; a later one is taken next time; the revert puts all back", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  const said = () => notices.splice(0).join("\n");
  try {
    const found = await officers(c);
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    try {
      await c.query("LOCK TABLE public.irs990_officers IN SHARE ROW EXCLUSIVE MODE");
      await c.query("SET LOCAL statement_timeout = '60s'");
      await c.query(revertFile(H)); // a clone the push has reached holds the keys

      const filing = (await c.query<{ id: string }>(
        `INSERT INTO public.irs990_filings (financial_entity_id, ein, tax_year, filing_type, object_id, source_url)
         SELECT id, '000000546', 2024, '990', 'cc-546', 'test' FROM public.financial_entities LIMIT 1 RETURNING id`)).rows[0]!.id;
      const plant = (name: string, type: string | null, id: string | null, confidence: number | null, metadata: object = {}) => c.query(
        `INSERT INTO public.irs990_officers (filing_id, person_name, name_canonical, role_title, compensation_cents, hours_per_week,
                                             matched_entity_type, matched_entity_id, match_confidence, metadata)
         VALUES ($1, $2, $2, 'Director', 100, 1.5, $3, $4, $5, $6)`, [filing, name, type, id, confidence, JSON.stringify(metadata)]);
      await plant("ONE", "official", A, 1);
      await plant("KEEPS WHAT ITS METADATA HAD", "official", B, 0.85, { note: "kept", list: [1, 2] });
      await plant("NO CONFIDENCE", "official", A, null);
      await plant("A FIRM", "financial_entity", B, 1);
      await plant("NOBODY", null, null, null, { note: "not tied" });

      const before = await officers(c), grants = await rowsOf(c, "irs990_grants_out");
      const tied = before.filter(isTied).length;
      assert.ok(tied >= 3);

      // applied: the tied rows, each by its four columns, and no other row
      said();
      await c.query(heldFile(H));
      const after = await officers(c);
      assert.deepEqual(after, before.map((r) => (isTied(r) ? untied(r) : r)));
      assert.match(said(), new RegExp(`read-back ok: ${tied} tie\\(s\\) taken, ${tied} row\\(s\\) hold ${KEY}`));

      // again: nothing
      await c.query(heldFile(H));
      assert.deepEqual(await officers(c), after, "a second application changes nothing");
      assert.match(said(), new RegExp(`read-back ok: 0 tie\\(s\\) taken, ${tied} row\\(s\\) hold ${KEY}`));

      // a tie made since is taken by the next application, and only it
      await plant("TIED SINCE", "official", B, 1);
      const since = await officers(c);
      await c.query(heldFile(H));
      const all = await officers(c);
      assert.deepEqual(all, since.map((r) => (isTied(r) ? untied(r) : r)));
      assert.match(said(), new RegExp(`read-back ok: 1 tie\\(s\\) taken, ${tied + 1} row\\(s\\) hold ${KEY}`));

      // a row tied again over its key: neither file writes
      await c.query("SAVEPOINT again");
      await c.query(`UPDATE public.irs990_officers SET matched_entity_type = 'official', matched_entity_id = $1 WHERE filing_id = $2 AND person_name = 'ONE'`, [B, filing]);
      const again = await officers(c);
      await refuses(c, heldFile(H), /1 row\(s\) are tied again and still hold name_tie_removed/);
      await refuses(c, revertFile(H), /1 row\(s\) hold name_tie_removed and are tied again/);
      assert.deepEqual(await officers(c), again);
      await c.query("ROLLBACK TO SAVEPOINT again");

      // 200 rows are taken and 201 are not
      for (const [n, over] of [[200, false], [201, true]] as const) {
        await c.query("SAVEPOINT many");
        await c.query(
          `INSERT INTO public.irs990_officers (filing_id, person_name, name_canonical, role_title, matched_entity_type, matched_entity_id, match_confidence)
           SELECT $1, 'MANY ' || g, 'MANY ' || g, 'Director', 'official', $2, 1 FROM generate_series(1, $3::int) g`, [filing, A, n]);
        if (over) await refuses(c, heldFile(H), /201 rows are tied to an official, more than 200/);
        else await c.query(heldFile(H));
        assert.equal((await officers(c)).filter(isTied).length, over ? n : 0);
        await c.query("ROLLBACK TO SAVEPOINT many");
      }

      // back: every row as it was, and the one tied since
      said();
      await c.query(revertFile(H));
      assert.deepEqual(await officers(c), since.map((r) => (r.metadata[KEY] ? before.find((b) => b.id === r.id)! : r)));
      assert.deepEqual((await officers(c)).filter((r) => r.person_name !== "TIED SINCE"), before, "the revert leaves the table as it was");
      assert.match(said(), new RegExp(`read-back ok: ${tied + 1} tie\\(s\\) put back`));
      const back = await officers(c);
      await c.query(revertFile(H));
      assert.deepEqual(await officers(c), back, "a second revert changes nothing");
      assert.match(said(), /read-back ok: 0 tie\(s\) put back/);

      assert.deepEqual(await rowsOf(c, "irs990_grants_out"), grants, "no grant moves");
    } finally {
      await c.query("ROLLBACK");
    }
    assert.deepEqual(await officers(c), found, "the clone has the rows it had");
  } finally {
    await c.end();
  }
});
