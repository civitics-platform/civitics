/**
 * FIX-1568 (cc-506) — the district lines' table, reader and loader.
 *
 * The shapefiles are made here byte by byte, one per Congress, so the reader
 * runs on real `.shp` / `.dbf` bytes and needs no download. The loader's write
 * is run against a client that answers like the database; the write on real
 * rows was rehearsed on the clone
 * (docs/audits/2026-12-26-120th-district-lines.md).
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "pg";
import { readManifest } from "../../scripts/remediation-manifest";
import {
  ANNUAL_CONGRESS, CONGRESS_LINES, chamberLinesOf, linesOf, linesUrl, readCongressShapefile, readLinesShapefile,
  type Chamber, type DistrictLine,
} from "./congress-lines";
import { chamberRowsOnLaterLines } from "./index";
import {
  identityRefusals, parseLinesArgs, planRefusal, planStanding, renderPlan, runLinesCli, stageLines, writeLines,
  type LinesArgs, type PlanRow, type StoredDistrict,
} from "./lines-load";

const DIR = mkdtempSync(join(tmpdir(), "congress-lines-"));
after(() => rmSync(DIR, { recursive: true, force: true }));

/** A shapefile of unit squares, one per record, with character fields. */
function writeShapefile(name: string, records: Array<Record<string, string>>): { shp: string; dbf: string } {
  const content = 4 + 32 + 4 + 4 + 4 + 5 * 16;
  const shp = Buffer.alloc(100 + records.length * (8 + content));
  shp.writeInt32BE(9994, 0);
  shp.writeInt32BE(shp.length / 2, 24);
  shp.writeInt32LE(1000, 28);
  shp.writeInt32LE(5, 32); // Polygon
  records.forEach((_, i) => {
    let o = 100 + i * (8 + content);
    shp.writeInt32BE(i + 1, o);
    shp.writeInt32BE(content / 2, o + 4);
    o += 8;
    shp.writeInt32LE(5, o);
    [i, 0, i + 1, 1].forEach((v, k) => shp.writeDoubleLE(v, o + 4 + k * 8));
    shp.writeInt32LE(1, o + 36); // one ring
    shp.writeInt32LE(5, o + 40); // of five points
    shp.writeInt32LE(0, o + 44);
    [[i, 0], [i, 1], [i + 1, 1], [i + 1, 0], [i, 0]].forEach(([x, y], k) => {
      shp.writeDoubleLE(x!, o + 48 + k * 16);
      shp.writeDoubleLE(y!, o + 56 + k * 16);
    });
  });

  const fields = Object.keys(records[0]!);
  const width = 60;
  const headerLen = 32 + 32 * fields.length + 1;
  const recordLen = 1 + width * fields.length;
  const dbf = Buffer.alloc(headerLen + recordLen * records.length + 1, 0x20);
  dbf.fill(0, 0, headerLen);
  dbf.writeUInt8(0x03, 0);
  dbf.writeUInt32LE(records.length, 4);
  dbf.writeUInt16LE(headerLen, 8);
  dbf.writeUInt16LE(recordLen, 10);
  fields.forEach((f, i) => {
    dbf.write(f, 32 + 32 * i, "ascii");
    dbf.write("C", 32 + 32 * i + 11, "ascii");
    dbf.writeUInt8(width, 32 + 32 * i + 16);
  });
  dbf.writeUInt8(0x0d, headerLen - 1);
  records.forEach((r, i) => fields.forEach((f, k) => dbf.write(r[f]!, headerLen + i * recordLen + 1 + k * width, "utf8")));
  dbf.writeUInt8(0x1a, dbf.length - 1);

  const paths = { shp: join(DIR, `${name}.shp`), dbf: join(DIR, `${name}.dbf`) };
  writeFileSync(paths.shp, shp);
  writeFileSync(paths.dbf, dbf);
  writeFileSync(join(DIR, `${name}.cpg`), "UTF-8");
  return paths;
}

const record = (congress: number, fp: string, over: Record<string, string> = {}): Record<string, string> => ({
  STATEFP: "49", [`CD${congress}FP`]: fp, GEOID: `49${fp}`, NAMELSAD: `Congressional District ${Number(fp)}`, CDSESSN: String(congress), ...over,
});

// ── the table and the reader ─────────────────────────────────────────────────

test("the table: year, layer and property move together, and an unknown Congress is refused", () => {
  assert.deepEqual(linesOf(119), { congress: 119, year: "2024", layer: "cd119", property: "CD119FP" });
  assert.deepEqual(linesOf(120), { congress: 120, year: "2026", layer: "cd120", property: "CD120FP" });
  assert.equal(linesUrl(linesOf(120), "49"), "https://www2.census.gov/geo/tiger/TIGER2026/CD/tl_2026_49_cd120.zip");
  assert.throws(() => linesOf(121), /no district lines for Congress 121; the table has 119, 120/);
  assert.ok(CONGRESS_LINES[ANNUAL_CONGRESS]);
});

test("each Congress's file is read by its own property", async () => {
  for (const congress of [119, 120]) {
    const f = writeShapefile(`ut-${congress}`, [record(congress, "01"), record(congress, "02"), record(congress, "ZZ")]);
    const { districts, skipped } = await readCongressShapefile(f.shp, f.dbf, linesOf(congress));
    assert.deepEqual(districts.map((d) => [d.geoid, d.name, d.shortName]), [
      ["4901", "Utah Congressional District 1", "UT-1"],
      ["4902", "Utah Congressional District 2", "UT-2"],
    ]);
    assert.equal(skipped, 1, "ZZ is no district");
    assert.equal(districts[0]!.metadata["cd_session"], String(congress));
    assert.equal(districts[0]!.metadata["tiger_year"], linesOf(congress).year);
    assert.equal(districts[0]!.metadata["district_id"], "01");
  }
});

test("a file of the other Congress is refused, not skipped", async () => {
  const f119 = writeShapefile("other-119", [record(119, "01")]);
  await assert.rejects(readCongressShapefile(f119.shp, f119.dbf, linesOf(120)), /other-119\.shp: no CD120FP, it holds CD119FP; not the 120th/);
  const f120 = writeShapefile("other-120", [record(120, "01")]);
  await assert.rejects(readCongressShapefile(f120.shp, f120.dbf, linesOf(119)), /no CD119FP, it holds CD120FP/);
  const relabelled = writeShapefile("session", [record(120, "01", { CDSESSN: "119" })]);
  await assert.rejects(readCongressShapefile(relabelled.shp, relabelled.dbf, linesOf(120)), /CDSESSN is 119, not 120/);
});

test("an at-large seat reads At-Large", async () => {
  const f = writeShapefile("ak", [record(120, "00", { STATEFP: "02", GEOID: "0200", NAMELSAD: "Congressional District (at Large)" })]);
  const { districts } = await readCongressShapefile(f.shp, f.dbf, linesOf(120));
  assert.deepEqual([districts[0]!.name, districts[0]!.shortName], ["Alaska At-Large Congressional District", "AK-AL"]);
});

// ── the arguments ────────────────────────────────────────────────────────────

const parsed = (argv: string[]): LinesArgs => {
  const a = parseLinesArgs(argv);
  if ("error" in a) throw new Error(a.error);
  return a;
};
const BASE = ["--congress", "120", "--states", "ut", "--plan", join(DIR, "plan.tsv")];

test("arguments: dry unless --apply is given; Congress, states and plan are required", () => {
  assert.equal(parsed(BASE).mode, "plan");
  assert.equal(parsed([...BASE, "--apply"]).mode, "apply");
  assert.equal(parsed([...BASE, "--check"]).mode, "check");
  assert.equal(parsed(BASE).allowProd, false);
  assert.deepEqual(parsed(["--", "--congress", "119", "--states", "ut,al,UT", "--plan", "x"]).states.map((s) => s.abbr), ["AL", "UT"]);
  const error = (argv: string[]): string => (parseLinesArgs(argv) as { error: string }).error;
  assert.match(error(["--states", "ut", "--plan", "x"]), /--congress needs/);
  assert.match(error(["--congress", "121", "--states", "ut", "--plan", "x"]), /no district lines for Congress 121/);
  assert.match(error(["--congress", "120", "--plan", "x"]), /--states needs/);
  assert.match(error(["--congress", "120", "--states", "zz", "--plan", "x"]), /ZZ is not a state/);
  assert.match(error(["--congress", "120", "--states", "ut"]), /--plan needs/);
  assert.match(error([...BASE, "--apply", "--check"]), /pick one/);
  assert.match(error([...BASE, "--aply"]), /unknown argument/);
});

const noClaim = async (): Promise<void> => assert.fail("a refused run took the claim");

test("another database than the clone needs --allow-prod, and is not opened without it", async () => {
  assert.equal(await runLinesCli([...BASE, "--apply"], noClaim, "postgresql://postgres.x:y@db.example.com:5432/postgres"), 2);
});

test("an apply with no plan file is refused before any claim", async () => {
  const missing = join(DIR, "nowhere.tsv");
  assert.equal(await runLinesCli(["--congress", "120", "--states", "ut", "--plan", missing, "--apply"], noClaim, "postgresql://postgres:postgres@127.0.0.1:1/postgres"), 1);
  assert.equal(existsSync(missing), false);
});

// ── the identity rule and the plan ───────────────────────────────────────────

async function utah(congress: number): Promise<DistrictLine[]> {
  const f = writeShapefile(`plan-${congress}`, [record(congress, "01"), record(congress, "02")]);
  return (await readCongressShapefile(f.shp, f.dbf, linesOf(congress))).districts;
}

const storedOf = (d: DistrictLine, i: number, md5: string): StoredDistrict => ({
  id: `id-${i}`, parent_id: "utah", state: "UT", name: d.name, short_name: d.shortName, fips_code: "49", geoid: d.geoid, metadata: d.metadata, md5,
});

test("identity: only the shape and the two labels may change", async () => {
  const stored = (await utah(119)).map((d, i) => storedOf(d, i, `old-${i}`));
  const file = await utah(120);
  assert.deepEqual(identityRefusals(stored, file), []);
  const but = (i: number, over: Partial<StoredDistrict>): StoredDistrict[] => stored.map((s, k) => (k === i ? { ...s, ...over } : s));
  assert.match(identityRefusals(but(0, { name: "Utah's First" }), file)[0]!, /name would change/);
  assert.match(identityRefusals(but(0, { short_name: "UT-01" }), file)[0]!, /short name would change/);
  assert.match(identityRefusals(but(0, { state: "NV" }), file)[0]!, /state would change/);
  assert.match(identityRefusals(but(1, { metadata: { ...stored[1]!.metadata, district_id: "2" } }), file)[0]!, /metadata\.district_id would change/);
  assert.match(identityRefusals(but(1, { metadata: { ...stored[1]!.metadata, note: "kept" } }), file)[0]!, /metadata\.note would change/);
  assert.match(identityRefusals([stored[0]!], file)[0]!, /4902 .*: no row holds it/);
  assert.match(identityRefusals(stored, [file[0]!])[0]!, /4902 .*: not in the Census file/);
  assert.match(identityRefusals(stored, [...file, file[0]!])[0]!, /twice in the Census file/);
});

const planOf = (file: DistrictLine[]): PlanRow[] => file.map((d, i) => ({
  geoid: d.geoid, id: `id-${i}`, name: d.name, old_year: "2024", old_congress: "119", old_md5: `old-${i}`, old_km2: "1.0",
  new_year: "2026", new_congress: "120", new_md5: `new-${i}`, new_km2: "1.0", kept_share: "0.5000",
}));

test("the plan: written and read back; another Congress's, other states' or a cut one is refused", async () => {
  const args = parsed(BASE);
  const rows = planOf(await utah(120));
  const body = renderPlan(args, "clone", "2026-12-27T00:00:00Z", [], rows);
  writeFileSync(args.plan, body);
  const m = readManifest(args.plan);
  assert.equal(planRefusal(m, args), null);
  assert.deepEqual(m.rows, rows);
  assert.match(planRefusal(m, parsed(["--congress", "119", "--states", "ut", "--plan", "x"]))!, /congress is 120, this run's is 119/);
  assert.match(planRefusal(m, parsed(["--congress", "120", "--states", "ut,al", "--plan", "x"]))!, /states is UT, this run's is AL,UT/);
  assert.match(planRefusal({ ...m, rows: m.rows.slice(1) }, args)!, /rows is 2, this run's is 1/);
});

test("standing: on the old lines, on the new ones, or neither", async () => {
  const [old, file] = [await utah(119), await utah(120)];
  const plan = planOf(file);
  const before = old.map((d, i) => storedOf(d, i, `old-${i}`));
  const loaded = file.map((d, i) => storedOf(d, i, `new-${i}`));
  assert.deepEqual(planStanding(plan, before), { old: 2, new: 0, refusals: [] });
  assert.deepEqual(planStanding(plan, loaded), { old: 0, new: 2, refusals: [] });
  assert.match(planStanding(plan, [before[0]!, { ...before[1]!, md5: "edited" }]).refusals[0]!, /neither the plan's old one nor its new one/);
  assert.match(planStanding(plan, [before[0]!, { ...before[1]!, id: "another" }]).refusals[0]!, /the row is another/);
  assert.match(planStanding(plan, [before[0]!]).refusals[0]!, /no row holds it/);
});

// ── the write ────────────────────────────────────────────────────────────────

/** Answers the load's statements from rows in memory; `wrong` is what goes wrong. */
function fakeDb(rows: StoredDistrict[], wrong: "nothing" | "file" | "row" | "read back" | "column" | "shape"): { db: Pick<Client, "query">; writes: string[] } {
  const writes: string[] = [];
  let rest = 0;
  const query = async (sql: string, params: unknown[] = []): Promise<{ rows: unknown[] }> => {
    if (sql.includes("upsert_district_jurisdiction")) {
      const i = rows.findIndex((r) => r.geoid === params[5]);
      writes.push(String(params[5]));
      rows[i] = { ...rows[i]!, md5: wrong === "read back" ? "other" : `new-${i}`, metadata: JSON.parse(String(params[4])) as Record<string, unknown> };
      return { rows: [{ id: wrong === "row" ? "a-new-row" : rows[i]!.id }] };
    }
    if (sql.includes("AS geoid, j.metadata")) return { rows: [...rows] };
    if (sql.includes("string_agg")) return { rows: [{ n: 436, md5: wrong === "column" ? `rest-${rest++}` : "rest" }] };
    if (sql.includes("ST_IsValid")) return { rows: wrong === "shape" ? [{ geoid: "4901" }] : [] };
    if (sql.startsWith("SELECT geoid, md5")) return { rows: rows.map((r, i) => ({ geoid: r.geoid, md5: wrong === "file" && i === 1 ? "republished" : `new-${i}` })) };
    return { rows: [] };
  };
  return { db: { query } as unknown as Pick<Client, "query">, writes };
}

test("the write: staged, checked against the plan, written, read back; anything wrong throws, which rolls it back", async () => {
  const file = await utah(120);
  const old = await utah(119);
  const fresh = (): StoredDistrict[] => old.map((d, i) => storedOf(d, i, `old-${i}`));
  const args = parsed([...BASE, "--apply"]);
  const good = fakeDb(fresh(), "nothing");
  assert.deepEqual(await stageLines(good.db, planOf(file), file), []);
  await writeLines(good.db, args, planOf(file), file);
  assert.deepEqual(good.writes, ["4901", "4902"]);

  const republished = await stageLines(fakeDb(fresh(), "file").db, planOf(file), file);
  assert.deepEqual(republished, ["4902 Utah Congressional District 2: the Census file's shape is not the plan's"]);
  for (const [wrong, says] of [
    ["row", /the write went to a-new-row/], ["read back", /read back:/], ["column", /a column that must not change did/], ["shape", /not valid/],
  ] as const) {
    await assert.rejects(writeLines(fakeDb(fresh(), wrong).db, args, planOf(file), file), says, wrong);
  }
  const moved = fakeDb(fresh().map((r) => ({ ...r, md5: "edited" })), "nothing");
  await assert.rejects(writeLines(moved.db, args, planOf(file), file), /the rows are not the plan's/);
  assert.deepEqual(moved.writes, [], "nothing is written before the rows are checked");
});

// ── a chamber of a state legislature (FIX-1572, cc-510) ──────────────────────

const chamberRecord = (chamber: Chamber, num: string, year: string, over: Record<string, string> = {}): Record<string, string> => ({
  STATEFP: "26", [chamber === "upper" ? "SLDUST" : "SLDLST"]: num, GEOID: `26${num}`,
  NAMELSAD: `State ${chamber === "upper" ? "Senate" : "House"} District ${Number(num)}`, LSY: year, ...over,
});
const CHAMBER_BASE = ["--chamber", "upper", "--states", "mi", "--plan", join(DIR, "chamber-plan.tsv")];

async function michigan(chamber: Chamber, year: string): Promise<DistrictLine[]> {
  const f = writeShapefile(`mi-${chamber}-${year}`, [chamberRecord(chamber, "001", year), chamberRecord(chamber, "002", year), chamberRecord(chamber, "ZZZ", year)]);
  const { districts, skipped } = await readLinesShapefile(f.shp, f.dbf, chamberLinesOf(chamber, year));
  assert.equal(skipped, 1, "ZZZ is no district");
  return districts;
}

const storedMi = (d: DistrictLine, i: number, md5: string): StoredDistrict => ({ ...storedOf(d, i, md5), parent_id: "michigan", state: "MI", fips_code: "26" });

test("a chamber's table: 2024 and 2026, sldu and sldl; another year is refused", () => {
  assert.deepEqual(chamberLinesOf("upper", "2026"), { chamber: "upper", year: "2026", layer: "sldu", property: "SLDUST" });
  assert.deepEqual(chamberLinesOf("lower", "2024"), { chamber: "lower", year: "2024", layer: "sldl", property: "SLDLST" });
  assert.equal(linesUrl(chamberLinesOf("upper", "2026"), "26"), "https://www2.census.gov/geo/tiger/TIGER2026/SLDU/tl_2026_26_sldu.zip");
  assert.throws(() => chamberLinesOf("upper", "2025"), /no legislative lines for TIGER 2025; the table has 2024, 2026/);
});

test("a chamber's file: the names, labels and ids the annual load wrote", async () => {
  const [d] = await michigan("upper", "2024");
  assert.deepEqual([d!.name, d!.shortName, d!.geoid], ["Michigan State Senate District 1", "SD 001", "26001"]);
  assert.deepEqual(d!.metadata, {
    source: "tiger", tiger_year: "2024", state_fips: "26", state_abbr: "MI", chamber: "upper", district_id: "001", legislative_session_year: "2024",
  });
  assert.equal((await michigan("lower", "2026"))[1]!.shortName, "HD 002");
});

test("the wrong layer's file, the wrong year's and a Congress's are refused, each by name", async () => {
  const house = writeShapefile("house", [chamberRecord("lower", "001", "2026")]);
  await assert.rejects(readLinesShapefile(house.shp, house.dbf, chamberLinesOf("upper", "2026")), /house\.shp: no SLDUST, it holds SLDLST; not TIGER 2026's state senate lines/);
  const old = writeShapefile("old-year", [chamberRecord("upper", "001", "2024")]);
  await assert.rejects(readLinesShapefile(old.shp, old.dbf, chamberLinesOf("upper", "2026")), /LSY is 2024, not 2026/);
  const cd = writeShapefile("cd-file", [record(120, "01")]);
  await assert.rejects(readLinesShapefile(cd.shp, cd.dbf, chamberLinesOf("upper", "2026")), /no SLDUST, it holds CD120FP/);
  await assert.rejects(readLinesShapefile(house.shp, house.dbf, linesOf(120)), /no CD120FP, it holds SLDLST; not the 120th Congress's lines/);
});

test("arguments: a Congress or a chamber, never both; 2026 unless --year says the way back", () => {
  assert.deepEqual(parsed(CHAMBER_BASE).lines, chamberLinesOf("upper", "2026"));
  assert.deepEqual(parsed([...CHAMBER_BASE, "--year", "2024"]).lines, chamberLinesOf("upper", "2024"));
  assert.equal(parsed(CHAMBER_BASE).mode, "plan");
  const error = (argv: string[]): string => (parseLinesArgs(argv) as { error: string }).error;
  assert.match(error([...CHAMBER_BASE, "--congress", "120"]), /two kinds of lines; pick one/);
  assert.match(error(["--chamber", "senate", "--states", "mi", "--plan", "x"]), /--chamber is upper or lower/);
  assert.match(error([...CHAMBER_BASE, "--year", "2025"]), /no legislative lines for TIGER 2025/);
  assert.match(error([...BASE, "--year", "2024"]), /--year goes with --chamber/);
});

test("a chamber's identity: a name that differs is refused; the year and its session may change", async () => {
  const stored = (await michigan("upper", "2024")).map((d, i) => storedMi(d, i, `old-${i}`));
  const file = await michigan("upper", "2026");
  assert.deepEqual(identityRefusals(stored, file), []);
  const renamed = [{ ...stored[0]!, name: "Michigan Senate District 1" }, stored[1]!];
  assert.match(identityRefusals(renamed, file)[0]!, /name would change from "Michigan Senate District 1"/);
  assert.match(identityRefusals([{ ...stored[0]!, short_name: "SD 1" }, stored[1]!], file)[0]!, /short name would change/);
  assert.match(identityRefusals(stored, await michigan("lower", "2026"))[0]!, /name would change/);
});

const chamberPlanOf = (file: DistrictLine[]): PlanRow[] => file.map((d, i) => ({
  geoid: d.geoid, id: `id-${i}`, name: d.name, old_year: "2024", old_session_year: "2024", old_md5: `old-${i}`, old_km2: "1.0",
  new_year: "2026", new_session_year: "2026", new_md5: `new-${i}`, new_km2: "1.0", kept_share: "0.5000",
}));

test("a chamber's plan: read back, and refused for the other chamber, the other year or a Congress", async () => {
  const args = parsed(CHAMBER_BASE);
  const file = await michigan("upper", "2026");
  const rows = chamberPlanOf(file);
  writeFileSync(args.plan, renderPlan(args, "clone", "2026-12-27T00:00:00Z", [], rows));
  const m = readManifest(args.plan);
  assert.equal(planRefusal(m, args), null);
  assert.deepEqual(m.rows, rows);
  assert.match(planRefusal(m, parsed(["--chamber", "lower", "--states", "mi", "--plan", "x"]))!, /chamber is upper, this run's is lower/);
  assert.match(planRefusal(m, parsed([...CHAMBER_BASE, "--year", "2024"]))!, /year is 2026, this run's is 2024/);
  assert.match(planRefusal(m, parsed(["--congress", "120", "--states", "mi", "--plan", "x"]))!, /congress is missing, this run's is 120/);
  const congress = parsed(BASE);
  writeFileSync(congress.plan, renderPlan(congress, "clone", "2026-12-27T00:00:00Z", [], planOf(await utah(120))));
  assert.match(planRefusal(readManifest(congress.plan), parsed(["--chamber", "upper", "--states", "ut", "--plan", "x"]))!, /chamber is missing, this run's is upper/);

  const before = (await michigan("upper", "2024")).map((d, i) => storedMi(d, i, `old-${i}`));
  assert.deepEqual(planStanding(rows, before), { old: 2, new: 0, refusals: [] });
  assert.deepEqual(planStanding(rows, file.map((d, i) => storedMi(d, i, `new-${i}`))), { old: 0, new: 2, refusals: [] });
  const halfLabelled = [{ ...before[0]!, metadata: { ...before[0]!.metadata, legislative_session_year: "2026" } }, before[1]!];
  assert.equal(planStanding(rows, halfLabelled).refusals.length, 1, "the old shape under a new label is neither");
});

test("a chamber's write: its own rows only, and its own plan's", async () => {
  const file = await michigan("upper", "2026");
  const args = parsed([...CHAMBER_BASE, "--apply"]);
  const seen: Array<{ sql: string; params: unknown[] }> = [];
  const { db, writes } = fakeDb((await michigan("upper", "2024")).map((d, i) => storedMi(d, i, `old-${i}`)), "nothing");
  const spy = { query: (sql: string, params: unknown[] = []) => { seen.push({ sql, params }); return (db.query as (s: string, p: unknown[]) => unknown)(sql, params); } } as unknown as Pick<Client, "query">;
  assert.deepEqual(await stageLines(spy, chamberPlanOf(file), file), []);
  await writeLines(spy, args, chamberPlanOf(file), file);
  assert.deepEqual(writes, ["26001", "26002"]);
  const upserts = seen.filter((q) => q.sql.includes("upsert_district_jurisdiction"));
  assert.deepEqual(upserts.map((q) => q.params[6]), ["upper", "upper"]);
  for (const q of seen.filter((x) => x.sql.includes("AS geoid, j.metadata"))) assert.deepEqual(q.params, [["MI"], "upper"]);
  assert.deepEqual(seen.find((q) => q.sql.includes("string_agg"))!.params.slice(1), ["upper", ["MI"]]);
});

test("the committed Congress plans are still this loader's", () => {
  const audits = join(__dirname, "..", "..", "..", "..", "..", "docs", "audits");
  const states = "al,ca,fl,la,nc,oh,tn,tx,ut";
  for (const [congress, file] of [["120", "2026-12-26-district-lines-120-plan.tsv"], ["119", "2026-12-26-district-lines-119-way-back-plan.tsv"]] as const) {
    const args = parsed(["--congress", congress, "--states", states, "--plan", join(audits, file)]);
    const m = readManifest(args.plan);
    assert.equal(planRefusal(m, args), null, file);
    const rows = m.rows as unknown as PlanRow[];
    const body = readFileSync(args.plan, "utf8").replace(/\r\n/g, "\n");
    const line = (key: string): string => body.match(new RegExp(`^# ${key}: (.*)$`, "m"))![1]!;
    const sources = [...body.matchAll(/^# source (\w\w): (\S+) (\d+) bytes sha256 (\w+)$/gm)].map((x) => ({ state: x[1]!, file: x[2]!, bytes: Number(x[3]), sha256: x[4]! }));
    assert.equal(renderPlan(args, line("db"), line("built_at"), sources, rows), body, `${file}: written again, the same bytes`);
  }
});

test("the yearly load leaves a chamber that is on later lines", async () => {
  const asked: unknown[][] = [];
  const client = (count: number | null, error: { message: string } | null = null) => {
    const q = { eq: (...a: unknown[]) => { asked.push(a); return q; }, gt: (...a: unknown[]) => { asked.push(["gt", ...a]); return Promise.resolve({ count, error }); } };
    return { from: () => ({ select: () => q }) } as unknown as Parameters<typeof chamberRowsOnLaterLines>[0];
  };
  assert.equal(await chamberRowsOnLaterLines(client(38), "MI", "upper"), 38);
  assert.deepEqual(asked, [["type", "district"], ["metadata->>chamber", "upper"], ["metadata->>state_abbr", "MI"], ["gt", "metadata->>tiger_year", "2024"]]);
  assert.equal(await chamberRowsOnLaterLines(client(0), "MI", "lower"), 0);
  await assert.rejects(chamberRowsOnLaterLines(client(null, { message: "down" }), "MI", "upper"), /MI upper rows' tiger_year: down/);
  const src = readFileSync(join(__dirname, "index.ts"), "utf8");
  const loop = src.slice(src.indexOf("for (const chamber of chambers)"), src.indexOf("await processShapefile("));
  assert.match(loop, /if \(later > 0\) \{\s+console\.warn\([^\n]+skipped, [^\n]+\n\s+continue;/);
  assert.ok(loop.indexOf("continue;") < loop.indexOf("downloadFile("), "skipped before its file is asked for");
});
