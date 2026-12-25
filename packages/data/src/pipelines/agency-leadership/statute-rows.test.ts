/**
 * cc-470 — the two files that read and delete the officials rows named after
 * laws (FIX-1491) look at the same stores with the same roles, and forget none
 * that FIX-1429's delete named.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const file = (name: string) => readFileSync(join(__dirname, "../../../../../scripts", name), "utf8").replace(/\r\n/g, "\n");
const READ = file("fix1491-read-statute-row-references.sql");
const DELETE = file("fix1491-delete-statute-rows.sql");

const stores = (sql: string) => [...sql.matchAll(/^\s+\(\s*\d+, '(refuse|delete|leave)', '(\w+)', '((?:[^']|'')*)', (NULL|'(?:[^']|'')*')\)/gm)]
  .map(([, role, table, pred, by]) => ({ role, table, pred, by }));
const code = (sql: string) => sql.replace(/^\s*--.*$/gm, "");

test("cc-470 C: the read file and the delete file hold one list, and every store left behind names its refresh", () => {
  const list = stores(DELETE);
  assert.equal(list.length, (code(DELETE).match(/^\s+\(\s*\d+, '/gm) ?? []).length, "every line of the list was read");
  assert.deepEqual(stores(READ), list);
  assert.deepEqual(list.filter((s) => (s.role === "leave") !== (s.by !== "NULL")), []);
  assert.deepEqual(list.filter((s) => s.role === "delete").map((s) => s.table),
    ["page_views", "entity_tags", "entity_search_index", "enrichment_queue", "official_content_ids", "entity_connections", "officials"], "the officials rows go last");
});

test("cc-470 B: every store FIX-1429's delete names is classed, and the foreign keys are read from the catalog", () => {
  const known = new Set(stores(DELETE).map((s) => s.table));
  const before = [...file("fix1429-delete-executive-seed-duplicates.sql").matchAll(/^\s+\('(\w+)',\s+'/gm)].map((m) => m[1] ?? "");
  assert.ok(before.length > 40, String(before.length));
  assert.deepEqual([...before, "official_homepage_stats_mv", "irs990_officers", "irs990_grants_out", "entity_tags", "entity_search_index", "enrichment_queue"].filter((t) => !known.has(t)), []);
  for (const sql of [READ, DELETE]) assert.match(code(sql), /FROM pg_constraint k[\s\S]*k\.contype = 'f' AND k\.confrelid = 'public\.officials'::regclass/);
});

test("cc-470 C: the read file is one bounded SELECT, the delete file one DO block", () => {
  const read = code(READ).trim();
  assert.match(read, /^SET LOCAL statement_timeout = '30s';\nWITH /);
  assert.equal(read.split(";\n").length, 2);
  assert.doesNotMatch(read.replace(/'(?:[^']|'')*'/g, ""), /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b/);
  const del = code(DELETE).trim();
  assert.match(del, /^DO \$\$\n[\s\S]*\nEND \$\$;$/);
  assert.equal(del.match(/\$\$/g)?.length, 2);
  assert.doesNotMatch(del, /\bCOMMIT\b/);
});
