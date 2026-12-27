#!/usr/bin/env node
// scripts/fix1298-old-rows-check.mjs — FIX-1298 (cc-503) — which of the old API
// loader's contract rows go, by rule, and the filled copy of the delete.
//
//   node scripts/db-query.mjs --prod --raw --file scripts/fix1298-old-rows-read.sql > old-rows.txt
//   node scripts/fix1298-old-rows-check.mjs old-rows.txt --out old-rows-delete.sql
//   node scripts/fix1298-old-rows-check.mjs old-rows.txt --out old-rows-delete.sql --yes 75ABC123,75ABC124
//
// It opens no database. It reads the first command's output, asks USASpending for
// the records the rule needs, one a second (about 90), and prints four lists: a
// new company name and USASpending agrees; over 25 % apart and USASpending agrees;
// the twins; and what stays, each with its reason. The rule is in
// scripts/lib/usaspending-old-rows.mjs.
//
// A renamed pair that nobody has looked at is printed first and STAYS. When Craig
// has said yes to it, name its number in --yes and run the command again.
//
// It writes three files beside each other:
//   <out>               the delete, ready to run; its header has the gated command
//   <out>.lists.txt     the four lists, whole
//   <out>.records.jsonl USASpending's answers, so that a second run asks for what is
//                       missing only. An award that was not answered stays
// Use a new --out for a second pass on another evening: the records move.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { askRecords, fetchAwardTotal, fillDelete, parseRead, report, sortRows } from "./lib/usaspending-old-rows.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const COMMITTED = join(HERE, "fix1298-old-rows-delete.sql");
const ON_SCREEN = 25;

function refuse(message) {
  console.error(`[old-rows] ${message}`);
  process.exit(2);
}

const args = process.argv.slice(2);
let read = null, out = null, yes = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--out") out = args[++i] ?? null;
  else if (args[i] === "--yes") yes = (args[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  else if (args[i].startsWith("--") || read !== null) refuse(`unknown argument ${args[i]}`);
  else read = args[i];
}
if (!read || !out) refuse("name the read's output, and --out <the copy to write>");
out = resolve(out);
if (out === resolve(COMMITTED)) refuse("--out is the committed file; name a copy");

let rows;
try { rows = parseRead(readFileSync(read, "utf8")); } catch (err) { refuse(`${read}: ${err.message}`); }

const kept = `${out}.records.jsonl`;
const records = new Map(existsSync(kept) ? readFileSync(kept, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const { asked, refused } = await askRecords(rows, records, {
  total: fetchAwardTotal,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  onAnswer: (key, cents) => { if (cents !== null) appendFileSync(kept, `${JSON.stringify([key, cents])}\n`); },
});
if (refused) console.warn("[old-rows] USASpending did not answer 20 times in a row: the pairs that are left stay. Run it again later");

const lists = sortRows(rows, records, new Set(yes));
const strangers = yes.filter((n) => !lists.renamed.some((r) => r.number === n));
if (strangers.length > 0) refuse(`--yes names what is not a renamed pair USASpending agrees with: ${strangers.join(", ")}`);

console.log(`[old-rows] ${rows.length} old rows read; ${asked} record(s) asked for`);
console.log(report(lists, ON_SCREEN).join("\n"));
writeFileSync(`${out}.lists.txt`, `${report(lists).join("\n")}\n`);
const go = lists.twins.length + lists.agreed.length + lists.renamed.length;
console.log(`\n[old-rows] ${go} go, ${rows.length - go} stay. The lists, whole: ${out}.lists.txt`);
if (go === 0) {
  console.log("[old-rows] nothing goes: no copy of the delete was written");
} else {
  writeFileSync(out, fillDelete(readFileSync(COMMITTED, "utf8").replace(/\r\n/g, "\n"), lists));
  console.log(`[old-rows] the delete, filled in: ${out}. Nothing was run; the command is in its header`);
}
