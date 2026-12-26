/**
 * FIX-1468 (cc-342 G2) — plum-book's name match drops sitting members, links
 * one row or none, and a match writes the `plum_id` alone (cc-475 C). A name
 * alone reaches only the import's own rows and a confirmation's (cc-482 A, C).
 *
 * Runs via:  tsx --test src/pipelines/plum-book/resolve.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { isSittingMember, nameKey, plumLinkUpdate, resolvePlumNameMatch, type PlumNameRow } from "./resolve";

const NOW = "2026-11-28T00:00:00.000Z";

const BASE = { created_at: "2026-05-07T00:00:00Z", metadata: null };
const sitting   = (id: string): PlumNameRow => ({ ...BASE, id, tier: "elected",   is_active: true,  source_ids: { congress_gov: `B${id}` } });
const former    = (id: string): PlumNameRow => ({ ...BASE, id, tier: "former",    is_active: false, source_ids: { congress_gov: `B${id}` } });
const stub      = (id: string): PlumNameRow => ({ ...BASE, id, tier: "candidate", is_active: true,  source_ids: { fec_candidate_id: `H${id}` } });
const appointee = (id: string): PlumNameRow => ({ ...BASE, id, tier: "elected",   is_active: true,  source_ids: null });
/** The match for a person at agency `x`, with no row appointed anywhere unless `at` says so (`row|agency`). */
const match = (rows: PlumNameRow[], at: string[] = [], agencies: string[] = ["x"]) => resolvePlumNameMatch(rows, agencies, (row, agency) => at.includes(`${row}|${agency}`));
const plum      = (id: string): PlumNameRow => ({ ...appointee(id), metadata: { source: "plum_book" } });
const byName = (row: PlumNameRow) => ({ kind: "link", row, by: "name" });
const byPost = (row: PlumNameRow) => ({ kind: "link", row, by: "appointment" });
const refused = (row: PlumNameRow) => ({ kind: "refused", row });

test("G2: a sitting member is never linked", () => {
  assert.equal(isSittingMember(sitting("a")), true);
  assert.deepEqual(match([sitting("a")]), { kind: "none", sitting: ["a"] });
  // Beside one other row, the other row is the link — the member is dropped, not the name.
  assert.deepEqual(match([sitting("a"), plum("b")]), byName(plum("b")));
  // An inactive member with a bioguide is not sitting, so it stays a target.
  const inactive: PlumNameRow = { ...BASE, id: "c", tier: "elected", is_active: false, source_ids: { congress_gov: "Bc" } };
  assert.equal(isSittingMember(inactive), false);
  assert.deepEqual(match([inactive], ["c|x"]), byPost(inactive));
});

test("cc-482 A: a candidate, a state legislator, a judge or a former member alone under the name is taken only when appointed at the agency", () => {
  const legislator: PlumNameRow = { ...appointee("l"), source_ids: { openstates_id: "ocd-person/1" } };
  const judge: PlumNameRow = { ...appointee("j"), metadata: { source: "courtlistener" } };
  for (const row of [stub("s"), legislator, judge, former("f")]) {
    assert.deepEqual(match([row]), refused(row), row.id);
    assert.deepEqual(match([row], [`${row.id}|y`]), refused(row), `${row.id}: at another agency is not here`);
    assert.deepEqual(match([row], [`${row.id}|x`]), byPost(row), row.id);
    assert.deepEqual(match([row], [`${row.id}|y`], ["x", "y"]), byPost(row), `${row.id}: at the second of the person's agencies`);
  }
});

test("cc-482 A: a PLUM Book row or a confirmation's alone is taken, appointed there or not", () => {
  for (const source of ["plum_book", "congress_nominations"]) {
    const row: PlumNameRow = { ...appointee("p"), metadata: { source } };
    assert.deepEqual([match([row]), match([row], ["p|x"])], [byName(row), byName(row)], source);
    assert.deepEqual(match([sitting("m"), row], ["m|x"]), byName(row), `${source} beside a sitting member`);
  }
});

test("cc-482 C: a Wikidata head's row alone is taken only when appointed at the agency", () => {
  const head: PlumNameRow = { ...appointee("w"), metadata: { source: "wikidata_agency_leadership" } };
  assert.deepEqual([match([head]), match([head], ["w|x"])], [refused(head), byPost(head)]);
});

test("C: the write of a match is the plum_id and nothing else", () => {
  assert.deepEqual(plumLinkUpdate(former("f").source_ids, "usplum-1", NOW), { source_ids: { congress_gov: "Bf", plum_id: "usplum-1" }, updated_at: NOW });
  assert.deepEqual(plumLinkUpdate(stub("s").source_ids, "usplum-3", NOW), { source_ids: { fec_candidate_id: "Hs", plum_id: "usplum-3" }, updated_at: NOW });
  assert.deepEqual(plumLinkUpdate(null, "usplum-2", NOW), { source_ids: { plum_id: "usplum-2" }, updated_at: NOW });
});

test("G2: two rows left after the members are dropped → none linked, both named", () => {
  assert.deepEqual(
    match([stub("y"), sitting("m"), former("x")]),
    { kind: "ambiguous", ids: ["x", "y"] },
  );
  assert.deepEqual(match([]), { kind: "none", sitting: [] });
  // The same row read twice is one row, not a collision.
  assert.deepEqual(match([plum("y"), plum("y")]), byName(plum("y")));
});

test("G2: the answer does not depend on the order the rows were read", () => {
  const sets: PlumNameRow[][] = [
    [sitting("a"), stub("b")],
    [sitting("a"), plum("b")],
    [stub("b"), former("c"), appointee("d")],
    [sitting("a"), sitting("e")],
    [former("c")],
  ];
  for (const rows of sets) {
    const forward = match(rows);
    assert.deepEqual(match([...rows].reverse()), forward);
    assert.deepEqual(match([...rows.slice(1), rows[0]!]), forward);
  }
});

// ── two or more rows of the name (FIX-1549, cc-476 C) ───────────────────────

const from = (id: string, source: string, created_at = "2026-05-07T00:00:00Z"): PlumNameRow => ({ ...appointee(id), created_at, metadata: { source } });
const taken = (rows: PlumNameRow[], at: string[], agencies?: string[]) => { const m = match(rows, at, agencies); return m.kind === "link" ? [m.row.id, m.by] : m.kind; };

test("cc-476 C: of the rows of a name, the one appointed at the agency; none there, none", () => {
  const rows = [from("a", "plum_book"), stub("b")];
  assert.deepEqual(taken(rows, ["a|x"]), ["a", "appointment"]);
  assert.deepEqual(taken(rows, ["b|x"]), ["b", "appointment"], "whatever its source");
  assert.equal(taken(rows, []), "ambiguous");
  assert.equal(taken(rows, ["a|y"]), "ambiguous", "at another agency is not here");
});

test("cc-476 C: a confirmation's row before a PLUM Book one, that before any other, the oldest within a kind; a Wikidata head's never", () => {
  const all = [from("wiki", "wikidata_agency_leadership", "2026-05-01T00:00:00Z"), from("fec", "fec_bulk_cn", "2026-05-02T00:00:00Z"), from("plum-new", "plum_book", "2026-07-01T00:00:00Z"),
    from("plum-old", "plum_book", "2026-05-09T00:00:00Z"), from("nom", "congress_nominations", "2026-12-24T00:00:00Z")];
  const here = all.map((r) => `${r.id}|x`);
  const order: string[] = [];
  for (let left = all; left.length > 1;) {
    const t = taken(left, here);
    if (typeof t === "string") { order.push(t); break; }
    order.push(t[0] as string);
    left = left.filter((r) => r.id !== t[0]);
  }
  assert.deepEqual(order, ["nom", "plum-old", "plum-new", "fec"]);
  assert.equal(taken([all[0] as PlumNameRow, stub("b")], here), "ambiguous");
  assert.deepEqual(taken([...all].reverse(), here), ["nom", "appointment"], "whatever the order read");
});

test("cc-476 C: a sitting member is dropped first, appointed or not; then the row left is judged as if alone", () => {
  assert.deepEqual(taken([sitting("m"), from("a", "plum_book"), stub("b")], ["m|x", "b|x"]), ["b", "appointment"]);
  assert.deepEqual(taken([sitting("m"), from("b", "plum_book")], ["m|x"]), ["b", "name"]);
  assert.equal(taken([sitting("m"), stub("b")], ["m|x"]), "refused");
  assert.equal(taken([from("wiki", "wikidata_agency_leadership")], []), "refused", "one row links by its name only when its source is the import's or a confirmation's");
});

test("cc-476 C: a person at two agencies: the first in the file with a row appointed there", () => {
  const rows = [from("a", "plum_book"), from("n", "congress_nominations")];
  assert.deepEqual(taken(rows, ["a|x", "n|y"], ["x", "y"]), ["a", "appointment"]);
  assert.deepEqual(taken(rows, ["n|y"], ["x", "y"]), ["n", "appointment"]);
});

test("a name's key: any case, one space between words", () => {
  assert.equal(nameKey("  Adam  SCHEINMAN "), "adam scheinman");
});
