/**
 * district maps, the bake (cc-410 B11).
 *
 * The pure helpers of bake-district-maps-lib.ts (the label, the per-state
 * projection's parameters, the join, the digest, the ring handling, the
 * county floor), each on three or four shapes. No network, no database.
 *
 * Runs via:  pnpm --filter @civitics/data test
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  arcDisplacements,
  arcStray,
  conicParams,
  countyLabel,
  fitFrameParts,
  frameOnMainParts,
  districtLabel,
  dropSmallParts,
  idDigest,
  isAtLargeCd,
  isLocalDbUrl,
  joinLayer,
  keptPair,
  parseBakeArgs,
  ringArea,
  ringsToPolygons,
  sortPlaces,
  stripLeadingZeros,
  type Place,
  type Ring,
} from "../scripts/bake-district-maps-lib";

// ── 1. the pure helpers ──────────────────────────────────────────────────────

test("label: the number without leading zeros, the name where the code is a serial, At-large", () => {
  assert.equal(districtLabel({ name: "Washington Congressional District 6", stateName: "Washington", code: "06" }), "6");
  assert.equal(districtLabel({ name: "Washington Legislative (House) District 23", stateName: "Washington", code: "023" }), "23");
  // MA's code 131 is the 9th Suffolk; NH's 612 is Merrimack 12; VT's Y-5 is Windsor-5.
  assert.equal(districtLabel({ name: "Massachusetts 9th Suffolk District", stateName: "Massachusetts", code: "131" }), "9th Suffolk");
  assert.equal(
    districtLabel({ name: "New Hampshire State House District Merrimack 12", stateName: "New Hampshire", code: "612" }),
    "Merrimack 12",
  );
  assert.equal(districtLabel({ name: "Vermont Windsor-5 State House District", stateName: "Vermont", code: "Y-5" }), "Windsor-5");
  assert.equal(districtLabel({ name: "Maryland State Legislative Subdistrict 07B", stateName: "Maryland", code: "07B" }), "7B");
  assert.equal(districtLabel({ name: "Alaska State Senate District E", stateName: "Alaska", code: "00E" }), "E");
  assert.equal(districtLabel({ name: "Alaska At-Large Congressional District", stateName: "Alaska", code: "00" }), "At-large");
  assert.equal(districtLabel({ name: "District of Columbia Delegate District (at Large)", stateName: "District of Columbia", code: "98" }), "At-large");
  // Nothing left of the name: the code.
  assert.equal(districtLabel({ name: "Ohio State Senate District", stateName: "Ohio", code: "007" }), "7");
  assert.equal(stripLeadingZeros("Cheshire 01"), "Cheshire 1");
  assert.equal(stripLeadingZeros("000"), "0");
  assert.equal(isAtLargeCd("0200"), true);
  assert.equal(isAtLargeCd("1198"), true);
  assert.equal(isAtLargeCd("5306"), false);
});

test("label: a county without 'County', other kinds as they are", () => {
  assert.equal(countyLabel("Kitsap County"), "Kitsap");
  assert.equal(countyLabel("Orleans Parish"), "Orleans Parish");
  assert.equal(countyLabel("Richmond city"), "Richmond city");
  assert.equal(countyLabel("County"), "County");
});

test("projection: rotation on the middle longitude, parallels by the one-sixth rule, across the 180th meridian", () => {
  // Washington.
  const wa = conicParams([[-124.8, 45.5], [-116.9, 49.0]]);
  assert.deepEqual(wa.rotate, [120.85, 0]);
  assert.ok(Math.abs(wa.parallels[0] - (45.5 + 3.5 / 6)) < 1e-6);
  assert.ok(Math.abs(wa.parallels[1] - (49.0 - 3.5 / 6)) < 1e-6);
  // Alaska: geoBounds gives west > east when a shape crosses 180°.
  const ak = conicParams([[172.4, 51.2], [-129.9, 71.4]]);
  assert.ok(Math.abs(ak.rotate[0] - 158.75) < 1e-6, `AK rotate ${ak.rotate[0]}`);
  // American Samoa: south of the equator, both parallels negative.
  const as = conicParams([[-171.1, -14.6], [-168.1, -11.0]]);
  assert.ok(as.parallels[0] < 0 && as.parallels[1] < 0);
  assert.ok(Math.abs(as.rotate[0] - 169.6) < 1e-6);
  // A span symmetric about the equator is nudged so the conic stays a conic.
  const eq = conicParams([[10, -3], [12, 3]]);
  assert.notEqual(eq.parallels[0] + eq.parallels[1], 0);
});

test("frame: the largest parts holding 99.9 % of the area; a far speck stays out, the largest part always in", () => {
  // Hawaii-like: eight islands and three specks far away (0.03 % together).
  const hi = [10_000, 1_500, 1_400, 1_100, 700, 600, 400, 100, 1, 1.5, 2];
  assert.deepEqual(fitFrameParts(hi), [0, 1, 2, 3, 4, 5, 6, 7]);
  // A speck holding more than 0.1 % stays in the frame.
  assert.deepEqual(fitFrameParts([1000, 2]), [0, 1]);
  // One part, or only specks: the largest is always kept.
  assert.deepEqual(fitFrameParts([5]), [0]);
  assert.deepEqual(fitFrameParts([0, 0]), [0]);
});

test("frame: the whole outline unless it shrinks the state by more than a fifth", () => {
  // Hawaii: the whole outline (out to Kure Atoll) draws it at 25 % of its main islands' scale.
  assert.equal(frameOnMainParts(0.251, 1), true);
  // Kentucky Bend sits just past the margin: the whole outline costs ~2 %, so it is drawn, not clipped.
  assert.equal(frameOnMainParts(0.98, 1), false);
  assert.equal(frameOnMainParts(0.8, 1), false);
  assert.equal(frameOnMainParts(1, 0), false);
});

test("join: joined, a shape with no row, a row with no shape, a key on two rows", () => {
  const shapes = [
    { key: "53006", fileName: "WA-6" },
    { key: "53007", fileName: "WA-7" },
    { key: "7298", fileName: "Resident Commissioner District (at Large)" },
  ];
  const rows = [
    { id: "b", key: "53006", name: "Washington Congressional District 6" },
    { id: "a", key: "53007", name: "Washington Congressional District 7" },
    { id: "c", key: "53099", name: "a row with no shape" },
    { id: "d", key: null, name: "a floterial with no key" },
  ];
  const j = joinLayer(shapes, rows);
  assert.deepEqual(j.joined.map((x) => [x.shape.key, x.row.id]), [["53006", "b"], ["53007", "a"]]);
  assert.deepEqual(j.shapesWithNoRow.map((s) => s.key), ["7298"]);
  assert.deepEqual(j.rowsWithNoShape.map((r) => r.id).sort(), ["c", "d"]);
  assert.equal(j.duplicateKeys.length, 0);

  const dup = joinLayer(shapes, [...rows, { id: "e", key: "53006", name: "a second WA-6" }]);
  assert.deepEqual(dup.duplicateKeys.map((d) => d.key), ["53006"]);
  assert.equal(dup.joined.some((x) => x.shape.key === "53006"), false, "a duplicated key joins nothing");
});

test("digest: md5 of id:key in id order, the string the SQL builds", () => {
  const rows = [
    { id: "b0000000-0000-0000-0000-000000000000", key: "53006" },
    { id: "a0000000-0000-0000-0000-000000000000", key: "53007" },
  ];
  const expect = createHash("md5")
    .update("a0000000-0000-0000-0000-000000000000:53007,b0000000-0000-0000-0000-000000000000:53006")
    .digest("hex");
  assert.deepEqual(idDigest(rows), { count: 2, md5: expect });
  assert.deepEqual(idDigest([...rows].reverse()), idDigest(rows));
});

test("rings: exteriors by the largest ring's winding, holes to the exterior that holds them", () => {
  const sq = (x: number, y: number, s: number, cw: boolean): Ring => {
    const r: Ring = [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
    return cw ? r : [...r].reverse();
  };
  const outer = sq(0, 0, 10, true);
  const hole = sq(2, 2, 2, false);
  const island = sq(20, 0, 3, true);
  const polys = ringsToPolygons([outer, hole, island, [[50, 50], [51, 51]]]);
  assert.equal(polys.length, 2, "two exteriors; the two-point ring is dropped");
  assert.equal(polys[0]!.length, 2, "the hole is the big square's");
  assert.equal(polys[1]!.length, 1);
  assert.ok(Math.sign(ringArea(polys[0]![0]!)) === Math.sign(ringArea(polys[1]![0]!)));
  // Rings come back closed.
  const r = polys[0]![0]!;
  assert.deepEqual(r[0], r[r.length - 1]);
});

test("small parts: an island under the floor goes, a shape's largest part never does", () => {
  const ring = (x: number, s: number): Ring => [[x, 0], [x + s, 0], [x + s, s], [x, s], [x, 0]];
  const big = [ring(0, 10)];
  const speck = [ring(20, 0.5)];
  assert.deepEqual(dropSmallParts([big, speck], 0.5).dropped, 1);
  const onlySpecks = dropSmallParts([[ring(0, 0.4)], [ring(5, 0.2)]], 0.5);
  assert.equal(onlySpecks.polys.length, 1, "the largest speck stays: no shape disappears");
  const withHole = dropSmallParts([[ring(0, 10), ring(2, 0.3)]], 0.5);
  assert.equal(withHole.polys[0]!.length, 1, "a hole under the floor goes");
});

test("simplification's shift: a needle moves the dropped point, not the drawn line", () => {
  // A straight arc with a zero-width needle 5 units long at x = 2.
  const needle: Array<[number, number, number]> = [[0, 0, Infinity], [2, 0, 0.001], [2, 5, 0.001], [2.0001, 0, 0.001], [4, 0, Infinity]];
  const d: number[] = [];
  arcDisplacements(needle, 1, d);
  assert.ok(Math.max(...d) > 4.9, "the needle's tip is 5 from the kept line");
  const s: number[] = [];
  arcStray(needle, 1, s);
  assert.ok(Math.max(...s) < 0.01, "the kept line lies on the needle's base");
  // A real bump 2 wide and 2 high: both directions see it — the tip is 2 from
  // the kept line, and the kept line's middle is ~0.89 from the bump's sides.
  const bump: Array<[number, number, number]> = [[0, 0, Infinity], [1, 0, 0.5], [2, 2, 0.5], [3, 0, 0.5], [4, 0, Infinity]];
  const d2: number[] = [];
  arcDisplacements(bump, 1, d2);
  assert.ok(Math.abs(Math.max(...d2) - 2) < 1e-9);
  const s2: number[] = [];
  arcStray(bump, 1, s2);
  assert.ok(Math.abs(Math.max(...s2) - 2 / Math.sqrt(5)) < 1e-9, `stray ${Math.max(...s2)}`);
});

test("county floor: 1 % of the smaller shape", () => {
  // A small city district wholly inside a large county: 100 % of the district.
  assert.equal(keptPair(4, 1000, 4), true);
  // An edge-toucher: no area.
  assert.equal(keptPair(0, 1000, 500), false);
  // 0.5 % of the smaller: dropped; 1 %: kept.
  assert.equal(keptPair(0.5, 100, 200), false);
  assert.equal(keptPair(1, 100, 200), true);
});

test("places: by name, then state, then GEOID", () => {
  const p: Place[] = [
    ["county", "WA", "53035", "Kitsap County"],
    ["county", "OR", "41067", "Washington County"],
    ["state", "WA", "WA", "Washington"],
    ["county", "AL", "01129", "Washington County"],
  ];
  assert.deepEqual(sortPlaces(p).map((x) => x[2]), ["53035", "WA", "01129", "41067"]);
});

test("arguments and the database guard", () => {
  const a = parseBakeArgs(["--", "--year", "2024", "--only", "counties", "--no-download", "--state", "WA,ak"]);
  assert.equal(a.year, 2024);
  assert.equal(a.only, "counties");
  assert.equal(a.download, false);
  assert.deepEqual(a.states, ["wa", "ak"]);
  assert.equal(a.allowRemote, false);
  assert.throws(() => parseBakeArgs(["--only", "cities"]));
  assert.throws(() => parseBakeArgs(["--bogus"]));
  assert.equal(isLocalDbUrl("postgresql://postgres:postgres@127.0.0.1:54322/postgres"), true);
  assert.equal(isLocalDbUrl("postgresql://postgres:x@localhost:5432/postgres"), true);
  assert.equal(isLocalDbUrl("postgresql://postgres.abc:x@aws-0-us-west-2.pooler.supabase.com:5432/postgres"), false);
  assert.equal(isLocalDbUrl("not a url"), false);
});
