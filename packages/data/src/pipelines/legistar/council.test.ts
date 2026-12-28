/**
 * cc-508, decisions A to H, and cc-514, A to D: who is a member of a city's council and who serves
 * (council-rule.ts), then the whole run over an in-memory store: what it writes,
 * that a second run writes nothing, and what puts it back. The switch files and
 * the prod key are in src/__tests__/federal-judges-switch.test.ts.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noDatabase } from "../../__tests__/lib/no-database";
import { applySwitch, CityUndecided, runCouncilMembership, runCouncilMembershipPipeline, undoCouncilMembership, type PlanFile } from "./council-membership";
import { cleanName, lastDayOf, monthsBefore, readCouncil } from "./council-rule";
import { parseArgs } from "./index";
import { METRO_CLIENTS } from "./metros";
import type { LegistarOfficeRecord } from "./types";

// refreshPrimarySourceDirect() opens its own connection, whatever client it is handed.
noDatabase();

const DAY = "2026-12-27";
const [SEATTLE, SF, AUSTIN] = METRO_CLIENTS as unknown as [typeof METRO_CLIENTS[0], typeof METRO_CLIENTS[0], typeof METRO_CLIENTS[0]];
type Row = Record<string, unknown>;

/** An office record on Austin's council. */
const rec = (person: number, name: string, title: string | null, start: string, end: string | null = null, body = 138): LegistarOfficeRecord => ({
  OfficeRecordId: 0, OfficeRecordGuid: "", OfficeRecordLastModifiedUtc: "", OfficeRecordPersonId: person, OfficeRecordFullName: name, OfficeRecordFirstName: name.split(" ")[0]!, OfficeRecordLastName: name.split(" ").at(-1)!,
  OfficeRecordEmail: `p${person}@city.gov`, OfficeRecordBodyId: body, OfficeRecordBodyName: null, OfficeRecordTitle: title, OfficeRecordMemberTypeId: null, OfficeRecordMemberType: "Member",
  OfficeRecordStartDate: `${start}T00:00:00`, OfficeRecordEndDate: end && `${end}T00:00:00`, OfficeRecordSort: null,
});
/** Eleven seats filled, persons 1 to 11, so that a planted council is whole. */
const SEATED = Array.from({ length: 11 }, (_, i) => rec(i + 1, `Seated Member${"abcdefghijk"[i]}`, "Council Member", "2025-01-06", "2029-01-06"));
const members = (records: LegistarOfficeRecord[], metro = AUSTIN, day = DAY) => readCouncil([...SEATED, ...records], metro, day);
const one = (records: LegistarOfficeRecord[], metro = AUSTIN, day = DAY) => { const m = members(records, metro, day).members.find((x) => x.person >= 20); return m && [m.serves, m.title, m.start, m.end]; };

// ── A, B, C: the rule ───────────────────────────────────────────────────────

test("A and C: a member serving; one who left after two terms is one member, from the first day to the last", () => {
  assert.deepEqual(one([rec(20, "Ann Now", "Council Member", "2023-01-06", "2027-01-06")]), [true, "Council Member", "2023-01-06", null]);
  assert.deepEqual(one([rec(20, "Two Terms", "Council Member", "2013-01-08", "2017-01-08"), rec(20, "Two Terms", "Mayor Pro Tem", "2017-01-09", "2021-01-31")]), [false, "Mayor Pro Tem", "2013-01-08", "2021-01-31"]);
});

test("C: a mayor serving a second term is dated from the record in force, under its title", () => {
  assert.deepEqual(one([rec(20, "Mayor Kirk Watson", "Mayor", "2023-01-06", "2025-01-06"), rec(20, "Mayor Kirk Watson", "Mayor", "2025-01-06", "2027-01-05")]), [true, "Mayor", "2025-01-06", null]);
  assert.deepEqual(one([rec(20, "Pro Tem Once", "Council Member", "2023-01-06", "2027-01-06"), rec(20, "Pro Tem Once", "Mayor Pro Tem", "2024-01-06", "2025-01-06")]), [true, "Council Member", "2023-01-06", null], "an ended title is not the one in force");
});

test("A: a clerk with a record on the council, a title nobody listed and no title at all make no member, and are printed by number", () => {
  const c = members([rec(20, "City Clerk", "City Clerk", "2020-01-01"), rec(21, "Granicus BA", "Chairperson", "2015-09-01", "2015-09-25"), rec(22, "No Title", null, "2020-01-01")]);
  assert.deepEqual([c.members.length, c.unlisted], [11, [{ title: "City Clerk", person: 20 }, { title: "Chairperson", person: 21 }, { title: "(none)", person: 22 }]]);
});

test("A: a record on a committee makes no member; one on the council's other sitting does, with no dates, and only for whoever the council's own records leave out", () => {
  assert.equal(one([rec(20, "On Committee", "Council Member", "2024-01-01", null, 139)]), undefined);
  assert.deepEqual(one([rec(20, "Paige Ellis", "Council Member", "2024-09-11", "2027-01-06", 215)]), [true, "Council Member", null, null]);
  assert.deepEqual(one([rec(20, "Mayor Steve Adler", "Mayor", "2017-08-03", "2023-08-03", 224)]), [false, "Mayor", null, null]);
  assert.deepEqual(one([rec(20, "Alison Alter", "Council Member", "2017-01-01", "2025-01-01"), rec(20, "Alison Alter", "Council Member", "2024-09-11", "2028-01-06", 215)]), [false, "Council Member", "2017-01-01", "2025-01-01"]);
});

test("B: a record that starts next month has not begun; its last day is served, the next is not", () => {
  const c = members([rec(20, "Council Member Selena Xie", "Council Member", "2027-01-06", "2031-01-06")]);
  assert.deepEqual([c.members.length, c.not_yet], [11, [{ person: 20, full_name: "Selena Xie", start: "2027-01-06" }]]);
  const juarez = [rec(20, "Debora Juarez", "Council Member", "2025-07-28", "2026-11-24")];
  assert.deepEqual([one(juarez, AUSTIN, "2026-11-24")![0], one(juarez, AUSTIN, "2026-11-25")![0]], [true, false]);
});

test("B: on a feed whose newest start is over 30 months old nobody serves, not even with an open record; a start still ahead does not wake it", () => {
  assert.equal(monthsBefore("2026-12-27", 30), "2024-06-27");
  const old = [rec(1, "Vallie Brown", "Supervisor", "2018-07-16", "2019-01-31", 1), rec(2, "Open Ended", "Supervisor", "2017-01-09", null, 1), rec(3, "District 8", "Supervisor", "2016-12-05", "2017-01-05", 1), rec(4, "Years Ahead", "Supervisor", "2099-01-01", null, 1)];
  const c = readCouncil(old, SF, DAY);
  assert.deepEqual([c.alive, c.newest_start, c.members.map((m) => [m.full_name, m.serves])], [false, "2018-07-16", [["Vallie Brown", false], ["Open Ended", false]]], "E: and District 8 is nobody");
  assert.equal(readCouncil(old, SF, "2021-01-16").alive, true, "the bound's own day");
  assert.equal(readCouncil(old, SF, "2021-01-17").alive, false);
});

/** San Francisco's shape: the council's records written in 2017 and 2018, and a committee's record the last the clerk touched. */
const touched = (r: LegistarOfficeRecord, day: string): LegistarOfficeRecord => ({ ...r, OfficeRecordLastModifiedUtc: `${day}T21:32:43.387` });
const SF_FEED = [
  touched(rec(1, "Rafael Mandelman", "Supervisor", "2018-07-12", "2019-01-31", 1), "2018-07-12"), touched(rec(2, "Aaron Peskin", "Supervisor", "2001-01-08", "2009-01-07", 1), "2017-03-24"), touched(rec(2, "Aaron Peskin", "Supervisor", "2015-12-08", "2021-01-31", 1), "2017-03-24"),
  touched(rec(3, "Jeff Sheehy", "Supervisor", "2017-01-06", "2018-07-11", 1), "2017-03-24"), touched(rec(4, "Last Day", "Supervisor", "2017-01-09", "2018-11-16", 1), "2017-03-24"), touched(rec(5, "Day After", "Supervisor", "2017-01-09", "2018-11-17", 1), "2017-03-24"),
  touched(rec(6, "Open Ended", "Supervisor", "2017-01-09", null, 1), "2017-03-24"), touched(rec(7, "On A Committee", "Clerk", "2018-11-14", null, 99), "2018-11-16"),
];
const ends = (records: LegistarOfficeRecord[], day = DAY) => readCouncil(records, SF, day).members.map((m) => [m.full_name, m.start, m.end, m.record_ends]);

test("cc-514 A: a feed that has stopped ends nobody by a date later than its own last day; one whose record ended on that day or before it left then", () => {
  assert.deepEqual(ends(SF_FEED), [
    ["Rafael Mandelman", "2018-07-12", null, "2018-11-16"], ["Aaron Peskin", "2001-01-08", null, "2018-11-16"], ["Jeff Sheehy", "2017-01-06", "2018-07-11", null],
    ["Last Day", "2017-01-09", "2018-11-16", null], ["Day After", "2017-01-09", null, "2018-11-16"], ["Open Ended", "2017-01-09", null, "2018-11-16"],
  ]);
  assert.ok(readCouncil(SF_FEED, SF, DAY).members.every((m) => !m.serves), "and nobody serves by it");
});

test("cc-514 A: the feed's last day is the newest a clerk changed any record of the city, else the newest start that has come", () => {
  assert.equal(lastDayOf(SF_FEED, DAY), "2018-11-16");
  const undated = SF_FEED.map((r) => ({ ...r, OfficeRecordLastModifiedUtc: null as unknown as string }));
  assert.equal(lastDayOf([...undated, rec(8, "Years Ahead", "Supervisor", "2099-01-01", null, 1)], DAY), "2018-11-14");
  assert.equal(lastDayOf([], DAY), null);
});

test("cc-514 C: a live feed's dates stand as they are, and no one's record ends", () => {
  assert.deepEqual([readCouncil(SF_FEED, SF, "2020-01-01").record_ends, ends(SF_FEED, "2020-01-01").map(([, , end, record]) => [end, record])], [null, [["2019-01-31", null], [null, null], ["2018-07-11", null], ["2018-11-16", null], ["2018-11-17", null], [null, null]]]);
});

test("the titles: Seattle's Mayor slip reads Council Member; no city shows a bare President, which the FEC matcher takes for the White House", () => {
  assert.deepEqual(readCouncil([rec(1, "Nilu Jenks", "Mayor", "2026-11-24", "2027-12-31")], SEATTLE, DAY).members.map((m) => [m.title, m.serves]), [["Council Member", true]]);
  for (const m of METRO_CLIENTS) assert.ok(!Object.values(m.titles).includes("President"), m.name);
});

test("E: a leading title comes off, a doubled apostrophe is one mark, a title inside a name stays", () => {
  assert.deepEqual(["Mayor Pro Tem José ''Chito'' Vela", "Council Member Ryan Alter", "Mayor Kirk Watson", "Andrew  Lewis ", "Jo Mayor Smith", "Sabino \"Pio\" Renteria"].map(cleanName),
    ["José 'Chito' Vela", "Ryan Alter", "Kirk Watson", "Andrew Lewis", "Jo Mayor Smith", "Sabino \"Pio\" Renteria"]);
});

// ── the store ───────────────────────────────────────────────────────────────

/** Tables as arrays, and the PostgREST calls the pass makes. */
function store(tables: Record<string, Row[]>, fail: (table: string, kind: string) => string | null = () => null) {
  const writes: Array<{ kind: string; table: string; values: Row }> = [];
  const from = (table: string) => {
    const rows = (tables[table] ??= []), tests: Array<(r: Row) => boolean> = [];
    let kind = "read", values: Row = {};
    const run = () => {
      const message = fail(table, kind);
      if (message !== null) return { data: null, error: { message } };
      if (kind !== "read") writes.push({ kind, table, values });
      if (kind === "insert") { rows.push(structuredClone(values)); return { data: null, error: null }; }
      const hit = rows.filter((r) => tests.every((f) => f(r)));
      if (kind === "update") for (const r of hit) Object.assign(r, structuredClone(values));
      return { data: structuredClone(hit), error: null };
    };
    const where = (f: (r: Row) => boolean) => { tests.push(f); return q; };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q, order: () => q, limit: () => q,
      maybeSingle: () => { const r = run(); return Promise.resolve(r.error ? r : { data: r.data?.[0] ?? null, error: null }); },
      eq: (c: string, v: unknown) => where((r) => r[c] === v), in: (c: string, vs: unknown[]) => where((r) => vs.includes(r[c])), gt: (c: string, v: string) => where((r) => String(r[c]) > v),
      contains: (c: string, v: Row) => where((r) => Object.entries(v).every(([k, x]) => (r[c] as Row)[k] === x)),
      insert: (v: Row) => { kind = "insert"; values = v; return q; }, update: (v: Row) => { kind = "update"; values = v; return q; }, upsert: ([v]: Row[]) => { kind = "insert"; values = v!; return q; },
      then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, bad),
    };
    return q;
  };
  return { db: { from }, tables, writes };
}
type Store = ReturnType<typeof store>;

/** A row as the old writer left it: everyone a Council Member of the council. */
const row = (person: number, name: string, active: boolean, over: Row = {}): Row => ({
  id: `r${person}`, full_name: name, first_name: name.split(" ")[0], last_name: name.split(" ").at(-1), role_title: "Council Member", tier: active ? "elected" : "former", is_active: active,
  term_start: null, term_end: null, governing_body_id: "b-austin", jurisdiction_id: "austin", source_ids: { "legistar:austintexas": String(person) }, metadata: { legistar_person_id: person, email: `p${person}@city.gov` }, ...over,
});
const ref = (person: number, id = `r${person}`): Row => ({ source: "legistar:austin:person", external_id: String(person), entity_type: "official", entity_id: id });
const seatedRows = SEATED.map((r) => row(r.OfficeRecordPersonId, r.OfficeRecordFullName, true, { term_start: "2025-01-06" }));
const world = (rows: Row[], fail?: Parameters<typeof store>[1]): Store => store({
  governing_bodies: [{ id: "b-austin", jurisdiction_id: "austin" }], officials: structuredClone([...seatedRows, ...rows]),
  external_source_refs: [{ source: "legistar:austin:body", external_id: "138", entity_type: "governing_body", entity_id: "b-austin" }, ...[...seatedRows, ...rows].map((r) => ref(Number(String(r["id"]).slice(1))))],
}, fail);
const go = (c: Store, records: LegistarOfficeRecord[], apply = true, day = DAY) => runCouncilMembership(c.db, [AUSTIN], async () => [...SEATED, ...records], { apply, day });
const read = (c: Store, id: string): Row => c.tables["officials"]!.find((r) => r["id"] === id)!;
const shows = (r: Row): unknown[] => ["is_active", "tier", "role_title", "term_start", "term_end", "governing_body_id"].map((k) => r[k]);
const NOT_A_MEMBER = [false, "elected", "Council Member", null, null, null];

const FIVE = [row(20, "Council Member Alison Alter", false), row(21, "Mayor Kirk Watson", true), row(22, "Pat Staffer", false), row(23, "Mark Washington", true), row(24, "Selena Xie", false)];
const THEIRS = [
  rec(20, "Council Member Alison Alter", "Council Member", "2017-01-01", "2025-01-01"), rec(21, "Mayor Kirk Watson", "Mayor", "2025-01-06", "2027-01-05"),
  rec(23, "Mark Washington", "Assistant City Manager", "2016-01-01"), rec(24, "Council Member Selena Xie", "Council Member", "2027-01-06", "2031-01-06"),
];

// ── C, D, E, G: what a run writes ───────────────────────────────────────────

test("C to E: one who left, the mayor, a person with no record, Mark Washington's shape and one not begun, each read what they are; a second run plans nothing", async () => {
  const c = world(FIVE);
  const { result, plan: { cities: [plan] } } = await go(c, THEIRS);
  assert.deepEqual(["r20", "r21"].map((id) => [read(c, id)["full_name"], ...shows(read(c, id))]), [
    ["Alison Alter", false, "former", "Council Member", "2017-01-01", "2025-01-01", "b-austin"], ["Kirk Watson", true, "elected", "Mayor", "2025-01-06", null, "b-austin"]]);
  for (const id of ["r22", "r23", "r24"]) {
    assert.deepEqual([shows(read(c, id)), read(c, id)["metadata"], read(c, id)["source_ids"]], [NOT_A_MEMBER, { legistar_person_id: Number(id.slice(1)), email: `p${id.slice(1)}@city.gov`, council_member: false }, { "legistar:austintexas": id.slice(1) }], id);
  }
  assert.deepEqual([plan!.stops, plan!.starts, plan!.never_members, plan!.rows.map((r) => r.why), result.updated, result.failed], [["row r23"], [], 3, ["left", "serves", "never a member", "never a member", "not a member yet"], 5, 0]);
  const second = await go(c, THEIRS);
  assert.deepEqual([second.plan.cities[0]!.rows, c.writes.length], [[], 5]);
});

test("G: the plan and the log row name no one who is not a member, nor their address", async () => {
  const { result, plan } = await go(world(FIVE), THEIRS, false);
  for (const text of [JSON.stringify(plan), JSON.stringify(result)]) assert.doesNotMatch(text, /Staffer|Washington|p2[23]@/);
  assert.match(JSON.stringify(plan), /Alison Alter/);
});

test("D: the day a member's record begins, the mark comes off the row they had", async () => {
  const c = world(FIVE);
  await go(c, THEIRS);
  await go(c, THEIRS, true, "2027-01-06");
  assert.deepEqual([shows(read(c, "r24")), "council_member" in (read(c, "r24")["metadata"] as Row)], [[true, "elected", "Council Member", "2027-01-06", null, "b-austin"], false]);
});

test("a serving member with no row gets one, with its ref; one who left and staff get none; a row whose ref was lost is not made twice", async () => {
  const records = [rec(30, "Council Member Nilu ''N'' Jenks", "Council Member", "2026-11-24", "2027-12-31"), rec(31, "Left Already", "Council Member", "2021-01-01", "2022-01-01"), rec(32, "New Staffer", "Clerk", "2026-01-01")];
  const c = world([]), { plan, result } = await go(c, records);
  const { id, ...made } = c.tables["officials"]!.at(-1)!;
  assert.deepEqual(made, {
    full_name: "Nilu 'N' Jenks", first_name: "Council", last_name: "Jenks", role_title: "Council Member", is_active: true, tier: "elected", term_start: "2026-11-24", term_end: null, governing_body_id: "b-austin",
    metadata: { legistar_person_id: 30, email: "p30@city.gov" }, jurisdiction_id: "austin", source_ids: { "legistar:austin": "30" },
  });
  assert.deepEqual([c.tables["external_source_refs"]!.at(-1)!["entity_id"], result.inserted, c.tables["officials"]!.length, plan.cities[0]!.left_without_row, plan.cities[0]!.starts], [id, 1, 12, ["Left Already"], ["Nilu 'N' Jenks"]]);
  c.tables["external_source_refs"]!.pop();
  await go(c, records);
  assert.deepEqual([c.tables["officials"]!.length, c.tables["external_source_refs"]!.at(-1)!["entity_id"]], [12, id]);
  assert.deepEqual((await go(c, records)).plan.cities[0]!.rows, []);
});

test("one row under two of the feed's numbers is a member's when either is", async () => {
  const c = world([row(20, "Alison Alter", false)]);
  c.tables["external_source_refs"]!.push(ref(19, "r20"));
  const { plan } = await go(c, THEIRS.slice(0, 1));
  assert.deepEqual([shows(read(c, "r20"))[1], plan.cities[0]!.never_members], ["former", 0]);
});

test("F: a row with another office's key is left whole and named; a FEC id is no office", async () => {
  const c = world([row(20, "Alison Alter", true, { source_ids: { "legistar:austin": "20", openstates_id: "ocd-person/1" } }), row(22, "Pat Staffer", true, { source_ids: { "legistar:austin": "22", fec_id: "H0", misattributed_fec_id: "H1" } })]);
  const before = structuredClone(read(c, "r20")), { plan } = await go(c, THEIRS.slice(0, 1));
  assert.deepEqual([read(c, "r20"), plan.cities[0]!.other_office, shows(read(c, "r22"))], [before, [{ id: "r20", name: "Alison Alter", keys: ["openstates_id"] }], NOT_A_MEMBER]);
});

// ── cc-514: the row of whoever was on the council when a stopped feed's record ends ──

/** Austin's planted feed, stopped: its newest start is five years old, and the clerk's last change a day in March 2025. */
const STOPPED = "2030-01-01", SEATS = SEATED.map((r) => touched(r, "2025-03-10"));
const THREE = [row(20, "Written Ahead", false, { term_start: "2023-01-06", term_end: "2027-01-06" }), row(21, "Left Before", false, { term_start: "2017-01-01", term_end: "2024-06-30" }), row(22, "Pat Staffer", false)];
const ANSWER = [...SEATS, rec(20, "Written Ahead", "Council Member", "2023-01-06", "2027-01-06"), rec(21, "Left Before", "Council Member", "2017-01-01", "2024-06-30")];
const run = async (c: Store, records: LegistarOfficeRecord[], day = STOPPED) => (await runCouncilMembership(c.db, [AUSTIN], async () => records, { apply: true, day })).plan;
const marks = (r: Row): unknown => (r["metadata"] as Row)["record_ends"];

test("cc-514 B: such a row is former, has no end and says when the record ends, and the rest of its metadata stays; no other row has the key; a second run plans nothing", async () => {
  const c = world(THREE), plan = await run(c, ANSWER), [city] = plan.cities;
  assert.deepEqual([shows(read(c, "r20")), read(c, "r20")["metadata"]], [[false, "former", "Council Member", "2023-01-06", null, "b-austin"], { legistar_person_id: 20, email: "p20@city.gov", record_ends: "2025-03-10" }]);
  assert.deepEqual([shows(read(c, "r21")), marks(read(c, "r21")), marks(read(c, "r22"))], [[false, "former", "Council Member", "2017-01-01", "2024-06-30", "b-austin"], undefined, undefined]);
  assert.deepEqual(city!.rows.find((r) => r.id === "r20"), { id: "r20", person: 20, name: "Written Ahead", why: "on the council when the record ends", before: { term_end: "2027-01-06", record_ends: null }, after: { term_end: null, record_ends: "2025-03-10" } });
  assert.deepEqual([city!.record_ends, city!.serving.length, city!.left.map((m) => m.name), city!.at_record_end.length], ["2025-03-10", 0, ["Left Before"], 12]);
  const writes = c.writes.length;
  assert.deepEqual([(await run(c, ANSWER)).cities[0]!.rows, c.writes.length], [[], writes]);
});

test("cc-514 C: the first run that finds the council alive again takes the key off, from one who sits, one who left and one the clerk took off the council", async () => {
  const c = world(THREE);
  await run(c, ANSWER);
  assert.deepEqual(["r1", "r2", "r20"].map((id) => marks(read(c, id))), ["2025-03-10", "2025-03-10", "2025-03-10"]);
  const again = SEATS.slice(1).map((r) => ({ ...r, OfficeRecordStartDate: "2029-01-06T00:00:00", OfficeRecordEndDate: "2033-01-06T00:00:00" }));
  await run(c, [...again, rec(12, "New Member", "Council Member", "2029-01-06", "2033-01-06"), ...ANSWER.slice(SEATS.length)]);
  assert.deepEqual(["r1", "r2", "r20"].map((id) => [...shows(read(c, id)).slice(0, 2), read(c, id)["term_end"], "record_ends" in (read(c, id)["metadata"] as Row)]), [[false, "elected", null, false], [true, "elected", null, false], [false, "former", "2027-01-06", false]]);
  assert.ok(c.tables["officials"]!.every((r) => marks(r) === undefined));
});

test("cc-514 D: --undo puts back the end and takes off the key, and applying again gives the same rows", async () => {
  const c = world(THREE), before = structuredClone(c.tables["officials"]!), plan = await run(c, ANSWER), applied = structuredClone(c.tables["officials"]!);
  const kept = JSON.parse(JSON.stringify(plan)) as PlanFile;
  assert.deepEqual([(await undoCouncilMembership(c.db, kept, true)).metadata, c.tables["officials"]], [{ dry_run: false, undo: true, to_put_back: kept.cities[0]!.rows.length, moved_since: [] }, before]);
  await run(c, ANSWER);
  assert.deepEqual(c.tables["officials"], applied);
});

// ── H: an answer that decides nothing, the switch, the log ──────────────────

test("H: a city that does not answer, one cut short and one whose new terms are not in yet decide nothing; the other cities go on", async () => {
  const c = world(FIVE), before = structuredClone(c.tables);
  const answers: Array<[() => Promise<LegistarOfficeRecord[]>, RegExp]> = [
    [async () => { throw new CityUndecided("Austin did not answer: HTTP 500"); }, /did not answer/], [async () => [], /0 members in 0 office records/], [async () => SEATED.slice(0, 10), /fewer than its 11 seats/],
    [async () => SEATED.map((r, i) => (i < 5 ? r : { ...r, OfficeRecordEndDate: "2026-12-20T00:00:00" })), /5 of 11 seats have a record in force, though the feed is alive/],
  ];
  for (const [ask, why] of answers) {
    const { result, plan } = await runCouncilMembership(c.db, [SEATTLE, AUSTIN], (m) => (m === SEATTLE ? Promise.reject(new CityUndecided("Seattle did not answer")) : ask()), { apply: true, day: DAY });
    assert.match(plan.undecided[1]!.why, why);
    assert.deepEqual([result.failed, plan.cities, c.tables, c.writes], [2, [], before, []]);
  }
  const { plan, result } = await runCouncilMembership(c.db, [SEATTLE, AUSTIN], (m) => (m === SEATTLE ? Promise.reject(new CityUndecided("Seattle did not answer")) : Promise.resolve([...SEATED, ...THEIRS])), { apply: true, day: DAY });
  assert.deepEqual([plan.undecided.length, plan.cities.length, result.updated], [1, 1, 5]);
});

test("a failed read of ours throws, and nothing is written: read as empty, it would make every sitting member again", async () => {
  for (const broken of ["officials", "governing_bodies", "external_source_refs"]) {
    const c = world(FIVE, (t, kind) => (t === broken && kind === "read" ? "canceling statement due to statement timeout" : null));
    await assert.rejects(go(c, THEIRS), /statement timeout/, broken);
    assert.deepEqual(c.writes, []);
  }
});

const outside = (log: unknown[]) => ({
  ask: async () => [...SEATED, ...THEIRS], startSync: async (p: string) => { log.push(p); return "log"; }, completeSync: async (_: string, r: unknown) => { log.push(r); }, failSync: async (_: string, why: string) => { log.push(why); },
});
const NOW_ON = { key: "council_membership_apply", value: { enabled: true } };

test("H: with no switch row, a false one, one with another key or a failed read the run is dry and writes its log row alone; on, it writes, unless --dry-run", async () => {
  for (const [value, failure] of [[null, null], [{ enabled: false }, null], [{ enabled: true, by: "hand" }, null], [{ enabled: true }, "timeout"]] as const) {
    const c = world(FIVE, (t) => (t === "pipeline_state" ? failure : null)), log: unknown[] = [];
    c.tables["pipeline_state"] = value === null ? [] : [{ key: NOW_ON.key, value }];
    assert.equal((await applySwitch(c.db)).on, false);
    await runCouncilMembershipPipeline({ metro: "austintexas" }, c.db, outside(log));
    const { metadata } = log[1] as { metadata: { dry_run: boolean; cities: Record<string, { writes: unknown }> } };
    assert.deepEqual([c.writes, log.length, log[0], metadata.dry_run, metadata.cities["Austin"]!.writes], [[], 2, "council_membership", true, { make: 0, change: 5 }]);
  }
  for (const [dryRun, wrote] of [[false, 5], [true, 0]] as const) {
    const c = world(FIVE);
    c.tables["pipeline_state"] = [NOW_ON];
    await runCouncilMembershipPipeline({ metro: "austintexas", dryRun }, c.db, outside([]));
    assert.equal(c.writes.length, wrote);
  }
});

test("the arguments: the membership run's own need it beside them, and nothing else passes", () => {
  const none = { metro: undefined, dryRun: false, planFile: undefined, feed: undefined, undo: undefined };
  assert.deepEqual(parseArgs(["--membership-only", "--allow-prod", "--", "--dry-run", "--plan", "p.json", "--feed", "kept", "--metro", "seattle"]), { membershipOnly: true, metro: "seattle", dryRun: true, planFile: "p.json", feed: "kept", undo: undefined });
  assert.deepEqual(parseArgs(["--membership-only", "--undo", "p.json"]), { membershipOnly: true, ...none, undo: "p.json" });
  assert.deepEqual(parseArgs(["--force", "--metro", "sfgov"]), { membershipOnly: false, force: true, metro: "sfgov" });
  for (const bad of [["--dry-run"], ["--plan", "p"], ["--undo", "p"], ["--membership-only", "--dryrun"], ["--membership-only", "--plan"], ["--membership-only", "--force"], ["--membership-only", "--undo", "p", "--metro", "sfgov"], ["--metro", "nyc"]]) assert.ok("error" in parseArgs(bad), bad.join(" "));
});

// ── the way back ────────────────────────────────────────────────────────────

test("--undo puts back every row that still reads what the run wrote, the mark too; a made row is kept and not active; one written since is left", async (t) => {
  const records = [...THEIRS, rec(30, "New Member", "Council Member", "2026-11-24", "2027-12-31")], c = world(FIVE), before = structuredClone(c.tables["officials"]!);
  const { plan } = await go(c, records);
  read(c, "r20")["term_end"] = "2025-01-02";
  const folder = mkdtempSync(join(tmpdir(), "councils-")), kept = join(folder, "plan.json");
  t.after(() => rmSync(folder, { recursive: true }));
  writeFileSync(kept, JSON.stringify(plan));
  const writes = c.writes.length;
  assert.deepEqual((await runCouncilMembershipPipeline({ undo: kept, dryRun: true }, c.db, outside([]))).metadata, { dry_run: true, undo: true, to_put_back: 5, moved_since: ["r20"] });
  assert.equal(c.writes.length, writes);
  await runCouncilMembershipPipeline({ undo: kept }, c.db, outside([]));
  const made = c.tables["officials"]!.at(-1)!;
  assert.deepEqual(c.tables["officials"]!.filter((r) => r["id"] !== "r20" && r !== made), before.filter((r) => r["id"] !== "r20"));
  assert.deepEqual([shows(made).slice(0, 2), read(c, "r20")["term_end"]], [[false, "former"], "2025-01-02"]);
  assert.equal((await undoCouncilMembership(c.db, plan, true)).updated, 0, "twice is once");
  await assert.rejects(undoCouncilMembership(c.db, { ...plan, dry_run: true } as PlanFile, true), /dry run's/);
});
