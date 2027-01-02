/**
 * cc-549 (FIX-1469) — the ids switch, `pipeline_state.littlesis_ids_apply`.
 *
 * On: an id beats a stored tie to a financial_entities row, a name ties no person
 * to any row, and a person takes the row that carries their own LittleSis id
 * before a new one is made. Off: the import as cc-548 left it, which the other
 * files here pin. Orgs are matched alike in both.
 *
 * Clone (CIVITICS_CLONE_TESTS=1): which of a person's own rows is taken, over rows
 * this file makes, inside one BEGIN … ROLLBACK.
 *
 * Runs via:  tsx --test src/pipelines/littlesis/ids-switch.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openClone } from "../../__tests__/lib/clone-db";
import { APPLY_SWITCH_KEY, applySwitch } from ".";
import { pass1AnchorMatch, type AnchorMatch } from "./expand";
import { indexEntityRows, indexOfficialsByIds, indexOfficialsByLastName, matchOrg, matchPerson, type FinancialEntityRow, type MatchIndex, type StoredOfficialName } from "./matcher";
import type { LittleSisEntity } from "./util";
import { placeHop1 } from "./writer";

const person = (id: number, name: string, extra: Partial<LittleSisEntity> = {}): LittleSisEntity => ({ id, name, primary_ext: "Person", ...extra });
const org = (id: number, name: string): LittleSisEntity => ({ id, name, primary_ext: "Org" });
const rep = (bioguide_id: string) => ({ extensions: { ElectedRepresentative: { bioguide_id } } });
const official = (id: string, full_name: string, congress_gov: string): StoredOfficialName =>
  ({ id, full_name, first_name: null, last_name: full_name.split(" ").pop()!, metadata: null, role_title: null, source_ids: { congress_gov } });

const ROWS: FinancialEntityRow[] = [
  { id: "fe-elm", canonical_name: "ELM ED", entity_type: "individual", littlesis_id: null },
  { id: "fe-own-1", canonical_name: "FAY FIR", entity_type: "individual", littlesis_id: "7" },
  { id: "fe-own-2", canonical_name: "FAY FIR", entity_type: "individual", littlesis_id: "7" },
  { id: "fe-acme", canonical_name: "ACME", entity_type: "corporation", littlesis_id: null },
  { id: "fe-twin-1", canonical_name: "TWIN", entity_type: "pac", littlesis_id: null },
  { id: "fe-twin-2", canonical_name: "TWIN", entity_type: "other", littlesis_id: null },
];
function indexed(ids: boolean, officials: StoredOfficialName[] = []): MatchIndex & { ownRows: Map<number, string[]> } {
  const idx = { officialsByIds: indexOfficialsByIds(officials), officialsByLastName: indexOfficialsByLastName(officials), personsBySortKey: new Map(), orgsByCanonical: new Map(), ownRows: new Map<number, string[]>() };
  assert.equal(indexEntityRows(ROWS, idx, { ids }), 3, "individuals seen");
  return idx;
}

test("the switch: exactly {enabled: true} is on, and one that cannot be read fails the run", async () => {
  const db = (answer: { data: unknown; error: { message: string } | null }) => ({
    from: (t: string) => { assert.equal(t, "pipeline_state"); return { select: () => ({ eq: (_: string, k: string) => { assert.equal(k, APPLY_SWITCH_KEY); return { maybeSingle: async () => answer }; } }) }; },
  });
  const on = async (value: unknown) => (await applySwitch(db({ data: value === undefined ? null : { value }, error: null }))).on;
  assert.deepEqual([await on({ enabled: true }), await on(undefined), await on({ enabled: false }), await on({ enabled: true, by: "hand" }), await on(true)], [true, false, false, false, false]);
  await assert.rejects(applySwitch(db({ data: null, error: { message: "timeout" } })), /littlesis_ids_apply could not be read: timeout/);
});

// ── 1. An id beats a stored tie to a financial_entities row ─────────────────

async function pass1(entities: LittleSisEntity[], known: [number, AnchorMatch][], ids: boolean | undefined, officials: StoredOfficialName[]) {
  const path = join(tmpdir(), `ls-ids-${process.pid}.json.gz`);
  writeFileSync(path, gzipSync(entities.map((e) => JSON.stringify(e)).join("\n")));
  try { return await pass1AnchorMatch(path, indexed(ids ?? false, officials), new Map(known), ids); } finally { rmSync(path, { force: true }); }
}

test("rule 1: an id moves a person off a financial_entities row; off, and by default, it does not", async () => {
  const officials = [official("o-ann", "Ann Alder", "A000001"), official("o-bo", "Bo Birch", "B000001"), official("o-two", "Bo Birch", "B000002")];
  const row = (civitics_id: string): AnchorMatch => ({ civitics_type: "financial_entity", civitics_id, confidence: "medium" });
  const people = [
    person(1, "Ann Alder", rep("A000001")),               // an id names the official
    person(2, "Cy Cedar"),                                 // no id
    person(3, "Cy Cedar", rep("A000001")),                 // an id of another surname: it contradicts nothing it can prove
    person(4, "Bo Birch", rep("B000001")),                 // tied to an official already, whatever its id says
    org(5, "Acme"),
  ];
  const known: [number, AnchorMatch][] = [[1, row("fe-1")], [2, row("fe-2")], [3, row("fe-3")], [4, { civitics_type: "official", civitics_id: "o-two", confidence: "high" }], [5, row("fe-5")], [99, row("fe-gone")]];
  const on = await pass1(people, known, true, officials);
  assert.deepEqual([...on.moved], [1]);
  assert.deepEqual(on.anchorMap.get(1), { civitics_type: "official", civitics_id: "o-ann", confidence: "high", by: "bioguide" });
  // Rule 3: every other stored tie stays, one of a person the file no longer has too.
  assert.deepEqual([2, 3, 4, 5, 99].map((n) => on.anchorMap.get(n)), known.slice(1).map(([, a]) => a));
  assert.deepEqual(on.ambiguous, []);
  for (const ids of [false, undefined]) {
    const off = await pass1(people, known, ids, officials);
    assert.deepEqual([[...off.moved], [...off.anchorMap]], [[], known]);
  }
});

// ── 2. A name ties no person to any row ─────────────────────────────────────

test("rule 2: on, no individual is held by name, so the donor branch answers nobody; an org is matched as before", () => {
  const on = indexed(true), off = indexed(false);
  assert.deepEqual([on.personsBySortKey.size, [...on.ownRows]], [0, [[7, ["fe-own-1", "fe-own-2"]]]]);
  assert.deepEqual([off.personsBySortKey.size, off.ownRows.size], [2, 0]);
  assert.deepEqual(matchPerson(person(10, "Ed Elm"), off), { kind: "medium", civitics_type: "financial_entity", civitics_id: "fe-elm" });
  for (const name of ["Ed Elm", "Fay Fir"]) assert.deepEqual(matchPerson(person(10, name), on), { kind: "miss" }, name);
  assert.deepEqual(on.orgsByCanonical, off.orgsByCanonical);
  for (const name of ["Acme", "Twin", "Nobody"]) assert.deepEqual(matchOrg(org(11, name), on), matchOrg(org(11, name), off), name);
  assert.equal(matchOrg(org(11, "Acme"), on).kind, "high");
});

/** A connection that answers each statement by its shape, and keeps what it was asked. */
function connection(own: { ls: string; id: string }[] = []) {
  const asked: string[] = [], made: unknown[][] = [];
  const query = async (sql: string, params: unknown[] = []) => {
    if (sql.includes("resolve_entity_by_canonical")) { asked.push(`${params[0]}|${params[1]}`); return { rows: [{ id: params[0] === "KNOWN" ? "fe-known" : null }] }; }
    if (sql.includes("INSERT INTO public.financial_entities")) { made.push(params); return { rows: [{ id: `new-${made.length}` }] }; }
    assert.match(sql, /unnest/);
    return { rows: own };
  };
  return { asked, made, pool: { query } as unknown as Parameters<typeof placeHop1>[0] };
}
const hop1 = [person(20, "Gus Gum"), person(21, "Gus Gum"), person(22, "Fay Fir"), org(30, "Known"), org(31, "Holly Inc"), org(32, "Holly Inc")];

test("rule 2: on, two people of one name get two rows, and no person is asked of resolve_entity_by_canonical", async () => {
  const c = connection([{ ls: "22", id: "fe-own-2" }, { ls: "22", id: "fe-own-1" }]);
  const r = await placeHop1(c.pool, hop1, new Map([[22, ["fe-own-1", "fe-own-2"]]]));
  assert.deepEqual(c.asked, ["KNOWN|null", "HOLLY|null"]);
  assert.deepEqual([20, 21, 22, 30].map((n) => r.idMap.get(n)), ["new-1", "new-2", "fe-own-2", "fe-known"]);
  assert.equal(r.idMap.get(31), r.idMap.get(32));
  assert.deepEqual([r.ownRow, r.inserted, r.matched, r.failed, [...r.matchedLsIds]], [1, 3, 1, 0, [30]]);
  // The row made of a person carries their id, which is how the next run knows it.
  assert.deepEqual(c.made.slice(0, 2).map((p) => [p[0], p[2], (JSON.parse(p[3] as string) as { littlesis_id: number }).littlesis_id]), [["GUS GUM", "individual", 20], ["GUS GUM", "individual", 21]]);
});

test("off, a person is asked by name and two of one name share a row, as before", async () => {
  const c = connection();
  const r = await placeHop1(c.pool, hop1);
  assert.deepEqual(c.asked, ["GUS GUM|individual", "FAY FIR|individual", "KNOWN|null", "HOLLY|null"]);
  assert.equal(r.idMap.get(20), r.idMap.get(21));
  assert.deepEqual([r.ownRow, r.inserted, r.matched], [0, 3, 1]);
});

test("a person's own row: the one a relationship points at, else the lowest id, and none that another person holds", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  const id = (n: number): string => `00000000-0000-4000-8000-00000549${String(n).padStart(4, "0")}`;
  try {
    await c.query("BEGIN");
    for (const [n, ls] of [[1, 990000001], [2, 990000001], [3, 990000002], [4, 990000002], [5, 990000003]] as const) {
      await c.query(`INSERT INTO public.financial_entities (id, canonical_name, display_name, entity_type, metadata) VALUES ($1, 'ZZ TEST PERSON', 'Zz Test Person', 'individual', $2)`,
        [id(n), JSON.stringify({ source: "littlesis", littlesis_id: ls })]);
    }
    await c.query(`INSERT INTO public.external_relationships (source, source_id, from_type, from_id, to_type, to_id, connection_type, raw_category, match_confidence)
                   VALUES ('littlesis', 'zz-test-549', 'financial_entity', $1, 'financial_entity', $2, 'member_of', '3', 'medium')`, [id(5), id(2)]);
    await c.query(`INSERT INTO public.external_source_refs (source, external_id, entity_type, entity_id) VALUES ('littlesis', '990000009', 'financial_entity', $1)`, [id(5)]);
    const r = await placeHop1(c, [990000001, 990000002, 990000003].map((n) => person(n, "Zz Test Person")),
      new Map([[990000001, [id(1), id(2)]], [990000002, [id(4), id(3)]], [990000003, [id(5)]]]));
    assert.deepEqual([r.idMap.get(990000001), r.idMap.get(990000002), r.ownRow, r.inserted, r.failed], [id(2), id(3), 2, 1, 0]);
    const made = await c.query("SELECT canonical_name, entity_type, donor_fingerprint, metadata->>'littlesis_id' AS ls FROM public.financial_entities WHERE id = $1", [r.idMap.get(990000003)]);
    assert.deepEqual(made.rows, [{ canonical_name: "ZZ TEST PERSON", entity_type: "individual", donor_fingerprint: null, ls: "990000003" }]);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
