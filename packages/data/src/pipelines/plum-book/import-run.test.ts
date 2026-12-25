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
        act = () => values.map((v) => {
          const has = rows.find((r) => PAIR.every((k) => r[k] === v[k]));
          return has === undefined ? add(table, v) : how.ignoreDuplicates ? has : Object.assign(has, structuredClone(v));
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
  assert.equal(first.updated, 1);
  c.ops.length = 0;
  const second = await go(c, TWO_POSTS);
  assert.deepEqual(rowWrites(c), []);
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
  const { updated } = await go(c, [["p1", "CAM DIDATE", "AIDE, DEPARTMENT OF X", "2021-02-01", "2024-01-01"], ["p2", "NOM INEE", "ADVISOR, DEPARTMENT OF X", "2025-02-01", "2025-06-01"]]);
  assert.equal(updated, 2);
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
