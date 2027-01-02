/**
 * FIX-1469 (cc-548) — an id ties a LittleSis person to an official, and a name
 * never does.
 *
 * `matchPerson` tied an official by the surname and the first three letters of
 * the first name, by three branches: the one row of the surname, the one row
 * left by a state hint, the one row left by the first name. Each now queues the
 * person as `name_only`. The reasons FIX-1468 (cc-342 G3) and the multi-row
 * branches queued under are unchanged. What ties is an id both sides hold:
 * bioguide, an FEC candidate id, or Wikidata, with the surname agreeing.
 *
 * Runs via:  tsx --test src/pipelines/littlesis/matcher-lone-surname.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { indexOfficialsByIds, indexOfficialsByLastName, matchPerson, type MatchIndex, type StoredOfficialName } from "./matcher";
import type { LittleSisEntity } from "./util";
import { refMetadata } from "./writer";

const official = (id: string, full_name: string, first_name: string | null, last_name: string | null, over: Partial<StoredOfficialName> = {}): StoredOfficialName =>
  ({ id, full_name, first_name, last_name, metadata: null, role_title: null, source_ids: null, ...over });
const withIds = (id: string, full_name: string, source_ids: Record<string, unknown>, over: Partial<StoredOfficialName> = {}): StoredOfficialName =>
  official(id, full_name, null, full_name.split(" ").pop() ?? null, { source_ids, ...over });

/** The officials' two indices as buildMatchIndex builds them, and no donors. */
const index = (rows: StoredOfficialName[]): MatchIndex => ({
  officialsByIds: indexOfficialsByIds(rows), officialsByLastName: indexOfficialsByLastName(rows),
  personsBySortKey: new Map(), orgsByCanonical: new Map(),
});

const person = (id: number, name: string, extra: Partial<LittleSisEntity> = {}): LittleSisEntity =>
  ({ id, name, primary_ext: "Person", ...extra });
const rep = (bioguide_id: string) => ({ ElectedRepresentative: { bioguide_id } });
const cand = (c: { house_fec_id?: string; senate_fec_id?: string; pres_fec_id?: string }) => ({ PoliticalCandidate: c });
const tied = (id: string, by: string) => ({ kind: "high", civitics_type: "official", civitics_id: id, by });
const queued = (reason: string, ...candidates: [string, string][]) =>
  ({ kind: "queue", reason, candidates: candidates.map(([id, why]) => ({ id, type: "official", reason: why })) });

// ── A name ties nobody ──────────────────────────────────────────────────────

test("FIX-1469: the one row of a surname, the first name agreeing, is queued as name_only", () => {
  const idx = index([official("o-pritzker", "Penny Pritzker", "Penny", "Pritzker", { metadata: { state: "IL" } })]);
  for (const name of ["Penny Pritzker", "Penelope Pritzker"]) {
    assert.deepEqual(matchPerson(person(1, name), idx), queued("name_only", ["o-pritzker", "lone_surname"]), name);
  }
});

test("FIX-1469: nor does a row with no first_name, nor a suffix read as a surname", () => {
  const luby = index([official("o-luby", "MATTHEW LUBY", null, null)]);
  assert.deepEqual(matchPerson(person(5, "Matthew Luby"), luby), queued("name_only", ["o-luby", "lone_surname"]));
  assert.deepEqual(matchPerson(person(6, "Sarah Luby"), luby), queued("lone_surname_first_mismatch", ["o-luby", "lone_surname"]));
  // `JULIUS GAMBLE, II` has no last_name, so its surname key is `II`.
  const gamble = index([official("o-gamble", "JULIUS GAMBLE, II", null, null)]);
  assert.deepEqual(matchPerson(person(7, "Robert Smith II"), gamble), queued("lone_surname_first_mismatch", ["o-gamble", "lone_surname"]));
  assert.deepEqual(matchPerson(person(8, "Julius Gamble II"), gamble), queued("name_only", ["o-gamble", "lone_surname"]));
});

test("FIX-1469: nor does the row a state hint leaves", () => {
  const idx = index([
    official("o-ga", "Jon Ossoff", "Jon", "Ossoff", { metadata: { state_abbr: "GA" } }),
    official("o-tx", "Mary Ossoff", "Mary", "Ossoff", { metadata: { state_abbr: "TX" } }),
  ]);
  const inGa = { types: ["Democratic_Party_US_GA"] };
  assert.deepEqual(matchPerson(person(9, "Jon Ossoff", inGa), idx), queued("name_only", ["o-ga", "lone_surname"]));
  assert.deepEqual(matchPerson(person(10, "Mary Ossoff", inGa), idx), queued("lone_surname_first_mismatch", ["o-ga", "lone_surname"]));
});

test("FIX-1469: nor does the row the first name leaves among several; the older reasons stay", () => {
  const idx = index([
    official("o-1", "Mark Smith", "Mark", "Smith"), official("o-2", "Nancy Smith", "Nancy", "Smith"), official("o-3", "Mark Smith", "Mark", "Smith"),
  ]);
  assert.deepEqual(matchPerson(person(11, "Nancy Smith"), idx), queued("name_only", ["o-2", "narrowed_by_state_and_first"]));
  const reason = (name: string, i = idx) => { const m = matchPerson(person(12, name), i); return m.kind === "queue" ? m.reason : m.kind; };
  assert.equal(reason("Mark Smith"), "multi_after_state_and_first_prefix");
  assert.equal(reason("Jo Smith"), "multi_after_state_narrow");
  assert.equal(reason("Jo Smith", index(["1", "2", "3", "4", "5", "6"].map((n) => official(n, `Mark${n} Smith`, `Mark${n}`, "Smith")))), "too_many_lastname_hits");
  const short = index([official("o-lee", "Al Lee", "Al", "Lee")]);
  for (const name of ["J Lee", "Al Lee"]) assert.equal(reason(name, short), "lone_surname_first_mismatch", name);
});

// ── Each id does ────────────────────────────────────────────────────────────

test("FIX-1469: each id ties, and the tie says which", () => {
  const idx = index([
    withIds("o-bio", "Ann Alder", { congress_gov: "A000001" }), withIds("o-cand", "Bo Birch", { fec_candidate_id: "H0OH00001" }),
    withIds("o-fec", "Cy Cedar", { fec_id: "S0OH00002" }), withIds("o-pres", "Di Dogwood", { fec_candidate_id: "P00000003" }),
    withIds("o-qid", "Ed Elm", { wikidata_id: "Q44" }),
  ]);
  const ask = (name: string, extra: Partial<LittleSisEntity>) => matchPerson(person(20, name, extra), idx);
  assert.deepEqual(ask("Ann Alder", { extensions: rep("A000001") }), tied("o-bio", "bioguide"));
  assert.deepEqual(ask("Bo Birch", { extensions: cand({ house_fec_id: "H0OH00001" }) }), tied("o-cand", "fec"));
  assert.deepEqual(ask("Cy Cedar", { extensions: cand({ senate_fec_id: "S0OH00002" }) }), tied("o-fec", "fec"));
  assert.deepEqual(ask("Di Dogwood", { extensions: cand({ pres_fec_id: "P00000003" }) }), tied("o-pres", "fec"));
  // LittleSis writes a few ids with a space around them.
  assert.deepEqual(ask("Ed Elm", { qid: " Q44" }), tied("o-qid", "wikidata"));
  // The bioguide id is asked first, so it is the one the tie names.
  const both = index([withIds("o-both", "Fay Fir", { congress_gov: "F000001", fec_candidate_id: "H0OH00006", wikidata_id: "Q66" })]);
  assert.deepEqual(matchPerson(person(21, "Fay Fir", { qid: "Q66", extensions: { ...cand({ house_fec_id: "H0OH00006" }), ...rep("F000001") } }), both), tied("o-both", "bioguide"));
  assert.deepEqual(matchPerson(person(21, "Fay Fir", { qid: "Q66", extensions: cand({ house_fec_id: "H0OH00006" }) }), both), tied("o-both", "fec"));
});

test("FIX-1469: an id no row of ours holds ties nobody, and the name is still only queued", () => {
  const idx = index([withIds("o-ann", "Ann Alder", { congress_gov: "A000001" })]);
  assert.deepEqual(matchPerson(person(22, "Ann Alder", { extensions: rep("A000009") }), idx), queued("name_only", ["o-ann", "lone_surname"]));
  assert.deepEqual(matchPerson(person(23, "Zed Zelkova", { extensions: rep("Z000009") }), idx), { kind: "miss" });
  // An id of the wrong person, kept on the row so that nobody reads it as theirs.
  const mis = index([withIds("o-mis", "Ann Alder", { misattributed_fec_id: "H0OH00009" })]);
  assert.equal(matchPerson(person(24, "Ann Alder", { extensions: cand({ house_fec_id: "H0OH00009" }) }), mis).kind, "queue");
});

test("FIX-1469: two rows hold the person's ids: the one with a bioguide id, else nobody", () => {
  const stub = withIds("o-stub", "Gus Gum", { fec_candidate_id: "H0OH00007" });
  const ext = { ...cand({ house_fec_id: "H0OH00007", senate_fec_id: "S0OH00008" }), ...rep("G000001") };
  const gus = person(30, "Gus Gum", { extensions: ext });
  const member = withIds("o-member", "Gus Gum", { congress_gov: "G000001", fec_candidate_id: "S0OH00008" });
  for (const rows of [[stub, member], [member, stub]]) assert.deepEqual(matchPerson(gus, index(rows)), tied("o-member", "bioguide"));
  // Reached by its FEC id alone, it is still the member's row.
  assert.deepEqual(matchPerson(person(30, "Gus Gum", { extensions: cand(ext.PoliticalCandidate) }), index([stub, member])), tied("o-member", "fec"));
  const other = withIds("o-other", "Gus Gum", { fec_candidate_id: "S0OH00008" });
  assert.deepEqual(matchPerson(gus, index([stub, other])), queued("id_two_rows", ["o-stub", "same_fec_id"], ["o-other", "same_fec_id"]));
  const second = withIds("o-second", "Gus Gum", { congress_gov: "G000002", fec_candidate_id: "H0OH00007" });
  assert.deepEqual(matchPerson(gus, index([member, second])), queued("id_two_rows", ["o-member", "same_bioguide_id"], ["o-second", "same_fec_id"]));
});

test("FIX-1469: the surname has to agree too, by name, name_last or an alias", () => {
  const bush = index([withIds("o-bush", "Cori Bush", { congress_gov: "B001224" })]);
  assert.deepEqual(matchPerson(person(40, "Nancy Kassebaum Baker", { extensions: rep("B001224") }), bush), queued("id_surname_disagrees", ["o-bush", "same_bioguide_id"]));
  const agrees = (last_name: string | null, full_name: string, ent: Partial<LittleSisEntity> & { name: string }) =>
    matchPerson(person(41, ent.name, { ...ent, extensions: { ...ent.extensions, ...rep("X000001") } }), index([official("o", full_name, null, last_name, { source_ids: { congress_gov: "X000001" } })])).kind === "high";
  assert.ok(agrees("Luján", "Ben Ray Luján", { name: "Ben Lujan" }));
  assert.ok(agrees("Miller-Meeks", "Mariannette Miller-Meeks", { name: "Mariannette Miller Meeks" }));
  assert.ok(agrees("O'Rourke", "Beto O'Rourke", { name: "Beto O’Rourke" }));
  assert.ok(agrees("DeFazio", "Peter DeFazio", { name: "Pete De Fazio" }));
  assert.ok(agrees("Kassebaum", "Nancy Kassebaum", { name: "Nancy Kassebaum Baker" }));
  assert.ok(agrees("Gamble Jr.", "Julius Gamble Jr.", { name: "Julius Gamble" }));
  assert.ok(agrees(null, "Julius Gamble, II", { name: "Julius Gamble" }));
  assert.ok(agrees("Oak", "Hal Oak", { name: "Hal Pine", extensions: { Person: { name_last: "Oak" } } }));
  assert.ok(agrees("Oak", "Hal Oak", { name: "Hal Pine", aliases: ["Hal Oak"] }));
  // One word of a double surname, and no particle of one.
  assert.ok(agrees("Leger Fernandez", "Teresa Leger Fernandez", { name: "Teresa Fernandez" }));
  assert.ok(!agrees("De Oak", "Hal De Oak", { name: "Hal De Pine" }));
  // A first name is not a surname, and part of one is not either.
  assert.ok(!agrees("James", "Lee James", { name: "James Smith" }));
  assert.ok(!agrees("Oak", "Hal Oak", { name: "Hal Oakes", aliases: ["Oak"] }));
});

test("FIX-1469: a row merged into another is no candidate", () => {
  const shell = (over: Partial<StoredOfficialName>) => withIds("o-shell", "Ira Ivy", { fec_candidate_id: "H0OH00005", ...over.source_ids }, { metadata: over.metadata ?? null });
  const ira = person(50, "Ira Ivy", { extensions: cand({ house_fec_id: "H0OH00005" }) });
  for (const merged of [shell({ source_ids: { merged_into: "o-ivy" } }), shell({ metadata: { merged_into: "o-ivy" } })]) {
    assert.notEqual(matchPerson(ira, index([merged])).kind, "high");
    assert.deepEqual(matchPerson(ira, index([merged, withIds("o-ivy", "Ira Ivy", { fec_id: "H0OH00005" })])), tied("o-ivy", "fec"));
  }
  assert.equal(matchPerson(ira, index([shell({})])).kind, "high");
});

test("cc-482 D: a governor's row is tied by its Wikidata id, and no name finds it", () => {
  const governor = withIds("gov", "JB Pritzker", { wikidata_id: "Q100" }, { metadata: { source: "wikidata_governors" } });
  const penny = official("o-pritzker", "Penny Pritzker", null, null, { metadata: { source: "wikidata_agency_leadership", state: "il" } });
  const ask = (rows: StoredOfficialName[]) => ["Penny Pritzker", "JB Pritzker", "Jay Pritzker"].map((name, i) => matchPerson(person(i, name), index(rows)));
  assert.deepEqual([ask([governor, penny]), ask([penny, governor]), ask([governor])], [ask([penny]), ask([penny]), ask([])]);
  assert.deepEqual(indexOfficialsByLastName([penny]).get("PRITZKER"), [{ id: "o-pritzker", full_name: "Penny Pritzker", first_name: null, last_name: null, state_abbr: "IL", role_title: null }]);
  assert.deepEqual(matchPerson(person(60, "Jay Robert Pritzker", { qid: "Q100" }), index([governor, penny])), tied("gov", "wikidata"));
});

test("FIX-1469: the stored tie says what made it", () => {
  const b = { lsId: 1, entity_type: "official", entity_id: "o" };
  assert.deepEqual(refMetadata({ ...b, confidence: "high", by: "bioguide" }), { confidence: "high", by: "bioguide" });
  assert.deepEqual([refMetadata({ ...b, confidence: "medium" }), refMetadata(b)], [{ confidence: "medium" }, { confidence: "hop1" }]);
});
