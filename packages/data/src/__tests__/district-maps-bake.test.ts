/**
 * district maps, the bake (cc-410 B11).
 *
 * Three halves:
 *   1. The pure helpers of bake-district-maps-lib.ts (the label, the per-state
 *      projection's parameters, the join, the digest, the ring handling, the
 *      county floor), each on three or four shapes. No network, no database.
 *   2. The committed files under apps/civitics/public/maps/2024/ and, for the
 *      nine states on the 120th Congress's lines, maps/2026/ (FIX-1568), read as
 *      files: they parse; every shape has id / g / n / l; ids are unique in a
 *      file; nothing is over 400 KB; the manifest's per-file numbers are the
 *      files'; every coordinate is finite and inside the file's viewBox (no
 *      longitude or latitude survives); us-places.json is sorted with unique
 *      GEOIDs per kind. No database.
 *   3. The clone case (CIVITICS_CLONE_TESTS=1, skipped in its body otherwise):
 *      every id in every file is a jurisdictions row whose census_geoid (or
 *      short_name, for a state-like row) is the shape's `g`, and
 *      scripts/district-maps-read-id-digest.sql gives the manifest's digests.
 *      Runs in seconds; it reads, it writes nothing.
 *
 * Runs via:  pnpm --filter @civitics/data test
 *            CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/district-maps-bake.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import {
  arcDisplacements,
  arcStray,
  conicParams,
  countyLabel,
  fitFrameParts,
  frameOnMainParts,
  districtLabel,
  dropCutPoints,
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
import { cloneDsn } from "./lib/clone-db";

const mapsDir = (year: number): string => fileURLToPath(new URL(`../../../../apps/civitics/public/maps/${year}/`, import.meta.url));
const MAPS_DIR = mapsDir(2024);
const FOLDERS = [MAPS_DIR, mapsDir(2026)];
const DIGEST_SQL = fileURLToPath(new URL("../../../../scripts/district-maps-read-id-digest.sql", import.meta.url));
const LOCAL_DSN = cloneDsn();
const MAX_BYTES = 400_000;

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

test("another Congress's lines: the cut's own points on an outline go, the outline's and a border's stay", () => {
  // A 4 x 2 outline, its west half and its east half. The cut left a point at
  // (1, 0) on the west's edge, and one at (2, 1) on one side of the border only.
  // The outline writes one corner past the sixth decimal, as the Census's does.
  const outline: Ring[][] = [[[[0, 0], [0, 2.00000004], [4, 2], [4, 0], [0, 0]]]];
  const west: Ring[][] = [[[[0, 0], [0, 2], [2, 2], [2, 1], [2, 0], [1, 0], [0, 0]]]];
  const east: Ring[][] = [[[[2, 0], [2, 2], [4, 2], [4, 0], [2, 0]]], [[[3, 0], [3.1, 0], [3.1, 0.1], [3, 0]]]];
  const [w, e] = dropCutPoints([west, east], outline);
  assert.deepEqual(w, [[[[0, 0], [0, 2.00000004], [2, 2], [2, 0], [0, 0]]]]);
  assert.deepEqual(e, [[[[2, 0], [2, 2], [4, 2], [4, 0], [2, 0]]]], "a speck with no point of either goes");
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
  assert.equal(a.lines, null);
  assert.equal(parseBakeArgs(["--lines", "120"]).lines, 120);
  assert.throws(() => parseBakeArgs(["--lines", "next"]));
  assert.throws(() => parseBakeArgs(["--lines", "120", "--state", "tx"]), /takes no --only and no --state/);
  assert.equal(isLocalDbUrl("postgresql://postgres:postgres@127.0.0.1:54322/postgres"), true);
  assert.equal(isLocalDbUrl("postgresql://postgres:x@localhost:5432/postgres"), true);
  assert.equal(isLocalDbUrl("postgresql://postgres.abc:x@aws-0-us-west-2.pooler.supabase.com:5432/postgres"), false);
  assert.equal(isLocalDbUrl("not a url"), false);
});

// ── 2. the committed files ───────────────────────────────────────────────────

interface Geom {
  type: string | null;
  arcs?: number[][][];
  properties?: { id?: unknown; g?: unknown; n?: unknown; l?: unknown; d?: { cd: string[]; sldu: string[]; sldl: string[] } };
}
interface Topo {
  type: string;
  objects: Record<string, { type: string; geometries: Geom[] }>;
  arcs: Array<Array<[number, number]>>;
  transform?: { scale: [number, number]; translate: [number, number] };
  listed?: Array<{ id: string; n: string }>;
}
interface FileEntry {
  bytes: number;
  shapes?: number;
  objects?: Record<string, number>;
  viewBox?: string;
  entries?: number;
}
interface Manifest {
  files: Record<string, FileEntry>;
  not_written: Record<string, string>;
  digests: Record<string, { count: number; md5: string }>;
}

function mapFiles(dir = MAPS_DIR): string[] {
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
}

function readManifest(dir = MAPS_DIR): Manifest {
  return JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
}

function topoFiles(dir = MAPS_DIR): Array<{ file: string; topo: Topo }> {
  return mapFiles(dir)
    .filter((f) => f !== "manifest.json" && f !== "us-places.json")
    .map((file) => ({ file, topo: JSON.parse(readFileSync(join(dir, file), "utf8")) as Topo }));
}

test("files: the manifest names every file on disk, and each parses", () => {
  const files = mapFiles();
  const m = readManifest();
  const named = Object.keys(m.files).sort();
  assert.deepEqual(files.filter((f) => f !== "manifest.json"), named, "files on disk = files in the manifest");
  for (const f of Object.keys(m.not_written)) assert.ok(!files.includes(f), `${f} is listed as not written but exists`);
  for (const f of files) assert.doesNotThrow(() => JSON.parse(readFileSync(join(MAPS_DIR, f), "utf8")), f);
  assert.ok(files.includes("us-states.json") && files.includes("us-cd.json") && files.includes("wa.json"));
});

test("files: under 400 KB, the manifest's bytes and counts are the files'", () => {
  const m = readManifest();
  for (const dir of FOLDERS) {
    const m = readManifest(dir);
    for (const f of mapFiles(dir)) {
      const bytes = statSync(join(dir, f)).size;
      assert.ok(bytes <= MAX_BYTES, `${f}: ${bytes} bytes`);
      if (f === "manifest.json") continue;
      assert.equal(m.files[f]!.bytes, bytes, `${f}: manifest bytes`);
    }
    for (const { file, topo } of topoFiles(dir)) {
      const entry = m.files[file]!;
      const counts = Object.fromEntries(Object.entries(topo.objects).map(([k, o]) => [k, o.geometries.length]));
      assert.deepEqual(counts, entry.objects, `${file}: per-object shapes`);
      assert.equal(Object.values(counts).reduce((s, n) => s + n, 0), entry.shapes, `${file}: shapes`);
    }
  }
  const places = JSON.parse(readFileSync(join(MAPS_DIR, "us-places.json"), "utf8")) as Place[];
  assert.equal(places.length, m.files["us-places.json"]!.entries);
});

test("files: every shape has id / g / n / l, ids unique in a file, counties carry d", () => {
  for (const { file, topo } of FOLDERS.flatMap((dir) => topoFiles(dir))) {
    const ids = new Set<string>();
    for (const [name, obj] of Object.entries(topo.objects)) {
      for (const g of obj.geometries) {
        const p = g.properties ?? {};
        for (const k of ["id", "g", "n", "l"] as const) {
          assert.equal(typeof p[k], "string", `${file} ${name}: ${k}`);
          assert.ok((p[k] as string).length > 0, `${file} ${name}: empty ${k}`);
        }
        assert.match(p.id as string, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, `${file}: id`);
        assert.ok(!ids.has(p.id as string), `${file}: id ${String(p.id)} twice`);
        ids.add(p.id as string);
        assert.equal(g.type, "MultiPolygon", `${file}: ${String(p.g)} has a shape`);
        if (name === "counties") {
          assert.ok(p.d && Array.isArray(p.d.cd) && Array.isArray(p.d.sldu) && Array.isArray(p.d.sldl), `${file}: ${String(p.g)} d`);
        }
      }
    }
  }
  const nh = JSON.parse(readFileSync(join(MAPS_DIR, "nh-sldl.json"), "utf8")) as Topo;
  assert.equal(nh.listed?.length, 39, "nh-sldl.json lists the 39 derived floterials");
});

test("files: every coordinate is finite and inside its viewBox (screen units, no lon/lat)", () => {
  for (const { file, topo, m } of FOLDERS.flatMap((dir) => topoFiles(dir).map((f) => ({ ...f, m: readManifest(dir) })))) {
    const [x0, y0, w, h] = m.files[file]!.viewBox!.split(" ").map(Number) as [number, number, number, number];
    assert.ok(topo.transform, `${file}: quantized`);
    const { scale, translate } = topo.transform!;
    for (const arc of topo.arcs) {
      let x = 0;
      let y = 0;
      for (const [dx, dy] of arc) {
        x += dx;
        y += dy;
        const px = x * scale[0] + translate[0];
        const py = y * scale[1] + translate[1];
        assert.ok(Number.isFinite(px) && Number.isFinite(py), `${file}: not finite`);
        assert.ok(px >= x0 && px <= x0 + w && py >= y0 && py <= y0 + h, `${file}: (${px}, ${py}) outside ${x0} ${y0} ${w} ${h}`);
      }
    }
  }
});

test("files: us-places.json is sorted by name, GEOIDs unique per kind", () => {
  const places = JSON.parse(readFileSync(join(MAPS_DIR, "us-places.json"), "utf8")) as Place[];
  assert.deepEqual(places, sortPlaces(places));
  const seen = new Set<string>();
  for (const p of places) {
    assert.equal(p.length, 4);
    const k = `${p[0]}|${p[2]}`;
    assert.ok(!seen.has(k), `${k} twice`);
    seen.add(k);
  }
  assert.ok(places.some((p) => p[0] === "county" && p[2] === "53035"));
  assert.ok(!places.some((p) => p[1] === "FR"), "the synthetic state stays out");
});

// ── 3. the clone case ────────────────────────────────────────────────────────

test("clone: every id is a jurisdictions row keyed by the shape's g; the digests are the manifest's", async (t) => {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to read the files' ids against the local clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  try {
    await c.query("BEGIN READ ONLY");
    const shapes = new Map<string, { g: string; file: string }>();
    for (const { file, topo } of FOLDERS.flatMap((dir) => topoFiles(dir))) {
      for (const obj of Object.values(topo.objects)) {
        for (const g of obj.geometries) {
          const p = g.properties!;
          const prior = shapes.get(p.id as string);
          // One row may be drawn in several files (a state in us-states and <st>.json); its g must agree.
          if (prior) assert.equal(prior.g, p.g, `${String(p.id)}: g differs between ${prior.file} and ${file}`);
          shapes.set(p.id as string, { g: p.g as string, file });
        }
      }
    }
    const ids = [...shapes.keys()];
    const res = await c.query<{ id: string; type: string; census_geoid: string | null; short_name: string | null }>(
      `SELECT id::text, type::text, census_geoid, short_name FROM public.jurisdictions WHERE id = ANY($1::uuid[])`,
      [ids],
    );
    assert.equal(res.rows.length, ids.length, "every id is a row");
    for (const r of res.rows) {
      const key = r.type === "state" || r.type === "federal_district" || r.type === "unincorporated_territory" ? r.short_name : r.census_geoid;
      assert.equal(key, shapes.get(r.id)!.g, `${r.id} (${shapes.get(r.id)!.file})`);
    }
    const digest = await c.query<{ layer: string; n: string; md5: string }>(readFileSync(DIGEST_SQL, "utf8"));
    const m = readManifest();
    for (const row of digest.rows) {
      assert.deepEqual({ count: Number(row.n), md5: row.md5 }, m.digests[row.layer], `digest ${row.layer}`);
    }
    assert.equal(digest.rows.length, Object.keys(m.digests).length);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
