/**
 * cc-475: the whole import over an in-memory client: whose row it writes, whose
 * edge it leaves alone, and that a second run writes nothing. Each test names
 * its decision.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { runImport, type FtmEntity, type ParsedEntities } from "./index";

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

/** Tables as arrays, and the PostgREST calls the import makes. `ops` holds the writes. */
function client(tables: Record<string, Row[]>) {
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
      maybeSingle: () => Promise.resolve({ data: run().data[0] ?? null, error: null }),
      update: (values: Row) => { ops.push({ table, kind: "update", values }); act = (hit) => { for (const r of hit) Object.assign(r, structuredClone(values)); return hit; }; return q; },
      insert: (values: Row[]) => { ops.push({ table, kind: "insert", values }); act = () => values.map((v) => add(table, v)); return q; },
      upsert: (values: Row[], how: { ignoreDuplicates: boolean }) => {
        ops.push({ table, kind: "upsert", values });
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
const go = (c: ReturnType<typeof client>, lines: Line[]) => runImport(c.db, file(lines), { today: TODAY, sourceDate: SOURCE_DATE });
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

test("C: a candidate's row and a nominee's, linked by name, get the plum_id and keep the rest", async () => {
  const kept = { role_title: "Candidate for Representative", is_active: true, term_start: "2020-01-03", term_end: null };
  const c = world([
    official("cand", "Cam Didate", "fec_bulk_cn", { tier: "candidate", ...kept, source_ids: { fec_candidate_id: "H1" } }),
    official("nom", "Nom Inee", "congress_nominations", { role_title: "Under Secretary of X", is_active: true, source_ids: { congress_nomination_id: "119-1-00" } }),
  ]);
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

// ── the edges ───────────────────────────────────────────────────────────────

const edge = (id: string, from_id: string, source: string, over: Row = {}, metadata: Row = {}): Row => ({
  id, from_type: "official", from_id, to_type: "agency", to_id: "x", connection_type: "appointment",
  evidence_source: source, strength: 1, occurred_at: "2025-02-01", ended_at: null, derived_at: "2026-01-01", ...over, metadata,
});
const plumRow = (over: Row = {}) => official("o1", "PAT DOE", "plum_book", { source_ids: { plum_id: "p1" }, ...over });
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
