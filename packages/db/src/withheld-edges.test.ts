/**
 * FIX-1470 — the withheld-edge rule, as a PostgREST filter and as its JS twin.
 *
 * The filter is a string the route hands PostgREST; nothing type-checks it.
 * So it is evaluated here the way Postgres would evaluate it (a term on a
 * NULL column is NULL, only `is.null` is true there; a row passes only when
 * the whole tree is TRUE) over every combination of evidence_source ×
 * from_type × to_type, and must agree with isWithheldEdge() on each. The
 * request supabase-js actually sends is read off a recording fetch, which
 * pins both `or=` parameters on a read that already had one.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import {
  isWithheldEdge,
  KEEP_SHOWN_EDGES_OR_FILTER,
  WITHHELD_EVIDENCE_SOURCE,
  WITHHOLD_OFFICIAL_EXTERNAL_EDGES,
  withoutWithheldEdges,
} from "./withheld-edges";

type Row = Record<string, string | null>;
type Tri = boolean | null;

/** Split a PostgREST logic list on its top-level commas. */
function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

/**
 * One PostgREST logic term under three-valued logic. Knows `is`, `eq`, `neq`
 * and nested `and(...)` / `or(...)`, and throws on anything else, so a new
 * term cannot pass unread.
 */
function evalTerm(term: string, row: Row): Tri {
  const group = /^(and|or)\((.*)\)$/.exec(term);
  if (group) return evalGroup(group[1] as "and" | "or", group[2] as string, row);
  const m = /^([a-z_]+)\.(is|eq|neq)\.(.+)$/.exec(term);
  assert.ok(m, `unparsed term ${term}`);
  const [, col, op, raw] = m as unknown as [string, string, string, string];
  assert.ok(col in row, `the case table has no ${col}`);
  const v = row[col] ?? null;
  if (op === "is") {
    assert.equal(raw, "null");
    return v === null;
  }
  if (v === null) return null;
  return op === "eq" ? v === raw : v !== raw;
}

function evalGroup(kind: "and" | "or", list: string, row: Row): Tri {
  const rs = splitTop(list).map((t) => evalTerm(t, row));
  if (kind === "or") {
    if (rs.includes(true)) return true;
    return rs.includes(null) ? null : false;
  }
  if (rs.includes(false)) return false;
  return rs.includes(null) ? null : true;
}

/** Every `or=` parameter on one request: the row passes when each is TRUE. */
const passesAll = (ors: string[], row: Row): boolean => ors.every((o) => evalGroup("or", o, row) === true);

const SOURCES = [WITHHELD_EVIDENCE_SOURCE, "votes", "investigation", null];
const TYPES = ["official", "financial_entity", "agency", "proposal"];
const CASES: Array<{ evidence_source: string | null; from_type: string; to_type: string }> = [];
for (const evidence_source of SOURCES)
  for (const from_type of TYPES)
    for (const to_type of TYPES) CASES.push({ evidence_source, from_type, to_type });

test("FIX-1470 W2: the or filter keeps exactly the rows isWithheldEdge() does not withhold", () => {
  assert.equal(CASES.length, 64);
  let withheld = 0;
  for (const row of CASES) {
    const kept = passesAll([KEEP_SHOWN_EDGES_OR_FILTER], row);
    assert.equal(kept, !isWithheldEdge(row), JSON.stringify(row));
    if (!kept) withheld++;
  }
  // external_relationships × the 7 of 16 type pairs with an official end.
  assert.equal(withheld, 7);
});

test("FIX-1470 W1: a NULL evidence_source and an external edge between two non-officials are kept", () => {
  for (const from_type of TYPES)
    for (const to_type of TYPES) {
      const row = { evidence_source: null, from_type, to_type };
      assert.equal(isWithheldEdge(row), false);
      assert.equal(passesAll([KEEP_SHOWN_EDGES_OR_FILTER], row), true);
    }
  for (const row of [
    { evidence_source: WITHHELD_EVIDENCE_SOURCE, from_type: "financial_entity", to_type: "financial_entity" },
    { evidence_source: WITHHELD_EVIDENCE_SOURCE, from_type: "financial_entity", to_type: "agency" },
  ]) {
    assert.equal(isWithheldEdge(row), false, JSON.stringify(row));
    assert.equal(passesAll([KEEP_SHOWN_EDGES_OR_FILTER], row), true, JSON.stringify(row));
  }
  // Either end being an official is enough; the type plays no part.
  assert.equal(isWithheldEdge({ evidence_source: WITHHELD_EVIDENCE_SOURCE, from_type: "official", to_type: "financial_entity" }), true);
  assert.equal(isWithheldEdge({ evidence_source: WITHHELD_EVIDENCE_SOURCE, from_type: "financial_entity", to_type: "official" }), true);
  assert.equal(isWithheldEdge({ evidence_source: WITHHELD_EVIDENCE_SOURCE, from_type: "official", to_type: "official" }), true);
});

test("FIX-1470 W2: the filter's literal, as PostgREST receives it", () => {
  assert.equal(
    KEEP_SHOWN_EDGES_OR_FILTER,
    "evidence_source.is.null,evidence_source.neq.external_relationships,and(from_type.neq.official,to_type.neq.official)",
  );
  assert.equal(WITHHOLD_OFFICIAL_EXTERNAL_EDGES, true, "FIX-1471 turns this off, with the /about/sources line");
});

test("FIX-1470 W2: with the switch off, the helper returns the query unchanged and isWithheldEdge withholds nothing", () => {
  let calls = 0;
  const fake = { or(_f: string) { calls++; return this; } };
  assert.equal(withoutWithheldEdges(fake, false), fake);
  assert.equal(calls, 0);
  for (const row of CASES) assert.equal(isWithheldEdge(row, false), false);
  // On, it adds exactly one or() with the keep filter.
  const seen: string[] = [];
  const rec = { or(f: string) { seen.push(f); return this; } };
  assert.equal(withoutWithheldEdges(rec), rec);
  assert.deepEqual(seen, [KEEP_SHOWN_EDGES_OR_FILTER]);
});

test("FIX-1470 W3: on a read that already has an or(), supabase-js sends both and both must hold", async () => {
  const urls: string[] = [];
  const recordingFetch = (async (input: Parameters<typeof fetch>[0]) => {
    urls.push(String(input));
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const db = createClient("http://127.0.0.1:54321", "sb_publishable_test", {
    global: { fetch: recordingFetch },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const id = "ca610f24-c365-4a9a-8415-6bdb581e9e14";
  const focus = `from_id.eq.${id},to_id.eq.${id}`;
  // The shape of OfficialGraph's read and the connections route's oversight read.
  await withoutWithheldEdges(
    db.from("entity_connections").select("id").or(focus),
  ).limit(200);
  assert.equal(urls.length, 1);
  const ors = new URL(urls[0] as string).searchParams.getAll("or").map((o) => o.replace(/^\(|\)$/g, ""));
  assert.deepEqual(ors, [focus, KEEP_SHOWN_EDGES_OR_FILTER]);

  const other = "11111111-2222-3333-4444-555555555555";
  const edge = (from_id: string, to_id: string, from_type: string, to_type: string, evidence_source: string | null) =>
    ({ from_id, to_id, from_type, to_type, evidence_source });
  // Panetta's LittleSis appointment: the focus holds, the keep filter does not.
  assert.equal(passesAll(ors, edge(id, other, "official", "financial_entity", WITHHELD_EVIDENCE_SOURCE)), false);
  // His vote edge: both hold.
  assert.equal(passesAll(ors, edge(id, other, "official", "proposal", "votes")), true);
  // Someone else's vote edge: the keep filter holds, the focus does not.
  assert.equal(passesAll(ors, edge(other, other, "official", "proposal", "votes")), false);
});
