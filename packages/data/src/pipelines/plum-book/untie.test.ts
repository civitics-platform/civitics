/**
 * FIX-1469, FIX-1534 (cc-490) — the untie of a federal post from a row it was
 * put on by name alone: scripts/fix1469-name-tied-pairs.mjs (the reviewed pairs
 * and the list written from them) and scripts/fix1469-untie-name-tied-rows.sql.
 *
 * Clone (CIVITICS_CLONE_TESTS=1): over rows this file inserts, inside one
 * BEGIN … ROLLBACK, each run in a savepoint: every guard refuses and writes
 * nothing, the applied run takes the ids and the appointments and nothing else,
 * and a second one finds nothing.
 *
 * Runs via:  tsx --test src/pipelines/plum-book/untie.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

interface Pair { verdict: string; name: string; id: string; source: string; source_key: string; appointments: string; plum_id: string; nomination_id: string; post_ids: string; read: string; evidence_url: string; note: string; open_today: string; [k: string]: string }
interface Item { id: string; name: string; source: string | null; source_key: string; plum_id: string | null; nomination_id: string | null; appointments: number }
interface Tool {
  COLUMNS: string[]; FORMAT: string;
  parsePairs(text: string): Pair[]; renderPairs(pairs: Pair[]): string;
  mergeFacts(rows: unknown[], prior?: Pair[]): { pairs: Pair[]; gone: Pair[] };
  untieList(pairs: Pair[], opts?: { unknown?: boolean }): Item[]; fillTemplate(sql: string, list: Item[]): string;
}
const SCRIPTS = join(__dirname, "../../../../../scripts");
const TEMPLATE = readFileSync(join(SCRIPTS, "fix1469-untie-name-tied-rows.sql"), "utf8").replace(/\r\n/g, "\n");
const READ = readFileSync(join(SCRIPTS, "fix1469-read-name-tied-rows.sql"), "utf8").replace(/\r\n/g, "\n");
const tool = async (): Promise<Tool> => (await import(pathToFileURL(join(SCRIPTS, "fix1469-name-tied-pairs.mjs")).href)) as Tool;
const code = (sql: string): string => sql.replace(/^\s*--.*$/gm, "");

const uuid = (n: number): string => `00000000-0000-4000-8000-0000004900${String(n).padStart(2, "0")}`;
/** A row as scripts/fix1469-read-name-tied-rows.sql gives it. */
const readRow = (n: number, name: string, over: Record<string, unknown> = {}) => ({
  id: uuid(n), name, title: "Candidate for Representative", state: "OH", district: "02", source: "fec_bulk_cn", source_key: `fec:H0OH0${n}`,
  active: true, source_ids: { fec_candidate_id: `H0OH0${n}`, plum_id: `usplum-${n}` },
  posts: [{ agency: "USDA", title: "STATE DIRECTOR", source: "plum_book", start: "2025-06-03", end: null, plum_id: `usplum-${n}` }], ...over,
});

test("cc-490 E: a rendered file reads back; a malformed line refuses the whole file", async () => {
  const { mergeFacts, renderPairs, parsePairs } = await tool();
  const text = renderPairs(mergeFacts([readRow(1, "Ann One"), readRow(2, "Bo Two", { source: null })]).pairs);
  const pairs = parsePairs(text);
  assert.deepEqual(pairs.map((p) => [p.verdict, p.name, p.source, p.appointments, p.read]), [["unknown", "Ann One", "fec_bulk_cn", "1", "no"], ["unknown", "Bo Two", "none", "1", "no"]]);
  assert.equal(renderPairs(pairs), text);
  const bad = (from: string | RegExp, to: string, why: RegExp) => assert.throws(() => parsePairs(text.replace(from, to)), why);
  bad("unknown\tAnn", "maybe\tAnn", /verdict "maybe"/);
  bad("unknown\tAnn", "same\tAnn", /same needs an evidence_url/);
  bad(uuid(2), uuid(1), /in the file twice/);
  bad(uuid(1), "one", /not a row's id/);
  bad(/\tnot read\n/, "\n", /cells, not/);
  bad(/\tno\t(?=\t\tnot read)/, "\tmaybe\t", /read "maybe"/);
  bad("# format: name-tied-pairs/1", "# format: name-tied-pairs/2", /line 1/);
});

test("cc-490 E: the committed pairs parse, and each same names the page that says so", async () => {
  const { parsePairs, untieList } = await tool();
  const pairs = parsePairs(readFileSync(join(SCRIPTS, "../docs/audits/2026-12-26-name-tied-pairs.tsv"), "utf8"));
  assert.equal(pairs.length, 197);
  assert.ok(pairs.every((p) => p.verdict === "unknown" || p.evidence_url !== ""));
  assert.ok(pairs.every((p) => (p.note === "not read") === (p.read === "no")));
  const untied = new Set(untieList(pairs, { unknown: true }).map((x) => x.id));
  assert.ok(pairs.every((p) => untied.has(p.id) === (p.verdict !== "same")));
});

test("cc-490 F: a same row is never in the list; unknown only when asked", async () => {
  const { mergeFacts, untieList } = await tool();
  const { pairs } = mergeFacts([1, 2, 3].map((n) => readRow(n, `Row ${n}`)));
  const verdicts = ["same", "unknown", "not_same"];
  pairs.forEach((p, i) => { p.verdict = verdicts[i] ?? ""; });
  assert.deepEqual(untieList(pairs).map((x) => x.name), ["Row 3"]);
  assert.deepEqual(untieList(pairs, { unknown: true }).map((x) => x.name), ["Row 2", "Row 3"]);
  assert.deepEqual(untieList(pairs)[0], { id: uuid(3), name: "Row 3", source: "fec_bulk_cn", source_key: "fec:H0OH03", plum_id: "usplum-3", nomination_id: null, appointments: 1 });
});

test("cc-490: a verdict follows its pair to another reading, and no other pair takes it", async () => {
  const { mergeFacts } = await tool();
  const prior = mergeFacts([readRow(1, "Ann One"), readRow(2, "Bo Two")]).pairs;
  for (const p of prior) Object.assign(p, { verdict: "same", read: "yes", evidence_url: "https://example.gov/a", note: "says so" });
  const moved = { posts: [], source_ids: { fec_candidate_id: "H0OH02", plum_id: "usplum-99" } };
  const { pairs, gone } = mergeFacts([readRow(1, "Ann One", { active: false }), readRow(2, "Bo Two", moved), readRow(3, "Cy Three")], prior);
  assert.deepEqual(pairs.map((p) => [p.name, p.verdict, p.read, p.active]), [["Ann One", "same", "yes", "false"], ["Cy Three", "unknown", "no", "true"], ["Bo Two", "unknown", "no", "true"]]);
  assert.deepEqual(gone.map((p) => p.name), ["Bo Two"]);
});

test("cc-490 F: the template refuses to be filled with nothing, and its list is ASCII with its quotes doubled", async () => {
  const { fillTemplate } = await tool();
  assert.throws(() => fillTemplate(TEMPLATE, []), /no line to untie/);
  const sql = fillTemplate(TEMPLATE, [{ id: uuid(1), name: "José O'Hara", source: null, source_key: "k", plum_id: null, nomination_id: null, appointments: 1 }]);
  assert.match(sql, /"name":"Jos\\u00e9 O''Hara"/);
  assert.throws(() => fillTemplate(sql, []), /no line/);
});

test("cc-490 F: the untie is one DO block, and names no write but its own two", () => {
  const sql = code(TEMPLATE).trim();
  assert.match(sql, /^DO \$untie\$[\s\S]*END \$untie\$;$/);
  assert.deepEqual([...sql.matchAll(/\b(DELETE FROM|INSERT INTO|UPDATE|TRUNCATE) (public\.\w+)/g)].map((m) => `${m[1]} ${m[2]}`), ["DELETE FROM public.entity_connections", "UPDATE public.officials"]);
  assert.match(sql, /SET source_ids = o\.source_ids - 'plum_id' - 'congress_nomination_id', is_active = COALESCE\(u\.own, o\.is_active\)\n/);
});

test("cc-490: the read and the untie compute one source key, and leave out the same four sources", () => {
  const key = (sql: string) => /COALESCE\('bioguide:'[\s\S]*?'merged_fec_candidate_ids'\)\)/.exec(code(sql))?.[0].replace(/\s+/g, " ");
  assert.ok(key(READ));
  assert.equal(key(TEMPLATE), key(READ));
  for (const s of ["plum_book", "congress_nominations", "wikidata_agency_leadership", "wikidata_governors"]) {
    assert.ok(/NOT IN \(([^)]*)\)/.exec(code(READ))?.[1]?.includes(`'${s}'`), s);
    assert.ok(/c_own\s+CONSTANT text\[\] := ARRAY\[([^\]]*)\]/.exec(code(TEMPLATE))?.[1]?.includes(`'${s}'`), s);
  }
});

// ---------------------------------------------------------------------------
// The clone
// ---------------------------------------------------------------------------

const DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
interface Seed { n: number; name: string; ids: Record<string, string>; source: string | null; active: boolean; end?: string; posts: string[] }
const SEEDS: Seed[] = [
  { n: 1, name: "Zz Candidate", ids: { fec_candidate_id: "H0ZZ01001", plum_id: "usplum-zz1", congress_nomination_id: "999-1-1" }, source: "fec_bulk_cn", active: false, posts: ["plum_book", "congress_nominations"] },
  { n: 2, name: "Zz Sitting", ids: { courtlistener_person_id: "zz2", plum_id: "usplum-zz2" }, source: null, active: false, posts: ["plum_book"] },
  { n: 3, name: "Zz Retired", ids: { courtlistener_person_id: "zz3", plum_id: "usplum-zz3" }, source: null, active: true, end: "2001-01-01", posts: ["plum_book"] },
  { n: 4, name: "Zz Council", ids: { "legistar:zz": "4", plum_id: "usplum-zz4" }, source: null, active: true, posts: ["plum_book"] },
  { n: 5, name: "Zz Member", ids: { congress_gov: "Z999999", plum_id: "usplum-zz5" }, source: "fec_bulk_cn", active: false, posts: ["plum_book"] },
  { n: 6, name: "Zz Shell", ids: { merged_fec_candidate_ids: "x", merged_into: uuid(1), plum_id: "usplum-zz6" }, source: "fec_bulk_cn", active: false, posts: ["plum_book"] },
  { n: 7, name: "Zz Legislator", ids: { openstates_id: "zz7", plum_id: "usplum-zz7" }, source: null, active: true, posts: ["plum_book", "career_history"] },
];
const KEY: Record<number, string> = { 1: "fec:H0ZZ01001", 2: "courtlistener:zz2", 3: "courtlistener:zz3", 4: "legistar:zz:4", 5: "bioguide:Z999999", 6: "fec-merged:x", 7: "openstates:zz7" };
const listed = (): Item[] => SEEDS.map((s) => ({
  id: uuid(s.n), name: s.name, source: s.source, source_key: KEY[s.n] ?? "", plum_id: s.ids["plum_id"] ?? null, nomination_id: s.ids["congress_nomination_id"] ?? null,
  appointments: s.posts.filter((p) => p !== "career_history").length,
}));

test("cc-490 F, G clone: every guard refuses, the untie takes what it names and nothing else, a second run finds nothing", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") { t.skip("set CIVITICS_CLONE_TESTS=1 to run against the clone"); return; }
  const { fillTemplate } = await tool();
  const c = new Client({ connectionString: DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  const said: string[] = [];
  c.on("notice", (n) => said.push(n.message ?? ""));
  const ids = SEEDS.map((s) => uuid(s.n));
  const state = async () => (await c.query(
    `SELECT o.full_name AS name, o.is_active, o.source_ids - 'plum_id' - 'congress_nomination_id' AS kept, o.source_ids ?| ARRAY['plum_id','congress_nomination_id'] AS holds_id,
            md5((to_jsonb(o) - 'source_ids' - 'is_active' - 'updated_at')::text) AS rest,
            (SELECT COALESCE(array_agg(e.evidence_source ORDER BY e.evidence_source), '{}') FROM public.entity_connections e WHERE e.from_type = 'official' AND e.from_id = o.id) AS edges
       FROM public.officials o WHERE o.id = ANY ($1) ORDER BY o.id`, [ids])).rows as Array<{ name: string; is_active: boolean; kept: unknown; holds_id: boolean; rest: string; edges: string[] }>;
  /** Run the untie of `list`, first changing the store by `before`; undo both when it refuses. */
  const refuses = async (why: RegExp, list: Item[], before?: string, params: unknown[] = []) => {
    await c.query("SAVEPOINT one");
    if (before) await c.query(before, params);
    await assert.rejects(c.query(fillTemplate(TEMPLATE, list)), why);
    await c.query("ROLLBACK TO SAVEPOINT one");
  };
  try {
    await c.query("BEGIN");
    const { rows: [{ id: place }] } = await c.query("SELECT id FROM public.jurisdictions ORDER BY id LIMIT 1") as { rows: Array<{ id: string }> } as { rows: [{ id: string }] };
    const agencies = (await c.query("SELECT id FROM public.agencies ORDER BY id LIMIT 2")).rows.map((r: { id: string }) => r.id);
    for (const s of SEEDS) {
      await c.query(
        `INSERT INTO public.officials (id, full_name, role_title, jurisdiction_id, is_active, term_end, source_ids, metadata) VALUES ($1, $2, 'Test', $3, $4, $5, $6, $7)`,
        [uuid(s.n), s.name, place, s.active, s.end ?? null, s.ids, s.source ? { source: s.source } : {}]);
      for (const [i, source] of s.posts.entries()) {
        await c.query(
          `INSERT INTO public.entity_connections (from_type, from_id, to_type, to_id, connection_type, strength, evidence_source, metadata) VALUES ('official', $1, 'agency', $2, 'appointment', 1, $3, '{}')`,
          [uuid(s.n), agencies[i], source]);
      }
    }
    const before = await state();

    const change = (n: number, over: Partial<Item>) => listed().map((x) => (x.id === uuid(n) ? { ...x, ...over } : x));
    await assert.rejects((async () => { await c.query("SAVEPOINT one"); await c.query(TEMPLATE); })(), /the list is empty/);
    await c.query("ROLLBACK TO SAVEPOINT one");
    await refuses(/in the list twice/, [...listed(), ...listed().slice(0, 1)]);
    await refuses(/no officials row: Nobody/, [...listed(), { id: uuid(99), name: "Nobody", source: null, source_key: "k", plum_id: null, nomination_id: null, appointments: 1 }]);
    await refuses(/the post is the row's own: Zz Candidate .*, plum_book/, listed(), `UPDATE public.officials SET metadata = '{"source":"plum_book"}' WHERE id = $1`, [uuid(1)]);
    await refuses(/name is Zz Candidate/, change(1, { name: "Zz Other" }));
    await refuses(/source is none, not fec_bulk_cn/, change(2, { source: "fec_bulk_cn" }));
    await refuses(/key is courtlistener:zz2, not courtlistener:3/, change(2, { source_key: "courtlistener:3" }));
    await refuses(/plum_id is usplum-zz2, not usplum-old/, change(2, { plum_id: "usplum-old" }));
    await refuses(/nomination id is 999-1-1, not none/, change(1, { nomination_id: null }));
    await refuses(/1 appointments, not 2/, change(3, { appointments: 2 }));
    await refuses(/plum_id is none, not usplum-zz3/, listed(), `UPDATE public.officials SET source_ids = source_ids - 'plum_id' WHERE id = $1`, [uuid(3)]);
    assert.deepEqual(await state(), before, "a refused run writes nothing");

    said.length = 0;
    await c.query(fillTemplate(TEMPLATE, listed()));
    const after = await state();
    assert.deepEqual(after.map(({ kept, rest }) => ({ kept, rest })), before.map(({ kept, rest }) => ({ kept, rest })), "nothing else of a row");
    assert.deepEqual(after.map((r) => [r.name, r.is_active, r.holds_id, r.edges]), [
      ["Zz Candidate", true, false, []], ["Zz Sitting", true, false, []], ["Zz Retired", false, false, []], ["Zz Council", true, false, []],
      ["Zz Member", false, false, []], ["Zz Shell", false, false, []], ["Zz Legislator", true, false, ["career_history"]],
    ]);
    const removed = said.filter((m) => m.startsWith("FIX-1469 removed ")).map((m) => JSON.parse(m.slice("FIX-1469 removed ".length)) as { name: string; plum_id: string; nomination_id: string | null; active: { was: boolean; is: boolean }; appointments: Array<{ evidence_source: string; to_id: string }> });
    assert.equal(removed.length, SEEDS.length);
    const one = removed.find((x) => x.name === "Zz Candidate");
    assert.deepEqual([one?.plum_id, one?.nomination_id, one?.active, one?.appointments.map((e) => e.evidence_source).sort()], ["usplum-zz1", "999-1-1", { was: false, is: true }, ["congress_nominations", "plum_book"]]);
    assert.ok(said.some((m) => m === "FIX-1469: untied 7 rows: 7 plum ids, 1 nomination ids, 8 appointments; set active 2, set not active 1"), said.at(-2));
    assert.match(said.at(-1) ?? "", /left as it is: Zz Council \(.*, active, no source keeps it\); Zz Member \(.*, not active, member\); Zz Shell \(.*, not active, merged\)$/);

    said.length = 0;
    await c.query(fillTemplate(TEMPLATE, listed()));
    assert.deepEqual(said, ["FIX-1469: none of the 7 rows holds a federal post or its id; nothing to untie"]);
    assert.deepEqual(await state(), after);
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});
