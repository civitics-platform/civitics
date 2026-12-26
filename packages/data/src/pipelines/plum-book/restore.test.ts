/**
 * FIX-1469, FIX-1534 (cc-500) — the posts an untie took off and nothing put back:
 * `parseRemoved` in scripts/fix1469-name-tied-pairs.mjs (the untie's kept output)
 * and scripts/fix1469-restore-untied-posts.sql.
 *
 * Clone (CIVITICS_CLONE_TESTS=1): over rows this file inserts, inside one
 * BEGIN … ROLLBACK. The real untie takes the posts off and its own notices are
 * what the restore is written from.
 *
 * Runs via:  tsx --test src/pipelines/plum-book/restore.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

type Json = Record<string, unknown>;
interface Removed { id: string; name: string; plum_id: string | null; nomination_id: string | null; active: Json; appointments: Json[] }
interface Tool { parseRemoved(text: string): Removed[]; fillTemplate(sql: string, list: unknown[]): string }
const SCRIPTS = join(__dirname, "../../../../../scripts");
const sqlOf = (name: string): string => readFileSync(join(SCRIPTS, name), "utf8").replace(/\r\n/g, "\n");
const RESTORE = sqlOf("fix1469-restore-untied-posts.sql");
const UNTIE = sqlOf("fix1469-untie-name-tied-rows.sql");
const tool = async (): Promise<Tool> => (await import(pathToFileURL(join(SCRIPTS, "fix1469-name-tied-pairs.mjs")).href)) as Tool;

const uuid = (n: number): string => `00000000-0000-4000-8000-0000005000${String(n).padStart(2, "0")}`;

// ---------------------------------------------------------------------------
// The kept output
// ---------------------------------------------------------------------------

const post = (row: string, n: number, over: Json = {}): Json => ({
  id: uuid(n), to_id: uuid(90), from_id: row, to_type: "agency", ended_at: "2025-01-20", from_type: "official", connection_type: "appointment",
  evidence_source: "plum_book", strength: 0.5, metadata: { position_title: "ADVISOR", plum_person_id: `usplum-${n}` }, ...over,
});
const line = (n: number, over: Json = {}): string => `NOTICE:  FIX-1469 removed ${JSON.stringify({
  id: uuid(n), name: `Row ${n}`, active: { is: true, was: false }, plum_id: `usplum-${n}`, nomination_id: null, appointments: [post(uuid(n), n + 50)], ...over,
})}`;
const closing = (rows: number, plum: number, nominations: number, posts: number): string =>
  `NOTICE:  FIX-1469: untied ${rows} rows: ${plum} plum ids, ${nominations} nomination ids, ${posts} appointments; set active 1, set not active 0`;
const OUTPUT = ["[db-query] LOCAL (127.0.0.1:54322)", "SET", line(1), line(2), closing(2, 2, 0, 2), "NOTICE:  FIX-1469: active mark left as it is: none", "DO", ""];

test("cc-500 A: the untie's output reads back, with Windows line ends and with prod's echo of the statement before it", async () => {
  const { parseRemoved } = await tool();
  const got = parseRemoved(OUTPUT.join("\n"));
  assert.deepEqual(got.map((x) => [x.name, x.appointments.length]), [["Row 1", 1], ["Row 2", 1]]);
  assert.deepEqual(parseRemoved(OUTPUT.join("\r\n")), got);
  // db-query --prod --call prints the statement first, the untie's own RAISE lines and its comment among it.
  const echo = UNTIE.split("\n").map((l) => `[db-query]   ${l}`);
  assert.ok(echo.some((l) => l.includes("FIX-1469 removed")));
  assert.deepEqual(parseRemoved([...echo, ...OUTPUT].join("\n")), got);
});

test("cc-500 A: a malformed line refuses the whole output, and so does a count that is not the untie's own", async () => {
  const { parseRemoved } = await tool();
  const bad = (lines: string[], why: RegExp) => assert.throws(() => parseRemoved(lines.join("\n")), why);
  bad([`${line(1)} x`, closing(1, 1, 0, 1)], /line 1: not a removed line/);
  bad([line(1).replace("NOTICE:  ", ""), closing(1, 1, 0, 1)], /not a removed line/);
  bad([line(1).replace('"name"', "name"), closing(1, 1, 0, 1)], /JSON does not parse/);
  bad([line(1, { extra: 1 }), closing(1, 1, 0, 1)], /its keys are/);
  bad([line(1), line(1), closing(2, 2, 0, 2)], /in the output twice/);
  bad([line(1, { appointments: [post(uuid(2), 3)] }), closing(1, 1, 0, 1)], /not the row's own federal post/);
  bad([line(1, { appointments: [post(uuid(1), 3, { evidence_source: "career_history" })] }), closing(1, 1, 0, 1)], /not the row's own federal post/);
  bad([line(1, { appointments: [post(uuid(1), 3, { metadata: { position_title: "ADVISOR" } })] }), closing(1, 1, 0, 1)], /does not say whose it is/);
  bad([line(1, { appointments: [post(uuid(1), 3, { metadata: { plum_person_id: "usplum-3" } })] }), closing(1, 1, 0, 1)], /no id, agency or title/);
  bad([line(1)], /0 closing counts/);
  bad([line(1), closing(1, 1, 0, 1), closing(1, 1, 0, 1)], /2 closing counts/);
  bad([line(1), closing(2, 2, 0, 2)], /the untie counted 2, 2, 0, 2/);
  bad([line(1), closing(1, 1, 0, 2)], /the untie counted 1, 1, 0, 2/);
  bad([line(1), closing(1, 0, 1, 1)], /the untie counted 1, 0, 1, 1/);
});

test("cc-500 E: the restore is one DO block and writes two tables, by inserts only", () => {
  const sql = RESTORE.replace(/^\s*--.*$/gm, "").trim();
  assert.match(sql, /^DO \$restore\$[\s\S]*END \$restore\$;$/);
  assert.deepEqual([...sql.matchAll(/\b(DELETE FROM|INSERT INTO|UPDATE|TRUNCATE|MERGE INTO) (public\.\w+)/g)].map((m) => `${m[1]} ${m[2]}`), ["INSERT INTO public.officials", "INSERT INTO public.entity_connections"]);
});

// ---------------------------------------------------------------------------
// The clone
// ---------------------------------------------------------------------------

const DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
interface Post { at: number; who: string; title: string; start?: string | null; end?: string | null; swept?: string; source?: "congress_nominations"; beside?: string }
interface Row { n: number; name: string; ids: Json; source: string; posts: Post[] }

const FEC = "fec_bulk_cn";
/** The rows a post was put on by name: the untie's list. `at` is the nth agency. */
const TIED: Row[] = [
  { n: 1, name: "Zz Lost", ids: { fec_candidate_id: "H0ZZ05001", plum_id: "usplum-zz501" }, source: FEC, posts: [{ at: 0, who: "usplum-zz501", title: "REGIONAL ADMINISTRATOR", start: "2023-01-13", end: "2025-01-20" }] },
  { n: 2, name: "Zz Back", ids: { fec_candidate_id: "H0ZZ05002", plum_id: "usplum-zz502" }, source: FEC, posts: [{ at: 0, who: "usplum-zz502", title: "SPECIAL ASSISTANT", start: "2025-02-01" }] },
  { n: 3, name: "Zz Moved", ids: { fec_candidate_id: "H0ZZ05003", plum_id: "usplum-zz503" }, source: FEC, posts: [{ at: 0, who: "usplum-zz503", title: "ADVISOR", start: "2023-02-01", end: "2024-02-01" }] },
  { n: 4, name: "Zz Elsewhere", ids: { fec_candidate_id: "H0ZZ05004", plum_id: "usplum-zz504" }, source: FEC, posts: [{ at: 0, who: "usplum-zz504", title: "COUNSEL", start: "2023-03-01", end: "2024-03-01" }] },
  // F: one row, two people.
  { n: 5, name: "Zz Twopeople", ids: { fec_candidate_id: "H0ZZ05005", plum_id: "usplum-zz505" }, source: FEC, posts: [
    { at: 0, who: "usplum-zz505", title: "ATTACHE", start: "2023-04-01", end: "2024-04-01" }, { at: 1, who: "usplum-zz515", title: "ASSISTANT SECRETARY", start: "2024-04-07", end: "2025-01-20" }] },
  { n: 6, name: "Zz Confirmed", ids: { fec_candidate_id: "H0ZZ05006", congress_nomination_id: "999-5-1" }, source: FEC, posts: [{ at: 0, who: "999-5-1", title: "an Assistant Secretary", start: "2022-05-01", end: "2025-01-20", source: "congress_nominations" }] },
  // One id, two posts at two agencies, taken off two rows.
  { n: 7, name: "Zz Twoposts", ids: { fec_candidate_id: "H0ZZ05007", plum_id: "usplum-zz507" }, source: FEC, posts: [{ at: 0, who: "usplum-zz507", title: "FIRST POST", start: "2021-06-01", end: "2022-06-01" }] },
  { n: 8, name: "Zz Twoposts", ids: { fec_candidate_id: "H0ZZ05008", plum_id: "usplum-zz507" }, source: FEC, posts: [{ at: 1, who: "usplum-zz507", title: "LAST POST", start: "2022-07-01", end: "2023-07-01" }] },
  // One post, taken off two rows.
  { n: 9, name: "Zz Twice", ids: { fec_candidate_id: "H0ZZ05009", plum_id: "usplum-zz509" }, source: FEC, posts: [{ at: 0, who: "usplum-zz509", title: "SPEECHWRITER", start: "2023-08-01", end: "2024-08-01" }] },
  { n: 10, name: "Zz Twice", ids: { fec_candidate_id: "H0ZZ05010", plum_id: "usplum-zz509" }, source: FEC, posts: [{ at: 0, who: "usplum-zz509", title: "SPEECHWRITER", start: "2023-08-01", end: "2024-08-01" }] },
  // The import put this id and another of the person's on one row, which stores the other (FIX-1549).
  { n: 11, name: "Zz Joined", ids: { fec_candidate_id: "H0ZZ05011", plum_id: "usplum-zz511" }, source: FEC, posts: [{ at: 0, who: "usplum-zz511", title: "CHIEF OF STAFF", start: "2025-01-20", end: "2025-12-13" }] },
  { n: 12, name: "Zz Joinedlater", ids: { fec_candidate_id: "H0ZZ05012", plum_id: "usplum-zz512" }, source: FEC, posts: [{ at: 0, who: "usplum-zz512", title: "RAPID RESPONSE DIRECTOR", start: "2025-06-17", end: "2026-04-18" }] },
  // Open, and ended by the import's sweep: PLUM gave no end day.
  { n: 13, name: "Zz Open", ids: { fec_candidate_id: "H0ZZ05013", plum_id: "usplum-zz513" }, source: FEC, posts: [{ at: 0, who: "usplum-zz513", title: "SENIOR ADVISOR", start: "2025-09-01" }] },
  { n: 14, name: "Zz Swept", ids: { fec_candidate_id: "H0ZZ05014", plum_id: "usplum-zz514" }, source: FEC, posts: [{ at: 0, who: "usplum-zz514", title: "DEPUTY DIRECTOR", start: null, swept: "2026-12-25" }] },
];
/** What the import and the pass leave before the restore. */
const OWN: Row[] = [
  { n: 22, name: "ZZ BACK", ids: { plum_id: "usplum-zz502" }, source: "plum_book", posts: [{ at: 0, who: "usplum-zz502", title: "SPECIAL ASSISTANT", start: "2025-02-01" }] },
  { n: 23, name: "ZZ MOVED", ids: { plum_id: "usplum-zz503" }, source: "plum_book", posts: [{ at: 0, who: "usplum-zz503", title: "CHIEF ADVISOR", start: "2024-02-02" }] },
  { n: 24, name: "ZZ ELSEWHERE", ids: { plum_id: "usplum-zz504" }, source: "plum_book", posts: [{ at: 1, who: "usplum-zz504", title: "JUDGE ADVOCATE", start: "2024-03-02" }] },
  { n: 31, name: "ZZ JOINED", ids: { plum_id: "usplum-zz611" }, source: "plum_book", posts: [{ at: 0, who: "usplum-zz511", title: "CHIEF OF STAFF", start: "2025-01-20", end: "2025-12-13" }] },
  { n: 32, name: "ZZ  JOINEDLATER", ids: { plum_id: "usplum-zz612" }, source: "plum_book", posts: [{ at: 0, who: "usplum-zz612", title: "SENIOR ADVISOR", start: "2026-04-19" }] },
  // A namesake of the lost one at the same agency, of no appointee source: a name alone holds nothing back here.
  { n: 33, name: "Zz Lost", ids: { openstates_id: "zz533" }, source: "openstates", posts: [{ at: 0, who: "", title: "OTHER", start: "2020-01-01" }] },
];

test("cc-500 B, C, D, E, F clone: a lost post gets the row its own writer would make, whatever is back is left, and every guard refuses", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") { t.skip("set CIVITICS_CLONE_TESTS=1 to run against the clone"); return; }
  const { fillTemplate, parseRemoved } = await tool();
  const c = new Client({ connectionString: DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  let said: string[] = [];
  c.on("notice", (n) => said.push(n.message ?? ""));
  const jsonOf = (kind: string): Json[] => said.filter((m) => m.startsWith(`FIX-1469 ${kind} {`)).map((m) => JSON.parse(m.slice(`FIX-1469 ${kind} `.length)) as Json);
  try {
    await c.query("BEGIN");
    const agencies = (await c.query("SELECT id FROM public.agencies ORDER BY id LIMIT 2")).rows.map((r: { id: string }) => r.id);
    const { rows: [place] } = await c.query("SELECT id FROM public.jurisdictions WHERE fips_code = '00'") as { rows: Array<{ id: string }> };
    const add = async (rows: Row[]) => {
      for (const s of rows) {
        await c.query("INSERT INTO public.officials (id, full_name, role_title, jurisdiction_id, source_ids, metadata) VALUES ($1, $2, 'Test', $3, $4, $5)", [uuid(s.n), s.name, place?.id, s.ids, { source: s.source }]);
        for (const p of s.posts) {
          const metadata = p.source ? { position_title: p.title, position_property: "congress_confirmed", congress_nomination_id: p.who, start_date: p.start, end_date: p.end ?? null, is_current: !p.end }
            : { position_title: p.title, position_property: "plum_book", plum_person_id: p.who, appointment_type: "SC", start_date: p.start ?? null, end_date: p.end ?? null, is_current: !p.end && !p.swept };
          await c.query(
            `INSERT INTO public.entity_connections (from_type, from_id, to_type, to_id, connection_type, strength, occurred_at, ended_at, evidence_source, metadata, derived_at)
             VALUES ('official', $1, 'agency', $2, 'appointment', $3, $4, $5, $6, $7, '2026-01-01')`,
            [uuid(s.n), agencies[p.at], p.end ? 0.5 : 1, p.start ?? null, p.end ?? p.swept ?? null, s.source === "openstates" ? "career_history" : p.source ?? "plum_book", metadata]);
        }
      }
    };
    /** Every officials row and appointment but those the restore makes. */
    const others = async (made: string[]) => (await c.query(
      `SELECT (SELECT md5(string_agg(md5(to_jsonb(o)::text), '' ORDER BY o.id)) FROM public.officials o WHERE NOT o.metadata ? 'restored_by') AS officials,
              (SELECT md5(string_agg(md5(to_jsonb(e)::text), '' ORDER BY e.id)) FROM public.entity_connections e WHERE e.connection_type = 'appointment' AND e.to_type = 'agency' AND NOT e.id = ANY ($1)) AS posts,
              (SELECT count(*)::int - cardinality($1) FROM public.entity_connections WHERE connection_type = 'appointment') AS every_kind`, [made])).rows[0] as Json;

    await add(TIED);
    const list = TIED.map((s) => ({
      id: uuid(s.n), name: s.name, source: s.source, source_key: `fec:${s.ids["fec_candidate_id"]}`, plum_id: s.ids["plum_id"] ?? null, nomination_id: s.ids["congress_nomination_id"] ?? null, appointments: s.posts.length,
    }));
    await c.query(fillTemplate(UNTIE, list));
    const kept = parseRemoved(said.map((m) => `NOTICE:  ${m}`).join("\n"));
    const sql = fillTemplate(RESTORE, kept);
    await add(OWN);
    const before = await others([]);

    // E: each guard refuses, and nothing is written.
    const refuses = async (why: RegExp, over: string, params: unknown[], run = sql) => {
      await c.query("SAVEPOINT one");
      if (over) await c.query(over, params);
      await assert.rejects(c.query(run), why);
      await c.query("ROLLBACK TO SAVEPOINT one");
    };
    await refuses(/the list is empty/, "", [], RESTORE);
    await refuses(/holds a federal post or its id again: Zz Lost/, `UPDATE public.officials SET source_ids = source_ids || '{"plum_id":"usplum-other"}' WHERE id = $1`, [uuid(1)]);
    await refuses(/holds a federal post or its id again: Zz Open/, `INSERT INTO public.entity_connections (from_type, from_id, to_type, to_id, connection_type, evidence_source) VALUES ('official', $1, 'agency', $2, 'appointment', 'plum_book')`, [uuid(13), agencies[1]]);
    const gone = structuredClone(kept);
    (gone.find((x) => x.name === "Zz Lost")?.appointments[0] as Json)["to_id"] = uuid(99);
    await refuses(/no such agency any more: Zz Lost \(REGIONAL ADMINISTRATOR/, "", [], fillTemplate(RESTORE, gone));
    await refuses(/a person's id is on two rows: Zz Back, usplum-zz502/, `UPDATE public.officials SET source_ids = '{"plum_id":"usplum-zz502"}' WHERE id = $1`, [uuid(33)]);
    const odd = structuredClone(kept);
    (odd.find((x) => x.name === "Zz Lost")?.appointments[0] as Json)["a_column_since_dropped"] = 1;
    await refuses(/does not read back as it was removed: Zz Lost/, "", [], fillTemplate(RESTORE, odd));
    assert.deepEqual(await others([]), before, "a refused run writes nothing");
    assert.equal((await c.query("SELECT count(*)::int AS n FROM public.officials WHERE metadata ? 'restored_by'")).rows[0].n, 0);

    said = [];
    await c.query(sql);
    const rows = jsonOf("inserted row"), posts = jsonOf("inserted post");
    assert.deepEqual(await others(posts.map((e) => String(e["id"]))), before, "nothing outside what it inserts");
    assert.ok(said.includes("FIX-1469: 15 posts were taken off: 2 back, 2 replaced by another post, 10 inserted, 1 the same post off a second row; 8 new rows"), said.join("\n"));
    assert.deepEqual(jsonOf("back").map((x) => [x["name"], x["found_by"]]), [["Zz Back", "its row"], ["Zz Joined", "its id on the post"]]);
    assert.deepEqual(jsonOf("replaced").map((x) => [x["name"], x["found_by"], (x["stands"] as Json)["title"]]), [["Zz Joinedlater", "the name", "SENIOR ADVISOR"], ["Zz Moved", "its row", "CHIEF ADVISOR"]]);
    assert.ok(said.includes("FIX-1469: found by the name at the agency, and by no id: Zz Joinedlater (RAPID RESPONSE DIRECTOR, now SENIOR ADVISOR)"));

    // C: the row its own writer inserts. Every column not named here is the table's default, as it is in theirs.
    const at = (name: string) => rows.filter((o) => o["full_name"] === name);
    const plum = (id: string) => ({ source_ids: { plum_id: id }, metadata: { source: "plum_book", appointment_type: "SC", restored_by: "FIX-1469" } });
    const want: Array<[string, Json]> = [
      ["Zz Lost", { role_title: "REGIONAL ADMINISTRATOR", is_active: false, term_start: "2023-01-13", term_end: "2025-01-20", ...plum("usplum-zz501") }],
      ["Zz Twoposts", { role_title: "LAST POST", is_active: false, term_start: "2022-07-01", term_end: "2023-07-01", ...plum("usplum-zz507") }],
      ["Zz Twice", { role_title: "SPEECHWRITER", is_active: false, term_start: "2023-08-01", term_end: "2024-08-01", ...plum("usplum-zz509") }],
      ["Zz Open", { role_title: "SENIOR ADVISOR", is_active: true, term_start: "2025-09-01", term_end: null, ...plum("usplum-zz513") }],
      ["Zz Swept", { role_title: "DEPUTY DIRECTOR", is_active: false, term_start: null, term_end: null, ...plum("usplum-zz514") }],
      ["Zz Confirmed", { role_title: "an Assistant Secretary", is_active: false, term_start: null, term_end: null, source_ids: { congress_nomination_id: "999-5-1" }, metadata: { source: "congress_nominations", restored_by: "FIX-1469" } }],
    ];
    const { rows: [asWritten] } = await c.query(`INSERT INTO public.officials (full_name, role_title, jurisdiction_id) VALUES ('Zz Default', 'Test', $1) RETURNING to_jsonb(officials) AS o`, [place?.id]) as { rows: Array<{ o: Json }> };
    for (const [name, values] of want) {
      assert.equal(at(name).length, 1, name);
      assert.deepEqual({ ...at(name)[0], id: null }, { ...asWritten?.o, id: null, full_name: name, ...values }, name);
    }
    assert.equal(asWritten?.o["tier"], "elected");
    // F: by the id and never by the name, so one row's two people are two rows.
    assert.deepEqual(at("Zz Twopeople").map((o) => [o["role_title"], (o["source_ids"] as Json)["plum_id"]]).sort(), [["ASSISTANT SECRETARY", "usplum-zz515"], ["ATTACHE", "usplum-zz505"]]);

    // D: the appointment whole, but for its id, its official and its own time.
    const was = kept.flatMap((x) => x.appointments);
    const bare = (e: Json) => { const { id: _id, from_id: _from, derived_at: _at, ...rest } = e; return rest; };
    for (const e of posts) {
      assert.ok(was.some((x) => JSON.stringify(bare(x)) === JSON.stringify(bare(e))), String(e["id"]));
      assert.ok(!was.some((x) => x["id"] === e["id"] || x["from_id"] === e["from_id"] || x["derived_at"] === e["derived_at"]));
    }
    const on = (row: Json | undefined) => posts.filter((e) => e["from_id"] === row?.["id"]).length;
    assert.equal(on(at("Zz Twoposts")[0]), 2, "one id is one row");
    // B2: its own row, which held nothing at that agency.
    assert.equal(posts.filter((e) => e["from_id"] === uuid(24) && (e["metadata"] as Json)["position_title"] === "COUNSEL").length, 1);

    said = [];
    const after = await others([]);
    await c.query(sql);
    assert.ok(said.includes("FIX-1469: 15 posts were taken off: 13 back, 2 replaced by another post, 0 inserted, 0 the same post off a second row; 0 new rows"), said.join("\n"));
    assert.ok(said.includes("FIX-1469: nothing is missing; nothing written"));
    assert.deepEqual(await others([]), after);
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});
