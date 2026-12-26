/**
 * FIX-1551 (cc-480) — the governors: who is one on a day (rule.ts), then the
 * whole run over an in-memory store: what it plans, what it writes, and that a
 * second run writes nothing. Each test names its decision. The switch files and
 * the prod key are in src/__tests__/fix1551-governors-switch.test.ts.
 *
 * One file and not three: run-tests.mjs hands every name to cmd.exe on one line.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Binding } from "../agency-leadership/rule";
import { applySwitch, parseArgs, runGovernors, runGovernorsPipeline, WikidataSilent } from "./index";
import { lastNameOf, namesOf, officeName, partyOf } from "./plan";
import { checkPage, comingAfter, dayAnswer, endOf, governorOn, holderOf, nextHolder, readable, saidBefore, since, termStart, type Holder } from "./rule";
import { WikidataGovernors, type GovernorSource, type Person } from "./wikidata";

const TODAY = "2026-12-25";
const h = (qid: string, start: string | null, end: string | null = null, over: Partial<Holder> = {}): Holder => ({
  qid, name: `Name ${qid}`, rank: "normal", start, startPrecision: start === null ? null : 11, end, endPrecision: end === null ? null : 11, ended: end !== null, ...over,
});
const named = (qid: string, name: string, start: string | null, end: string | null = null): Holder => h(qid, start, end, { name });
const who = (hs: Holder[], day = TODAY) => governorOn(hs, day).governor?.qid ?? null;

test("B: in office since 2019 with no end is the governor; an end of yesterday, or of the day itself, is not", () => {
  assert.equal(who([h("Q1", "2019-01-14")]), "Q1");
  assert.equal(who([h("Q1", "2019-01-14", "2026-12-24")]), null);
  assert.equal(who([h("Q1", "2019-01-14", TODAY)]), null);
  assert.equal(who([h("Q1", "2019-01-14", "2026-12-26")]), "Q1", "an end written in advance has not come");
  assert.equal(who([h("Q1", TODAY)]), "Q1", "a start on the day has");
});

test("B: of two in force the later start, both named, whatever the order read; nobody in force is nobody", () => {
  const two = [h("Q2277878", "2021-01-02"), h("Q16215793", "2025-01-02")];
  for (const hs of [two, [...two].reverse()]) {
    const { governor, also } = governorOn(hs, TODAY);
    assert.deepEqual([governor?.qid, also.map((x) => x.qid)], ["Q16215793", ["Q2277878"]]);
  }
  assert.deepEqual(governorOn([], TODAY), { governor: null, also: [] });
  assert.deepEqual(governorOn([h("Q1", "2015-01-01", "2019-01-01"), h("Q2", "2027-01-01")], TODAY), { governor: null, also: [] });
});

test("B: one person's two statements are one person: the more exact start stands, and nobody is named beside them", () => {
  const twice = [h("Q5", "2027-01-01", null, { startPrecision: 9 }), h("Q5", "2027-01-01")];
  for (const hs of [twice, [...twice].reverse()]) {
    const { governor, also } = governorOn(hs, "2027-01-01");
    assert.deepEqual([governor && termStart(governor), also], ["2027-01-01", []]);
  }
});

test("A: a statement with no start is not read, nor one Wikidata has deprecated", () => {
  const carcetti = h("Q5176032", null);
  assert.deepEqual(readable([carcetti, h("Q2", "2026-01-01", null, { rank: "deprecated" })]), []);
  assert.equal(who([carcetti, h("Q1", "2023-01-18"), h("Q2", "2026-01-01", null, { rank: "deprecated" })]), "Q1");
});

test("A: an end stated as unknown is an end", () => {
  const b = (end?: string) => holderOf({
    person: { value: "http://www.wikidata.org/entity/Q1" }, personMul: { value: "Kept For Every Language" }, rank: { value: "http://wikiba.se/ontology#NormalRank" },
    start: { value: "2019-01-14T00:00:00Z" }, startPrec: { value: "11" }, ...(end === undefined ? {} : { end: { value: end } }),
  });
  assert.deepEqual(b(), h("Q1", "2019-01-14", null, { name: "Kept For Every Language" }));
  assert.equal(who([b()]), "Q1");
  assert.equal(who([b("http://www.wikidata.org/.well-known/genid/8f1c")]), null);
});

test("C: a start of 2025 is in force in 2025 and gives no term_start; a month the same", () => {
  const year = h("Q1", "2025-01-01", null, { startPrecision: 9 }), month = h("Q2", "2026-03-01", null, { startPrecision: 10 });
  assert.equal(who([year], "2025-06-01"), "Q1");
  assert.equal(who([year], "2024-12-31"), null);
  assert.deepEqual(readable([year, month]).map((x) => [since(x), termStart(x)]), [["2025", null], ["2026-03", null]]);
});

test("D: a state's page naming another person, or another day, is printed and changes nothing; the same is not printed", () => {
  const office = governorOn([h("Q42804470", "2025-01-13")], TODAY).governor!;
  assert.deepEqual(checkPage(office, [h("Q1", "2017-01-09")], TODAY),
    { office: { name: "Name Q42804470", since: "2025-01-13" }, page: { name: "Name Q1", since: "2017-01-09" }, differ: "person" });
  assert.equal(checkPage(office, [h("Q42804470", "2025-01-05")], TODAY)?.differ, "day");
  assert.deepEqual(checkPage(office, [h("Q42804470", "2025-01-01", null, { startPrecision: 9 })], TODAY)?.page?.since, "2025", "a year is not the day");
  assert.deepEqual(checkPage(office, [], TODAY)?.page, null);
  assert.equal(checkPage(office, [h("Q1", "2017-01-09"), h("Q42804470", "2025-01-13")], TODAY), null, "the newest in force is the page's answer");
});

test("E: a holder starting tomorrow is coming, once, and is the governor on that day", () => {
  const hs = [h("Q1", "2019-01-07", "2026-12-26"), h("Q2", "2026-12-26"), h("Q2", "2026-12-26", null, { startPrecision: 9 }), h("Q2", "2030-12-30"), h("Q3", "2031-01-06")];
  assert.deepEqual(comingAfter(hs, TODAY).map((x) => [x.qid, since(x)]), [["Q2", "2026-12-26"], ["Q3", "2031-01-06"]]);
  assert.equal(who(hs), "Q1");
  assert.equal(who(hs, "2026-12-26"), "Q2");
  assert.deepEqual(comingAfter(hs, "2026-12-26").map((x) => x.qid), ["Q2", "Q3"], "a second term is said too");
});

test("I: the end is the statement's day; with none, the day before the successor's start; with neither, unknown", () => {
  const g = { qid: "Q1", term_start: "2019-01-07" };
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07", "2026-12-20"), h("Q2", "2026-12-21")], TODAY), { on: "2026-12-20", from: "statement" });
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07"), h("Q2", "2026-12-21")], TODAY), { on: "2026-12-20", from: "successor" });
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07", "2026-01-01", { endPrecision: 9 }), h("Q2", "2026-12-21")], TODAY), { on: "2026-12-20", from: "successor" }, "a year is no day");
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07", "2027-01-04"), h("Q2", "2026-12-21")], TODAY), { on: "2026-12-20", from: "successor" }, "a term's end written in advance has not come");
  assert.deepEqual(endOf(g, [h("Q1", "2019-01-07"), h("Q2", "2026-01-01", null, { startPrecision: 9 })], TODAY), { on: null, from: "unknown" });
  assert.deepEqual(endOf(g, [h("Q0", "2011-01-10", "2019-01-07")], TODAY), { on: null, from: "unknown" }, "withdrawn, and nobody since");
});

test("I: the successor is the next to start, not today's governor; withdrawn with no day stored, it is today's", () => {
  const hs = [h("Q2", "2027-01-04"), h("Q3", "2031-01-06")];
  assert.deepEqual(endOf({ qid: "Q1", term_start: "2019-01-07" }, hs, "2031-02-01"), { on: "2027-01-03", from: "successor" });
  assert.deepEqual(endOf({ qid: "Q1", term_start: null }, hs, "2031-02-01"), { on: "2031-01-05", from: "successor" });
});

test("cc-482 F: an earlier day's answer says a person when they were in force that day, or listed to come by today; nobody, only when nobody was", () => {
  const said = dayAnswer([h("Q1", "2019-01-07", "2027-01-04"), h("Q2", "2027-01-04"), h("Q3", "2031-01-01", null, { startPrecision: 9 })], TODAY);
  assert.deepEqual(said, { in_force: "Q1", coming: [{ qid: "Q2", name: "Name Q2", on: "2027-01-04" }, { qid: "Q3", name: "Name Q3", on: "2031-01-01" }] });
  const on = (day: string) => ["Q1", "Q2", "Q9", null].map((q) => saidBefore(q, said, day));
  assert.deepEqual([on("2027-01-03"), on("2027-01-04")], [[true, false, false, false], [true, true, false, false]]);
  assert.deepEqual([saidBefore(null, dayAnswer([], TODAY), TODAY), saidBefore("Q1", undefined, TODAY), saidBefore(null, undefined, TODAY)], [true, false, false]);
});

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

type Row = Record<string, unknown>;

// ── the store ───────────────────────────────────────────────────────────────

const at = (r: Row, path: string): unknown => {
  const [column = "", key] = path.split(/->>?/);
  return key === undefined ? r[column] ?? null : (r[column] as Row | null)?.[key] ?? null;
};
/** One PostgREST `or` condition, of the three shapes the pass writes. */
const condition = (text: string) => (r: Row): boolean => {
  const [, path = "", op, value = ""] = /^(.+?)\.(in|cs|ilike)\.(.*)$/.exec(text) ?? [];
  if (op === "in") return value.slice(1, -1).split(",").includes(String(at(r, path)));
  if (op === "ilike") return String(at(r, path)).toLowerCase() === (JSON.parse(value) as string).toLowerCase();
  const held = at(r, path), want = JSON.parse(JSON.parse(value) as string) as string[];
  return Array.isArray(held) && want.every((w) => held.includes(w));
};

/** Tables as arrays, and the PostgREST calls the pass makes. `log` is data_sync_log, newest last. */
function store(tables: Record<string, Row[]>, fail: (table: string, kind: string) => string | null = () => null) {
  const writes: string[] = [], calls: string[] = [], log: Row[] = [];
  let made = 0;
  const from = (table: string) => {
    const rows = table === "data_sync_log" ? [...log].reverse() : (tables[table] ??= []), tests: Array<(r: Row) => boolean> = [];
    let kind = "read", values: Row = {};
    const run = () => {
      const message = fail(table, kind);
      if (message !== null) return { data: null, error: { message } };
      if (kind === "insert") {
        const row = { id: `made-${++made}`, created_at: `2026-12-25T00:00:${String(made).padStart(2, "0")}Z`, ...structuredClone(values) };
        rows.push(row);
        writes.push(`insert ${table}`);
        return { data: [row], error: null };
      }
      const hit = rows.filter((r) => tests.every((f) => f(r)));
      if (kind === "update") { for (const r of hit) Object.assign(r, structuredClone(values)); writes.push(`update ${table}`); }
      return { data: structuredClone(hit), error: null };
    };
    const one = () => { const r = run(); return Promise.resolve(r.error ? r : { data: r.data?.[0] ?? null, error: null }); };
    const where = (f: (r: Row) => boolean) => { tests.push(f); return q; };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q, order: () => q, limit: () => q, maybeSingle: one, single: one,
      eq: (c: string, v: unknown) => where((r) => at(r, c) === v),
      in: (c: string, vs: unknown[]) => where((r) => vs.includes(at(r, c))),
      is: (c: string, v: unknown) => where((r) => at(r, c) === v),
      lt: (c: string, v: string) => where((r) => Date.parse(String(at(r, c))) < Date.parse(v)),
      or: (text: string) => { const fs = (text.match(/[^,(["]+(?:\([^)]*\)|"(?:\\.|[^"\\])*")/g) ?? []).map(condition); return where((r) => fs.some((f) => f(r))); },
      insert: (v: Row) => { kind = "insert"; values = v; return q; },
      update: (v: Row) => { kind = "update"; values = v; return q; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { db: { from, rpc: (name: string) => { calls.push(name); return Promise.resolve({ data: 0, error: null }); } }, tables, writes, calls, log };
}

// ── the planted world ───────────────────────────────────────────────────────

const fact = (value: string, over: object = {}) => ({ value, rank: "normal", end: null, ended: false, ...over });
const person = (over: Partial<Person> = {}): Person => ({ parties: [fact("Democratic Party")], families: [], bioguides: [], fecs: [], ...over });

const PRITZKER = named("Q6103950", "JB Pritzker", "2019-01-14");
interface World { holders?: Record<string, Holder[] | null>; pages?: Record<string, Holder[] | null>; people?: Record<string, Person>; silent?: string[] }
const source = (w: World = {}): GovernorSource => {
  const holders: Record<string, Holder[] | null> = { IL: [PRITZKER], ...w.holders };
  return {
    asked: 4,
    states: async (states) => new Map(states.map((s) => {
      const hs = holders[s] === undefined ? [] : holders[s]!, read = hs === null || hs.length === 0 ? null : hs;
      return [s, { holders: read, why: read === null ? "Wikidata did not answer" : null, page: w.pages?.[s] === undefined ? read : w.pages[s]! }];
    })),
    people: async (qids) => new Map(qids.filter((q) => !w.silent?.includes(q)).map((q) => [q, w.people?.[q] ?? person()])),
  };
};
const J = (short_name: string, name: string, type = "state"): Row => ({ id: `j-${short_name}`, short_name, name, type, is_synthetic: false, is_active: true });
const world = (over: Record<string, Row[]> = {}) => store({
  jurisdictions: [J("IL", "Illinois"), { ...J("SF", "State of Franklin"), is_synthetic: true }], governing_bodies: [], officials: [], ...over,
});
type Store = ReturnType<typeof store>;
/** A run, and its completed log row at 21:00Z of its day: a real `--as-of` run logs the day it ran, and says so. */
const go = async (c: Store, s: GovernorSource, opts: { apply?: boolean; today?: string; asOf?: boolean } = {}) => {
  const { today = TODAY, asOf = false } = opts;
  const run = await runGovernors(c.db, { apply: true, today, ...opts }, s);
  c.log.push({ pipeline: "governors", status: "complete", started_at: `${asOf ? TODAY : today}T21:00:00+00:00`, metadata: structuredClone(run.result.metadata) });
  return run;
};
const officials = (c: Store) => c.tables["officials"] ?? [];

// ── F, G, H: the row and the office ─────────────────────────────────────────

test("F and G: a new governor is one office and one row with F's values; a second run plans and writes nothing", async () => {
  const c = world();
  const s = () => source({ people: { Q6103950: person({ families: [fact("Pritzker")] }) } });
  const { result, plan } = await go(c, s());
  assert.deepEqual(c.tables["governing_bodies"]?.map(({ jurisdiction_id, type, name, is_active }) => ({ jurisdiction_id, type, name, is_active })),
    [{ jurisdiction_id: "j-IL", type: "executive", name: "Office of the Governor of Illinois", is_active: true }]);
  const { id: _id, created_at: _at, ...row } = officials(c)[0]!;
  assert.deepEqual(row, {
    full_name: "JB Pritzker", last_name: "Pritzker", role_title: "Governor", party: "democrat", tier: "elected", governing_body_id: c.tables["governing_bodies"]![0]!["id"],
    is_active: true, term_start: "2019-01-14", term_end: null, jurisdiction_id: "j-IL", source_ids: { wikidata_id: "Q6103950" }, metadata: { source: "wikidata_governors" },
  });
  assert.deepEqual([officials(c).length, result.inserted, result.updated, plan.counts["jurisdictions"]], [1, 2, 0, 1], "the synthetic state is not asked for");
  assert.deepEqual(c.calls, ["backfill_governing_body_slugs"]);
  c.writes.length = 0;
  const second = await go(c, s());
  assert.deepEqual([c.writes, second.plan.rows, second.plan.offices, second.result.inserted, second.result.updated], [[], [], [], 0, 0]);
});

test("F: the District has a mayor; an office's name reads as prose", () => {
  const name = (s: string, n: string) => officeName({ id: "", short_name: s, name: n });
  assert.deepEqual([name("DC", "District of Columbia"), name("VI", "U.S. Virgin Islands"), name("MP", "Northern Mariana Islands"), name("GU", "Guam")], [
    "Office of the Mayor of the District of Columbia", "Office of the Governor of the U.S. Virgin Islands", "Office of the Governor of the Northern Mariana Islands", "Office of the Governor of Guam"]);
});

test("H: a row found by its Q id is changed only where a value differs, in one write; a value of another writer's is left", async () => {
  const c = world();
  await go(c, source());
  Object.assign(officials(c)[0]!, { party: "other", next_election_date: "2030-11-05", source_ids: { wikidata_id: "Q6103950", plum_id: "x" } });
  c.writes.length = 0;
  const { plan } = await go(c, source());
  assert.deepEqual([plan.rows.map((r) => [r.before, r.after]), c.writes], [[[{ party: "other" }, { party: "democrat" }]], ["update officials"]]);
  assert.deepEqual([officials(c)[0]!["next_election_date"], officials(c)[0]!["source_ids"]], ["2030-11-05", { wikidata_id: "Q6103950", plum_id: "x" }]);
});

test("G and H: two offices, or two rows of one Q id: the oldest is taken, the rest are counted and left", async () => {
  const c = world({ governing_bodies: [{ id: "g1", jurisdiction_id: "j-IL", type: "executive" }, { id: "g2", jurisdiction_id: "j-IL", type: "executive" }, { id: "g3", jurisdiction_id: "j-IL", type: "legislature_upper" }] });
  await go(c, source());
  officials(c).push({ ...structuredClone(officials(c)[0]!), id: "twin" });
  const { plan } = await go(c, source());
  assert.equal(officials(c)[0]!["governing_body_id"], "g1");
  assert.deepEqual([plan.duplicates, plan.rows, plan.offices], [{ rows: ["twin"], offices: ["g2"] }, [], []]);
});

test("H and J: another source's row carrying the Q id is not taken and is listed; one of the name alone is listed apart", async () => {
  const other = (id: string, full_name: string, source_ids: Row, src: string): Row =>
    ({ id, full_name, role_title: "Candidate", tier: "candidate", is_active: true, source_ids, metadata: { source: src }, jurisdictions: { short_name: "IL" } });
  const theirs = [
    other("agency", "Somebody Else", { wikidata_id: "Q6103950" }, "wikidata_agency_leadership"), other("congress", "Jay Pritzker", { congress_gov: "P000001" }, "x"),
    other("fec", "PRITZKER, JB", { fec_candidate_id: "H1IL01001", prior_fec_candidate_ids: ["H6IL09061"] }, "fec_bulk_cn"),
    other("name", "jb pritzker", {}, "plum_book"), other("nobody", "Penny Pritzker", { congress_gov: "P000002" }, "x"),
  ];
  const c = world({ officials: structuredClone(theirs) });
  const { plan } = await go(c, source({ people: { Q6103950: person({ bioguides: ["P000001"], fecs: ["H6IL09061"] }) } }));
  assert.equal(plan.same_person.length, 1);
  const [same] = plan.same_person;
  assert.deepEqual(same!.by_id.map((r) => [r.id, r.ids]).sort(), [["agency", ["Wikidata Q6103950"]], ["congress", ["bioguide P000001"]], ["fec", ["FEC H6IL09061"]]]);
  assert.deepEqual(same!.by_name.map((r) => [r.id, r.role_title, r.source]), [["name", "Candidate", "plum_book"]]);
  assert.deepEqual(officials(c).slice(0, 5), theirs, "none of them is written");
  assert.equal(officials(c).length, 6, "and the governor has a row of their own");
});

test("F: the party is the legislators' mapper's, Wikidata's preferred statement first; two parties at once are none, and named", () => {
  const of = (...parties: Person["parties"]) => partyOf(person({ parties }), TODAY);
  assert.deepEqual(of(fact("Alaska Democratic Party", { rank: "preferred" }), fact("Democratic Party")), { party: "democrat", two: [] });
  assert.deepEqual(of(fact("Democratic Party", { end: "2002-01-01", ended: true }), fact("Republican Party")), { party: "republican", two: [] });
  assert.deepEqual(of(fact("Democratic Party", { ended: true }), fact("Republican Party")).party, "republican", "an end stated as unknown is an end");
  assert.deepEqual(of(fact("Republican Party"), fact("New Progressive Party")), { party: null, two: ["New Progressive Party", "Republican Party"] });
  assert.deepEqual(of(), { party: null, two: [] });
});

test("F: the last name is a family name the name ends in, spelled as the name spells it, else none", () => {
  assert.equal(lastNameOf("Tommy Tuberville", ["Hawley", "Tuberville"]), "Tuberville");
  assert.equal(lastNameOf("Albert Bryan Jr.", ["Bryan"]), "Bryan");
  assert.equal(lastNameOf("Jenniffer González", ["Gonzalez"]), "González");
  assert.equal(lastNameOf("Lou Leon Guerrero", ["Leon"]), null);
  assert.equal(lastNameOf("Pula Nikolao Pula", []), null);
  assert.deepEqual([namesOf("Janet T. Mills"), namesOf("JB Pritzker")], [["Janet T. Mills", "Janet Mills"], ["JB Pritzker"]]);
});

// ── B, D, E, I: over the store ──────────────────────────────────────────────

const NEXT = named("Q2", "Next Governor", "2027-01-11");
const LEAVING = { ...PRITZKER, end: "2027-01-11", endPrecision: 11, ended: true };

test("E and I: who starts tomorrow is said and not stored; on that day they are inserted and the sitting one ends", async () => {
  const c = world(), s = () => source({ holders: { IL: [LEAVING, NEXT] } });
  const { plan, result } = await go(c, s());
  assert.deepEqual([plan.coming, result.metadata?.["coming"]], [[{ state: "IL", name: "Next Governor", starts: "2027-01-11" }], ["IL Next Governor 2027-01-11"]]);
  assert.deepEqual(officials(c).map((r) => [r["full_name"], r["term_end"]]), [["JB Pritzker", null]], "an end not come is not stored");
  const before = structuredClone(c.tables);
  const dry = await go(c, s(), { apply: false, today: "2027-01-11", asOf: true });
  assert.deepEqual(c.tables, before);
  assert.deepEqual(dry.plan.rows.map((r) => [r.name, r.id === null, r.why, r.after.is_active, r.after.term_end]),
    [["JB Pritzker", false, "ended: statement", false, "2027-01-11"], ["Next Governor", true, "new", true, null]]);
  await go(c, s(), { today: "2027-01-11" });
  assert.deepEqual(officials(c).map((r) => [r["full_name"], r["is_active"], r["term_end"]]), [["JB Pritzker", false, "2027-01-11"], ["Next Governor", true, null]]);
  assert.equal(c.tables["governing_bodies"]?.length, 1, "the office is made once");
  c.writes.length = 0;
  await go(c, s(), { today: "2027-01-12" });
  assert.deepEqual(c.writes, []);
});

test("I: an end with no day and no successor is null and said; the day is filled when Wikidata has it; one who returns is active again", async () => {
  const c = world(), run = (hs: Holder[], today = "2026-12-27") => go(c, source({ holders: { IL: hs } }), { today });
  await run([PRITZKER], TODAY);
  await run([named("Q0", "Before", "2015-01-12", "2019-01-14")], "2026-12-26");
  const { plan, result } = await run([named("Q0", "Before", "2015-01-12", "2019-01-14")]);
  assert.deepEqual([plan.nobody, plan.end_unknown, result.metadata?.["nobody"]], [["IL"], ["IL JB Pritzker"], ["IL"]]);
  assert.deepEqual([officials(c)[0]!["is_active"], officials(c)[0]!["term_end"]], [false, null]);
  await run([{ ...PRITZKER, end: "2026-12-20", endPrecision: 11, ended: true }]);
  assert.equal(officials(c)[0]!["term_end"], "2026-12-20");
  await run([PRITZKER]);
  assert.deepEqual([officials(c).length, officials(c)[0]!["is_active"], officials(c)[0]!["term_end"]], [1, true, null]);
});

test("B and D: two in force are both named, and the page's other answer is printed; neither changes who is stored", async () => {
  const c = world();
  const { plan, result } = await go(c, source({ holders: { IL: [named("Q0", "Before", "2015-01-12"), PRITZKER] }, pages: { IL: [named("Q0", "Before", "2015-01-12")] } }));
  assert.deepEqual(plan.two_in_force, [{ state: "IL", holders: [{ name: "JB Pritzker", since: "2019-01-14" }, { name: "Before", since: "2015-01-12" }] }]);
  assert.deepEqual(result.metadata?.["page_differs"], ["IL: the office JB Pritzker since 2019-01-14, the page Before since 2015-01-12"]);
  assert.deepEqual(officials(c).map((r) => r["full_name"]), ["JB Pritzker"]);
});

test("a state Wikidata did not answer for, or whose governor it did not describe, keeps its rows; silence on every state decides nothing", async () => {
  const c = world({ jurisdictions: [J("IL", "Illinois"), J("OH", "Ohio")] });
  const both = { OH: [named("Q9", "Mike DeWine", "2019-01-14")] };
  await go(c, source({ holders: both }));
  const before = structuredClone(c.tables);
  const { plan, result } = await go(c, source({ holders: { ...both, IL: null } }));
  assert.deepEqual([plan.unread, result.failed], [[{ state: "IL", why: "Wikidata did not answer" }], 1]);
  assert.deepEqual((await go(c, source({ holders: both, silent: ["Q9"] }))).plan.unread, [{ state: "OH", why: "Wikidata did not answer about Mike DeWine" }]);
  await assert.rejects(go(c, source({ holders: { IL: null, OH: null } })), WikidataSilent);
  assert.deepEqual(c.tables, before);
});

test("a failed read of the pass's own rows, or of the offices, throws: read as empty it would insert them again", async () => {
  for (const table of ["officials", "governing_bodies"]) {
    const c = store(world().tables, (t, kind) => (t === table && kind === "read" ? "timeout" : null));
    await assert.rejects(go(c, source()), /timeout/);
    assert.deepEqual(c.writes, []);
  }
});

test("an office that could not be inserted leaves its governor for the next run", async () => {
  const c = store(world().tables, (t, kind) => (t === "governing_bodies" && kind === "insert" ? "refused" : null));
  const { result } = await go(c, source());
  assert.deepEqual([officials(c), result.inserted, result.failed], [[], 0, 2]);
});

// ── F: a change takes two days (cc-482) ─────────────────────────────────────

const OTHER = named("Q7", "Some Body", "2026-12-20");
const isHolding = (over: Partial<{ stored: string[]; now: unknown; earlier: string }>) =>
  [{ state: "IL", stored: ["JB Pritzker"], now: { name: "Some Body", qid: "Q7", since: "2026-12-20" }, earlier: "the run of 2026-12-25 had Q6103950", ...over }];
const names = (c: Store) => officials(c).map((r) => [r["full_name"], r["is_active"]]);
const saying = (...hs: Holder[]) => source({ holders: { IL: hs } });

test("F: a first run writes all 56, none held, and its log row keeps each state's answer", async () => {
  const states = Array.from({ length: 56 }, (_, i) => `S${i}`);
  const c = world({ jurisdictions: states.map((s) => J(s, s)) });
  const holders = Object.fromEntries(states.map((s, i) => [s, [named(`Q1${i}`, `Governor ${s}`, "2023-01-02"), named(`Q2${i}`, `Next ${s}`, "2027-01-04")]]));
  const { plan, result } = await go(c, source({ holders }));
  assert.deepEqual([officials(c).length, plan.held, result.failed, (plan.counts["rows"] as Row)["insert"]], [56, [], 0, 56]);
  const answers = result.metadata?.["answers"] as Row;
  assert.deepEqual([Object.keys(answers).length, answers["S3"], result.metadata?.["earlier_day"]], [56, { in_force: "Q13", coming: [{ qid: "Q23", name: "Next S3", on: "2027-01-04" }] }, null]);
});

test("F: a new person no earlier day had is held and named, and nothing of the state is written; the same answer the next day writes it", async () => {
  const c = world();
  await go(c, saying(PRITZKER));
  c.writes.length = 0;
  const before = structuredClone(c.tables);
  const { plan, result } = await go(c, saying(PRITZKER, OTHER), { today: "2026-12-26" });
  assert.deepEqual([plan.held, plan.rows, plan.offices, plan.governors, c.writes, c.tables], [isHolding({}), [], [], [], [], before]);
  assert.deepEqual([result.metadata?.["held"], plan.counts["held"], result.failed],
    [["IL: JB Pritzker is stored, Wikidata now has Some Body (Q7) since 2026-12-20; the run of 2026-12-25 had Q6103950"], 1, 0]);
  const next = await go(c, saying(PRITZKER, OTHER), { today: "2026-12-27" });
  assert.deepEqual([next.plan.held, names(c)], [[], [["JB Pritzker", false], ["Some Body", true]]]);
});

test("F: a change that is gone the next day was never written", async () => {
  const c = world();
  await go(c, saying(PRITZKER));
  await go(c, saying(PRITZKER, OTHER), { today: "2026-12-26" });
  c.writes.length = 0;
  const { plan } = await go(c, saying(PRITZKER), { today: "2026-12-27" });
  assert.deepEqual([plan.held, c.writes, names(c)], [[], [], [["JB Pritzker", true]]]);
});

test("F: an end with no successor is held a day, then written", async () => {
  const c = world(), left = { ...PRITZKER, end: "2026-12-26", endPrecision: 11, ended: true };
  await go(c, saying(PRITZKER));
  const { plan } = await go(c, saying(left), { today: "2026-12-26" });
  assert.deepEqual([plan.held, plan.nobody, names(c)], [isHolding({ now: null }), [], [["JB Pritzker", true]]]);
  const next = await go(c, saying(left), { today: "2026-12-27" });
  assert.deepEqual([next.plan.held, next.plan.nobody, officials(c)[0]!["term_end"], names(c)], [[], ["IL"], "2026-12-26", [["JB Pritzker", false]]]);
});

test("F: two runs on one day are one day", async () => {
  const c = world();
  await go(c, saying(PRITZKER));
  for (let i = 0; i < 2; i++) assert.deepEqual((await go(c, saying(OTHER), { today: "2026-12-26" })).plan.held, isHolding({}));
});

test("F: a dry run's answer counts; a run as of another day is no answer; the newest earlier day decides", async () => {
  const c = world();
  await go(c, saying(PRITZKER));
  await go(c, saying(OTHER), { apply: false, today: "2027-02-01", asOf: true });
  assert.deepEqual((await go(c, saying(OTHER), { apply: false, today: "2026-12-26" })).plan.held, isHolding({}), "the as-of run said Q7 and is not read");
  assert.deepEqual((await go(c, saying(OTHER), { today: "2026-12-27" })).plan.held, []);
  assert.deepEqual((await go(c, saying(PRITZKER), { today: "2026-12-28" })).plan.held.map((x) => x.earlier), ["the run of 2026-12-27 had Q7"], "that 12-25 had Pritzker is older news");
});

test("F: with no earlier log row, one from before this rule, one that did not read the state, a failed run's, or an unreadable log, a change is held", async () => {
  const entry = (status: string, metadata: Row | null): Row => ({ pipeline: "governors", status, started_at: "2026-12-25T21:00:00+00:00", metadata });
  const said = { IL: { in_force: "Q7", coming: [] } };
  const cases: Array<[Row[], string]> = [
    [[], "no completed run on an earlier day"], [[entry("complete", { governors: 56, coming: ["IL Some Body 2026-12-26"] })], "the run of 2026-12-25 kept no answer for it"],
    [[entry("complete", null)], "the run of 2026-12-25 kept no answer for it"], [[entry("complete", { answers: { OH: said.IL } })], "the run of 2026-12-25 kept no answer for it"],
    [[entry("failed", { answers: said })], "no completed run on an earlier day"], [[{ ...entry("complete", { answers: said }), pipeline: "plum_book" }], "no completed run on an earlier day"],
  ];
  const stored = async (fail?: (table: string) => string | null) => {
    const c = store(world().tables, (t) => fail?.(t) ?? null);
    await go(c, saying(PRITZKER));
    c.log.length = 0;
    return c;
  };
  for (const [log, earlier] of cases) {
    const c = await stored();
    c.log.push(...log);
    assert.deepEqual((await go(c, saying(OTHER), { today: "2026-12-26" })).plan.held, isHolding({ earlier }), earlier);
  }
  const deaf = await stored((t) => (t === "data_sync_log" ? "timeout" : null));
  assert.deepEqual((await go(deaf, saying(OTHER), { today: "2026-12-26" })).plan.held, isHolding({ earlier: "the log could not be read: timeout" }));
  const agreed = await stored();
  agreed.log.push(entry("complete", { answers: said }));
  assert.deepEqual((await go(agreed, saying(OTHER), { today: "2026-12-26" })).plan.held, []);
});

test("F: a changed party, day or name of the same person is written at once, and so is a state with nobody stored", async () => {
  const c = world({ jurisdictions: [J("IL", "Illinois"), J("OH", "Ohio")] });
  await go(c, source({ holders: { OH: null } }));
  const s = source({ holders: { IL: [named("Q6103950", "J. B. Pritzker", "2019-01-15")], OH: [named("Q9", "Mike DeWine", "2019-01-14")] }, people: { Q6103950: person({ parties: [fact("Republican Party")] }) } });
  const { plan } = await go(c, s);
  assert.deepEqual([plan.held, plan.rows.map((r) => [r.name, r.why, r.after.party, r.after.term_start])], [[], [["J. B. Pritzker", "changed", "republican", "2019-01-15"], ["Mike DeWine", "new", "democrat", "2019-01-14"]]]);
});

// ── who takes office next, on the office's row (cc-491 D) ───────────────────

const COMING = named("Q2", "Next Governor", "2027-01-04");
const HELD = { name: "Next Governor", wikidata_id: "Q2", starts: "2027-01-04" };
/** The state's office with keys of its own, and its governor stored: a run writes nothing but `next_holder`. */
const seated = async (metadata: Row = { seat: "Springfield" }) => {
  const c = world({ governing_bodies: [{ id: "g1", jurisdiction_id: "j-IL", type: "executive" }] });
  await go(c, saying(PRITZKER), { today: "2026-12-24" });
  c.tables["governing_bodies"]![0]!["metadata"] = metadata;
  c.writes.length = 0;
  return c;
};
const office = (c: Store) => c.tables["governing_bodies"]![0]!["metadata"] as Row;

test("next: listed on one day, nothing is written; on a second day it is, beside the office's other keys; a second run writes nothing", async () => {
  const c = await seated(), s = () => saying(PRITZKER, COMING);
  const first = await go(c, s());
  assert.deepEqual([first.plan.next, c.writes, office(c)], [[], [], { seat: "Springfield" }]);
  const { plan, result } = await go(c, s(), { today: "2026-12-26" });
  assert.deepEqual([office(c), c.writes], [{ seat: "Springfield", next_holder: HELD }, ["update governing_bodies"]]);
  assert.deepEqual(plan.next, [{ state: "IL", office_id: "g1", before: null, after: HELD, metadata: { seat: "Springfield", next_holder: HELD } }]);
  assert.deepEqual([result.updated, plan.counts["next_holder"], result.metadata?.["next_holder"], (result.metadata?.["written"] as Row)["next_holders"]],
    [1, { write: 1, remove: 0 }, ["IL Next Governor 2027-01-04"], 1]);
  c.writes.length = 0;
  for (const today of ["2026-12-26", "2026-12-27"]) assert.deepEqual([(await go(c, s(), { today })).plan.next, c.writes], [[], []], today);
});

test("next: another person, another name or another day takes the key away, until that too is listed on two days", async () => {
  for (const changed of [named("Q8", "Next Governor", "2027-01-04"), named("Q2", "Somebody Rude", "2027-01-04"), named("Q2", "Next Governor", "2027-01-05")]) {
    const c = await seated({ seat: "Springfield", next_holder: HELD });
    await go(c, saying(PRITZKER, COMING));
    assert.deepEqual(office(c), { seat: "Springfield", next_holder: HELD }, "listed as stored: left");
    const { plan, result } = await go(c, saying(PRITZKER, changed), { today: "2026-12-26" });
    assert.deepEqual([office(c), plan.counts["next_holder"], result.metadata?.["next_holder"]], [{ seat: "Springfield" }, { write: 0, remove: 1 }, ["IL none"]]);
    await go(c, saying(PRITZKER, changed), { today: "2026-12-27" });
    assert.deepEqual(office(c)["next_holder"], { name: changed.name, wikidata_id: changed.qid, starts: changed.start });
  }
});

test("next: the key goes on the day itself, with the governor; and when Wikidata lists nobody", async () => {
  const c = await seated({ next_holder: HELD });
  await go(c, saying(PRITZKER, COMING), { today: "2027-01-03" });
  assert.deepEqual(office(c), { next_holder: HELD });
  await go(c, saying(PRITZKER, COMING), { today: "2027-01-04" });
  assert.deepEqual([office(c), names(c)], [{}, [["JB Pritzker", false], ["Next Governor", true]]]);
  const gone = await seated({ next_holder: HELD });
  await go(gone, saying(PRITZKER));
  assert.deepEqual(office(gone), {});
});

test("next: a state that is held still loses a line Wikidata no longer lists; one Wikidata did not answer for keeps it", async () => {
  const c = await seated({ next_holder: HELD });
  assert.deepEqual([(await go(c, saying(PRITZKER, OTHER))).plan.held.length, office(c)], [1, {}]);
  const quiet = await seated({ next_holder: HELD });
  quiet.tables["jurisdictions"]!.push(J("OH", "Ohio"));
  await go(quiet, source({ holders: { IL: null, OH: [named("Q9", "Mike DeWine", "2019-01-14")] } }));
  assert.deepEqual(office(quiet), { next_holder: HELD });
});

test("next: with no earlier answer to read, one stored and still listed stays, and a new one waits; a row from before cc-491 had no name and is no answer", async () => {
  const kept = await seated({ next_holder: HELD }), fresh = await seated({});
  for (const c of [kept, fresh]) { c.log.length = 0; await go(c, saying(PRITZKER, COMING)); }
  assert.deepEqual([office(kept), office(fresh)], [{ next_holder: HELD }, {}]);
  const old = await seated({});
  old.log.push({ pipeline: "governors", status: "complete", started_at: "2026-12-25T21:00:00+00:00", metadata: { answers: { IL: { in_force: PRITZKER.qid, coming: [{ qid: "Q2", on: "2027-01-04" }] } } } });
  await go(old, saying(PRITZKER, COMING), { today: "2026-12-26" });
  assert.deepEqual(office(old), {});
});

test("next: the first to come is the one; a start known as a year or a month, or a person with no name, is none", () => {
  const on = (...hs: Holder[]) => nextHolder(hs, TODAY);
  assert.deepEqual(on(PRITZKER, named("Q3", "Later", "2031-01-06"), COMING), HELD);
  assert.deepEqual([on(PRITZKER), on(named("Q4", "Today", TODAY)), on(h("Q2", "2027-01-01", null, { startPrecision: 9 })), on(h("Q2", "2027-01-01", null, { startPrecision: 10 })), on({ ...COMING, name: null })],
    [null, null, null, null, null]);
});

test("next: an office inserted once two days have listed them has the key from the start; a failed write is counted and left for the next run", async () => {
  const c = world(), s = () => saying(PRITZKER, COMING);
  await go(c, s(), { apply: false });
  assert.deepEqual(c.writes, []);
  const { plan } = await go(c, s(), { today: "2026-12-26" });
  assert.deepEqual([office(c), plan.next, c.writes], [{ next_holder: HELD }, [], ["insert governing_bodies", "insert officials"]]);
  const refused = store({ ...world().tables, governing_bodies: [{ id: "g1", jurisdiction_id: "j-IL", type: "executive", metadata: { seat: "x" } }] }, (t, kind) => (t === "governing_bodies" && kind === "update" ? "refused" : null));
  await go(refused, s());
  const { result } = await go(refused, s(), { today: "2026-12-26" });
  assert.deepEqual([office(refused), result.updated, result.failed], [{ seat: "x" }, 0, 1]);
});

test("next: a dry run, a run as of another day and a run with the switch off plan it and write nothing", async () => {
  const c = await seated({ next_holder: { ...HELD, starts: "2027-01-02" } }), s = () => saying(PRITZKER, COMING);
  await go(c, s(), { apply: false });
  const before = structuredClone(c.tables);
  for (const opts of [{ apply: false, today: "2026-12-26" }, { apply: false, today: "2027-01-03", asOf: true }]) {
    assert.deepEqual([(await go(c, s(), opts)).plan.next.map((n) => n.after), c.tables, c.writes], [[HELD], before, []]);
  }
  const outside = { source: s(), startSync: async () => "log", completeSync: async () => {}, failSync: async () => { assert.fail(); } };
  const result = await runGovernorsPipeline({}, c.db, outside);
  assert.deepEqual([result.metadata?.["dry_run"], result.updated, c.tables["governing_bodies"], c.writes], [true, 0, before["governing_bodies"], []]);
});

// ── K: the switch, the dry run, the arguments ───────────────────────────────

test("K: no switch row, a false one, one with another key and a failed read each give a dry run that writes its marked log row alone", async () => {
  const row = (value: unknown) => [{ key: "governors_apply", value }];
  const cases: Array<[Record<string, Row[]>, string | null]> = [
    [{}, null], [{ pipeline_state: row({ enabled: false }) }, null], [{ pipeline_state: row({ enabled: true, by: "hand" }) }, null], [{ pipeline_state: row({ enabled: true }) }, "timeout"],
  ];
  for (const [state, failure] of cases) {
    const c = store({ ...world().tables, ...state }, (t) => (t === "pipeline_state" ? failure : null));
    assert.equal((await applySwitch(c.db)).on, false);
    const log: Row[] = [];
    await runGovernorsPipeline({}, c.db, {
      source: source(), startSync: async (p) => { log.push({ start: p }); return "log"; }, completeSync: async (_id, r) => { log.push(r.metadata ?? {}); }, failSync: async () => { assert.fail(); },
    });
    assert.deepEqual([c.writes, log.length, log[0], log[1]!["dry_run"], (log[1]!["plan"] as Row)["governors"]], [[], 2, { start: "governors" }, true, 1]);
  }
});

test("K: with the switch on a run writes, unless --dry-run or --as-of; a failed run closes its log row failed", async () => {
  const on = () => store({ ...world().tables, pipeline_state: [{ key: "governors_apply", value: { enabled: true } }] });
  const outside = (s: GovernorSource, log: string[]) => ({ source: s, startSync: async () => "log", completeSync: async () => { log.push("complete"); }, failSync: async (_: string, why: string) => { log.push(why); } });
  for (const [opts, wrote] of [[{}, true], [{ dryRun: true }, false], [{ asOf: "2027-01-12" }, false]] as const) {
    const c = on();
    await runGovernorsPipeline(opts, c.db, outside(source(), []));
    assert.equal(c.writes.length > 0, wrote, JSON.stringify(opts));
  }
  const log: string[] = [];
  await assert.rejects(runGovernorsPipeline({}, on().db, outside(source({ holders: { IL: null } }), log)));
  assert.match(log.join(), /nothing is decided/);
  await assert.rejects(go(world(), source(), { asOf: true }), /never writes/);
});

test("K: the arguments, and nothing else", () => {
  assert.deepEqual(parseArgs(["--allow-prod", "--", "--dry-run", "--plan", "p.json", "--as-of", "2027-01-12"]), { dryRun: true, planFile: "p.json", asOf: "2027-01-12" });
  assert.deepEqual(parseArgs([]), { dryRun: false, planFile: undefined, asOf: undefined });
  for (const bad of [["--plan"], ["--plan", "--dry-run"], ["--as-of"], ["--as-of", "January"], ["--as-of", "2027-13-01"], ["--dryrun"]]) assert.ok("error" in parseArgs(bad), bad.join(" "));
});

// ── asking Wikidata ─────────────────────────────────────────────────────────

const WD = "http://www.wikidata.org/entity/";
const v = (value: string) => ({ value });
const STATES = Array.from({ length: 25 }, (_, i) => `S${String(i).padStart(2, "0")}`);
/** Answers as Wikidata would for these states; `miss` says which queries it refuses. */
const answering = (miss: (query: string) => boolean) => async (query: string): Promise<Binding[]> => {
  if (miss(query)) throw new Error("Wikidata SPARQL 504");
  const isos = [...query.matchAll(/"US-(S\d\d)"/g)].map((m) => m[1]!), qids = [...query.matchAll(/wd:(Q\d+)/g)].map((m) => m[1]!);
  if (query.includes("P1313")) return isos.map((s) => ({ iso: v(`US-${s}`), office: v(`${WD}Q1${s.slice(1)}`), rank: v("http://wikiba.se/ontology#NormalRank") }));
  if (query.includes("ps:P39")) return qids.map((q) => ({ office: v(WD + q), person: v(`${WD}Q9${q.slice(2)}`), personLabel: v("A Name"), start: v("2019-01-14T00:00:00Z"), startPrec: v("11"), rank: v("http://wikiba.se/ontology#NormalRank") }));
  return [];
};
const asked = async (miss: (query: string) => boolean) => {
  const w = new WikidataGovernors(answering(miss), async () => undefined);
  const answers = await w.states(STATES);
  return { asked: w.asked, unread: [...answers].filter(([, a]) => a.holders === null).map(([s]) => s) };
};

test("one question covers every state; one that misses twice is asked ten at a time, and only a ten that misses twice is unread", async () => {
  assert.deepEqual(await asked(() => false), { asked: 3, unread: [] });
  assert.deepEqual(await asked((q) => q.includes("ps:P39") && (q.match(/wd:Q/g) ?? []).length > 10), { asked: 7, unread: [] });
  assert.deepEqual(await asked((q) => q.includes("ps:P39") && /wd:Q112\b/.test(q)), { asked: 8, unread: STATES.slice(10, 20) });
  assert.deepEqual(await asked(() => true), { asked: 6, unread: STATES }, "two tens in a row: the third is not asked, nor the pages");
});

test("a label is asked only inside a branch that has an item: left outside, an id's row asks for every label Wikidata has", () => {
  const src = readFileSync(join(__dirname, "wikidata.ts"), "utf8");
  const query = src.slice(src.indexOf("export const peopleQuery"), src.indexOf("// The answers"));
  assert.doesNotMatch(query.slice(query.lastIndexOf("UNION")), /LABEL|rdfs:label/);
});
