/**
 * cc-499 D — the three files on the old API loader's contract rows (FIX-1298): the
 * read is one bounded SELECT, the delete and the revert one DO block each, and the
 * delete refuses as committed. What the delete does is in old-rows.clone.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { DELETE, READ, REVERT } from "./old-rows-files";

const code = (sql: string) => sql.replace(/^\s*--.*$/gm, "");

test("cc-499 D: one bounded SELECT, and two DO blocks with no COMMIT in them", () => {
  const read = code(READ).trim();
  assert.match(read, /^SET LOCAL statement_timeout = '180s';\nWITH /);
  assert.equal(read.split(";\n").length, 2);
  assert.doesNotMatch(read.replace(/'(?:[^']|'')*'/g, ""), /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE)\b/);
  for (const sql of [DELETE, REVERT]) {
    const block = code(sql).trim();
    assert.match(block, /^DO \$\$\n[\s\S]*\nEND \$\$;$/);
    assert.equal(block.match(/\$\$/g)?.length, 2);
    assert.doesNotMatch(block, /\bCOMMIT;|\bROLLBACK\b/);
  }
});

test("cc-499 D: as committed the delete is not filled in, and only the twins' copy is deleted from the table", () => {
  assert.match(DELETE, /c_expected CONSTANT integer := NULL;\n {2}c_take {5}CONSTANT text\[\] {2}:= '\{\}';\n {2}c_keep {5}CONSTANT text\[\] {2}:= '\{\}';/);
  assert.deepEqual(code(DELETE).match(/DELETE FROM public\.\w+[^;]*/g), [
    "DELETE FROM public.financial_relationships fr USING public.fix1298_old_rows c WHERE c.id = fr.id",
  ]);
  assert.match(DELETE, /REVOKE ALL ON public\.fix1298_old_rows FROM PUBLIC, anon, authenticated, service_role;/);
});

test("cc-499 D: the read and the delete tell an old row, a twin and a pair that differs the same way", () => {
  for (const rule of [
    /fr\.usaspending_award_id IS NOT NULL AND fr\.usaspending_award_id !~ '\^\(CONT\|ASST\)_'/,
    /JOIN old_key o ON o\.number = split_part\(fr\.usaspending_award_id, '_', 3\)\n\s+WHERE fr\.usaspending_award_id IS NOT NULL AND fr\.usaspending_award_id ~ '\^CONT_'/,
    /k\.metadata \? 'amount_basis'/,
    /> 0\.25 \* abs\((?:c\.)?keyed_cents\)/,
  ]) for (const sql of [READ, DELETE]) assert.match(code(sql), rule);
  for (const name of ["entity_connections.evidence_ids", "contract-flow-rollups-refresh"]) assert.ok(DELETE.includes(name), "what holds the ids is named");
});
