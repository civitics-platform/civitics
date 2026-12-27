/**
 * cc-507, decisions D to K: the whole run over an in-memory store: whom it
 * matches, what it writes, that a second run writes nothing, and what puts it
 * back. Then CourtListener's writer over what the run wrote (H). Where a judge
 * stands on a day is rule.test.ts's; the switch files and the prod key are in
 * src/__tests__/federal-judges-switch.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noDatabase } from "../../__tests__/lib/no-database";
import { COURT_FULL_NAMES, judgeUpdate, upsertJudgesBatch, type JudgeInput } from "../courtlistener/writer";
import { applySwitch, assertWhole, parseArgs, runFederalJudges, runFederalJudgesPipeline, undoFederalJudges, type PlanFile } from "./index";
import { COURTS, type Judge, type Service } from "./rule";
import { JudgesFileUnread, latestEntry, parseJudges, type JudgesFile } from "./source";

// refreshPrimarySourceDirect() opens its own connection, whatever client it is handed.
noDatabase();

const DAY = "2026-12-27";
type Row = Record<string, unknown>;

// ── the store ───────────────────────────────────────────────────────────────

const at = (r: Row, path: string): unknown => {
  const [column = "", key] = path.split("->>");
  return key === undefined ? r[column] ?? null : (r[column] as Row | null)?.[key] ?? null;
};
/** One PostgREST `or` condition, of the two shapes the pass writes. */
const condition = (text: string) => (r: Row): boolean => {
  const [, path = "", op, value = ""] = /^(.+?)\.(not\.is\.null|ilike)\.?(.*)$/.exec(text) ?? [];
  return op === "ilike" ? String(at(r, path)).toLowerCase() === (JSON.parse(value) as string).toLowerCase() : at(r, path) !== null;
};

/** Tables as arrays, and the PostgREST calls the pass and the writer make. */
function store(tables: Record<string, Row[]>, fail: (table: string, kind: string, values: Row) => string | null = () => null) {
  const writes: Array<{ kind: string; table: string; values: Row }> = [];
  let made = 0;
  const from = (table: string) => {
    const rows = (tables[table] ??= []), tests: Array<(r: Row) => boolean> = [];
    let kind = "read", values: Row[] = [];
    const run = () => {
      const message = fail(table, kind, values[0] ?? {});
      if (message !== null) return { data: null, error: { message } };
      for (const v of values) writes.push({ kind, table, values: v });
      if (kind === "insert") {
        const added = values.map((v) => ({ id: `made-${++made}`, created_at: `2026-12-27T00:00:${String(made).padStart(2, "0")}Z`, ...structuredClone(v) }));
        rows.push(...added);
        return { data: added, error: null };
      }
      const hit = rows.filter((r) => tests.every((f) => f(r)));
      if (kind === "update") for (const r of hit) Object.assign(r, structuredClone(values[0]));
      return { data: structuredClone(hit), error: null };
    };
    const where = (f: (r: Row) => boolean) => { tests.push(f); return q; };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q, order: () => q, limit: () => q,
      maybeSingle: () => { const r = run(); return Promise.resolve(r.error ? r : { data: r.data?.[0] ?? null, error: null }); },
      eq: (c: string, v: unknown) => where((r) => at(r, c) === v),
      in: (c: string, vs: unknown[]) => where((r) => vs.includes(at(r, c))),
      gt: (c: string, v: string) => where((r) => String(at(r, c)) > v),
      or: (text: string) => { const fs = text.split(/,(?=full_name|source_ids)/).map(condition); return where((r) => fs.some((f) => f(r))); },
      insert: (v: Row | Row[]) => { kind = "insert"; values = [v].flat(); return q; },
      update: (v: Row) => { kind = "update"; values = [v]; return q; },
      upsert: (v: Row[]) => { kind = "insert"; values = v; return q; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { db: { from, rpc: () => Promise.resolve({ data: 0, error: null }) }, tables, writes };
}
type Store = ReturnType<typeof store>;

// ── the planted world ───────────────────────────────────────────────────────

const name = (id: string): string => COURTS[id]!.name;
const PAWD = "U.S. District Court for the Western District of Pennsylvania";
const service = (court: string, commission: string, over: Partial<Service> = {}): Service => {
  const full = COURTS[court]?.name ?? court;
  return {
    court: full, type: court === "scotus" ? "Supreme Court" : COURTS[court] ? "U.S. Court of Appeals" : "U.S. District Court",
    title: court === "scotus" ? "Associate Justice" : "Judge", commission, recess: null, senior: null, end: null, reason: null, ...over,
  };
};
const judge = (nid: string, called: string, services: Service[], over: Partial<Judge> = {}): Judge => {
  const words = called.split(" ");
  return { nid, jid: `j${nid}`, first: words[0]!, middle: words.slice(1, -1).join(" "), last: words.at(-1)!, suffix: "", dead: false, services, ...over };
};
const left = (end: string, reason = "Death"): Partial<Service> => ({ end, reason });

/** Nine justices, one of them not ours, and enough others for a whole file. */
const JUSTICES = Array.from({ length: 8 }, (_, i) => judge(`9${i}`, `Justice Number${"abcdefgh"[i]}`, [service("scotus", `2001-01-0${i + 1}`)]));
const FILLER = Array.from({ length: 3500 }, (_, i) => judge(`f${i}`, `Long Gone${i}`, [service("ca2", "1900-01-01", left("1910-01-01"))], { dead: true }));
const file = (judges: Judge[] = []): JudgesFile => ({ judges: [...judges, ...JUSTICES, ...FILLER], from: "judges.csv", dated: "2026-12-26T06:05:19.000Z" });

const body = (id: string): string => `b-${id}`;
/** A row as CourtListener's pass has left it. */
const row = (id: string, called: string, court: string, start: string, over: Row = {}): Row => {
  const words = called.split(" ");
  return {
    id, created_at: `2026-04-22T00:00:00Z`, full_name: called, first_name: words[0], last_name: words.at(-1), role_title: "Federal Judge", tier: "elected", is_active: true,
    term_start: start, term_end: null, governing_body_id: COURTS[court] ? body(court) : body("scotus"), jurisdiction_id: "us",
    source_ids: { courtlistener_person_id: `cl-${id}` }, metadata: { court: { id: court }, position_type: "jud" }, ...over,
  };
};
const world = (officials: Row[], fail?: Parameters<typeof store>[1]): Store => store({
  governing_bodies: Object.entries(COURT_FULL_NAMES).map(([id, n]) => ({ id: body(id), name: n, type: "judicial", jurisdiction_id: "us" })),
  officials: [...JUSTICES.map((j) => row(`r${j.nid}`, `${j.first} ${j.last}`, "scotus", j.services[0]!.commission!, { source_ids: { fjc_nid: j.nid }, role_title: "Associate Justice" })), ...officials],
}, fail);
const go = (c: Store, judges: Judge[], apply = true) => runFederalJudges(c.db, { apply, day: DAY }, file(judges));
const read = (c: Store, id: string): Row => c.tables["officials"]!.find((r) => r["id"] === id)!;
const shows = (r: Row): unknown[] => ["is_active", "tier", "role_title", "term_start", "term_end", "governing_body_id"].map((k) => r[k] ?? null);
const nidOf = (r: Row): unknown => (r["source_ids"] as Row)["fjc_nid"];

// ── D: each way of matching, and a refusal ──────────────────────────────────

test("D and E: a row is matched by surname, court and commission day; one who died reads left, with the day; the name stays; a second run writes nothing", async () => {
  const c = world([row("s", "David Souter", "scotus", "1990-10-03")]);
  const judges = [judge("1", "David Hackett Souter", [service("ca1", "1990-04-30", left("1990-10-02", "Appointment to Another Judicial Position")), service("scotus", "1990-10-03", { senior: "2009-06-29", ...left("2025-05-08") })], { dead: true })];
  const { result, plan } = await go(c, judges);
  const s = read(c, "s");
  assert.deepEqual(shows(s), [false, "former", "Associate Justice", "1990-10-03", "2025-05-08", body("scotus")]);
  assert.deepEqual([s["full_name"], s["source_ids"], s["metadata"]], ["David Souter", { courtlistener_person_id: "cl-s", fjc_nid: "1" }, { court: { id: "scotus" }, position_type: "jud" }]);
  assert.deepEqual([plan.matched, plan.stops, result.updated], [{ nid: 8, service: 1, near: 0, link: 0 }, [{ id: "s", name: "David Souter", nid: "1", court: name("scotus"), end: "2025-05-08", reason: "Death" }], 1]);
  assert.deepEqual(plan.rows.map((r) => [r.why, r.before]), [["left 2025-05-08: Death", { is_active: true, tier: "elected", term_end: null, role_title: "Federal Judge", source_ids: { courtlistener_person_id: "cl-s" } }]]);
  const second = await go(c, judges);
  assert.deepEqual([c.writes.length, second.plan.rows, second.plan.matched], [1, [], { nid: 9, service: 0, near: 0, link: 0 }], "K");
});

test("D: by a recess appointment's day too; by the nid whatever else has changed", async () => {
  const c = world([row("a", "Recess Appointee", "ca2", "1955-10-15"), row("b", "Another Name", "ca5", "1901-01-01", { source_ids: { fjc_nid: "2" } })]);
  await go(c, [judge("1", "Recess Appointee", [service("ca2", "1956-03-28", { recess: "1955-10-15" })]), judge("2", "Her Marriedname", [service("ca9", "2010-01-01")])]);
  assert.deepEqual([shows(read(c, "a")), shows(read(c, "b"))], [
    [true, "elected", "Circuit Judge", "1956-03-28", null, body("ca2")], [true, "elected", "Circuit Judge", "2010-01-01", null, body("ca9")]]);
  assert.equal(read(c, "b")["full_name"], "Another Name");
});

test("D: by CourtListener's link when the name has changed; without the link the row matches nobody, and she is made", async () => {
  const richman = judge("1", "Priscilla Richman", [service("ca5", "2005-06-03")]);
  const linked = world([row("p", "Priscilla Owen", "ca5", "2005-06-03", { source_ids: { courtlistener_person_id: "2480", fjc_jid: "j1" } })]);
  const { plan } = await go(linked, [richman]);
  assert.deepEqual([plan.matched.link, plan.made, nidOf(read(linked, "p"))], [1, [], "1"]);
  const unlinked = world([row("p", "Priscilla Owen", "ca5", "2005-06-03")]);
  const without = (await go(unlinked, [richman])).plan;
  assert.deepEqual([without.made.map((m) => m.name), without.unmatched.map((u) => [u.name, u.was_active, u.why])],
    [["Priscilla Richman"], [["Priscilla Owen", true, "no Owen was commissioned to ca5 on 2005-06-03; the row holds no link to the Center"]]]);
});

// ── cc-508 J: the same judge, dated a few days apart ────────────────────────

test("J: Cory Wilson's shape: dated a day apart by the two sources, he is one row and none is made; a second run writes nothing", async () => {
  const c = world([row("w", "Cory Wilson", "ca5", "2020-07-03", { is_active: false, tier: "former" })]), judges = [judge("1", "Cory Todd Wilson", [service("ca5", "2020-07-02")])];
  const { plan } = await go(c, judges);
  assert.deepEqual([plan.matched, plan.made, shows(read(c, "w")), nidOf(read(c, "w"))], [{ nid: 8, service: 0, near: 1, link: 0 }, [], [true, "elected", "Circuit Judge", "2020-07-02", null, body("ca5")], "1"]);
  assert.deepEqual((await go(c, judges)).plan.rows, []);
});

test("J: seven days is the most; at eight he matches nobody, and the reason is the exact day's", async () => {
  for (const [start, matched] of [["2020-07-09", 1], ["2020-06-25", 1], ["2020-07-10", 0]] as const) {
    const { plan } = await go(world([row("w", "Cory Wilson", "ca5", start)]), [judge("1", "Cory Todd Wilson", [service("ca5", "2020-07-02")])]);
    assert.deepEqual([plan.matched.near, plan.unmatched.map((u) => u.why)], [matched, matched ? [] : [`no Wilson was commissioned to ca5 on ${start}; the row holds no link to the Center`]]);
  }
});

test("J: two judges of one surname on one court, days apart: the first name decides, and with neither's nobody is taken; another court is another judge", async () => {
  const smiths = [judge("1", "Milan Smith", [service("ca9", "2006-05-18")]), judge("2", "Norman Smith", [service("ca9", "2006-05-20")])];
  const c = world([row("n", "Norman Smith", "ca9", "2006-05-19")]);
  await go(c, smiths);
  assert.equal(nidOf(read(c, "n")), "2");
  for (const r of [row("x", "Otis Smith", "ca9", "2006-05-19"), row("x", "Milan Smith", "ca2", "2006-05-19")]) assert.equal((await go(world([r]), smiths)).plan.matched.near, 0);
});

test("J: two rows near one judge: neither is taken; a judge whose own row holds the exact day is not taken by a nearer name", async () => {
  const wilson = [judge("1", "Cory Todd Wilson", [service("ca5", "2020-07-02")])];
  const two = (await go(world([row("a", "Cory Wilson", "ca5", "2020-07-03"), row("b", "Cory Wilson", "ca5", "2020-07-01")]), wilson)).plan;
  assert.deepEqual([two.matched.near, two.made.length], [0, 1]);
  assert.match(two.unmatched[0]!.why, /Cory Todd Wilson \(1\) fits row b as well/);
  const c = world([row("a", "Cory Wilson", "ca5", "2020-07-02"), row("b", "Cory Wilson", "ca5", "2020-07-03")]), { plan } = await go(c, wilson);
  assert.deepEqual([nidOf(read(c, "a")), plan.unmatched.map((u) => u.why)], ["1", ["Cory Todd Wilson (1) is row a; the row holds no link to the Center"]]);
});

test("D: a link that names another judge than the service does is said; the service stands", async () => {
  const c = world([row("a", "Ann Smith", "ca2", "2001-01-01", { source_ids: { fjc_jid: "j2" } })]);
  c.tables["officials"]!.at(-1)!["source_ids"] = { courtlistener_person_id: "7", fjc_jid: "j2" };
  const { plan } = await go(c, [judge("1", "Ann Smith", [service("ca2", "2001-01-01")]), judge("2", "Bo Jones", [service("ca3", "2002-02-02", left("2003-03-03"))])]);
  assert.deepEqual([nidOf(read(c, "a")), plan.link_differs], ["1", ["Ann Smith (a): matched 1 Ann Smith, linked to 2 Bo Jones"]]);
});

test("D: two judges of one surname on one court are told apart by the day; commissioned the same day, neither is taken", async () => {
  const smiths = [judge("1", "Milan Smith", [service("ca9", "2006-05-18")]), judge("2", "Norman Smith", [service("ca9", "2007-03-19")])];
  const c = world([row("m", "Milan Smith", "ca9", "2006-05-18"), row("n", "Norman Smith", "ca9", "2007-03-19")]);
  await go(c, smiths);
  assert.deepEqual([nidOf(read(c, "m")), nidOf(read(c, "n"))], ["1", "2"]);

  const one = world([row("m", "Milan Smith", "ca9", "2006-05-18")]);
  const { plan } = await go(one, smiths.map((j) => ({ ...j, services: [service("ca9", "2006-05-18")] })));
  assert.equal(nidOf(read(one, "m")), undefined);
  assert.match(plan.unmatched[0]!.why, /^2 judges of the name were commissioned to the court that day: 1, 2/);
});

test("D: two rows that fit one judge: neither is taken, and neither stays active", async () => {
  const c = world([row("a", "John Owens", "ca9", "2014-04-02"), row("b", "J. Owens", "ca9", "2014-04-02")]);
  const { plan } = await go(c, [judge("1", "John Byron Owens", [service("ca9", "2014-04-02")])]);
  assert.deepEqual([shows(read(c, "a"))[0], shows(read(c, "b"))[0], plan.made.length], [false, false, 1]);
  assert.match(plan.unmatched[0]!.why, /John Byron Owens \(1\) fits row b as well/);
});

test("D: a judge another row holds by nid is not taken again; a second row of one nid, and a nid the file has lost, are left and named", async () => {
  const c = world([
    row("a", "Ann Smith", "ca2", "2001-01-01", { source_ids: { fjc_nid: "1" }, created_at: "2026-01-01T00:00:00Z" }), row("b", "Ann Smith", "ca2", "2001-01-01"),
    row("c", "Ann Smith", "ca2", "2001-01-01", { source_ids: { fjc_nid: "1" } }), row("d", "Dee Gone", "ca2", "2001-01-01", { source_ids: { fjc_nid: "404" } }),
  ]);
  const before = [read(c, "c"), read(c, "d")].map((r) => structuredClone(r));
  const { plan } = await go(c, [judge("1", "Ann Smith", [service("ca2", "2001-01-01")])]);
  assert.deepEqual([plan.duplicates, plan.nid_gone, plan.unmatched.map((u) => [u.id, u.why])], [["c"], ["d"], [["b", "Ann Smith (1) is row a; the row holds no link to the Center"]]]);
  assert.deepEqual([read(c, "c"), read(c, "d")], before);
});

// ── C, E, G ─────────────────────────────────────────────────────────────────

test("C: one moved up from another court is on the court they serve; one on a district court has no body, and its name", async () => {
  const c = world([row("b", "Amy Barrett", "ca7", "2017-11-02", { is_active: false, tier: "former", term_end: "2020-10-26" }), row("d", "Down Again", "ca3", "1970-01-01")]);
  const judges = [
    judge("1", "Amy Coney Barrett", [service("ca7", "2017-11-02", left("2020-10-26", "Appointment to Another Judicial Position")), service("scotus", "2020-10-26")]),
    judge("2", "Down Again", [service("ca3", "1970-01-01", left("1975-01-01", "Resignation")), service(PAWD, "1980-01-01")]),
  ];
  await go(c, judges);
  assert.deepEqual(shows(read(c, "b")), [true, "elected", "Associate Justice", "2020-10-26", null, body("scotus")]);
  assert.deepEqual(shows(read(c, "d")), [true, "elected", "District Judge", "1980-01-01", null, null]);
  assert.equal((read(c, "d")["metadata"] as Row)["court_name"], PAWD);
  judges[1]!.services.push(service("ca3", "2020-01-01"));
  await go(c, judges);
  assert.deepEqual([shows(read(c, "d"))[5], "court_name" in (read(c, "d")["metadata"] as Row)], [body("ca3"), false], "a court with a body needs no name");
});

test("G: Colville's shape: on a court of CourtListener's that is none of ours, he matches nobody and is not active, with no end date", async () => {
  const c = world([row("c", "Robert Colville", "circtwdpa", "2019-12-31")]);
  const { plan } = await go(c, [judge("1", "Robert John Colville", [service(PAWD, "2019-12-31")])]);
  assert.deepEqual([shows(read(c, "c")).slice(0, 5), read(c, "c")["source_ids"]], [[false, "former", "Federal Judge", "2019-12-31", null], { courtlistener_person_id: "cl-c" }]);
  assert.deepEqual(plan.unmatched.map((u) => u.near), [[`1 Robert John Colville: ${PAWD} 2019-12-31`]]);
  assert.deepEqual(plan.made, [], "F: a district judge is not made");
});

test("E: a judge who is an appointee keeps every id and key of the other source", async () => {
  const c = world([row("j", "Jo Both", "ca2", "2001-01-01", { source_ids: { courtlistener_person_id: "7", plum_id: "usplum-1" }, metadata: { court: { id: "ca2" }, source: "plum_book", plum: { a: 1 } } })]);
  const { plan } = await go(c, [judge("1", "Jo Both", [service("ca2", "2001-01-01")])]);
  assert.deepEqual([read(c, "j")["source_ids"], read(c, "j")["metadata"]], [{ courtlistener_person_id: "7", plum_id: "usplum-1", fjc_nid: "1" }, { court: { id: "ca2" }, source: "plum_book", plum: { a: 1 } }]);
  assert.deepEqual(plan.other_ids, [{ id: "j", name: "Jo Both", ids: ["plum_id"] }]);
});

// ── F ───────────────────────────────────────────────────────────────────────

test("F: a justice with no row gets one; a senior judge, a district judge and one who left do not; rows of the same name are listed and left", async () => {
  const candidate = { ...row("x", "Samuel Alito", "ca3", "2024-01-01"), source_ids: { fec_candidate_id: "H0NJ00001" }, metadata: { source: "fec_bulk_cn" }, tier: "candidate", role_title: "Candidate for Representative" };
  const c = world([candidate]);
  const judges = [
    judge("1", "Samuel A. Alito", [service("ca3", "1990-04-30", left("2006-01-31")), service("scotus", "2006-01-31")], { suffix: "Jr." }),
    judge("2", "Se Nior", [service("ca3", "1990-04-30", { senior: "2015-01-01" })]), judge("3", "Dis Trict", [service(PAWD, "2019-12-31")]), judge("4", "Has Left", [service("ca3", "1990-01-01", left("2001-01-01"))]),
  ];
  const { result, plan } = await go(c, judges);
  const made = c.tables["officials"]!.filter((r) => String(r["id"]).startsWith("made-"));
  assert.deepEqual(made.map(({ id: _, created_at: __, ...r }) => r), [{
    full_name: "Samuel A. Alito Jr.", first_name: "Samuel", last_name: "Alito", role_title: "Associate Justice", tier: "elected", is_active: true, term_start: "2006-01-31", term_end: null,
    governing_body_id: body("scotus"), jurisdiction_id: "us", source_ids: { fjc_nid: "1" }, metadata: { source: "fjc_judges" },
  }]);
  assert.deepEqual([result.inserted, plan.same_name.map((s) => [s.made, s.rows.map((r) => r.id)])], [1, [["Samuel A. Alito Jr.", ["x"]]]]);
  assert.deepEqual(read(c, "x"), candidate);
  assert.deepEqual((await go(c, judges)).plan.rows, [], "K");
});

test("I: every court is counted as it will read, beside its seats", async () => {
  const c = world([row("a", "Ann Smith", "ca2", "2001-01-01"), row("b", "Bo Old", "ca2", "1950-01-01")]);
  const { plan } = await go(c, [judge("1", "Ann Smith", [service("ca2", "2001-01-01", { senior: "2020-01-01" })]), judge("2", "Bo Old", [service("ca2", "1950-01-01", left("1960-01-01"))]), judge("3", "New Judge", [service("ca2", "2026-01-01")])]);
  assert.deepEqual(plan.courts.filter((x) => x.active + x.senior > 0), [
    { court: name("scotus"), seats: 9, stored_active_before: 8, active: 8, senior: 0 }, { court: name("ca2"), seats: 13, stored_active_before: 2, active: 1, senior: 1 }]);
});

// ── I: the floor, the switch, the arguments ─────────────────────────────────

test("I: a file of fewer than 3,500 judges, or of fewer than 7 justices in active service, refuses the run", () => {
  assert.doesNotThrow(() => assertWhole(file().judges, DAY));
  assert.throws(() => assertWhole(file().judges.slice(0, 3499), DAY), /3499 judges and 8 justices .* not whole/);
  const retired = JUSTICES.map((j, i) => (i < 2 ? { ...j, services: [service("scotus", "2001-01-01", { senior: "2020-01-01" })] } : j));
  assert.throws(() => assertWhole([...retired, ...FILLER], DAY), /6 justices in active service/);
});

const outside = (f: JudgesFile, log: unknown[]) => ({
  fetchJudges: async () => f, startSync: async (p: string) => { log.push(p); return "log"; }, completeSync: async (_: string, r: unknown) => { log.push(r); }, failSync: async (_: string, why: string) => { log.push(why); },
});

test("I: no switch row, a false one, one with another key and a failed read each give a dry run that writes its marked log row alone", async () => {
  const cases: Array<[Row[], string | null]> = [[[], null], [[{ enabled: false }], null], [[{ enabled: true, by: "hand" }], null], [[{ enabled: true }], "timeout"]];
  for (const [values, failure] of cases) {
    const c = world([row("s", "David Souter", "scotus", "1990-10-03")], (t) => (t === "pipeline_state" ? failure : null)), log: unknown[] = [];
    c.tables["pipeline_state"] = values.map((value) => ({ key: "federal_judges_apply", value }));
    assert.equal((await applySwitch(c.db)).on, false);
    await runFederalJudgesPipeline({}, c.db, outside(file(), log));
    const { metadata } = log[1] as { metadata: { dry_run: boolean; source: Row; plan: Row } };
    assert.deepEqual([c.writes, log.length, log[0], metadata.dry_run, metadata.plan["unmatched_active"]], [[], 2, "federal_judges", true, 1]);
    assert.deepEqual(metadata.source, { from: "judges.csv", dated: "2026-12-26T06:05:19.000Z", latest_entry: "2001-01-08", judges: 3508 }, "J");
  }
});

test("I: with the switch on a run writes, unless --dry-run; a file cut short closes the log row failed and writes nothing", async () => {
  const on = () => { const c = world([row("s", "David Souter", "scotus", "1990-10-03")]); c.tables["pipeline_state"] = [{ key: "federal_judges_apply", value: { enabled: true } }]; return c; };
  for (const [opts, wrote] of [[{}, 1], [{ dryRun: true }, 0]] as const) {
    const c = on();
    await runFederalJudgesPipeline(opts, c.db, outside(file(), []));
    assert.equal(c.writes.length, wrote);
  }
  const c = on(), log: unknown[] = [];
  await assert.rejects(runFederalJudgesPipeline({}, c.db, outside({ ...file(), judges: JUSTICES }, log)), /not whole/);
  await assert.rejects(runFederalJudgesPipeline({}, c.db, { ...outside(file(), log), fetchJudges: async () => { throw new JudgesFileUnread("no answer"); } }), JudgesFileUnread);
  assert.deepEqual([c.writes, log.length], [[], 4]);
});

test("a failed read of the rows or of the courts throws: read as empty it would make every sitting judge again", async () => {
  for (const broken of ["officials", "governing_bodies"]) {
    const c = world([], (t, kind) => (t === broken && kind === "read" ? "canceling statement due to statement timeout" : null));
    await assert.rejects(go(c, []), /statement timeout/);
    assert.deepEqual(c.writes, []);
  }
});

test("a failed write is counted, and the next run makes it good", async () => {
  let broken = true;
  const c = world([row("s", "David Souter", "scotus", "1990-10-03")], (_t, kind) => (broken && kind === "update" ? "deadlock" : null));
  assert.deepEqual([(await go(c, [])).result.failed, read(c, "s")["is_active"]], [1, true]);
  broken = false;
  assert.deepEqual([(await go(c, [])).result.updated, read(c, "s")["is_active"]], [1, false]);
});

test("I: the arguments, and nothing else", () => {
  assert.deepEqual(parseArgs(["--allow-prod", "--", "--dry-run", "--plan", "p.json", "--file", "j.csv"]), { dryRun: true, planFile: "p.json", file: "j.csv", undo: undefined });
  assert.deepEqual(parseArgs(["--undo", "p.json"]), { dryRun: false, planFile: undefined, file: undefined, undo: "p.json" });
  for (const bad of [["--plan"], ["--file", "--dry-run"], ["--undo"], ["--undo", "p.json", "--plan", "q.json"], ["--dryrun"], ["--as-of", "2027-01-01"]]) assert.ok("error" in parseArgs(bad), bad.join(" "));
});

// ── the way back ────────────────────────────────────────────────────────────

test("--undo puts back each row that still reads what the run wrote; a made row is kept and not active; one written since is left and named", async (t) => {
  const c = world([row("s", "David Souter", "scotus", "1990-10-03"), row("m", "Moved Since", "ca2", "2001-01-01")]);
  const before = structuredClone(read(c, "s"));
  const { plan } = await go(c, [judge("1", "New Justice", [service("scotus", "2022-06-30")]), judge("2", "Moved Since", [service("ca2", "2001-01-01")])]);
  Object.assign(read(c, "m"), { term_start: "2002-02-02", role_title: "Senior Circuit Judge" });
  const folder = mkdtempSync(join(tmpdir(), "federal-judges-")), kept = join(folder, "plan.json");
  t.after(() => rmSync(folder, { recursive: true }));
  writeFileSync(kept, JSON.stringify(plan));
  assert.deepEqual((await runFederalJudgesPipeline({ undo: kept, dryRun: true }, c.db, outside(file(), []))).metadata, { dry_run: true, undo: true, to_put_back: 2, moved_since: ["Moved Since (m)"] });
  const writes = c.writes.length;
  await runFederalJudgesPipeline({ undo: kept }, c.db, outside(file(), []));
  const made = c.tables["officials"]!.at(-1)!;
  assert.deepEqual([read(c, "s"), shows(made).slice(0, 2), shows(read(c, "m"))[2], c.writes.length - writes], [before, [false, "former"], "Senior Circuit Judge", 2]);
  assert.equal((await undoFederalJudges(c.db, plan, true)).updated, 0, "twice is once");
  await assert.rejects(undoFederalJudges(c.db, { ...plan, dry_run: true } as PlanFile, true), /dry run's/);
});

// ── the file ────────────────────────────────────────────────────────────────

/** The Center's own header names, a line break inside one of them as the file has it, and only what is read plus three that are not. */
const csv = (lines: Array<Record<string, string>>): string => {
  const per = ["Court Type", "Court Name", "Appointment Title", "Recess Appointment Date", "Commission Date", "Service as Chief Judge\n Begin", "Senior Status Date", "Termination", "Termination Date"];
  const columns = ["nid", "jid", "Last Name", "First Name", "Middle Name", "Suffix", "Death Year", "Gender", "Race or Ethnicity", "Birth City", ...[1, 2, 3, 4, 5, 6].flatMap((n) => per.map((p) => `${p} (${n})`))];
  const quote = (cells: string[]) => cells.map((v) => `"${v.replace(/"/g, '""')}"`).join(",");
  return `\uFEFF${quote(columns)}\n${lines.map((l) => quote(columns.map((c) => l[c] ?? " "))).join("\n")}\n`;
};
const KAGAN = { nid: "1393281", jid: "3288", "Last Name": "Kagan", "First Name": "Elena", Gender: "Female", "Birth City": "New York", "Court Type (1)": "Supreme Court", "Court Name (1)": name("scotus"), "Appointment Title (1)": "Associate Justice", "Commission Date (1)": "2010-08-06" };

test("the file: one line a judge, a blank is nothing, and no sex, race or birthplace is read", () => {
  const [kagan] = parseJudges(csv([KAGAN]));
  assert.deepEqual(kagan, { nid: "1393281", jid: "3288", first: "Elena", middle: "", last: "Kagan", suffix: "", dead: false, services: [service("scotus", "2010-08-06")] });
  assert.equal(parseJudges(csv([{ ...KAGAN, "Death Year": "2099" }]))[0]!.dead, true);
});

test("the file: a column gone, or a date in another form, is an error and not a blank", () => {
  assert.throws(() => parseJudges(csv([KAGAN]).replace('"Senior Status Date (1)"', '"Senior Date (1)"')), /no column "Senior Status Date \(1\)"/);
  assert.throws(() => parseJudges(csv([{ ...KAGAN, "Commission Date (1)": "08/06/2010" }])), /1393281 has "08\/06\/2010"/);
});

test("J: the newest entry is the newest day that has come", () => {
  const judges = [judge("1", "A B", [service("ca2", "2001-01-01", { senior: "2026-12-15", end: "2027-06-30" })]), judge("2", "C D", [service("ca2", "2026-12-11")])];
  assert.deepEqual([latestEntry(judges, DAY), latestEntry([], DAY)], ["2026-12-15", null]);
});

// ── H: CourtListener's writer ───────────────────────────────────────────────

const input = (over: Partial<JudgeInput> = {}): JudgeInput => ({
  courtlistenerPersonId: "7", fjcJid: "144", fullName: "Jo Q. Both", firstName: "Jo", lastName: "Both", governingBodyId: body("ca3"), jurisdictionId: "us", termStart: "1999-09-09", termEnd: null,
  metadata: { court: { id: "ca3" }, court_full_name: undefined, position_type: "jud" }, ...over,
});
const known = (r: Row): Store => store({ officials: [r], external_source_refs: [{ source: "courtlistener", entity_type: "official", external_id: "7", entity_id: r["id"] }] });
const KEPT = { source_ids: { courtlistener_person_id: "7", plum_id: "usplum-1" }, metadata: { court: { id: "ca2" }, court_full_name: "Kept", plum: { a: 1 } } };

test("H, FIX-1566: a row that holds a PLUM id and the Center's gets the name, and loses neither id nor anything the Center's pass wrote", async () => {
  const c = known(row("j", "Jo Both", "ca2", "2001-01-01", { ...KEPT, source_ids: { ...KEPT.source_ids, fjc_nid: "1" }, role_title: "Senior Circuit Judge" }));
  const before = structuredClone(read(c, "j"));
  const res = await upsertJudgesBatch(c.db, [input({ termEnd: "2020-01-01" })]);
  assert.deepEqual(read(c, "j"), { ...before, full_name: "Jo Q. Both", source_ids: { ...(before["source_ids"] as Row), fjc_jid: "144" } });
  assert.deepEqual(c.writes.map((w) => Object.keys(w.values)), [["full_name", "source_ids"]]);
  assert.deepEqual([res, (await upsertJudgesBatch(c.db, [input()])).unchanged, c.writes.length], [{ inserted: 0, updated: 1, unchanged: 0, failed: 0 }, 1, 1], "the same again is not written");
});

test("H: any other row is merged, the incoming key winning; it is never made active, and an end date stops it", async () => {
  const c = known(row("j", "Jo Both", "ca2", "2001-01-01", { ...KEPT, is_active: false }));
  await upsertJudgesBatch(c.db, [input()]);
  assert.deepEqual([read(c, "j")["is_active"], read(c, "j")["source_ids"], read(c, "j")["metadata"]],
    [false, { ...KEPT.source_ids, fjc_jid: "144" }, { court: { id: "ca3" }, court_full_name: "Kept", plum: { a: 1 }, position_type: "jud" }]);
  const stored = { id: "j", is_active: true, source_ids: {}, metadata: {} };
  assert.deepEqual([judgeUpdate(input(), stored)["is_active"], judgeUpdate(input({ termEnd: "2020-01-01" }), stored)["is_active"]], [true, false]);
});

test("H: a judge new to us is not active; one of a court we keep no body for has none, never the Supreme Court", async () => {
  const c = store({ officials: [], external_source_refs: [] });
  await upsertJudgesBatch(c.db, [input({ governingBodyId: null })]);
  const made = c.tables["officials"]![0]!;
  assert.deepEqual([made["is_active"], made["tier"], made["governing_body_id"], made["source_ids"]], [false, "former", null, { courtlistener_person_id: "7", fjc_jid: "144" }]);
  assert.equal(c.tables["external_source_refs"]![0]!["entity_id"], made["id"]);
});

test("H: a judge whose ref or row could not be read is not made again and not written over", async () => {
  for (const broken of ["external_source_refs", "officials"]) {
    const planted = known(row("j", "Jo Both", "ca2", "2001-01-01", KEPT));
    const c = store(planted.tables, (t, kind) => (t === broken && kind === "read" ? "timeout" : null));
    assert.deepEqual([(await upsertJudgesBatch(c.db, [input()])).failed, c.writes], [1, []], broken);
  }
});
