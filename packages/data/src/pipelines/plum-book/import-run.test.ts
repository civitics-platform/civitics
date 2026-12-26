/**
 * cc-475: the whole import over an in-memory client: whose row it writes, whose
 * edge it leaves alone, and that a second run writes nothing. Each test names
 * its decision.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { PipelineResult } from "../sync-log";
import { applySwitch, runImport, runPlumBook, type FtmEntity, type Outside, type ParsedEntities, type RunOptions } from "./index";

const TODAY = "2026-12-25";
const SOURCE_DATE = "2026-10-12";
type Row = Record<string, unknown>;
interface Op { table: string; kind: "update" | "insert" | "upsert"; values: Row | Row[] }

// ── the client ──────────────────────────────────────────────────────────────

const at = (r: Row, path: string): unknown => {
  const [column = "", key] = path.split("->>");
  return key === undefined ? r[column] ?? null : (r[column] as Row | null)?.[key] ?? null;
};
const PAIR = ["from_type", "from_id", "to_type", "to_id", "connection_type"];

/** Tables as arrays, and the PostgREST calls the import makes. `ops` holds the writes; a read of `unreadable` fails. */
function client(tables: Record<string, Row[]>, unreadable?: string) {
  const ops: Op[] = [];
  let made = 0;
  const add = (table: string, values: Row): Row => {
    const row: Row = { id: `made-${++made}`, ...(table === "officials" ? { tier: "elected", term_start: null, term_end: null } : {}), ...structuredClone(values) };
    (tables[table] ??= []).push(row);
    return row;
  };
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const tests: Array<(r: Row) => boolean> = [];
    let cap = Infinity;
    let act = (hit: Row[]): Row[] => hit;
    const where = (f: (r: Row) => boolean) => { tests.push(f); return q; };
    const run = () => ({ data: structuredClone(act(rows.filter((r) => tests.every((f) => f(r)))).slice(0, cap)), error: null });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q,
      eq: (c: string, v: unknown) => where((r) => at(r, c) === v),
      in: (c: string, vs: unknown[]) => where((r) => vs.includes(at(r, c))),
      is: (c: string, v: unknown) => where((r) => at(r, c) === v),
      not: (c: string) => where((r) => at(r, c) !== null),
      gt: (c: string, v: string) => where((r) => String(at(r, c)) > v),
      or: (text: string) => {
        const names = [...text.matchAll(/full_name\.ilike\."([^"]*)"/g)].map((m) => m[1]);
        return where((r) => names.includes(String(r["full_name"]).toLowerCase()));
      },
      order: () => q,
      limit: (n: number) => ((cap = n), q),
      maybeSingle: () => Promise.resolve(table === unreadable ? { data: null, error: { message: "statement timeout" } } : { data: run().data[0] ?? null, error: null }),
      update: (values: Row) => { ops.push({ table, kind: "update", values }); act = (hit) => { for (const r of hit) Object.assign(r, structuredClone(values)); return hit; }; return q; },
      insert: (values: Row[]) => { ops.push({ table, kind: "insert", values }); act = () => values.map((v) => add(table, v)); return q; },
      upsert: (values: Row[] | Row, how: { ignoreDuplicates: boolean }) => {
        ops.push({ table, kind: "upsert", values });
        if (!Array.isArray(values)) { act = () => [add(table, values)]; return q; } // the version
        act = () => values.flatMap((v) => {
          const has = rows.find((r) => PAIR.every((k) => r[k] === v[k]));
          return has === undefined ? [add(table, v)] : how.ignoreDuplicates ? [] : [Object.assign(has, structuredClone(v))];
        });
        return q;
      },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { db: { from }, ops, tables, row: (id: string) => (tables["officials"] ?? []).find((r) => r["id"] === id) as Row };
}

// ── PLUM's file ─────────────────────────────────────────────────────────────

/** [person id, name, position, start, end?], in file order; no end is a current post. */
type Line = [string, string, string, string | null, string?];
function file(lines: Line[]): ParsedEntities {
  const entity = (id: string, schema: string, properties: Record<string, string | null | undefined>): FtmEntity =>
    ({ id, schema, properties: Object.fromEntries(Object.entries(properties).flatMap(([k, v]) => (v == null ? [] : [[k, [v]]]))) });
  return {
    persons: new Map(lines.map(([id, name]) => [id, entity(id, "Person", { name })])),
    positions: new Map(lines.map(([, , position]) => [`pos ${position}`, entity(`pos ${position}`, "Position", { name: position })])),
    occupancies: lines.map(([holder, , position, startDate, endDate], i) =>
      entity(`occ-${i}`, "Occupancy", { holder, post: `pos ${position}`, status: endDate === undefined ? "current" : "ended", startDate, endDate, description: "SCHEDULE C" })),
  };
}

// ── the planted world ───────────────────────────────────────────────────────

const AGENCIES = [
  { id: "x", name: "Department of X", acronym: "DOX", short_name: null, agency_type: "federal" },
  { id: "y", name: "Department of Y", acronym: "DOY", short_name: null, agency_type: "federal" },
];
const official = (id: string, full_name: string, source: string, over: Row = {}): Row => ({
  id, full_name, tier: "elected", role_title: "OLD POST", is_active: false, term_start: null, term_end: null, source_ids: {}, metadata: { source }, ...over,
});
const world = (officials: Row[], edges: Row[] = [], agencies: Row[] = []) =>
  client({ agencies: [...structuredClone(AGENCIES), ...agencies], jurisdictions: [{ id: "fed", fips_code: "00" }], officials, entity_connections: edges });
const INDEX = { last_change: `${SOURCE_DATE}T11:00:35`, updated_at: `${TODAY}T00:13:59` };
const planned = (c: ReturnType<typeof client>, lines: Line[], apply = false) => runImport(c.db, file(lines), { apply, today: TODAY, index: INDEX });
/** An applied run; `ops` then leaves out the version it stores. */
const go = async (c: ReturnType<typeof client>, lines: Line[]) => {
  const { result } = await planned(c, lines, true);
  c.ops.splice(0, c.ops.length, ...c.ops.filter((o) => o.table !== "pipeline_state"));
  return result;
};
const reads = (r: Row) => [r["role_title"], r["is_active"], r["term_start"], r["term_end"]];
const rowWrites = (c: ReturnType<typeof client>) => c.ops.filter((o) => o.table === "officials");

// ── a person's row ──────────────────────────────────────────────────────────

const TWO_POSTS: Line[] = [
  ["p1", "PAT DOE", "OLD POST, DEPARTMENT OF Y", "2021-02-01", "2024-01-01"],
  ["p1", "PAT DOE", "NEW POST, DEPARTMENT OF X", "2025-02-01"],
];

test("A, B: a known PLUM Book row whose ended post is listed first reads the current one, with its day, and is written once", async () => {
  const c = world([official("o1", "PAT DOE", "plum_book", { source_ids: { plum_id: "p1" } })]);
  const first = await go(c, TWO_POSTS);
  assert.deepEqual(reads(c.row("o1")), ["NEW POST", true, "2025-02-01", null]);
  assert.equal(first.updated, 3, "the row, and an edge at each agency");
  c.ops.length = 0;
  const second = await go(c, TWO_POSTS);
  assert.deepEqual(c.ops, []);
  assert.deepEqual([second.inserted, second.updated, second.failed], [0, 0, 0]);
});

test("A, B: a new person is inserted under the same record, with its days", async () => {
  const c = world([]);
  const { inserted } = await go(c, TWO_POSTS);
  assert.equal(inserted, 1);
  const [row] = c.tables["officials"] ?? [];
  assert.deepEqual(reads(row as Row), ["NEW POST", true, "2025-02-01", null]);
  assert.deepEqual([row?.["source_ids"], row?.["metadata"]], [{ plum_id: "p1" }, { source: "plum_book", appointment_type: "SCHEDULE C" }]);
});

test("C: a candidate's row already appointed there and a nominee's, linked by name, get the plum_id and keep the rest", async () => {
  const kept = { role_title: "Candidate for Representative", is_active: true, term_start: "2020-01-03", term_end: null };
  const c = world([
    official("cand", "Cam Didate", "fec_bulk_cn", { tier: "candidate", ...kept, source_ids: { fec_candidate_id: "H1" } }),
    official("nom", "Nom Inee", "congress_nominations", { role_title: "Under Secretary of X", is_active: true, source_ids: { congress_nomination_id: "119-1-00" } }),
  ], [edge("ec", "cand", "congress_nominations", { ended_at: "2024-01-01" })]);
  await go(c, [["p1", "CAM DIDATE", "AIDE, DEPARTMENT OF X", "2021-02-01", "2024-01-01"], ["p2", "NOM INEE", "ADVISOR, DEPARTMENT OF X", "2025-02-01", "2025-06-01"]]);
  assert.deepEqual(reads(c.row("cand")), Object.values(kept));
  assert.deepEqual(c.row("cand")["source_ids"], { fec_candidate_id: "H1", plum_id: "p1" });
  assert.deepEqual(reads(c.row("nom")), ["Under Secretary of X", true, null, null]);
  assert.deepEqual(rowWrites(c).map((o) => Object.keys(o.values)), [["source_ids", "updated_at"], ["source_ids", "updated_at"]]);
});

test("C: a PLUM Book row a nominee took keeps what the nominations pass gave it", async () => {
  const c = world([official("o1", "PAT DOE", "plum_book", { source_ids: { plum_id: "p1", congress_nomination_id: "119-1-00" } })]);
  await go(c, TWO_POSTS);
  assert.deepEqual(rowWrites(c), []);
});

test("one person under two PLUM ids is one row: it reads both ids' records, and keeps the id it has", async () => {
  const lines: Line[] = [["p1", "PAT DOE", "OLD POST, DEPARTMENT OF X", "2021-02-01", "2024-01-01"], ["p2", "PAT DOE", "NEW POST, DEPARTMENT OF X", "2025-02-01"]];
  const c = world([official("o1", "PAT DOE", "plum_book", { source_ids: { plum_id: "p1" } })]);
  await go(c, lines);
  assert.deepEqual([...reads(c.row("o1")), c.row("o1")["source_ids"]], ["NEW POST", true, "2025-02-01", null, { plum_id: "p1" }]);
  c.ops.length = 0;
  await go(c, lines);
  assert.deepEqual(rowWrites(c), []);
});

test("a row whose PLUM id is not in the file any more takes the one that reached it", async () => {
  const c = world([official("o1", "PAT DOE", "plum_book", { source_ids: { plum_id: "gone" } })]);
  await go(c, TWO_POSTS);
  assert.deepEqual(c.row("o1")["source_ids"], { plum_id: "p1" });
  assert.equal(rowWrites(c).length, 1, "the id and the values in one write");
});

const edge = (id: string, from_id: string, source: string, over: Row = {}, metadata: Row = {}): Row => ({
  id, from_type: "official", from_id, to_type: "agency", to_id: "x", connection_type: "appointment",
  evidence_source: source, strength: 1, occurred_at: "2025-02-01", ended_at: null, derived_at: "2026-01-01", ...over, metadata,
});
const plumRow = (over: Row = {}) => official("o1", "PAT DOE", "plum_book", { source_ids: { plum_id: "p1" }, ...over });

// ── one person, one row (FIX-1549, cc-476) ──────────────────────────────────

const MCNITT: Line[] = [
  ["m1", "MATTHEW MCNITT", "FIRST, DEPARTMENT OF X", "2025-01-27", "2025-11-01"], ["m2", "MATTHEW MCNITT", "SECOND, DEPARTMENT OF X", "2025-11-02", "2026-02-08"],
  ["m3", "MATTHEW MCNITT", "THIRD, DEPARTMENT OF X", "2026-02-08"],
];
const officials = (c: ReturnType<typeof client>) => c.tables["officials"] as Row[];
const edgesIn = (c: ReturnType<typeof client>) => c.tables["entity_connections"] as Row[];

test("cc-476 A: three new ids of one name at one agency are one row that reads all three, under the lead's id; a second run plans nothing", async () => {
  const c = world([]);
  const { plan } = await planned(c, MCNITT, true);
  assert.deepEqual(plan.rows_to_insert.map((r) => [r.plum_id, r.plum_ids, r.agency]), [["m3", ["m1", "m2", "m3"], "DOX"]]);
  assert.deepEqual(officials(c).map((r) => [r["source_ids"], ...reads(r)]), [[{ plum_id: "m3" }, "THIRD", true, "2026-02-08", null]]);
  assert.deepEqual(edgesIn(c).map((e) => [e["from_id"], e["to_id"], e["ended_at"]]), [[officials(c)[0]?.["id"], "x", null]]);
  const { plan: again } = await planned(c, MCNITT, true);
  assert.deepEqual([again.rows_to_insert, again.rows, again.edges_to_insert, again.edges, again.stale], [[], [], [], [], []]);
  assert.deepEqual(again.counts["name_links"], { plum_book: 2 }, "the other two ids find the row by its name");
});

test("cc-476 B: one name new at two agencies is two rows and one line that names both; a second run plans nothing", async () => {
  const lines: Line[] = [
    ["b1", "JAMES BISHOP", "ADVISOR, DEPARTMENT OF X", "2025-01-27", "2025-03-26"], ["b2", "JAMES BISHOP", "DEPUTY, DEPARTMENT OF X", "2025-03-27", "2025-11-11"],
    ["b3", "JAMES BISHOP", "OFFICER, DEPARTMENT OF Y", "2026-04-05"], ["n1", "NEW ONE", "AIDE, DEPARTMENT OF X", "2025-02-01"],
  ];
  const c = world([]);
  const { plan } = await planned(c, lines, true);
  assert.deepEqual(plan.names_on_two_rows, [{ name: "JAMES BISHOP", rows: [{ agency: "DOX", plum_ids: ["b1", "b2"] }, { agency: "DOY", plum_ids: ["b3"] }] }]);
  assert.deepEqual([officials(c).length, (plan.counts["rows"] as Row)["ids_joined"], (plan.counts["rows"] as Row)["names_on_two_rows"]], [3, 1, 1]);
  const { plan: again } = await planned(c, lines, true);
  assert.deepEqual([again.rows_to_insert, again.rows, again.edges_to_insert, again.edges, again.names_on_two_rows], [[], [], [], [], []]);
  assert.deepEqual(again.taken_by_appointment.map((x) => [x.plum_id, x.agency]), [["b1", "DOX"]], "the id no row carries takes the row at its agency");
});

const ROLLINS: Line[] = [["r1", "BROOKE ROLLINS", "SECRETARY, DEPARTMENT OF X", "2025-02-13"]];
const rollins = () => world(
  [official("wiki", "Brooke Rollins", "wikidata_agency_leadership"), official("nom", "Brooke Rollins", "congress_nominations", { role_title: "Secretary of X", is_active: true, source_ids: { congress_nomination_id: "119-1-00" } })],
  [edge("ew", "wiki", "wikidata", {}, { is_head: true }), edge("en", "nom", "congress_nominations", { occurred_at: "2025-02-13" }, { is_current: true })]);

test("cc-476 C: of a confirmation's row and a Wikidata head's, both appointed at the agency, the confirmation's is taken; a second run writes nothing", async () => {
  const c = rollins();
  const { plan, result } = await planned(c, ROLLINS, true);
  assert.deepEqual([officials(c).length, plan.rows_to_insert, result.metadata?.["name_ambiguous"]], [2, [], 0]);
  assert.deepEqual(plan.taken_by_appointment, [{ name: "BROOKE ROLLINS", plum_id: "r1", agency: "DOX", id: "nom", source: "congress_nominations", role_title: "Secretary of X" }]);
  assert.deepEqual([c.row("nom")["source_ids"], ...reads(c.row("nom"))], [{ congress_nomination_id: "119-1-00", plum_id: "r1" }, "Secretary of X", true, null, null]);
  assert.deepEqual(plan.records.map((x) => [x.id, (x.after as Row)["position_title"]]), [["en", "SECRETARY"]], "PLUM's record goes beside the confirmation");
  c.ops.length = 0;
  await go(c, ROLLINS);
  assert.deepEqual(c.ops, []);
});

test("cc-476 C: of two rows of the name, neither appointed there, none is taken: a row is inserted and counted", async () => {
  const c = world([official("o1", "PAT DOE", "plum_book"), official("o2", "Pat Doe", "fec_bulk_cn", { tier: "candidate" })], [edge("e1", "o1", "plum_book", { to_id: "y", ended_at: "2024-01-01" })]);
  const { plan, result } = await planned(c, [["p1", "PAT DOE", "CHAIR, DEPARTMENT OF X", "2025-02-01"]], true);
  assert.deepEqual([officials(c).length, plan.taken_by_appointment, result.metadata?.["name_ambiguous"]], [3, [], 1]);
});

test("cc-476 C: a sitting member of the name is dropped first; the PLUM Book row beside it links by the name", async () => {
  const member = official("m", "Pat Doe", "congress", { is_active: true, source_ids: { congress_gov: "D1" } });
  const lines: Line[] = [["p1", "PAT DOE", "CHAIR, DEPARTMENT OF X", "2025-02-01"]];
  const one = world([member, official("o2", "Pat Doe", "plum_book")], [edge("em", "m", "congress_nominations")]);
  await go(one, lines);
  assert.deepEqual([officials(one).length, one.row("o2")["source_ids"], one.row("m")["source_ids"]], [2, { plum_id: "p1" }, { congress_gov: "D1" }]);
});

test("cc-482 A, B: a new person of a state legislator's name gets a row of their own, the pair is listed, the legislator's row is not written; a second run writes nothing", async () => {
  const legislator = official("leg", "Pat Doe", "openstates", { role_title: "State Representative", is_active: true, source_ids: { openstates_id: "ocd-person/1" }, jurisdictions: { short_name: "TX" } });
  delete (legislator["metadata"] as Row)["source"]; // the OpenStates rows name none
  const c = world([legislator]);
  const before = structuredClone(c.row("leg"));
  const lines: Line[] = [["p1", "PAT DOE", "AIDE, DEPARTMENT OF Y", "2021-02-01", "2024-01-01"], ["p1", "PAT DOE", "CHAIR, DEPARTMENT OF X", "2025-02-01"]];
  const { plan, result } = await planned(c, lines, true);
  const pair = { name: "PAT DOE", plum_id: "p1", agency: "DOX", post: "CHAIR", row: { id: "leg", role_title: "State Representative", state: "TX", source: null } };
  assert.deepEqual([plan.refused_by_name, result.metadata?.["refused_by_name"], plan.counts["refused_by_name"]], [[pair], [pair], 1]);
  assert.deepEqual([officials(c).length, officials(c)[1]?.["source_ids"], officials(c)[1]?.["metadata"]], [2, { plum_id: "p1" }, { source: "plum_book", appointment_type: "SCHEDULE C" }]);
  assert.deepEqual(c.row("leg"), before);
  assert.deepEqual(edgesIn(c).map((e) => e["from_id"] === "leg"), [false, false]);
  c.ops.length = 0;
  const { plan: again } = await planned(c, lines, true);
  assert.deepEqual([c.ops.map((o) => o.table), again.refused_by_name], [["pipeline_state"], []], "their own row is found by its id: the name is not asked again");
});

test("cc-482 A: a row an earlier run tied by its plum_id is found as before, and the person's other id stays on it where it is appointed", async () => {
  const c = world([official("cand", "Pat Doe", "fec_bulk_cn", { tier: "candidate", source_ids: { fec_candidate_id: "H1", plum_id: "p1" } })], [edge("e1", "cand", "plum_book"), edge("e2", "cand", "plum_book", { to_id: "y" })]);
  const { plan } = await planned(c, [["p1", "PAT DOE", "AIDE, DEPARTMENT OF X", "2025-02-01"], ["p2", "PAT DOE", "CHAIR, DEPARTMENT OF Y", "2026-02-01"]]);
  assert.deepEqual([plan.rows_to_insert, plan.refused_by_name, plan.taken_by_appointment.map((x) => [x.plum_id, x.id])], [[], [], [["p2", "cand"]]]);
});

test("cc-476 D: a PLUM Book row the file dropped, with no open appointment left, goes inactive once and keeps its title and dates", async () => {
  const gone = (id: string, name: string, over: Row = {}) => official(id, name, "plum_book", { is_active: true, term_start: "2024-05-01", source_ids: { plum_id: `gone-${id}` }, ...over });
  const c = world(
    [plumRow(), gone("swept", "SWEPT ONE"), gone("bare", "BARE ONE"), gone("held", "HELD ONE"), gone("nom", "NOM INEE", { source_ids: { plum_id: "gone-nom", congress_nomination_id: "119-1-00" } }),
      gone("mem", "MEM BER", { source_ids: { plum_id: "gone-mem", congress_gov: "M1" } }), official("cand", "CAN DIDATE", "fec_bulk_cn", { is_active: true, source_ids: { plum_id: "gone-cand" } }),
      gone("off", "OFF ONE", { is_active: false }), gone("listed", "LISTED ONE", { source_ids: { plum_id: "elsewhere" } })],
    [edge("e-swept", "swept", "plum_book", {}, { is_current: true }), edge("e-held", "held", "congress_nominations", { to_id: "y" }), edge("e-bare", "bare", "plum_book", { ended_at: "2026-01-01" })]);
  const lines: Line[] = [...SERVING, ["elsewhere", "LISTED ONE", "AIDE, DEPARTMENT OF THE NAVY", "2025-02-01"]];
  const { plan } = await planned(c, lines, true);
  assert.deepEqual(plan.rows.filter((x) => x.id !== "o1").map((x) => [x.id, x.before, x.after]), [["swept", { is_active: true }, { is_active: false }], ["bare", { is_active: true }, { is_active: false }]]);
  assert.equal((plan.counts["rows"] as Row)["dropped"], 2);
  assert.deepEqual(reads(c.row("swept")), ["OLD POST", false, "2024-05-01", null]);
  for (const id of ["held", "nom", "mem", "cand", "listed"]) assert.equal(c.row(id)["is_active"], true, id);
  c.ops.length = 0;
  await go(c, lines);
  assert.deepEqual(c.ops, []);
});

// ── the edges ───────────────────────────────────────────────────────────────

const edgeWrites = (c: ReturnType<typeof client>) => c.ops.filter((o) => o.table === "entity_connections");
const edgeOf = (c: ReturnType<typeof client>, id: string) => (c.tables["entity_connections"] ?? []).find((r) => r["id"] === id) as Row & { metadata: Row };
const SERVING: Line[] = [["p1", "PAT DOE", "CHAIR, DEPARTMENT OF X", "2025-02-01"]];
const LEFT: Line[] = [["p1", "PAT DOE", "CHAIR, DEPARTMENT OF X", "2025-02-01", "2026-03-01"]];
const RECORD = {
  position_title: "CHAIR", start_date: "2025-02-01", end_date: null, is_current: true, source_date: SOURCE_DATE,
  appointment_type: "SCHEDULE C", plum_person_id: "p1", plum_position_id: "pos CHAIR, DEPARTMENT OF X", ended_at: null,
};

test("E: a confirmation's edge keeps every column and gains PLUM's record; the same record again writes nothing; a new end changes the record alone", async () => {
  const theirs = { position_title: "Chair of X", is_current: true, congress_nomination_id: "119-1-00" };
  const c = world([plumRow({ source_ids: { plum_id: "p1", congress_nomination_id: "119-1-00" } })], [edge("e1", "o1", "congress_nominations", { occurred_at: "2025-03-01" }, theirs)]);
  const before = structuredClone(edgeOf(c, "e1"));
  assert.equal((await go(c, SERVING)).updated, 1);
  assert.deepEqual(edgeOf(c, "e1"), { ...before, metadata: { ...theirs, plum_book: RECORD } });
  c.ops.length = 0;
  await go(c, SERVING);
  assert.deepEqual(c.ops, []);
  await go(c, LEFT);
  assert.deepEqual(edgeOf(c, "e1"), { ...before, metadata: { ...theirs, plum_book: { ...RECORD, end_date: "2026-03-01", is_current: false, ended_at: "2026-03-01" } } });
  assert.deepEqual(edgeWrites(c).map((o) => [o.kind, Object.keys(o.values)]), [["update", ["metadata"]]]);
});

test("F: a Wikidata head's edge is not written at all, nor is one of a source the import does not know", async () => {
  for (const source of ["wikidata", "somebody_else"]) {
    const c = world([plumRow({ metadata: { source: "wikidata_agency_leadership" } })], [edge("e1", "o1", source, {}, { is_head: true })]);
    const before = structuredClone(edgeOf(c, "e1"));
    await go(c, LEFT);
    assert.deepEqual([c.ops, edgeOf(c, "e1")], [[], before], source);
  }
});

test("G: an own edge that reads the file already is not written; one whose end changed is, and keeps a key the import does not set", async () => {
  const c = world([plumRow()]);
  await go(c, SERVING);
  const [own] = c.tables["entity_connections"] as [Row & { metadata: Row }];
  assert.deepEqual([own["evidence_source"], own["strength"], own["occurred_at"], own["ended_at"]], ["plum_book", 1, "2025-02-01", null]);
  own.metadata["noted"] = "by another";
  c.ops.length = 0;
  await go(c, SERVING);
  assert.deepEqual(c.ops, []);
  await go(c, LEFT);
  assert.deepEqual([own["strength"], own["ended_at"], own.metadata["end_date"], own.metadata["is_current"], own.metadata["noted"]], [0.5, "2026-03-01", "2026-03-01", false, "by another"]);
  assert.equal(edgeWrites(c).length, 1);
});

test("L: the sweep ends the import's own open edge of someone the file no longer has there, once, and nobody else's", async () => {
  const c = world(
    [plumRow(), official("o2", "GONE ONE", "plum_book"), official("o3", "CON FIRMED", "congress_nominations")],
    [edge("e2", "o2", "plum_book", {}, { is_current: true }), edge("e3", "o3", "congress_nominations", {}, { is_current: true })]);
  await go(c, SERVING);
  assert.deepEqual([edgeOf(c, "e2")["ended_at"], edgeOf(c, "e2").metadata["is_current"], edgeOf(c, "e3")["ended_at"]], [TODAY, false, null]);
  c.ops.length = 0;
  await go(c, SERVING);
  assert.deepEqual(c.ops, []);
});

test("H, I, J: a run gives Agriculture and Defense their people, and says which alias it used and what it left", async () => {
  const c = world([], [], [
    { id: "ag", name: "U.S. Department of Agriculture", acronym: "USDA", short_name: null, agency_type: "federal" },
    { id: "df", name: "Department of Defense", acronym: "DOD", short_name: null, agency_type: "federal" },
  ]);
  const { metadata } = await go(c, [
    ["p1", "AG ONE", "AIDE, DEPARTMENT OF AGRICULTURE", "2025-02-01"], ["p2", "DEF ONE", "AIDE, OFFICE OF THE SECRETARY OF WAR", "2025-02-01"],
    ["p3", "NAVY ONE", "AIDE, DEPARTMENT OF THE NAVY", "2025-02-01"],
  ]);
  assert.deepEqual((c.tables["entity_connections"] ?? []).map((e) => e["to_id"]), ["ag", "df"]);
  assert.equal(c.tables["officials"]?.length, 2);
  assert.deepEqual([metadata?.["unmatched_segments"], metadata?.["unmatched_occupancies"]], [1, 1]);
  assert.deepEqual(metadata?.["aliases_used"], [{ segment: "OFFICE OF THE SECRETARY OF WAR", agency: "DOD", occupancies: 1, current: 1 }]);
});

// ── the dry run and the plan ────────────────────────────────────────────────

const MANY: Line[] = [
  ["p1", "PAT DOE", "OLD POST, DEPARTMENT OF Y", "2021-02-01", "2024-01-01"], ["p1", "PAT DOE", "NEW POST, DEPARTMENT OF X", "2025-02-01"],
  ["p2", "NEW ONE", "AIDE, OFFICE OF THE SECRETARY OF WAR", "2025-02-01"], ["p3", "CON FIRMED", "CHAIR, DEPARTMENT OF X", "2025-02-01"],
  ["p4", "HEAD ONE", "SECRETARY, DEPARTMENT OF X", "2025-02-01"], ["p5", "NAVY ONE", "AIDE, DEPARTMENT OF THE NAVY", "2025-02-01"],
];
const manyWorld = () => world(
  [plumRow(), official("o3", "CON FIRMED", "congress_nominations", { source_ids: { congress_nomination_id: "119-1-00" } }),
    official("o4", "HEAD ONE", "wikidata_agency_leadership"), official("o6", "GONE ONE", "plum_book")],
  [edge("e1", "o1", "plum_book", {}, { position_title: "OLD POST", is_current: true }), edge("e3", "o3", "congress_nominations", {}, { is_current: true }),
    edge("e4", "o4", "wikidata", {}, { is_head: true }), edge("e6", "o6", "plum_book", {}, { position_title: "GONE POST" })],
  [{ id: "df", name: "Department of Defense", acronym: "DOD", short_name: null, agency_type: "federal" }]);

test("K: a dry run writes nothing, the version included, and is marked", async () => {
  const c = manyWorld();
  const before = structuredClone(c.tables);
  const { result, plan } = await planned(c, MANY);
  assert.deepEqual([c.ops, c.tables], [[], before]);
  assert.deepEqual([result.inserted, result.updated, result.failed, result.metadata?.["dry_run"], plan.dry_run], [0, 0, 0, true, true]);
});

test("K: the plan holds each write with what it replaces, and what was left alone", async () => {
  const { plan } = await planned(manyWorld(), MANY);
  assert.deepEqual(plan.rows_to_insert, [{ name: "NEW ONE", plum_id: "p2", plum_ids: ["p2"], agency: "DOD", role_title: "AIDE", is_active: true, term_start: "2025-02-01", term_end: null }]);
  assert.deepEqual(plan.rows.map((r) => [r.id, r.source, r.before, r.after]), [
    ["o1", "plum_book", { role_title: "OLD POST", is_active: false, term_start: null }, { role_title: "NEW POST", is_active: true, term_start: "2025-02-01" }],
    ["o3", "congress_nominations", { plum_id: null }, { plum_id: "p3" }], ["o4", "wikidata_agency_leadership", { plum_id: null }, { plum_id: "p4" }],
  ]);
  assert.deepEqual(plan.edges_to_insert.map((e) => [e.name, e.agency, e.before]), [["PAT DOE", "DOY", null], ["NEW ONE", "DOD", null]]);
  assert.deepEqual(plan.edges.map((e) => [e.name, e.before?.metadata["position_title"], e.after.metadata["position_title"]]), [["PAT DOE", "OLD POST", "NEW POST"]]);
  assert.deepEqual(plan.records.map((r) => [r.id, r.before, (r.after as Row)["position_title"]]), [["e3", null, "CHAIR"]]);
  assert.deepEqual(plan.stale, [{ id: "e6", official: "o6", title: "GONE POST" }]);
  assert.deepEqual(plan.left_alone, { congress_nominations: ["DOX CON FIRMED"], wikidata: ["DOX HEAD ONE"] });
  assert.deepEqual([plan.aliases_used.map((a) => a.agency), plan.unmatched_segments.map((u) => u.segment)], [["DOD"], ["DEPARTMENT OF THE NAVY"]]);
  assert.deepEqual(plan.counts["rows"], { insert: 1, ids_joined: 0, names_on_two_rows: 0, update: 3, activate: 1, deactivate: 0, dropped: 0, retitle: 1, dates_only: 0, plum_id: 2 });
  assert.deepEqual(plan.counts["name_links"], { congress_nominations: 1, wikidata_agency_leadership: 1 });
});

test("K: the applied run writes what the dry one planned, then stores the version; a second plans nothing", async () => {
  const c = manyWorld();
  const { plan: dry } = await planned(c, MANY);
  const { result, plan } = await planned(c, MANY, true);
  assert.deepEqual(plan, { ...dry, dry_run: false });
  assert.deepEqual([result.inserted, result.updated, result.failed], [1, 3 + 2 + 1 + 1 + 1, 0], "rows, edges in, edge changed, record, stale");
  assert.deepEqual(c.ops.at(-1)?.table, "pipeline_state");
  c.ops.length = 0;
  const again = await planned(c, MANY, true);
  assert.deepEqual([c.ops.map((o) => o.table), again.plan.rows, again.plan.edges, again.plan.edges_to_insert, again.plan.records, again.plan.stale], [["pipeline_state"], [], [], [], [], []]);
});

// ── the quiet week and the switch (cc-476 E, F) ─────────────────────────────

test("cc-476 E: a new file with nothing new in it writes no row and no edge; an edge whose end moved takes the new day", async () => {
  const c = world([plumRow()]);
  await go(c, SERVING);
  c.ops.length = 0;
  const later = (lines: Line[]) => runImport(c.db, file(lines), { apply: true, today: TODAY, index: { ...INDEX, last_change: "2026-11-09T11:00:00" } });
  await later(SERVING);
  assert.deepEqual(c.ops.map((o) => o.table), ["pipeline_state"]);
  await later(LEFT);
  const [own] = edgesIn(c) as [Row & { metadata: Row }];
  assert.deepEqual([own["ended_at"], own.metadata["source_date"]], ["2026-03-01", "2026-11-09"]);
});

const ON = { key: "plum_book_apply", value: { enabled: true } };
/** A whole run over `state`: PLUM's file is new unless the state row says so. */
async function whole(state: Row[], opts: RunOptions = {}, unreadable?: string) {
  const c = client({ ...manyWorld().tables, pipeline_state: structuredClone(state) }, unreadable);
  const logged: Array<[string, PipelineResult | string]> = [];
  let downloads = 0;
  const outside: Outside = {
    index: async () => INDEX,
    file: async () => { downloads++; return { ...file(MANY), bytes: 0 }; },
    startSync: async () => "log-1", completeSync: async (id, r) => { logged.push([id, structuredClone(r)]); }, failSync: async (id, why) => { logged.push([id, why]); },
  };
  await runPlumBook(c.db, opts, outside);
  return { c, downloads, log: logged[0]?.[1] as PipelineResult, logs: logged.length };
}

test("cc-476 F: with no switch row, another value or a failed read the run is dry: a marked log row with the plan's counts, and no state row", async () => {
  const value = (v: unknown) => [{ key: "plum_book_apply", value: v }];
  const cases: Array<[string, Row[], string?]> = [["absent", []], ["false", value({ enabled: false })], ["a string", value({ enabled: "true" })], ["one key more", value({ enabled: true, by: "hand" })], ["unreadable", [ON], "pipeline_state"]];
  for (const [name, state, unreadable] of cases) {
    const { c, log, logs, downloads } = await whole(state, {}, unreadable);
    assert.deepEqual(c.ops, [], name);
    assert.deepEqual([logs, downloads, log.inserted, log.updated, log.metadata?.["dry_run"]], [1, 1, 0, 0, true], name);
    assert.equal(((log.metadata?.["plan"] as Row)["rows"] as Row)["insert"], 1, name);
  }
});

test("cc-476 F: with the switch on the run writes and stores the version; --dry-run holds whatever the switch says", async () => {
  const wet = await whole([ON]);
  assert.deepEqual([wet.log.inserted, wet.log.metadata?.["dry_run"], wet.c.ops.at(-1)?.table], [1, false, "pipeline_state"]);
  const dry = await whole([ON], { dryRun: true });
  assert.deepEqual([dry.c.ops, dry.log.metadata?.["dry_run"]], [[], true]);
});

test("cc-476 F: an unchanged file is skipped, on or off, and --force reads it", async () => {
  const seen = { key: "plum_book_state", value: { last_change: INDEX.last_change } };
  for (const [state, opts, downloads] of [[[ON, seen], {}, 0], [[seen], {}, 0], [[ON, seen], { force: true }, 1]] as const) {
    const run = await whole([...state], opts);
    assert.deepEqual([run.downloads, run.logs, run.c.ops.length > 0], [downloads, 1, downloads === 1]);
  }
});

test("cc-476 F: the switch is on only at exactly {enabled: true}", async () => {
  assert.deepEqual(await applySwitch(client({ pipeline_state: [ON] }).db), { on: true, why: "pipeline_state.plum_book_apply is on" });
  assert.deepEqual(await applySwitch(client({ pipeline_state: [ON] }, "pipeline_state").db), { on: false, why: "pipeline_state.plum_book_apply could not be read: statement timeout" });
});

// ── a governor's row (cc-482 D) ─────────────────────────────────────────────

test("cc-482 D: a governor's row of an appointee's name changes nothing of the plan: not taken, not refused, and no second row of the name", async () => {
  const governor = official("gov", "Pat Doe", "wikidata_governors", { role_title: "Governor", is_active: true, source_ids: { wikidata_id: "Q1" }, jurisdictions: { short_name: "TN" } });
  const plum = official("o1", "PAT DOE", "plum_book");
  for (const others of [[], [plum]]) {
    const { plan: without } = await planned(world(structuredClone(others)), SERVING);
    for (const rows of [[governor, ...others], [...others, governor]]) assert.deepEqual((await planned(world(structuredClone(rows)), SERVING)).plan, without);
    assert.deepEqual([without.refused_by_name, without.rows_to_insert.length], [[], others.length === 0 ? 1 : 0]);
  }
});
