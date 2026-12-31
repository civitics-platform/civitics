#!/usr/bin/env node
// Fixtures here are made up. No name, address or amount is from the state's files.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cents, cycleOf, dsnProblem, generationOf, isOwn, matchOfficial, nameCheck, norm, officialGeneration, parseReceipt, peopleOf, topN } from "./read-il-campaign-money.mjs";

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "read-il-campaign-money.mjs");

const receipt = (over = {}) => {
  const c = { 0: "1", 1: "77", 2: "900", 4: "Example", 5: "Pat", 6: "2025-03-04 00:00:00", 7: "250.10", 8: "250.10", 9: "0",
    10: "SECRET-JOB", 11: "SECRET-EMPLOYER", 12: "SECRET-STREET", 13: "SECRET-UNIT", 14: "SECRET-CITY", 15: "SECRET-STATE", 16: "SECRET-ZIP", 17: "1A", 18: "SECRET-NOTE", 19: "SECRET-VENDOR", 26: "False", 28: "False", ...over };
  return Array.from({ length: 29 }, (_, i) => c[i] ?? "").join("\t");
};

test("a receipt gives its committee, report, donor, date, cents and part", () => {
  assert.deepEqual(parseReceipt(receipt()), { committee: 77, doc: 900, last: "Example", first: "Pat", date: "2025-03-04", cents: 25010, loanCents: 0, part: 1, archived: false });
});
test("no job, employer, address, note or vendor survives the parse", () => {
  assert.doesNotMatch(JSON.stringify(parseReceipt(receipt())), /SECRET/);
});
test("a superseded row says so", () => assert.equal(parseReceipt(receipt({ 26: "True" })).archived, true));
test("a line without 29 cells is refused, not guessed", () => {
  assert.equal(parseReceipt("1\t2\t3"), null);
  assert.equal(parseReceipt(`${receipt()}\textra`), null);
});
test("cents do not drift", () => { assert.equal(cents("1005.15"), 100515); assert.equal(cents(""), 0); assert.equal(cents("-20.1"), -2010); });
test("an odd year belongs to the next even one", () => { assert.equal(cycleOf("2025-01-01"), 2026); assert.equal(cycleOf("2026-12-31"), 2026); });

test("a DSN off this machine is refused", () => {
  assert.equal(dsnProblem("postgresql://u:p@127.0.0.1:54322/postgres"), null);
  assert.equal(dsnProblem("postgresql://u:p@localhost:54322/postgres"), null);
  assert.match(dsnProblem("postgresql://u:p@db.example.com:5432/postgres"), /not this machine/);
  assert.match(dsnProblem("postgresql://u:p@127.0.0.1.example.com/postgres"), /not this machine/);
  assert.match(dsnProblem("postgresql://u:p@127.0.0.1/postgres?host=db.example.com"), /names a host/);
  assert.match(dsnProblem("nonsense"), /does not parse/);
});
test("the command refuses it too, before it reads a file", () => {
  const dir = mkdtempSync(join(tmpdir(), "il-money-"));
  writeFileSync(join(dir, "Receipts.txt"), "ID\n");
  const r = spawnSync(process.execPath, [SCRIPT, "--dir", dir, "--dsn", "postgresql://u:p@db.example.com/postgres"], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /refused/);
});

test("names: accents, suffixes, nicknames, initials", () => {
  assert.equal(norm("José  O'Neil, Jr."), "jose oneil");
  assert.equal(nameCheck("Bill Example", "Example", "William"), "same");
  assert.equal(nameCheck("Lisa Example", "Example", "Elizabeth (Lisa)"), "same");
  assert.equal(nameCheck("Ana Del Example", "Del Example", "Ana"), "same");
  assert.equal(nameCheck("Q Example", "Example", "Quentin R."), "same");
  assert.equal(nameCheck("Ana Du Example", "DuExample", "Ana"), "same");
  assert.equal(nameCheck("Ana Example", "Example Sample", "Ana"), "same");
  assert.equal(nameCheck("Ana Example", "Example", "Boris"), "surname");
  assert.equal(nameCheck("Ana Example", "Sample", "Ana"), "no");
});

test("a donor filed Sr. or Jr. is the official only when the official's name, ours or the state's, says the same", () => {
  assert.equal(generationOf("O'Example, Sr., José"), "sr");
  assert.equal(generationOf("Senior Example"), "");
  assert.equal(officialGeneration("Ana Example", []), "");
  assert.equal(officialGeneration("Ana Example", [{ last: "Example, Jr", first: "Ana" }]), "jr");
  assert.equal(officialGeneration("Ana Example III", [{ last: "Example", first: "Ana" }]), "iii");
  assert.equal(isOwn("Ana Example", "Example, Sr.", "Ana", ""), false);
  assert.equal(isOwn("Ana Example", "Example Sr.", "Ana", "jr"), false);
  assert.equal(isOwn("Ana Example", "Example", "Ana Jr", "jr"), true);
  assert.equal(isOwn("Ana Example", "Example", "Ana", ""), true);
  assert.equal(isOwn("Ana Example", "Example", "Ana", "jr"), true);
  assert.equal(isOwn("Ana Example", "Example", "", ""), false);
});

const cand = (id, last, first, party, ...elections) => ({ id, last, first, party, elections: elections.map(([type, year, result]) => ({ type, year, result })) });
const rep = { name: "Ana Example", party: "democrat", office: "State Representative" };
test("the seat's last winner, same party and name, is a match", () => {
  const m = matchOfficial(rep, [cand(1, "Example", "Ana", "Democratic", ["GE", 2024, "Won"]), cand(2, "Rival", "Bo", "Republican", ["GE", 2024, "Lost"])]);
  assert.equal(m.how, "won"); assert.equal(m.candidates[0].id, 1);
});
test("an appointee on the seat's 2026 ballot is a match of the second kind", () => {
  const m = matchOfficial(rep, [cand(1, "Former", "Cy", "Democratic", ["GE", 2024, "Won"]), cand(2, "Example", "Ana", "Democratic", ["GP", 2026, "Won"])]);
  assert.equal(m.how, "ballot"); assert.equal(m.candidates[0].id, 2);
});
test("a name without the seat's ballot is refused", () => {
  const m = matchOfficial(rep, [cand(1, "Example", "Ana", "Democratic", ["GE", 2008, "Won"])]);
  assert.equal(m.how, null); assert.match(m.why, /no ballot/);
});
test("a name under another party is refused", () => {
  const m = matchOfficial(rep, [cand(1, "Example", "Ana", "Republican", ["GE", 2024, "Won"])]);
  assert.equal(m.how, null); assert.match(m.why, /another party/);
});
test("a winner who shares only the surname is refused and shown", () => {
  const m = matchOfficial(rep, [cand(1, "Example", "Boris", "Democratic", ["GE", 2024, "Won"])]);
  assert.equal(m.how, null); assert.match(m.why, /first name does not/); assert.equal(m.seen.length, 1);
});
test("a senator's seat was last filled in 2022 or 2024", () => {
  const sen = { ...rep, office: "State Senator" };
  assert.equal(matchOfficial(sen, [cand(1, "Example", "Ana", "Democratic", ["GE", 2022, "Won"])]).how, "won");
  assert.equal(matchOfficial(rep, [cand(1, "Example", "Ana", "Democratic", ["GE", 2022, "Won"])]).how, null);
});
test("one person's two candidate records are one person, two people are two", () => {
  assert.equal(peopleOf([cand(1, "Example", "Ana", ""), cand(2, "Example", "Ana M.", "")]).length, 1);
  assert.equal(peopleOf([cand(1, "Example", "Ana", ""), cand(2, "Sample", "Bo", "")]).length, 2);
});
test("the first N donors, by cents and then by name", () => {
  const d = [{ name: "B", cents: 5 }, { name: "A", cents: 5 }, { name: "C", cents: 9 }];
  assert.deepEqual(topN(d, 2).map((x) => x.name), ["C", "A"]);
});

console.log(`read-il-campaign-money: ${n} tests passed`);
