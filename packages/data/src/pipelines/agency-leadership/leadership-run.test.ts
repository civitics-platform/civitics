/**
 * cc-459 — the whole run over an in-memory client: what it reads, what it
 * writes, and that a second run writes nothing. Each test names its decision.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applySwitch, congressOn, fetchConfirmed, parseNomineeDescription, runLeadership, type Confirmed, type LeadershipPlan, type Sources } from "./index";
import type { Binding, WikidataRequest } from "./rule";
import { WikidataAsker } from "./wikidata";

const TODAY = "2026-12-23";
type Row = Record<string, unknown>;
interface Op { table: string; kind: "read" | "update" | "insert"; filters: string[]; values?: Row }

// ── the client ──────────────────────────────────────────────────────────────

const at = (r: Row, path: string): unknown => {
  const [column = "", key] = path.split("->>");
  return key === undefined ? r[column] ?? null : (r[column] as Row | null)?.[key] ?? null;
};

/** Tables as arrays, and the PostgREST calls the pipeline makes. */
function client(tables: Record<string, Row[]>, fail: (op: Op) => string | null = () => null) {
  const ops: Op[] = [];
  let made = 0;
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const tests: Array<(r: Row) => boolean> = [];
    const op: Op = { table, kind: "read", filters: [] };
    let cap = Infinity;
    const where = (text: string, f: (r: Row) => boolean) => { op.filters.push(text); tests.push(f); return q; };
    const run = () => {
      ops.push(op);
      const message = fail(op);
      if (message !== null) return { data: null, error: { message } };
      const hit = rows.filter((r) => tests.every((f) => f(r)));
      if (op.kind === "update") for (const r of hit) Object.assign(r, structuredClone(op.values));
      return { data: structuredClone(hit.slice(0, cap)), error: null };
    };
    const one = () => { const r = run(); return Promise.resolve(r.error ? r : { data: r.data?.[0] ?? null, error: null }); };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => where(`${c}=${String(v)}`, (r) => at(r, c) === v),
      filter: (c: string, _op: string, v: unknown) => where(`${c}=${String(v)}`, (r) => at(r, c) === v),
      in: (c: string, vs: unknown[]) => where(`${c} in`, (r) => vs.includes(at(r, c))),
      not: (c: string) => where(`${c} not null`, (r) => at(r, c) !== null),
      gt: (c: string, v: string) => where(`${c}>`, (r) => String(at(r, c)) > v),
      ilike: (c: string, v: string) => where(`${c}~${v}`, (r) => String(at(r, c)).toLowerCase() === v.toLowerCase()),
      order: () => q,
      limit: (n: number) => ((cap = n), q),
      maybeSingle: one, single: one,
      update: (values: Row) => { op.kind = "update"; op.values = values; return q; },
      insert: (values: Row) => {
        const row: Row = { id: `made-${++made}`, created_at: "2026-12-23T00:00:00Z", is_active: true, ...values };
        op.kind = "insert"; op.values = values;
        const done = () => { const r = run(); if (!r.error) rows.push(structuredClone(row)); return r.error ? r : { data: { id: row["id"] }, error: null }; };
        return { select: () => ({ single: () => Promise.resolve(done()) }), then: (ok: (v: unknown) => unknown) => Promise.resolve(done()).then(ok) };
      },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  const calls: string[] = [];
  return {
    db: { from, rpc: (name: string, args: Row) => { calls.push(`${name} ${String(args["p_entity_id"])}`); return Promise.resolve({ data: null, error: null }); } },
    ops, calls, tables,
    writes: () => ops.filter((o) => o.kind !== "read" && ["officials", "entity_connections"].includes(o.table)),
  };
}

// ── the planted world ───────────────────────────────────────────────────────

const X = "United States Secretary of X";
interface Person { q: string; prop?: string; name?: string | null; mul?: string; start?: string; end?: string; rank?: string; office?: string }
interface World { page?: Record<string, Person[]>; offices?: Record<string, Array<{ q: string; label: string; rank?: string }>>; holders?: Record<string, Person[]> }
const AGENCIES = [
  { id: "a", name: "Department of X", acronym: "DOX", short_name: null, wikidata_id: "QA", agency_type: "federal" },
  { id: "b", name: "Department of Y", acronym: "DOY", short_name: null, wikidata_id: "QB", agency_type: "federal" },
];
const WD = "http://www.wikidata.org/entity/";
const term = (value: string) => ({ value });
const binding = (agency: string, p: Person): Binding => ({
  agency: term(WD + agency), person: term(WD + p.q), prop: term(p.prop ?? "P488"), human: term("true"),
  rank: term(`http://wikiba.se/ontology#${p.rank ?? "Normal"}Rank`),
  ...(p.office === undefined ? {} : { office: term(WD + p.office) }),
  ...(p.name === null ? {} : { personLabel: term(p.name ?? `Name ${p.q}`) }),
  ...(p.mul === undefined ? {} : { personMul: term(p.mul) }),
  ...(p.start === undefined ? {} : { start: term(`${p.start}T00:00:00Z`) }),
  ...(p.end === undefined ? {} : { end: term(`${p.end}T00:00:00Z`) }),
});

/** DOY always has a head in office, so no question comes back wholly empty. */
const Y_HEAD: Person = { q: "Q90", name: "Yara Yes", start: "2025-02-01" };
const Y_ROW = { id: "o90", full_name: "Yara Yes", role_title: "Secretary of Y", is_active: true, term_start: "2025-02-01", term_end: null,
  source_ids: { wikidata_id: "Q90" }, metadata: { source: "wikidata_agency_leadership" } };
const Y_EDGE = { id: "e90", from_id: "o90", to_id: "b", from_type: "official", to_type: "agency", connection_type: "appointment",
  evidence_source: "wikidata", strength: 1, occurred_at: "2025-02-01", ended_at: null,
  metadata: { start_date: "2025-02-01", end_date: null, position_title: "Secretary of Y", position_property: "P488", is_current: true, is_head: true, wikidata_source: "Q90" } };

function sources(w: World, confirmed?: Partial<Confirmed> & { at?: Record<string, Array<[string, string, string, string?]>> }, unanswered: string[] = []): Sources {
  const page: Record<string, Person[]> = { QB: [Y_HEAD], ...w.page };
  const offices: NonNullable<World["offices"]> = { QA: [{ q: "O1", label: X }], QB: [{ q: "O2", label: "United States Secretary of Y" }], ...w.offices };
  const holders: Record<string, Person[]> = { QB: [{ ...Y_HEAD, office: "O2" }], ...w.holders };
  const req = (kind: WikidataRequest["kind"], agency: string, bindings: Binding[]): WikidataRequest => ({ kind, agencies: [agency], at: "", ms: 0, bindings });
  return {
    askHeads: async (qids) => ({
      skipped: [],
      requests: qids.filter((q) => !unanswered.includes(q)).flatMap((q) => [
        req("page", q, (page[q] ?? []).map((p) => binding(q, p))),
        req("office", q, (offices[q] ?? []).map((o) => ({ agency: term(WD + q), office: term(WD + o.q), officeLabel: term(o.label),
          rank: term(`http://wikiba.se/ontology#${o.rank ?? "Normal"}Rank`) }))),
        req("holders", q, (holders[q] ?? []).map((p) => binding(q, { office: "O1", ...p }))),
      ]),
    }),
    confirmed: confirmed === undefined ? null : async () => ({
      congresses: [119], listed: 1, scanned: 1, stopped: confirmed.stopped ?? null, unmatched: confirmed.unmatched ?? [], aliases: confirmed.aliases ?? [],
      dropped: { repeated: 0, foreign_congress: 0, not_civilian: 0, not_confirmed: 0, not_our_agency: 0, ambiguous_agency: 0, unparsed: 0 },
      byAgency: new Map(Object.entries(confirmed.at ?? {}).map(([agency, list]) => [agency, list.map(([name, on, positionTitle, id], i) =>
        ({ name, confirmedDate: on, positionTitle, nominationId: id ?? `119-${i + 1}-00` }))])),
    }),
  };
}

const official = (id: string, q: string | null, over: Row = {}): Row => ({
  id, full_name: `Name ${q ?? id}`, role_title: "Head of DOX", is_active: true, term_start: null, term_end: null, created_at: "2026-01-01T00:00:00Z",
  source_ids: q === null ? {} : { wikidata_id: q }, metadata: { source: q === null ? "congress_nominations" : "wikidata_agency_leadership" }, ...over,
});
const edge = (id: string, from: string, over: Row = {}, meta: Row = {}): Row => ({
  id, from_id: from, to_id: "a", from_type: "official", to_type: "agency", connection_type: "appointment",
  evidence_source: "wikidata", strength: 1, occurred_at: null, ended_at: null, ...over,
  metadata: { start_date: null, end_date: null, position_title: "Head of DOX", position_property: "P488", is_current: true, ...meta },
});
const nomEdge = (id: string, from: string, on: string, title: string, over: Row = {}, meta: Row = {}): Row => edge(id, from,
  { evidence_source: "congress_nominations", occurred_at: on, ...over },
  { start_date: on, position_title: title, position_property: "congress_confirmed", congress_nomination_id: `119-${id}-00`, ...meta });

const plumEdge = (id: string, from: string, over: Row = {}): Row => edge(id, from, { evidence_source: "plum_book", ...over }, { position_property: "plum_book" });

const world = (officials: Row[], edges: Row[]) => ({
  agencies: structuredClone(AGENCIES) as Row[], jurisdictions: [{ id: "fed", fips_code: "00" }],
  officials: [structuredClone(Y_ROW) as Row, ...officials], entity_connections: [structuredClone(Y_EDGE) as Row, ...edges],
});
const go = (c: ReturnType<typeof client>, s: Sources, apply = true) => runLeadership(c.db, { apply, today: TODAY }, s);
const rowOf = (c: ReturnType<typeof client>, id: string) => c.tables["officials"]?.find((r) => r["id"] === id) as Row;
const edgeOf = (c: ReturnType<typeof client>, id: string) => c.tables["entity_connections"]?.find((r) => r["id"] === id) as Row & { metadata: Row };

// ── the Wikidata pass ───────────────────────────────────────────────────────

test("F: a second run over the same answers issues no update and no insert", async () => {
  const c = client(world(
    [official("o1", "Q1"), official("o2", "Q2"), official("o3", "Q3"), official("n1", null, { source_ids: { congress_nomination_id: "119-1-00" } })],
    [edge("e1", "o1", { ended_at: "2026-12-19" }), edge("e2", "o2"), edge("e3", "o3"), nomEdge("n1", "n1", "2025-03-01", "Deputy Secretary of X", { ended_at: "2026-10-24" })],
  ));
  const s = () => sources(
    { page: { QA: [{ q: "Q1", start: "2025-01-25" }, { q: "Q2", start: "2021-01-20" }, { q: "Q4", name: "New One", start: "2017-01-20", end: "2021-01-20" }] },
      holders: { QA: [{ q: "Q1", start: "2025-01-25" }] } },
    { at: { a: [["Name n1", "2025-03-01", "Deputy Secretary of X", "119-1-00"], ["Fresh Nominee", "2025-04-01", "Under Secretary of X", "119-2-00"]] } });
  const first = await go(c, s());
  assert.ok(c.writes().length > 0);
  assert.deepEqual(first.result.metadata?.["written"], { rows_inserted: 2, rows_updated: 3, edges_inserted: 2, edges_updated: 4, failed: undefined });
  assert.equal(first.result.inserted, 2);
  c.ops.length = 0;
  const second = await go(c, s());
  assert.deepEqual(c.writes(), []);
  assert.deepEqual([second.result.inserted, second.result.updated, second.result.failed], [0, 0, 0]);
  assert.deepEqual([second.plan.rows, second.plan.edges], [[], []]);
});

test("F: one person with two confirmed nominations is written once: a row carries one nomination id, and keeps it", async () => {
  const c = client(world([official("plum", null, { full_name: "Todd Twice", role_title: "DEPUTY", is_active: false, source_ids: { plum_id: "p1" }, metadata: { source: "plum_book" } })], [plumEdge("ep", "plum")]));
  const s = () => sources({}, { at: { a: [
    ["Todd Twice", "2026-08-08", "Secretary of X", "119-2-00"], ["Todd Twice", "2025-03-05", "Deputy Secretary of X", "119-1-00"],
    ["New Twice", "2026-08-08", "Under Secretary of X", "119-4-00"], ["New Twice", "2025-03-05", "an Assistant Secretary of X", "119-3-00"]] } });
  const first = await go(c, s());
  assert.deepEqual([rowOf(c, "plum")["source_ids"], rowOf(c, "plum")["is_active"]], [{ plum_id: "p1", congress_nomination_id: "119-1-00" }, true]);
  assert.deepEqual([first.result.inserted, first.result.updated], [1, 4], "one row in; one adopted and then switched on for its open edge; an edge each");
  assert.deepEqual((c.tables["entity_connections"] ?? []).slice(1).map((e) => e["occurred_at"]), ["2026-08-08", "2026-08-08"], "the later confirmation is the edge");
  c.ops.length = 0;
  const second = await go(c, s());
  assert.deepEqual(c.writes(), []);
  assert.deepEqual([second.result.inserted, second.result.updated], [0, 0]);
});

test("G: the role is the office's name, a former head's dates the office statement's; a deprecated office is not read", async () => {
  const c = client(world([official("o1", "Q1"), official("o2", "Q2")], [edge("e1", "o1"), edge("e2", "o2")]));
  await go(c, sources({
    page: { QA: [{ q: "Q1", start: "2025-01-25" }, { q: "Q2", start: "2021-02-02", end: "2025-01-01" }] },
    offices: { QA: [{ q: "O9", label: "United States Secretary of War", rank: "Deprecated" }, { q: "O1", label: X }] },
    holders: { QA: [{ q: "Q1", start: "2025-09-05", office: "O1" }, { q: "Q1", start: "2025-10-05", office: "O9" }, { q: "Q2", start: "2021-01-22", end: "2025-01-20", office: "O1" }] },
  }));
  const pick = (id: string) => ["role_title", "is_active", "term_start", "term_end"].map((k) => rowOf(c, id)[k]);
  assert.deepEqual(pick("o1"), ["Secretary of X", true, "2025-01-25", null]);
  assert.deepEqual(pick("o2"), ["Secretary of X", false, "2021-01-22", "2025-01-20"]);
  assert.equal(edgeOf(c, "e1")["occurred_at"], "2025-01-25", "a current head's: the earlier of the two statements (cc-461 J)");
});

test("G: Head of <acronym> with no office, and for a person with no statement for it; then the agency's dates", async () => {
  const c = client(world([official("o1", "Q1"), official("o2", "Q2")], [edge("e1", "o1"), edge("e2", "o2", { to_id: "b" })]));
  await go(c, sources({ page: { QA: [{ q: "Q1", start: "1995-01-01" }], QB: [Y_HEAD, { q: "Q2", start: "2019-01-01", end: "2021-01-01" }] }, offices: { QA: [] } }));
  assert.deepEqual(["role_title", "is_active", "term_start", "term_end"].map((k) => rowOf(c, "o1")[k]), ["Head of DOX", false, "1995-01-01", null]);
  assert.deepEqual(["role_title", "is_active", "term_start", "term_end"].map((k) => rowOf(c, "o2")[k]), ["Head of DOY", false, "2019-01-01", "2021-01-01"]);
});

test("G: one person at two agencies is one row, from the statement that is current", async () => {
  const c = client(world([], []));
  await go(c, sources({ page: { QA: [{ q: "Q90", name: "Yara Yes", start: "2026-01-01", end: "2026-06-01" }] } }));
  assert.equal(rowOf(c, "o90")["role_title"], "Secretary of Y");
  assert.equal(rowOf(c, "o90")["is_active"], true);
  assert.equal(c.tables["entity_connections"]?.length, 2, "and an edge each");
});

test("C: a name kept for every language is taken, a bare Q id is replaced, no other stored name is touched, and no name is not written", async () => {
  const c = client(world([official("o1", "Q1", { full_name: "Q1" }), official("o2", "Q2", { full_name: "Stored Spelling" })], [edge("e1", "o1"), edge("e2", "o2")]));
  const { result } = await go(c, sources({ page: { QA: [
    { q: "Q1", name: null, mul: "Charlotte Burrows", start: "2021-01-20" }, { q: "Q2", start: "2019-01-01" }, { q: "Q3", name: null, start: "2018-01-01" },
  ] } }));
  assert.equal(rowOf(c, "o1")["full_name"], "Charlotte Burrows");
  assert.equal(rowOf(c, "o2")["full_name"], "Stored Spelling");
  assert.equal(c.tables["officials"]?.length, 3);
  assert.deepEqual(result.metadata?.["unnamed"], ["DOX Q3"]);
});

test("H: the four ends in order, and an end is never the run's day", async () => {
  const c = client(world(["1", "2", "3", "4", "5"].map((n) => official(`o${n}`, `Q${n}`)), [
    edge("e1", "o1"), edge("e2", "o2"), edge("e3", "o3"), edge("e4", "o4", { ended_at: "2026-12-19" }), edge("e5", "o5"),
  ]));
  await go(c, sources({
    page: { QA: [
      { q: "Q1", start: "2025-01-01", end: "2025-06-01" }, { q: "Q2", start: "2021-01-01", end: "2025-01-01" },
      { q: "Q3", start: "2017-01-01" }, { q: "Q4" }, { q: "Q5" },
    ] },
    holders: { QA: [{ q: "Q1", start: "2025-01-02", end: "2025-05-05" }, { q: "Q8", name: "Next Holder", start: "2020-07-07" }, { q: "Q9", name: "Later", start: "2022-01-01" }] },
  }));
  const ends = (id: string) => { const e = edgeOf(c, id); return [e["ended_at"], e.metadata["end_date"], e.metadata["end_inferred"] ?? null, e.metadata["end_known"] ?? null, e.metadata["is_current"]]; };
  assert.deepEqual(ends("e1"), ["2025-05-05", "2025-05-05", null, null, false], "the office statement's");
  assert.deepEqual(ends("e2"), ["2025-01-01", "2025-01-01", null, null, false], "the agency statement's");
  assert.deepEqual(ends("e3"), ["2020-07-07", "2020-07-07", true, null, false], "the next holder's start, the office page first");
  assert.deepEqual(ends("e4"), ["2026-12-19", null, null, false, false], "unknown: the column keeps the value it has");
  assert.deepEqual(ends("e5"), [TODAY, null, null, false, false], "unknown and open: the column takes the run's day");
  for (const e of c.tables["entity_connections"] ?? []) assert.notEqual((e["metadata"] as Row)["end_date"], TODAY);
});

test("H: with no later holder on the office page, the agency page's next start is the end", async () => {
  const c = client(world([official("o1", "Q1")], [edge("e1", "o1")]));
  await go(c, sources({ page: { QA: [{ q: "Q1", start: "2017-01-01" }, { q: "Q2", start: "2021-03-03", end: "2025-01-01" }] } }));
  assert.equal(edgeOf(c, "e1").metadata["end_date"], "2021-03-03");
  assert.equal(edgeOf(c, "e1").metadata["end_inferred"], true);
});

test("I: is_head is on every P488 edge and on a nomination to the head's title, and on no other", async () => {
  const c = client(world([official("o1", "Q1"), official("n1", null, { source_ids: { congress_nomination_id: "119-1-00" } }), official("n2", null, { source_ids: { congress_nomination_id: "119-2-00" } })],
    [edge("e1", "o1", { ended_at: "2026-12-19" }), nomEdge("n1", "n1", "2025-02-01", "Secretary of X."), nomEdge("n2", "n2", "2025-02-01", "Deputy Secretary of X")]));
  await go(c, sources({}, { at: { a: [["Name n1", "2025-02-01", "Secretary of X.", "119-1-00"], ["Name n2", "2025-02-01", "Deputy Secretary of X", "119-2-00"]] } }));
  assert.equal(edgeOf(c, "e1").metadata["is_head"], true, "one Wikidata no longer states, already ended");
  assert.equal(edgeOf(c, "e1").metadata["end_known"], false);
  assert.equal(edgeOf(c, "n1").metadata["is_head"], true);
  assert.equal("is_head" in edgeOf(c, "n2").metadata, false);
});

test("F2 and L: a withdrawn statement's row goes inactive with its role and dates untouched, and its open edge ends unknown", async () => {
  const c = client(world(
    [official("o1", "Q1", { term_start: "2013-06-26" }), official("law", "Q7", { full_name: "Judiciary Act of 1789", role_title: "Deputy Head of DOX" })],
    [edge("e1", "o1", {}, { wikidata_source: "Q1" }), edge("e7", "law", {}, { position_property: "P457" })]));
  const law = structuredClone([rowOf(c, "law"), edgeOf(c, "e7")]);
  await go(c, sources({ page: { QA: [{ q: "Q1", rank: "Deprecated" }] } }));
  assert.deepEqual(["role_title", "is_active", "term_start"].map((k) => rowOf(c, "o1")[k]), ["Head of DOX", false, "2013-06-26"]);
  const e = edgeOf(c, "e1");
  assert.deepEqual([e["ended_at"], e.metadata["end_date"], e.metadata["end_known"], e.metadata["is_current"]], [TODAY, null, false, false]);
  assert.deepEqual([rowOf(c, "law"), edgeOf(c, "e7")], law, "N: the statute's row and edge are not written");
});

// ── cc-470 G: a former head the agency's page no longer names ───────────────

/** Unread at DOX: a row and edge as the sweep left them, and what the office's page says of the person. */
const unreadHead = (office: Person[], over: Row = {}, edgeOver: Row = {}) => {
  const c = client(world([official("o1", "Q1", { is_active: false, ...over })],
    [edge("e1", "o1", { ended_at: "2026-11-21", ...edgeOver }, { wikidata_source: "Q1", is_current: false, is_head: true, end_known: false })]));
  const s = () => sources({ page: { QA: [{ q: "Q1", rank: "Deprecated" }] }, holders: { QA: office } });
  return { c, s, stored: () => structuredClone([rowOf(c, "o1"), edgeOf(c, "e1")]) };
};
const SERVED: Person = { q: "Q1", start: "2013-06-26", end: "2017-01-20" };
/** What the run before cc-470 left: neither the row nor the edge written. */
const untouched = async (office: Person[]) => {
  const { c, s, stored } = unreadHead(office), before = stored();
  await go(c, s());
  return [JSON.stringify(stored()) === JSON.stringify(before), c.writes().length];
};

test("cc-470 G: an unread row whose person holds an ended office statement takes its title and dates, its edge the end; a second run writes nothing", async () => {
  const { c, s } = unreadHead([SERVED]);
  await go(c, s());
  assert.deepEqual(["role_title", "is_active", "term_start", "term_end"].map((k) => rowOf(c, "o1")[k]), ["Secretary of X", false, "2013-06-26", "2017-01-20"]);
  const e = edgeOf(c, "e1");
  assert.deepEqual([e["occurred_at"], e["ended_at"]], ["2013-06-26", "2017-01-20"]);
  assert.deepEqual(e.metadata, { start_date: "2013-06-26", end_date: "2017-01-20", position_title: "Secretary of X", position_property: "P488", is_current: false, is_head: true, wikidata_source: "Q1" });
  c.ops.length = 0;
  await go(c, s());
  assert.deepEqual(c.writes(), []);
});

test("cc-470 G: one still open when the statement goes is ended on the office's day, not the run's, and goes inactive", async () => {
  const { c, s } = unreadHead([SERVED], { is_active: true }, { ended_at: null });
  const { plan } = await go(c, s());
  assert.deepEqual([rowOf(c, "o1")["is_active"], edgeOf(c, "e1")["ended_at"], edgeOf(c, "e1")["strength"]], [false, "2017-01-20", 0.5]);
  assert.deepEqual(plan.edges.map((w) => w.why), ["Wikidata no longer states it; end: office statement"]);
});

test("cc-470 G: a deprecated, open or absent office statement, or one ending after the run's day, changes no byte", async () => {
  for (const office of [[{ ...SERVED, rank: "Deprecated" }], [{ q: "Q1", start: "2013-06-26" }], [], [{ ...SERVED, end: "2027-01-01" }], [{ ...SERVED, q: "Q2" }],
    [SERVED, { q: "Q1", start: "2025-02-01" }]] as Person[][]) {
    assert.deepEqual(await untouched(office), [true, 0], JSON.stringify(office));
  }
  const served = await (async () => { const { c, s } = unreadHead([{ ...SERVED, end: TODAY }]); await go(c, s()); return rowOf(c, "o1")["term_end"]; })();
  assert.equal(served, TODAY, "an end on the run's day is an end");
});

test("cc-470 G: a person read at another agency this run is not touched by it, and a row of another source keeps its values", async () => {
  const c = client(world([official("o1", "Q1", { is_active: true }), official("p1", "Q3", { metadata: { source: "plum_book" } })],
    [edge("e1", "o1", {}, { wikidata_source: "Q1" }), edge("e3", "p1", { ended_at: "2026-11-21" }, { wikidata_source: "Q3" })]));
  const mine = { q: "Q1", start: "2026-01-01" };
  await go(c, sources({ page: { QA: [], QB: [Y_HEAD, mine] }, holders: { QA: [SERVED, { ...SERVED, q: "Q3" }], QB: [{ ...Y_HEAD, office: "O2" }, { ...mine, office: "O2" }] } }));
  assert.deepEqual(["role_title", "is_active", "term_start", "term_end"].map((k) => rowOf(c, "o1")[k]), ["Secretary of Y", true, "2026-01-01", null], "the row is the other agency's");
  assert.deepEqual([edgeOf(c, "e1")["ended_at"], edgeOf(c, "e1").metadata["end_known"]], [TODAY, false], "the edge ends as it did before");
  assert.deepEqual([rowOf(c, "p1")["role_title"], edgeOf(c, "e3")["ended_at"], edgeOf(c, "e3").metadata["end_known"]], ["Head of DOX", "2026-11-21", false]);
});

test("cc-470 G: unread at two agencies, the row takes the newer office's; is_active is never written true", async () => {
  const c = client(world([official("o1", "Q1", { is_active: false })],
    [edge("e1", "o1", {}, { wikidata_source: "Q1" }), edge("e2", "o1", { to_id: "b" }, { wikidata_source: "Q1" })]));
  await go(c, sources({ page: { QA: [] }, holders: { QA: [SERVED], QB: [{ ...Y_HEAD, office: "O2" }, { q: "Q1", start: "2009-01-01", end: "2011-01-01", office: "O2" }] } }));
  assert.deepEqual(["role_title", "is_active", "term_start", "term_end"].map((k) => rowOf(c, "o1")[k]), ["Secretary of X", false, "2013-06-26", "2017-01-20"]);
  assert.deepEqual([edgeOf(c, "e1")["ended_at"], edgeOf(c, "e2")["ended_at"], edgeOf(c, "e2").metadata["position_title"]], ["2017-01-20", "2011-01-01", "Secretary of Y"]);
  assert.deepEqual(c.writes().filter((o) => o.table === "officials" && o.values?.["is_active"] === true), []);
});

test("cc-470 D: a P457 statement in Wikidata's answer plans no row and no edge, for a law stored or not", async () => {
  const laws: Person[] = [{ q: "Q7", prop: "P457", name: "Judiciary Act of 1789", start: "2025-01-01" }, { q: "Q8", prop: "P457", name: "Banking Act of 1933" }];
  const c = client(world([official("law", "Q7", { full_name: "Judiciary Act of 1789", role_title: "Deputy Head of DOX" })], [edge("e7", "law", {}, { position_property: "P457" })]));
  const { plan } = await go(c, sources({ page: { QA: laws }, holders: { QA: laws } }));
  assert.deepEqual([plan.rows, plan.edges, c.writes()], [[], [], []]);
  assert.equal(plan.heads.find((h) => h.agency === "DOX")?.judged, null);
});

test("L: the Wikidata pass's reads for the sweep name its own source and P488, and no confirmation ends by it", async () => {
  const c = client(world([official("o1", "Q1"), official("n1", null)],
    [edge("e1", "o1"), nomEdge("n1", "n1", "2025-02-01", "Deputy Secretary of X")]));
  const before = structuredClone(edgeOf(c, "n1"));
  await go(c, sources({ page: { QA: [{ q: "Q1", start: "2025-01-01" }] }, holders: { QA: [{ q: "Q1", start: "2025-01-01" }] } }));
  assert.deepEqual(edgeOf(c, "n1"), before);
  const sweep = c.ops.filter((o) => o.kind === "read" && o.filters.some((f) => f.includes("position_property")));
  assert.deepEqual(sweep.map((o) => o.filters.slice(0, 5)), [
    ["evidence_source=wikidata", "connection_type=appointment", "from_type=official", "to_type=agency", "metadata->>position_property=P488"]]);
  assert.deepEqual(c.writes().filter((o) => o.filters.includes("id=n1")), []);
});

test("L: the nominations pass ends no Wikidata edge: the head stays open beside the nominees", async () => {
  const c = client(world([official("o1", "Q1")], [edge("e1", "o1")]));
  await go(c, sources({ page: { QA: [{ q: "Q1", start: "2025-01-01" }] }, holders: { QA: [{ q: "Q1", start: "2025-01-01" }] } },
    { at: { a: [["Some Nominee", "2025-06-01", "Deputy Secretary of X"]] } }));
  assert.equal(edgeOf(c, "e1")["ended_at"], null);
  assert.equal(edgeOf(c, "e1").metadata["is_current"], true);
});

test("one edge a pair: another source's is taken only to open it for the head, and a confirmation's never", async () => {
  const s = (end?: string) => sources({ page: { QA: [{ q: "Q1", start: "2025-01-01", ...(end ? { end } : {}) }] }, holders: { QA: [{ q: "Q1", start: "2025-01-01", ...(end ? { end } : {}) }] } });
  const run = async (source: string, end?: string) => {
    const c = client(world([official("o1", "Q1")], [edge("e1", "o1", { evidence_source: source }, { position_property: source })]));
    const { result } = await go(c, s(end));
    return [edgeOf(c, "e1")["evidence_source"], edgeOf(c, "e1")["ended_at"], (result.metadata?.["held_by_other_source"] as string[]).length];
  };
  assert.deepEqual(await run("plum_book"), ["wikidata", null, 0]);
  assert.deepEqual(await run("plum_book", "2026-01-01"), ["plum_book", null, 1]);
  assert.deepEqual(await run("congress_nominations"), ["congress_nominations", null, 1]);
});

// ── the nominations pass ────────────────────────────────────────────────────

const nominee = (id: string) => official(id, null, { source_ids: { congress_nomination_id: `119-${id}-00` } });

test("J: a confirmed nominee's edge an earlier sweep closed reopens", async () => {
  const c = client(world([nominee("n1")], [nomEdge("n1", "n1", "2025-03-01", "Deputy Secretary of X", { ended_at: "2026-10-24" })]));
  const { plan } = await go(c, sources({}, { at: { a: [["Name n1", "2025-03-01", "Deputy Secretary of X", "119-n1-00"]] } }));
  const e = edgeOf(c, "n1");
  assert.deepEqual([e["ended_at"], e.metadata["end_date"], e.metadata["is_current"]], [null, null, true]);
  assert.deepEqual((plan.counts["edges"] as Record<string, unknown>)["nominations"], { open: 0, end: 0, reopen: 1, restate: 0 });
});

test("K: a later confirmation of another person to the head's title ends the earlier one on its day, and its own nominee row", async () => {
  const c = client(world([nominee("n1"), nominee("n2"), official("n3", null, { source_ids: { congress_nomination_id: "119-n3-00" }, metadata: { source: "plum_book" } })], [
    nomEdge("n1", "n1", "2025-01-25", "Secretary of X"), nomEdge("n2", "n2", "2026-03-23", "Secretary of X"), nomEdge("n3", "n3", "2025-06-01", "Secretary of X.")]));
  const s = () => sources({}, { at: { a: [["Name n1", "2025-01-25", "Secretary of X", "119-n1-00"], ["Second Person", "2026-03-23", "Secretary of X", "119-n2-00"], ["Third Woman", "2025-06-01", "Secretary of X.", "119-n3-00"]] } });
  const { result } = await go(c, s());
  const ends = (id: string) => { const e = edgeOf(c, id); return [e["ended_at"], e.metadata["end_date"], e.metadata["is_current"]]; };
  assert.deepEqual(ends("n1"), ["2025-06-01", "2025-06-01", false], "the next confirmation's day, not the last's");
  assert.deepEqual(ends("n3"), ["2026-03-23", "2026-03-23", false]);
  assert.deepEqual(ends("n2"), [null, null, true]);
  assert.deepEqual(["n1", "n2", "n3"].map((id) => rowOf(c, id)["is_active"]), [false, true, false], "a PLUM row that carries the nomination goes with its edge (cc-469 H)");
  assert.equal((result.metadata?.["ended_by_confirmation"] as string[]).length, 2);
  c.ops.length = 0;
  await go(c, s());
  assert.deepEqual(c.writes(), [], "and the second run writes nothing");
});

test("K: a confirmation of an earlier Congress, stored and no longer fetched, still ends", async () => {
  const c = client(world([nominee("n1")], [nomEdge("n1", "n1", "2025-01-25", "Secretary of X")]));
  await go(c, sources({}, { at: { a: [["Second Person", "2027-03-23", "Secretary of X", "120-1-00"]] } }));
  assert.equal(edgeOf(c, "n1")["ended_at"], "2027-03-23");
});

test("K: two members under one title that is not the head's both stay open, and so do two rows of one person", async () => {
  const c = client(world([nominee("n1"), nominee("n2"), nominee("n3"), nominee("n4")], []));
  await go(c, sources({}, { at: { a: [
    ["Member One", "2025-02-01", "a Member of the Board of X", "119-n1-00"], ["Member Two", "2026-02-01", "a Member of the Board of X", "119-n2-00"],
    ["Kevin Warsh", "2025-02-01", "Secretary of X", "119-n3-00"], ["KEVIN WARSH", "2026-02-01", "Secretary of X", "119-n4-00"]] } }));
  assert.deepEqual((c.tables["entity_connections"] ?? []).map((e) => e["ended_at"]), [null, null, null, null, null]);
});

test("K: a nominee's row stays active while another confirmed post of theirs is open", async () => {
  const c = client(world([nominee("n1")], [nomEdge("n1", "n1", "2025-01-25", "Secretary of X"), nomEdge("n9", "n1", "2025-08-01", "Deputy Secretary of Y", { to_id: "b" })]));
  await go(c, sources({}, { at: { a: [["Name n1", "2025-01-25", "Secretary of X", "119-n1-00"], ["Second Person", "2026-03-23", "Secretary of X", "119-7-00"]] } }));
  assert.equal(edgeOf(c, "n1")["ended_at"], "2026-03-23");
  assert.equal(rowOf(c, "n1")["is_active"], true);
});

test("M: a paging error ends nobody and says so, and leaves an end an earlier run gave", async () => {
  const c = client(world([nominee("n1"), nominee("n2"), nominee("n3")], [
    nomEdge("n1", "n1", "2025-01-25", "Secretary of X"),
    nomEdge("n3", "n3", "2025-01-02", "Secretary of X", { ended_at: "2025-01-25" }, { is_current: false, end_date: "2025-01-25", is_head: true })]));
  const { result } = await go(c, sources({}, { stopped: "HTTP 500 at offset 250", at: { a: [
    ["Name n1", "2025-01-25", "Secretary of X", "119-n1-00"], ["Second Person", "2026-03-23", "Secretary of X", "119-n2-00"], ["Name Third", "2025-01-02", "Secretary of X", "119-n3-00"]] } }));
  assert.equal(edgeOf(c, "n1")["ended_at"], null);
  assert.equal(edgeOf(c, "n3")["ended_at"], "2025-01-25");
  assert.equal(c.tables["entity_connections"]?.length, 4, "the nominee read is written");
  const said = result.metadata?.["congress_nominations"] as Row;
  assert.deepEqual([said["complete"], said["stopped"], said["later_confirmations_applied"]], [false, "HTTP 500 at offset 250", false]);
});

// ── the fetch (cc-461) ──────────────────────────────────────────────────────

const agencyRows = AGENCIES as unknown as Parameters<typeof fetchConfirmed>[0];
const listed = (number: number, over: Row = {}): Row => ({
  congress: 119, number, partNumber: "00", receivedDate: "2025-02-01", nominationType: { isCivilian: true }, organization: "Department of X",
  description: `Person ${number}, of Ohio, to be Deputy Secretary of X, vice Somebody.`, latestAction: { text: "Confirmed by the Senate", actionDate: "2025-03-01" }, ...over,
});
const full = (from: number, over: Row = {}) => Array.from({ length: 250 }, (_, i) => listed(from + i, over));

/** Congress.gov, answering each Congress's pages in order; what it was asked is kept without the key. */
async function fetched(lists: Record<number, Array<Row[] | (() => never) | number>>, today = TODAY, count?: number, agencies = agencyRows) {
  const asked: string[] = [];
  const get = (async (url: string) => {
    const [, congress, offset] = /nomination\/(\d+)\?.*offset=(\d+)/.exec(url) ?? [];
    asked.push(`${congress}@${offset}`);
    const page = lists[Number(congress)]?.[Number(offset) / 250] ?? [];
    if (typeof page === "function") page();
    if (typeof page === "number") return { ok: false, status: page, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ nominations: page, ...(count === undefined ? {} : { pagination: { count } }) }) };
  }) as unknown as Parameters<typeof fetchConfirmed>[3];
  const got = await fetchConfirmed(agencies, "secret", today, get, async () => undefined);
  return { ...got, asked, ids: [...got.byAgency.values()].flat().map((n) => n.nominationId) };
}

test("M: fetchConfirmed says why the paging stopped, keeps the pages read, and never prints the key", async () => {
  const bad = await fetched({ 119: [full(0), 500] });
  assert.deepEqual([bad.stopped, bad.scanned, bad.byAgency.get("a")?.length], ["HTTP 500 at offset 250 of Congress 119", 250, 250]);
  const threw = await fetched({ 119: [full(0), () => { throw new TypeError("fetch failed"); }] });
  assert.equal(threw.stopped, "TypeError at offset 250 of Congress 119");
  assert.equal(threw.byAgency.get("a")?.length, 250);
  assert.equal((await fetched({ 119: [full(0), []] })).stopped, null);
});

test("cc-461 A: the Congress is in the path, a full page asks for the next, and a short page or the count ends it", async () => {
  const short = await fetched({ 119: [full(0), [listed(900)]] });
  assert.deepEqual([short.asked, short.scanned, short.stopped], [["119@0", "119@250"], 251, null]);
  const counted = await fetched({ 119: [full(0), full(250)] }, TODAY, 500);
  assert.deepEqual([counted.asked, counted.scanned, counted.listed], [["119@0", "119@250"], 500, 500], "a full last page asks for no third");
});

test("cc-461 A: a page received wholly in 2024 does not stop the paging", async () => {
  const got = await fetched({ 119: [full(0, { receivedDate: "2024-06-01" }), [listed(900)]] });
  assert.deepEqual(got.asked, ["119@0", "119@250"]);
  assert.ok(got.ids.includes("119-900-00"));
});

test("cc-461 A: a nomination listed twice is read once and counted", async () => {
  const got = await fetched({ 119: [full(0), [listed(249), listed(900)]] });
  assert.deepEqual([got.scanned, got.ids.length, got.dropped.repeated], [252, 251, 1]);
});

test("cc-461 B: the Congress sitting on a day", () => {
  const days = ["2025-01-02", "2025-01-03", "2026-12-23", "2027-01-02", "2027-01-03", "2029-01-03"];
  assert.deepEqual(days.map(congressOn), [118, 119, 119, 119, 120, 121]);
});

test("cc-461 B: a Congress's first 60 days read the one before it too, and either list stopping is incomplete", async () => {
  const lists = { 119: [[listed(1)]], 120: [[listed(1, { congress: 120 })]] };
  const january = await fetched(lists, "2027-01-09");
  assert.deepEqual([january.asked, january.ids], [["120@0", "119@0"], ["120-1-00", "119-1-00"]]);
  assert.deepEqual([(await fetched(lists, "2027-03-03")).congresses, (await fetched(lists, "2027-03-04")).congresses], [[120, 119], [120]]);
  assert.deepEqual((await fetched(lists, "2027-03-10")).asked, ["120@0"]);
  assert.equal((await fetched({ ...lists, 119: [500] }, "2027-01-09")).stopped, "HTTP 500 at offset 0 of Congress 119");
  assert.equal((await fetched({ ...lists, 120: [500] }, "2027-01-09")).stopped, "HTTP 500 at offset 0 of Congress 120");
});

test("cc-461 C: the id is made of the item's own Congress; one with none, or another's, is counted and not read", async () => {
  const got = await fetched({ 119: [[listed(11, { partNumber: "10" }), listed(12, { congress: 118 }), listed(13, { congress: undefined }), listed(14, { partNumber: undefined })]] });
  assert.deepEqual([got.ids, got.dropped.foreign_congress], [["119-11-10", "119-14-00"], 2]);
});

test("cc-461 C: the 120th's PN11 is not resolved onto the 119th's row", async () => {
  const c = client(world([nominee("n1")], []));
  rowOf(c, "n1")["source_ids"] = { congress_nomination_id: "119-11-10" };
  const s = sources({});
  s.confirmed = async (agencies, today) => {
    const page = [listed(11, { congress: 120, partNumber: "10", description: "Someone Else, of Iowa, to be Deputy Secretary of X." }), listed(11, { congress: 120 })];
    return fetchConfirmed(agencies, "k", today, (async () => ({ ok: true, status: 200, json: async () => ({ nominations: page }) })) as unknown as Parameters<typeof fetchConfirmed>[3], async () => undefined);
  };
  await runLeadership(c.db, { apply: true, today: "2027-06-01" }, s);
  assert.deepEqual(rowOf(c, "n1")["source_ids"], { congress_nomination_id: "119-11-10" });
  assert.deepEqual(c.tables["officials"]?.slice(2).map((r) => (r["source_ids"] as Row)["congress_nomination_id"]), ["120-11-10", "120-11-00"]);
});

test("cc-461 D: every description the parser used to miss parses, to a name with no comma", () => {
  const missed = JSON.parse(readFileSync(join(__dirname, "unparsed-descriptions.fixture.json"), "utf8")) as string[];
  assert.equal(missed.length, 17);
  const names = missed.map((d) => parseNomineeDescription(d)?.name ?? d);
  assert.deepEqual(names.filter((n) => n.includes(",")), []);
  assert.ok(names.includes("Robert F. Kennedy Jr."));
  assert.deepEqual(parseNomineeDescription("A B III, of Ohio, to be Under Secretary of X, vice C D, Jr., resigned."), { name: "A B III", positionTitle: "Under Secretary of X" });
});

test("cc-461 D: a title loses its trailing full stop, and the plain description reads as before", () => {
  assert.deepEqual(parseNomineeDescription("Linda McMahon, of Connecticut, to be Secretary of Education."), { name: "Linda McMahon", positionTitle: "Secretary of Education" });
  assert.deepEqual(parseNomineeDescription("Person 1, of Ohio, to be Deputy Secretary of X, vice Somebody."), { name: "Person 1", positionTitle: "Deputy Secretary of X" });
  assert.equal(parseNomineeDescription("The following named officers for appointment"), null);
});

test("cc-461 D: a stored role that is its edge's title plus a full stop loses it, on this pass's own rows only", async () => {
  const row = (id: string, role: string, source: string) => official(id, null, { role_title: role, source_ids: { congress_nomination_id: `119-${id}-00` }, metadata: { source } });
  const c = client(world(
    [row("n1", "Under Secretary of X.", "congress_nominations"), row("n2", "Deputy Secretary of X.", "plum_book"), row("n3", "Another Post.", "congress_nominations")],
    [nomEdge("n1", "n1", "2025-02-01", "Under Secretary of X."), nomEdge("n2", "n2", "2025-02-01", "Deputy Secretary of X."), nomEdge("n3", "n3", "2025-02-01", "Chief of X.")]));
  const s = () => sources({}, { at: { a: [["Name n1", "2025-02-01", "Under Secretary of X", "119-n1-00"], ["Name n2", "2025-02-01", "Deputy Secretary of X", "119-n2-00"], ["Name n3", "2025-02-01", "Chief of X", "119-n3-00"]] } });
  await go(c, s());
  assert.deepEqual(["n1", "n2", "n3"].map((id) => rowOf(c, id)["role_title"]), ["Under Secretary of X", "Deputy Secretary of X.", "Another Post."]);
  assert.deepEqual(["n1", "n2", "n3"].map((id) => edgeOf(c, id).metadata["position_title"]), ["Under Secretary of X", "Deputy Secretary of X", "Chief of X"]);
  c.ops.length = 0;
  await go(c, s());
  assert.deepEqual(c.writes(), []);
});

test("cc-461 D: a row that loses its full stop and its post in one run is written once", async () => {
  const c = client(world([nominee("n1")], [nomEdge("n1", "n1", "2025-01-25", "Secretary of X.")]));
  rowOf(c, "n1")["role_title"] = "Secretary of X.";
  await go(c, sources({}, { at: { a: [["Name n1", "2025-01-25", "Secretary of X", "119-n1-00"], ["Second Person", "2026-03-23", "Secretary of X", "119-7-00"]] } }));
  assert.deepEqual(["role_title", "is_active"].map((k) => rowOf(c, "n1")[k]), ["Secretary of X", false]);
  assert.equal(c.ops.filter((o) => o.kind === "update" && o.filters.includes("id=n1") && o.table === "officials").length, 1);
});

// ── cc-464: how an organization is matched, and what is left out ────────────

const agencyNamed = (id: string, name: string, acronym: string | null = null, short_name: string | null = null) => ({ id, name, acronym, short_name, wikidata_id: `Q${id}` });
/** Which agency each organization's one confirmation went to, null for none, with what the fetch says of the rest. */
async function matched(agencies: ReturnType<typeof agencyNamed>[], organizations: string[]) {
  const got = await fetched({ 119: [organizations.map((organization, i) => listed(i, { organization }))] }, TODAY, undefined, agencies);
  const to = new Map([...got.byAgency].flatMap(([id, list]) => list.map((n) => [n.nominationId, id])));
  return { ...got, to: organizations.map((_, i) => to.get(`119-${i}-00`) ?? null) };
}

test("cc-464 A: a leading U.S. or United States is not part of an agency's name, on either side", async () => {
  const ours = [agencyNamed("ag", "U.S. Department of Agriculture", "USDA"), agencyNamed("ps", "U.S. Postal Service", "USPS"), agencyNamed("x", "Department of X", "DOX", "United States X Dept.")];
  const got = await matched(ours, ["Department of Agriculture", "United States Postal Service", "U.S. Department of Agriculture", "US Department of X", "X Dept.", "Department of Agriculture Museum", "Used Cars Board"]);
  assert.deepEqual(got.to, ["ag", "ps", "ag", "x", "x", null, null]);
  assert.deepEqual([got.dropped.not_our_agency, got.dropped.ambiguous_agency], [2, 0]);
});

test("cc-464 A: an organization the stripped form gives to two agencies goes to neither, and is counted", async () => {
  const ours = [agencyNamed("a1", "U.S. Mint", null), agencyNamed("a2", "Mint", null), agencyNamed("x", "Department of X", "MNT"), agencyNamed("y", "MNT", null)];
  const got = await matched(ours, ["Mint", "U.S. Mint", "MNT", "Department of X"]);
  assert.deepEqual(got.to, [null, null, null, "x"]);
  assert.deepEqual([got.dropped.not_our_agency, got.dropped.ambiguous_agency], [0, 3]);
  assert.deepEqual(got.unmatched.find((u) => u.organization === "Mint"), { organization: "Mint", confirmed: 1, could_be: ["U.S. Mint", "Mint"] });
});

test("cc-464 A: an acronym is compared as it is, and a name that is also its own agency's acronym is one agency", async () => {
  const got = await matched([agencyNamed("m", "Global Media Agency", "US AGM"), agencyNamed("c", "CNCS", "CNCS")], ["US AGM", "AGM", "CNCS"]);
  assert.deepEqual(got.to, ["m", null, "c"]);
});

const CFPB_NAME = "Bureau of Consumer Financial Protection";

test("cc-470 E: Congress.gov's name for the CFPB is read as the CFPB, and no name like it is", async () => {
  const ours = [agencyNamed("cf", "Consumer Financial Protection Bureau", "CFPB"), agencyNamed("cp", "Consumer Product Safety Commission", "CPSC")];
  const got = await matched(ours, [CFPB_NAME, CFPB_NAME, "Consumer Financial Protection Bureau", "CFPB", "Bureau of Consumer Protection", `${CFPB_NAME} Board`]);
  assert.deepEqual(got.to, ["cf", "cf", "cf", "cf", null, null]);
  assert.deepEqual(got.aliases, [{ organization: CFPB_NAME, agency: "CFPB", confirmed: 2 }], "the two others matched by name and by acronym");
  assert.deepEqual(got.unmatched.map((u) => u.organization).sort(), [`${CFPB_NAME} Board`, "Bureau of Consumer Protection"].sort());
});

test("cc-470 E: a name that already matches an agency is not looked up in the aliases, and an alias with no agency of that acronym matches none", async () => {
  const both = await matched([agencyNamed("own", CFPB_NAME, "BCFP"), agencyNamed("cf", "Another Bureau", "CFPB")], [CFPB_NAME]);
  assert.deepEqual([both.to, both.aliases], [["own"], []]);
  const none = await matched([agencyNamed("cp", "Consumer Product Safety Commission", "CPSC")], [CFPB_NAME]);
  assert.deepEqual([none.to, none.aliases, none.dropped.not_our_agency], [[null], [], 1]);
  const two = await matched([agencyNamed("a", "One Bureau", "CFPB"), agencyNamed("b", "Two Bureau", "CFPB")], [CFPB_NAME]);
  assert.deepEqual([two.to, two.aliases, two.dropped.ambiguous_agency], [[null], [], 1]);
});

test("cc-470 E: the plan and the log row print each alias used", async () => {
  const c = client(world([], [])), used = [{ organization: CFPB_NAME, agency: "CFPB", confirmed: 1 }];
  const { plan, result } = await go(c, sources({}, { aliases: used }), false);
  assert.deepEqual([plan.aliases_used, (result.metadata?.["congress_nominations"] as Row)["aliases_used"]], [used, used]);
});

test("cc-464 B: a privileged nomination is read like any other, and no count is kept of them", async () => {
  const got = await fetched({ 119: [[listed(1, { isPrivileged: true }), listed(2)]] });
  assert.deepEqual(got.ids, ["119-1-00", "119-2-00"]);
  assert.equal("privileged" in got.dropped, false);
});

test("cc-464 C: a title ending in a comma, a full stop or both reads without them, a term's own comma too", () => {
  const title = (post: string) => parseNomineeDescription(`A B, of Ohio, to be ${post}`)?.positionTitle;
  const bare = "Commissioner of Labor Statistics, Department of Labor";
  for (const end of ["", ",", ".", ",.", ".,", ", for a term of four years, vice Erika McEntarfer.", ", for a term of four years.", ", vice Erika McEntarfer."]) assert.equal(title(bare + end), bare, JSON.stringify(end));
});

test("cc-464 C: a stored role that is its edge's title plus a comma is restated once, and no other role is", async () => {
  const row = (id: string, role: string, source = "congress_nominations") => official(id, null, { role_title: role, source_ids: { congress_nomination_id: `119-${id}-00` }, metadata: { source } });
  const c = client(world(
    [row("n1", "Member of X, X Board,"), row("n2", "Member of X, X Board,", "plum_book"), row("n3", "Another Post,"), row("n4", "Member of X, X Board,.")],
    ["n1", "n2", "n3", "n4"].map((id) => nomEdge(id, id, "2025-02-01", "Member of X, X Board,"))));
  const s = () => sources({}, { at: { a: ["n1", "n2", "n3", "n4"].map((id): [string, string, string, string] => [`Name ${id}`, "2025-02-01", "Member of X, X Board", `119-${id}-00`]) } });
  await go(c, s());
  assert.deepEqual(["n1", "n2", "n3", "n4"].map((id) => rowOf(c, id)["role_title"]), ["Member of X, X Board", "Member of X, X Board,", "Another Post,", "Member of X, X Board"]);
  assert.equal(edgeOf(c, "n1").metadata["position_title"], "Member of X, X Board");
  assert.equal(c.ops.filter((o) => o.kind === "update" && o.table === "officials" && o.filters.includes("id=n1")).length, 1);
  c.ops.length = 0;
  await go(c, s());
  assert.deepEqual(c.writes(), [], "and the second run writes nothing");
});

test("cc-464 D: the plan lists each organization not matched with its confirmations, the log row how many there are", async () => {
  const c = client(world([], []));
  const s = sources({});
  const page = [listed(1, { organization: "The Judiciary" }), listed(2), listed(3, { organization: "Amtrak Board of Directors" }), listed(4, { organization: "The Judiciary" }),
    listed(5, { organization: "Air Force", nominationType: { isMilitary: true } }), listed(6, { organization: "Tax Court", latestAction: { text: "Placed on the calendar" } }), listed(7, { organization: undefined })];
  s.confirmed = (agencies, today) => fetchConfirmed(agencies, "k", today, (async () => ({ ok: true, status: 200, json: async () => ({ nominations: page }) })) as unknown as Parameters<typeof fetchConfirmed>[3], async () => undefined);
  const { plan, result } = await go(c, s, false);
  assert.deepEqual(plan.unmatched_organizations, [
    { organization: "The Judiciary", confirmed: 2, could_be: [] }, { organization: "(none named)", confirmed: 1, could_be: [] }, { organization: "Amtrak Board of Directors", confirmed: 1, could_be: [] }]);
  const said = result.metadata?.["congress_nominations"] as Row;
  assert.deepEqual([said["unmatched_organizations"], (said["left_out"] as Row)["not_our_agency"]], [3, 4]);
});

test("M: an agency Wikidata did not answer for is not written, and the others are", async () => {
  const c = client(world([official("o1", "Q1"), nominee("n1")], [edge("e1", "o1"), nomEdge("n1", "n1", "2025-01-25", "Secretary of X", { ended_at: "2026-10-24" })]));
  rowOf(c, "o90")["role_title"] = "Head of DOY";
  const { result } = await go(c, sources({}, { at: { a: [["Name n1", "2025-01-25", "Secretary of X", "119-n1-00"]] } }, ["QA"]));
  assert.deepEqual(c.writes().map((o) => o.filters), [["id=o90"]]);
  assert.deepEqual([result.failed, result.metadata?.["agencies_failed"]], [1, ["DOX"]]);
});

test("M: Wikidata answering with no statement at any agency decides nothing", async () => {
  const c = client(world([official("o1", "Q1")], [edge("e1", "o1")]));
  await assert.rejects(go(c, sources({ page: { QB: [] } })), /no page at any of 2 agencies/);
  assert.deepEqual(c.writes(), []);
});

test("M: the asker asks twice, then one by one, and gives up after three agencies in a row", async () => {
  const seen: string[] = [];
  const down = new WikidataAsker(async (q) => { seen.push(q); throw new Error("502"); }, async () => undefined);
  await down.askBatches("page", ["Q1", "Q2", "Q3", "Q4", "Q5"], (a) => a.join(","));
  assert.deepEqual(seen, ["Q1,Q2,Q3,Q4,Q5", "Q1,Q2,Q3,Q4,Q5", "Q1", "Q1", "Q2", "Q2", "Q3", "Q3"]);
  assert.deepEqual(down.skipped.map((s) => s.agency), ["Q1", "Q2", "Q3", "Q4", "Q5"]);
  const one = new WikidataAsker(async (q) => { if (q.includes("Q2")) throw new Error("502"); return []; }, async () => undefined);
  await one.askBatches("page", ["Q1", "Q2", "Q3"], (a) => a.join(","));
  assert.deepEqual([one.skipped.map((s) => s.agency), one.requests.map((r) => r.agencies)], [["Q2"], [["Q1"], ["Q3"]]]);
});

// ── whose row, and since when (cc-461) ──────────────────────────────────────

const named = (id: string, source: string | null, over: Row = {}): Row =>
  official(id, null, { full_name: "Same Name", role_title: "Some Post", metadata: source === null ? {} : { source }, ...over });
const SAME = (id = "119-7-00"): Sources => sources({}, { at: { a: [["Same Name", "2025-03-01", "Deputy Secretary of X", id]] } });
const nominationOf = (c: ReturnType<typeof client>, id: string) => (rowOf(c, id)["source_ids"] as Row)["congress_nomination_id"] ?? null;

test("cc-461 F: a state legislator's or a candidate's row of the same name is not taken: a row is inserted", async () => {
  for (const [source, role] of [[null, "State Senator"], ["fec_bulk_cn", "Candidate for Representative"]] as const) {
    const c = client(world([named("s1", source, { role_title: role, is_active: false })], []));
    const before = structuredClone(rowOf(c, "s1"));
    const { result } = await go(c, SAME());
    assert.deepEqual(rowOf(c, "s1"), before, role);
    assert.deepEqual([result.inserted, c.tables["officials"]?.length], [1, 3]);
    c.ops.length = 0;
    await go(c, SAME());
    assert.deepEqual(c.writes(), [], "and the second run writes nothing");
  }
});

test("cc-461 F: a PLUM row appointed at the agency is taken; one appointed at another agency is not", async () => {
  const here = client(world([named("p1", "plum_book")], [plumEdge("e1", "p1", { ended_at: "2026-01-01" })]));
  await go(here, SAME());
  assert.equal(nominationOf(here, "p1"), "119-7-00", "an ended edge counts: they served there");
  assert.equal(edgeOf(here, "e1")["evidence_source"], "congress_nominations");
  const there = client(world([named("p1", "plum_book")], [plumEdge("e1", "p1", { to_id: "b" })]));
  await go(there, SAME());
  assert.equal(nominationOf(there, "p1"), null);
  assert.equal(there.tables["officials"]?.length, 3);
});

test("cc-461 F: of a nominations row and a PLUM row both appointed there, the nominations row", async () => {
  const c = client(world([named("p1", "plum_book"), named("n1", "congress_nominations", { source_ids: { congress_nomination_id: "118-1-00" } })], [plumEdge("e1", "p1"), nomEdge("e2", "n1", "2024-02-01", "Under Secretary of X")]));
  const { result } = await go(c, SAME());
  assert.deepEqual([nominationOf(c, "n1"), nominationOf(c, "p1")], ["119-7-00", null]);
  assert.equal((result.metadata?.["congress_nominations"] as Row)["ambiguous_name"], 1);
});

test("cc-461 F: one new person confirmed at two agencies is a row at each: a name is taken only where it is appointed", async () => {
  const c = client(world([], []));
  const s = () => sources({}, { at: { a: [["Same Name", "2025-03-01", "Deputy Secretary of X", "119-7-00"]], b: [["Same Name", "2026-03-01", "Deputy Secretary of Y", "119-8-00"]] } });
  const { plan } = await go(c, s());
  assert.equal(c.tables["officials"]?.length, 3);
  assert.deepEqual(plan.nominees.map((l) => [l.agency, l.took, l.old_rule]), [["DOX", null, null], ["DOY", null, "planned:119-7-00"]]);
  c.ops.length = 0;
  await go(c, s());
  assert.deepEqual(c.writes(), []);
});

test("cc-461 G: a Wikidata head's row appointed at the agency is not taken, and the nominations pass writes no Wikidata edge", async () => {
  const w: World = { page: { QA: [{ q: "Q1", name: "Same Name", start: "2025-02-13" }] }, holders: { QA: [{ q: "Q1", name: "Same Name", start: "2025-02-13" }] } };
  const c = client(world([official("o1", "Q1", { full_name: "Same Name" })], [edge("e1", "o1")]));
  const s = () => sources(w, { at: { a: [["Same Name", "2025-02-13", "Secretary of X", "119-7-00"]] } });
  const { plan } = await go(c, s());
  assert.equal(nominationOf(c, "o1"), null);
  assert.deepEqual([edgeOf(c, "e1")["evidence_source"], edgeOf(c, "e1").metadata["is_head"]], ["wikidata", true]);
  assert.deepEqual(plan.edges.filter((e) => e.pass === "nominations").map((e) => [e.id, e.after.evidence_source]), [[null, "congress_nominations"]]);
  c.ops.length = 0;
  await go(c, s());
  assert.deepEqual(c.writes(), []);
});

test("cc-461 G: a row of another source whose edge there is Wikidata's keeps it, and the plan says so", async () => {
  const c = client(world([named("p1", "plum_book", { source_ids: { congress_nomination_id: "119-7-00" } })], [edge("e1", "p1", {}, { position_property: "P457" })]));
  const before = structuredClone(edgeOf(c, "e1"));
  const { result } = await go(c, SAME());
  assert.deepEqual(edgeOf(c, "e1"), before);
  assert.deepEqual(result.metadata?.["held_by_wikidata"], ["DOX Same Name, confirmed 2025-03-01"]);
});

test("cc-461 H: the plan names every same-name row, the one taken and the one the old rule would have taken", async () => {
  const c = client(world([named("s1", null, { role_title: "State Senator", is_active: false })], []));
  const { plan, result } = await go(c, SAME(), false);
  assert.deepEqual(plan.nominees, [{
    nomination: "119-7-00", agency_id: "a", agency: "DOX", name: "Same Name", took: null, old_rule: "s1",
    same_name: [{ id: "s1", source: null, role_title: "State Senator", is_active: false, appointed_here: false }],
  }]);
  const said = result.metadata?.["congress_nominations"] as Row;
  assert.deepEqual([said["same_name_elsewhere"], said["ambiguous_name"]], [1, 0]);
  assert.deepEqual((plan.counts["nominees"] as Row)["by_name"], { inserted: 1 });
});

test("cc-461 I: a candidate's row that already carries the nomination id still resolves by it", async () => {
  const c = client(world([named("f1", "fec_bulk_cn", { role_title: "Candidate for Representative", source_ids: { congress_nomination_id: "119-7-00" } })], [nomEdge("e1", "f1", "2025-03-01", "Deputy Secretary of X")]));
  const { plan } = await go(c, SAME());
  assert.deepEqual([c.tables["officials"]?.length, plan.nominees], [2, []]);
  assert.equal(rowOf(c, "f1")["role_title"], "Candidate for Representative");
});

test("cc-461 J: a current head serves since the earlier of the two statements; a former head's dates are the office's", async () => {
  const c = client(world([official("o1", "Q1"), official("o2", "Q2")], [edge("e1", "o1"), edge("e2", "o2")]));
  await go(c, sources({
    page: { QA: [{ q: "Q1", start: "2025-01-25" }, { q: "Q2", start: "2021-01-02", end: "2025-01-01" }] },
    holders: { QA: [{ q: "Q1", start: "2025-09-05" }, { q: "Q2", start: "2021-01-22", end: "2025-01-20" }] },
  }));
  assert.deepEqual([rowOf(c, "o1")["term_start"], edgeOf(c, "e1")["occurred_at"], edgeOf(c, "e1").metadata["start_date"]], ["2025-01-25", "2025-01-25", "2025-01-25"]);
  assert.deepEqual([rowOf(c, "o2")["term_start"], edgeOf(c, "e2")["occurred_at"]], ["2021-01-22", "2021-01-22"]);
  const later = client(world([official("o1", "Q1")], [edge("e1", "o1")]));
  await go(later, sources({ page: { QA: [{ q: "Q1", start: "2025-02-25" }] }, holders: { QA: [{ q: "Q1", start: "2025-02-13" }] } }));
  assert.equal(rowOf(later, "o1")["term_start"], "2025-02-13", "whichever is earlier");
});

// ── the switch ──────────────────────────────────────────────────────────────

test("O: dry, nothing is written to officials or entity_connections, nothing is enqueued, and the sync row carries the plan", async () => {
  const s = () => sources({ page: { QA: [{ q: "Q1", start: "2025-01-01" }] }, holders: { QA: [{ q: "Q1", start: "2025-01-01" }] } }, { at: { a: [
    ["Name n1", "2025-03-01", "Deputy Secretary of X", "119-n1-00"], ["Twice Named", "2025-04-01", "Under Secretary of X", "119-8-00"], ["TWICE NAMED", "2025-05-01", "Secretary of X", "119-9-00"]] } });
  const tables = () => world([official("o1", "Q1", { is_active: false }), nominee("n1")], [edge("e1", "o1", { ended_at: "2026-12-19" }), nomEdge("n1", "n1", "2025-03-01", "Deputy Secretary of X", { ended_at: "2026-10-24" })]);
  const dry = client(tables());
  const before = structuredClone(dry.tables);
  const { result, plan } = await go(dry, s(), false);
  assert.deepEqual(dry.writes(), []);
  assert.deepEqual(dry.calls, []);
  assert.deepEqual(dry.tables, before);
  assert.deepEqual([result.inserted, result.updated, result.failed, result.metadata?.["dry_run"]], [0, 0, 0, true]);
  assert.deepEqual(result.metadata?.["plan"], {
    nominees: { by_nomination_id: 1, by_name: { inserted: 1, inserted_this_run: 1 } },
    rows: { insert: 0, update: 1, activate: 1, deactivate: 0, rename: 0 },
    edges: { wikidata: { open: 0, end: 0, reopen: 1, restate: 0 }, nominations: { open: 1, end: 0, reopen: 1, restate: 0 } },
    nominee_rows_to_insert: 1, nominee_rows_to_adopt: 0, agencies_with_no_statement: 0,
  });
  assert.equal(plan.edges.length, 3);

  // The plan is what the applied run writes: one row for the person named twice, and the same edges.
  const wet = client(tables());
  const applied = await go(wet, s());
  assert.deepEqual(applied.plan.edges.map((e) => [e.agency, e.name, e.after]), plan.edges.map((e) => [e.agency, e.name, e.after]));
  assert.equal(applied.result.inserted, 1);
});

test("O: only {enabled: true} is on; no row, another value or a failed read is off", async () => {
  const on = async (rows: Row[], fail?: () => string) => (await applySwitch(client({ pipeline_state: rows }, fail).db)).on;
  const row = (value: unknown) => [{ key: "agency_leadership_apply", value }];
  assert.equal(await on(row({ enabled: true })), true);
  assert.equal(await on([]), false);
  for (const v of [{ enabled: false }, { enabled: "true" }, {}, null, true]) assert.equal(await on(row(v)), false, JSON.stringify(v));
  assert.equal(await on(row({ enabled: true }), () => "statement timeout"), false);
});

test("P: an agency with no statement is enqueued for a summary when the run applies", async () => {
  const c = client(world([], []));
  await go(c, sources({}));
  assert.deepEqual(c.calls, ["enqueue_enrichment a"]);
});

// ── PLUM's record beside a confirmation, and whose row is active (cc-469) ───

/** A PLUM Book edge as the import writes it: its days in the metadata and in the columns. */
const plumOf = (id: string, from: string, start: string | null, end: string | null, over: Row = {}, meta: Row = {}): Row => ({
  id, from_id: from, to_id: "a", from_type: "official", to_type: "agency", connection_type: "appointment",
  evidence_source: "plum_book", strength: end === null ? 1 : 0.5, occurred_at: start, ended_at: end, ...over,
  metadata: { start_date: start, end_date: end, position_title: "DEPUTY SECRETARY", position_property: "plum_book", appointment_type: "PAS",
    is_current: end === null, source_date: "2026-10-12", plum_person_id: "person-1", plum_position_id: "post-1", ...meta },
});
const plumRow = (id: string, over: Row = {}): Row => named(id, "plum_book", { source_ids: { plum_id: `p-${id}` }, ...over });
const recordOf = (e: Row): Row => {
  const m = e["metadata"] as Row;
  const keys = ["position_title", "start_date", "end_date", "is_current", "source_date", "appointment_type", "plum_person_id", "plum_position_id"];
  return { ...Object.fromEntries(keys.map((k) => [k, m[k]])), ended_at: e["ended_at"] };
};
const endOf = (e: Row & { metadata: Row }) => [e["ended_at"], e.metadata["end_date"], e.metadata["is_current"], e.metadata["end_source"] ?? null];
const isActive = (c: ReturnType<typeof client>, ...ids: string[]) => ids.map((id) => rowOf(c, id)["is_active"]);
/** Every write one run makes of an officials row. */
const rowWrites = (c: ReturnType<typeof client>, id: string) => c.ops.filter((o) => o.kind === "update" && o.table === "officials" && o.filters.includes(`id=${id}`)).map((o) => o.values as Row);

test("cc-469 A: a confirmation written over a PLUM edge keeps PLUM's eight fields and its column beside its own values", async () => {
  const stored = plumOf("e1", "p1", "2025-03-04", null);
  const c = client(world([plumRow("p1")], [structuredClone(stored)]));
  await go(c, SAME());
  const e = edgeOf(c, "e1");
  assert.deepEqual(e.metadata["plum_book"], recordOf(stored));
  assert.equal(Object.keys(e.metadata["plum_book"] as Row).length, 9);
  assert.deepEqual([e["evidence_source"], e["occurred_at"], e["ended_at"], e["strength"]], ["congress_nominations", "2025-03-01", null, 1]);
  assert.deepEqual({ ...e.metadata, plum_book: undefined }, {
    start_date: "2025-03-01", end_date: null, position_title: "Deputy Secretary of X", position_property: "congress_confirmed", is_current: true,
    congress_nomination_id: "119-7-00", plum_book: undefined }, "everything else is the confirmation's, as before");
});

test("cc-469 B: a stored confirmation carries its record to the next run, which writes nothing; a pair with none gets none", async () => {
  const c = client(world([plumRow("p1")], [plumOf("e1", "p1", "2025-03-04", "2026-05-01")]));
  await go(c, SAME());
  const after = structuredClone(edgeOf(c, "e1"));
  c.ops.length = 0;
  const { plan } = await go(c, SAME());
  assert.deepEqual([c.writes(), plan.rows, plan.edges], [[], [], []]);
  assert.deepEqual(edgeOf(c, "e1"), after);
  assert.equal(plan.ended_by_plum.length, 1, "and still says whose end is PLUM's");
  const bare = client(world([nominee("n1")], [nomEdge("n1", "n1", "2025-03-01", "Deputy Secretary of X")]));
  await go(bare, sources({}, { at: { a: [["Name n1", "2025-03-01", "Deputy Secretary of X", "119-n1-00"]] } }));
  assert.equal("plum_book" in edgeOf(bare, "n1").metadata, false);
});

interface Left { name: string; agency: string; confirmed_title: string; plum_title: string; plum_start: string | null; plum_end: string | null; column: string; confirmed: string }
const THE_23 = JSON.parse(readFileSync(join(__dirname, "plum-ends.fixture.json"), "utf8")) as Left[];
/** The 23 people prod's first run wrote over an ended PLUM edge of, all at one agency, in one run. */
async function the23(over: { stopped?: string } = {}) {
  const c = client(world(
    THE_23.map((l, i) => plumRow(`p${i}`, { full_name: l.name.toUpperCase() })),
    THE_23.map((l, i) => plumOf(`e${i}`, `p${i}`, l.plum_start, l.plum_end, { ended_at: l.column }, { position_title: l.plum_title, is_current: false }))));
  const got = await go(c, sources({}, { ...over, at: { a: THE_23.map((l, i): [string, string, string, string] => [l.name, l.confirmed, l.confirmed_title, `119-${i}-00`]) } }));
  return { c, ...got };
}
const ENDED = ["Pierre Gentin", "Preston Griffith", "Pamela Bondi", "Lori Chavez-DeRemer", "Reed Rubinstein", "Susan Monarez", "Francis Cassidy", "Ho Nieh", "Casey Mulligan", "William Long", "Michael Faulkender"].sort();
const EARLIER = ["Rodney Scott", "Leslie Beyer", "David Fink", "Jeffrey Hall", "Douglas Troutman", "Andrew Hughes", "Jonathan Burke", "Luke Pettit", "Cheryl Mason"].sort();
const notTaken = (plan: LeadershipPlan, why: string) => plan.plum_ends_not_taken.filter((l) => l.why === why).map((l) => l.name).sort();

test("cc-469 C and D: of the 23, eleven end on PLUM's day, nine began before the confirmation and three have no end day", async () => {
  const { c, plan } = await the23();
  assert.deepEqual(plan.ended_by_plum.map((l) => l.name).sort(), ENDED);
  assert.deepEqual(notTaken(plan, "began_before_confirmation"), EARLIER);
  assert.deepEqual(notTaken(plan, "no_end_day"), ["David Perdue", "Kelly Loeffler", "Lee Zeldin"]);
  assert.equal(plan.plum_ends_not_taken.length, 12);
  THE_23.forEach((l, i) => {
    assert.deepEqual(endOf(edgeOf(c, `e${i}`)), ENDED.includes(l.name) ? [l.plum_end, l.plum_end, false, "plum_book"] : [null, null, true, null], l.name);
  });
});

test("cc-469 C: PLUM's end needs no complete paging, and is no later confirmation's", async () => {
  const { plan, result } = await the23({ stopped: "HTTP 500 at offset 250" });
  assert.deepEqual(plan.ended_by_plum.map((l) => l.name).sort(), ENDED);
  assert.deepEqual(result.metadata?.["ended_by_confirmation"], []);
});

test("cc-469 D: no start, an end on the confirmation day and an end still to come are not ends", async () => {
  const read = async (start: string | null, end: string, today = TODAY) => {
    const c = client(world([plumRow("p1")], [plumOf("e1", "p1", start, end)]));
    const { plan } = await runLeadership(c.db, { apply: true, today }, SAME());
    return [edgeOf(c, "e1")["ended_at"], plan.plum_ends_not_taken.map((l) => l.why)];
  };
  assert.deepEqual(await read(null, "2026-01-01"), [null, ["no_start"]]);
  assert.deepEqual(await read("2025-03-01", "2025-03-01"), [null, ["not_after_confirmation"]]);
  assert.deepEqual(await read("2025-03-01", "2025-03-02"), ["2025-03-02", []]);
  assert.deepEqual(await read("2025-03-04", "2026-12-31"), [null, ["not_reached"]], "a term's scheduled end, while it is served");
  assert.deepEqual(await read("2025-03-04", "2026-12-31", "2026-12-31"), ["2026-12-31", []], "and it is taken once the day has come");
});

test("cc-469 E: with a later confirmation as well the earlier day ends the edge, and end_source is written only for PLUM's", async () => {
  const run = async (plumEnd: string, stopped?: string) => {
    const c = client(world([plumRow("p1"), nominee("n2")], [plumOf("e1", "p1", "2025-02-05", plumEnd)]));
    const s = (over: { stopped?: string } = {}) => sources({}, { ...over, at: { a: [["Same Name", "2025-02-04", "Secretary of X", "119-7-00"], ["Second Person", "2026-08-08", "Secretary of X", "119-n2-00"]] } });
    const { result } = await go(c, s(stopped ? { stopped } : {}));
    return { c, s, end: endOf(edgeOf(c, "e1")), said: result.metadata?.["ended_by_confirmation"], plum: result.metadata?.["ended_by_plum"] };
  };
  const bondi = await run("2026-04-03");
  assert.deepEqual(bondi.end, ["2026-04-03", "2026-04-03", false, "plum_book"]);
  assert.deepEqual(bondi.said, ["DOX Same Name, confirmed 2025-02-04, ended 2026-08-08 by Second Person"], "the line is printed either way");
  assert.deepEqual(bondi.plum, ["DOX Same Name, confirmed 2025-02-04, ended 2026-04-03 by the PLUM Book (DEPUTY SECRETARY)"]);
  const later = await run("2026-10-01");
  assert.deepEqual([later.end, later.plum], [["2026-08-08", "2026-08-08", false, null], []]);

  // The day an earlier run took from the confirmation gives way to PLUM's, paging complete or not, once the record is beside it.
  for (const stopped of [undefined, "HTTP 500 at offset 250"]) {
    const { c, s } = await run("2026-10-01");
    ((edgeOf(c, "e1").metadata["plum_book"]) as Row)["end_date"] = "2026-04-03";
    await go(c, s(stopped ? { stopped } : {}));
    assert.deepEqual(endOf(edgeOf(c, "e1")), ["2026-04-03", "2026-04-03", false, "plum_book"], String(stopped));
    c.ops.length = 0;
    await go(c, s(stopped ? { stopped } : {}));
    assert.deepEqual(c.writes(), []);
  }
});

test("cc-469 E: a head with no PLUM record and a later confirmation reads as it did, to the byte", async () => {
  const c = client(world([nominee("n1"), nominee("n2")], []));
  await go(c, sources({}, { at: { a: [["Name n1", "2025-01-25", "Secretary of X", "119-n1-00"], ["Second Person", "2026-03-23", "Secretary of X", "119-n2-00"]] } }));
  const e = c.tables["entity_connections"]?.find((x) => x["from_id"] === "n1") as Row;
  const values = Object.fromEntries(["evidence_source", "strength", "occurred_at", "ended_at", "metadata"].map((k) => [k, e[k]]));
  assert.equal(JSON.stringify(values), JSON.stringify({
    evidence_source: "congress_nominations", strength: 1, occurred_at: "2025-01-25", ended_at: "2026-03-23",
    metadata: { start_date: "2025-01-25", end_date: "2026-03-23", position_title: "Secretary of X", position_property: "congress_confirmed", is_current: false, congress_nomination_id: "119-n1-00", is_head: true },
  }));
});

test("cc-469 C: a stored confirmation no longer fetched ends by the record beside it, whatever its title", async () => {
  const c = client(world([nominee("n1")], [nomEdge("n1", "n1", "2025-03-01", "Deputy Secretary of X", {}, { plum_book: recordOf(plumOf("x", "n1", "2025-03-04", "2026-05-01")) })]));
  await go(c, sources({}, { at: { b: [["Another Person", "2027-02-01", "Deputy Secretary of Y", "120-1-00"]] } }));
  assert.deepEqual(endOf(edgeOf(c, "n1")), ["2026-05-01", "2026-05-01", false, "plum_book"]);
  assert.deepEqual(isActive(c, "n1"), [false]);
});

test("cc-469 F: the plan file carries both lists in full, the log row the first as lines and the second as a count a reason", async () => {
  const { plan, result } = await the23();
  assert.deepEqual(plan.ended_by_plum.find((l) => l.name === "Susan Monarez"), {
    agency: "DOX", name: "Susan Monarez", confirmed_title: "Director of the Centers for Disease Control and Prevention.  (New Position)",
    plum_title: "DIRECTOR OF THE CENTERS FOR DISEASE CONTROL AND PREVENTION", plum_start: "2025-07-29", plum_end: "2025-08-27", confirmed: "2025-07-29" });
  assert.deepEqual(plan.plum_ends_not_taken.find((l) => l.name === "Rodney Scott"), {
    agency: "DOX", name: "Rodney Scott", confirmed_title: "Commissioner of U.S. Customs and Border Protection, Department of Homeland Security",
    plum_title: "SENIOR ADVISOR", plum_start: "2025-01-20", plum_end: "2025-06-17", confirmed: "2025-06-18", why: "began_before_confirmation" });
  const said = result.metadata ?? {};
  assert.equal((said["ended_by_plum"] as string[]).length, 11);
  assert.ok((said["ended_by_plum"] as string[]).includes("DOX Ho Nieh, confirmed 2025-11-19, ended 2026-01-08 by the PLUM Book (COMMISSIONER)"));
  assert.deepEqual(said["plum_ends_not_taken"], { no_end_day: 3, no_start: 0, began_before_confirmation: 9, not_after_confirmation: 0, not_reached: 0 });
});

test("cc-469 G: taking a row writes the nomination id and nothing else, on a row that is active and on one that is not", async () => {
  for (const active of [true, false]) {
    const c = client(world([plumRow("p1", { is_active: active })], [plumOf("e1", "p1", "2025-03-04", null)]));
    await go(c, SAME());
    const [take, ...rest] = rowWrites(c, "p1");
    assert.deepEqual(Object.keys(take ?? {}).sort(), ["source_ids", "updated_at"]);
    assert.deepEqual(rest.map((v) => Object.keys(v).sort()), active ? [] : [["is_active", "updated_at"]], "its open edge switches an inactive one on, in a write of its own");
  }
});

test("cc-469 H: a held row is active with an open appointment anywhere and inactive with none", async () => {
  const at = { a: [["Same Name", "2025-03-01", "Deputy Secretary of X", "119-7-00"]] } satisfies Record<string, Array<[string, string, string, string]>>;
  const run = async (rows: Row[], edges: Row[]) => { const c = client(world(rows, edges)); const got = await go(c, sources({}, { at })); return { c, ...got }; };
  const ended = await run([plumRow("p1")], [plumOf("e1", "p1", "2025-03-04", "2026-05-01")]);
  assert.deepEqual(isActive(ended.c, "p1"), [false], "a PLUM row whose one edge the run ends");
  assert.deepEqual((ended.plan.counts["rows"] as Row)["deactivate"], 1);
  const held = { source_ids: { plum_id: "p", congress_nomination_id: "119-7-00" }, is_active: false };
  for (const source of ["plum_book", "congress_nominations"]) {
    const { c } = await run([named("p1", source, held)], [nomEdge("e1", "p1", "2025-03-01", "Deputy Secretary of X", {}, { congress_nomination_id: "119-7-00" })]);
    assert.deepEqual([isActive(c, "p1"), c.writes().length], [[true], 1], `an inactive ${source} row with an open confirmation`);
  }
  for (const source of ["plum_book", "wikidata", "littlesis"]) {
    const { c } = await run([plumRow("p1")], [plumOf("e1", "p1", "2025-03-04", "2026-05-01"), plumOf("e2", "p1", "2026-05-02", null, { to_id: "b", evidence_source: source })]);
    assert.deepEqual([edgeOf(c, "e1")["ended_at"], isActive(c, "p1")], ["2026-05-01", [true]], `an open ${source} edge at another agency`);
  }
  const merged = await run([named("p1", "plum_book", { ...held, metadata: { source: "plum_book", merged_into: "p9" } })], [nomEdge("e1", "p1", "2025-03-01", "Deputy Secretary of X", {}, { congress_nomination_id: "119-7-00" })]);
  assert.deepEqual([isActive(merged.c, "p1"), merged.c.writes()], [[false], []], "a row merged away is not written");
});

test("cc-469 H: a dry run plans the rows the applied run writes", async () => {
  const tables = () => world([plumRow("p1")], [plumOf("e1", "p1", "2025-03-04", "2026-05-01")]);
  const dry = await go(client(tables()), SAME(), false), wet = await go(client(tables()), SAME());
  assert.deepEqual(dry.plan.rows, wet.plan.rows);
  assert.deepEqual(dry.plan.rows.map((r) => [r.id, r.before, r.after]), [["p1", { is_active: true }, { is_active: false }]]);
});

test("cc-469 I: a member's, a candidate's, a sourceless and a Wikidata head's row are never written is_active, taken or not", async () => {
  const at = { a: [["Same Name", "2025-03-01", "Deputy Secretary of X", "119-7-00"]] } satisfies Record<string, Array<[string, string, string, string]>>;
  const rows: Array<[string | null, Row]> = [["fec_bulk_cn", { congress_gov: "B001311" }], ["plum_book", { congress_gov: "B001311" }], ["fec_bulk_cn", {}], [null, {}], ["wikidata_agency_leadership", { wikidata_id: "Q7" }]];
  for (const [source, ids] of rows) for (const taken of [true, false]) for (const active of [true, false]) {
    // Active with only an ended edge, or inactive with an open one: decision H would switch either.
    const c = client(world(
      [named("p1", source, { is_active: active, source_ids: { ...ids, ...(taken ? { congress_nomination_id: "119-7-00" } : {}) } })],
      [plumOf("e1", "p1", "2025-03-04", active ? "2026-05-01" : null)]));
    await go(c, sources({ page: { QA: [{ q: "Q8", start: "2025-01-01" }] } }, { at }));
    assert.deepEqual(rowWrites(c, "p1").filter((v) => "is_active" in v), [], `${source} ${JSON.stringify(ids)} taken ${taken} active ${active}`);
    assert.deepEqual(isActive(c, "p1"), [active]);
  }
});

test("cc-469 I: a row the pass inserts is active, unless the only edge it gets is inserted ended; either way it is one write", async () => {
  const c = client(world([], []));
  const { plan, result } = await go(c, sources({}, { at: { a: [["Ada First", "2025-01-25", "Secretary of X", "119-1-00"], ["Bea Second", "2026-03-23", "Secretary of X", "119-2-00"]] } }));
  const of = (name: string) => c.tables["officials"]?.find((r) => r["full_name"] === name)?.["is_active"];
  assert.deepEqual([of("Ada First"), of("Bea Second")], [false, true]);
  assert.deepEqual([c.ops.filter((o) => o.kind === "update" && o.table === "officials"), plan.rows], [[], []]);
  assert.deepEqual([result.inserted, result.updated], [2, 2]);
});

// ── a governor's row, and the recovery lookup (cc-482 D, E) ─────────────────

test("cc-482 D: a former head who governs a state (Haaland) has two rows of one Q id: whichever is read last, the pass plans as with no governor stored", async () => {
  const head = () => official("head", "Q1", { full_name: "Deb Haaland", role_title: "Secretary of X", is_active: false, term_start: "2021-03-16", term_end: "2025-01-20" });
  const governor = () => official("gov", "Q1", { full_name: "Deb Haaland", role_title: "Governor", term_start: "2027-01-01", metadata: { source: "wikidata_governors" } });
  const hers = { q: "Q1", name: "Deb Haaland", start: "2021-03-16", end: "2025-01-20" };
  const s = () => sources({ page: { QA: [hers] }, holders: { QA: [hers] } });
  const stored = () => [edge("e1", "head", { strength: 0.5, occurred_at: "2021-03-16", ended_at: "2025-01-20" },
    { start_date: "2021-03-16", end_date: "2025-01-20", position_title: "Secretary of X", is_current: false })];
  const settled = client(world([head()], stored()));
  await go(settled, s());
  const settledRows = settled.tables["officials"] as Row[], settledEdges = settled.tables["entity_connections"] as Row[];
  const { plan: without } = await go(client({ ...settled.tables, officials: structuredClone(settledRows), entity_connections: structuredClone(settledEdges) }), s(), false);
  assert.deepEqual([without.rows, without.edges], [[], []]);
  for (const rows of [[governor(), ...settledRows], [...settledRows, governor()]]) {
    const c = client({ ...settled.tables, officials: structuredClone(rows), entity_connections: structuredClone(settledEdges) });
    const { plan } = await go(c, s());
    assert.deepEqual([plan, c.writes()], [{ ...without, dry_run: false }, []]);
  }
});

const newHead = () => sources({ page: { QA: [{ q: "Q5", name: "New Head", start: "2026-12-01" }] }, holders: { QA: [{ q: "Q5", name: "New Head", start: "2026-12-01" }] } });

test("cc-482 E: a head's insert that failed takes no row of the head's name: no edge, and one failure counted", async () => {
  const legislator = official("leg", null, { full_name: "New Head", role_title: "State Senator", source_ids: { openstates_id: "ocd-person/1" }, metadata: {} });
  const c = client(world([legislator], []), (op) => (op.table === "officials" && op.kind === "insert" ? "refused" : null));
  const { result } = await go(c, newHead());
  assert.deepEqual([(c.tables["entity_connections"] as Row[]).map((e) => e["from_id"]), result.failed, result.inserted], [["o90"], 1, 0]);
});

test("cc-482 E: when only the insert's answer was lost, the pass's own row of that Q id is taken, not another source's of it", async () => {
  const c = client(world([], []), (op) => {
    if (op.table !== "officials" || op.kind !== "insert") return null;
    (c.tables["officials"] as Row[]).push(official("gov", "Q5", { metadata: { source: "wikidata_governors" } }), official("landed", "Q5"));
    return "fetch failed";
  });
  const { result } = await go(c, newHead());
  assert.deepEqual([(c.tables["entity_connections"] as Row[]).map((e) => e["from_id"]), result.failed], [["o90", "landed"], 0]);
});
