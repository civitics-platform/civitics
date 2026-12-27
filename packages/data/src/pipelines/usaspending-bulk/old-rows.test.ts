/**
 * cc-499 D, cc-503 C — the old API loader's contract rows (FIX-1298): the read is
 * one bounded SELECT, the delete and the revert one DO block each, the delete
 * refuses as committed, and the rule that fills it in. What the delete does is in
 * old-rows.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { DELETE, PROVE, READ, REVERT, rule } from "./old-rows-files";

const code = (sql: string) => sql.replace(/^\s*--.*$/gm, "");

test("cc-499 D: bounded SELECTs, and two DO blocks with no COMMIT in them", () => {
  for (const [sql, limit] of [[READ, "180s"], [PROVE, "600s"]] as const) {
    const read = code(sql).trim();
    assert.ok(read.startsWith(`SET LOCAL statement_timeout = '${limit}';\nWITH `));
    assert.equal(read.split(";\n").length, 2);
    assert.doesNotMatch(read.replace(/'(?:[^']|'')*'/g, ""), /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE)\b/);
  }
  for (const sql of [DELETE, REVERT]) {
    const block = code(sql).trim();
    assert.match(block, /^DO \$\$\n[\s\S]*\nEND \$\$;$/);
    assert.equal(block.match(/\$\$/g)?.length, 2);
    assert.doesNotMatch(block, /\bCOMMIT;|\bROLLBACK\b/);
  }
});

test("cc-503 C: as committed the delete is not filled in, and it takes nothing that is not in the copy", () => {
  assert.match(DELETE, /c_expected CONSTANT integer := NULL;\n {2}c_take {5}CONSTANT jsonb {3}:= '\{\}';\n {2}c_renamed {2}CONSTANT jsonb {3}:= '\{\}';\n {2}c_keep {5}CONSTANT text\[\] {2}:= '\{\}';/);
  assert.deepEqual(code(DELETE).match(/DELETE FROM public\.\w+[^;]*/g), [
    "DELETE FROM public.financial_relationships fr USING fix1298_pairs p, public.fix1298_old_rows c WHERE p.id = fr.id AND c.id = fr.id",
  ]);
  assert.match(DELETE, /REVOKE ALL ON public\.fix1298_old_rows FROM PUBLIC, anon, authenticated, service_role;/);
  for (const name of ["entity_connections.evidence_ids", "contract-flow-rollups-refresh"]) assert.ok(DELETE.includes(name), "what holds the ids is named");
});

test("cc-503 C: the read and the delete class a row by the same text, and neither scans the index whole", () => {
  const flat = (s: string) => code(s).replace(/\s+/g, " ");
  const until = (s: string) => flat(s.slice(s.indexOf("WITH old AS MATERIALIZED"), s.indexOf("), classed AS MATERIALIZED")));
  const cases = (s: string) => flat(s.slice(s.indexOf("CASE WHEN s.n > 1"), s.indexOf("ELSE 'another company' END AS class")));
  assert.equal(until(DELETE), until(READ));
  assert.equal(cases(DELETE), cases(READ));
  assert.ok(until(READ).length > 1_000 && cases(READ).length > 300);
  for (const sql of [READ, DELETE]) {
    assert.doesNotMatch(code(sql), /usaspending_award_id IS NOT NULL|usaspending_award_id ~ /, "after a load a whole scan looks every key up in the table");
    assert.doesNotMatch(code(sql).slice(0, code(sql).indexOf("), of_number")), /fr\.relationship_type = /, "the enum's own index would be read for every number");
  }
});

// ── The rule ────────────────────────────────────────────────────────────────

type Row = { class: string; number: string; key: string | null; old_cents: number; keyed_cents: number | null; keyed_rows: number; recipient: string; keyed_recipient: string | null };
const row = (number: string, kind: string, over: Partial<Row> = {}): Row => ({
  class: kind, number, key: `CONT_AWD_${number}_9700_-NONE-_-NONE-`, old_cents: 10_000, keyed_cents: 10_500, keyed_rows: 1, recipient: "ACME INC", keyed_recipient: "ACME INC", ...over,
});
const APART = "twin, over 25 % apart";
const outputOf = (rows: Row[], says = rows.length) =>
  ["SET", ...rows.map((r) => JSON.stringify({ section: "row", ...r })), JSON.stringify({ section: "end", rows: says })].join("\n");
const names = (l: Array<{ number: string }>) => l.map((r) => r.number);

test("cc-503 C1–C4: twins go; a pair far apart or renamed goes when USASpending agrees; the rest stays with its reason", async () => {
  const { sortRows, SEEN } = await rule();
  const [seen, [was, now]] = Object.entries(SEEN as Record<string, [string, string]>)[0]!;
  const rows = [
    row("TWIN", "twin"),
    row("AGREES", APART, { keyed_cents: 50_000 }), row("DIFFERS", APART, { keyed_cents: 50_000 }), row("SILENT", APART, { keyed_cents: 50_000 }),
    // Craig has seen the pair; prod may write the names with other commas.
    row(seen, "renamed", { recipient: was.toLowerCase().replace(/,/g, ""), keyed_recipient: now }),
    row("NEWNAME", "renamed", { keyed_recipient: "ACME HOLDINGS" }), row("WRONGNAME", "renamed", { keyed_recipient: "OTHER CO" }),
    row("WAIT", "keyed row not reached"), row("MANY", "several of the company", { keyed_rows: 2 }), row("0002", "several other awards", { keyed_rows: 64, keyed_recipient: "DRS" }),
    row("0059", "another company", { keyed_recipient: "NORTHROP" }), row("NONE", "no keyed row", { key: null, keyed_cents: null, keyed_rows: 0, keyed_recipient: null }),
  ];
  const records = new Map<string, number | null>([
    ["AGREES", 47_700], ["DIFFERS", 47_600], ["SILENT", null], [seen, 10_500], ["NEWNAME", 10_500], ["WRONGNAME", 900_000],
  ].map(([n, c]) => [`CONT_AWD_${n}_9700_-NONE-_-NONE-`, c as number | null]));
  const l = sortRows(rows, records);
  assert.deepEqual([names(l.twins), names(l.agreed), names(l.renamed), names(l.waits)], [["TWIN"], ["AGREES"], [seen], ["NEWNAME"]], "5 % of the record, and no more");
  assert.deepEqual(l.stays.map((r: Row & { why: string }) => [r.number, r.why]), [
    ["DIFFERS", "the keyed row is not within 5 % of USASpending's $476"], ["SILENT", "USASpending did not answer"],
    ["WRONGNAME", "the keyed row is not within 5 % of USASpending's $9,000"], ["WAIT", "the load has not reached its keyed row"],
    ["MANY", "2 keyed rows under the number, more than one of the same company"], ["0002", "the number is 64 other awards', the largest DRS, $105"],
    ["0059", "the number is another company's: NORTHROP, $105"], ["NONE", "no keyed row: April's total is all we hold"],
  ]);
  assert.deepEqual(names(sortRows(rows, records, new Set(["NEWNAME"])).renamed), [seen, "NEWNAME"], "his yes takes it");
  assert.deepEqual(names(sortRows([{ ...rows[4]!, keyed_recipient: "SOMEBODY ELSE" }], records).waits), [seen], "his yes was to two names, not to a number");
  assert.throws(() => sortRows([row("X", "a new class")], records), /does not know/);
});

test("cc-503 C5: the records are asked for once, one a second, only where the rule needs them; twenty silences end it", async () => {
  const { askRecords, REFUSALS_IN_A_ROW } = await rule();
  const asked: string[] = [], slept: number[] = [];
  const deps = { nowMs: () => 0, sleep: async (ms: number) => { slept.push(ms); }, total: async (k: string) => { asked.push(k.split("_")[2]!); return k.includes("SILENT") ? null : 5; } };
  const rows = [row("TWIN", "twin"), row("A", APART), row("SILENT", APART), row("B", "renamed"), row("0059", "another company")];
  const known = new Map<string, number | null>();
  assert.deepEqual(await askRecords(rows, known, deps), { asked: 3, refused: false });
  assert.deepEqual([asked, slept], [["A", "SILENT", "B"], [1000, 1000, 1000]]);
  await askRecords(rows, known, deps);
  assert.deepEqual(asked, ["A", "SILENT", "B", "SILENT"], "a second run asks for what is missing only");
  const many = Array.from({ length: 50 }, (_, i) => row(`SILENT${i}`, APART));
  assert.deepEqual(await askRecords(many, new Map(), deps), { asked: REFUSALS_IN_A_ROW, refused: true });
});

test("cc-503 C5: a cut-off read is refused; the copy holds the rule's answer; the report puts the new pairs first", async () => {
  const { parseRead, sortRows, fillDelete, report } = await rule();
  const rows = [row("TWIN", "twin"), row("AGREES", APART), row("O'KEEP", APART, { keyed_cents: 1 }), row("NEWNAME", "renamed", { keyed_recipient: "ACME HOLDINGS" }), row("0059", "another company")];
  assert.deepEqual(parseRead(outputOf(rows)), rows.map((r) => ({ section: "row", ...r })));
  assert.throws(() => parseRead(outputOf(rows, 6)), /holds 5 rows and says 6/);
  assert.throws(() => parseRead(outputOf(rows).split("\n").slice(0, -1).join("\n")), /0 `end` lines/);
  const records = new Map(rows.map((r) => [r.key, 10_500]));
  const lists = sortRows(rows, records);
  const copy: string = fillDelete(DELETE, lists);
  assert.ok(copy.includes("c_expected CONSTANT integer := 2;"));
  assert.ok(copy.includes(`c_take     CONSTANT jsonb   := '{"AGREES":10500}';`));
  assert.ok(copy.includes("c_renamed  CONSTANT jsonb   := '{}';"), "a pair that waits for his yes does not go");
  assert.ok(copy.includes("c_keep     CONSTANT text[]  := ARRAY['NEWNAME', 'O''KEEP']::text[];"));
  assert.throws(() => fillDelete(copy, lists), /is it the committed file/);
  const said: string[] = report(lists);
  assert.match(said.filter(Boolean)[0]!, /^NEW, FOR CRAIG'S YES: 1 pair/);
  assert.match(said.join("\n"), /STAY, another company: 1, April's \$100\n {2}0059 {2}ACME INC {2}April \$100: the number is another company's: ACME INC, \$105/);
  assert.ok(report(lists, 0).some((l: string) => l.includes("… and 1 more")));
});
