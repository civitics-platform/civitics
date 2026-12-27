// FIX-1568 (cc-506) — the maps turn to the 120th Congress's lines by the clock,
// and the 2026 folder is exactly the files that turn.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Topology } from "topojson-specification";
import { congressStartMs } from "../../../../../packages/data/src/pipelines/congress/congress-clock";
import { decodeObject } from "./decode";
import { LAYERS, MAP_YEAR, layerCount, layerFile, mapUrl } from "./layers-2024";
import { LINES_2026_CHAMBERS, LINES_2026_FILES, LINES_2026_FROM_MS, LINES_2026_STATES, LINES_2026_YEAR } from "./lines-2026";

const MAPS = join(__dirname, "..", "..", "..", "public", "maps");
const OLD = join(MAPS, String(MAP_YEAR));
const NEW = join(MAPS, String(LINES_2026_YEAR));

type Topo = Topology & { objects: Record<string, { geometries: Array<{ properties: { id: string; g: string; n: string; l: string; d?: { cd: string[]; sldu: string[]; sldl: string[] } } }> }> };
const read = (dir: string, file: string) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Topo;
const manifest = JSON.parse(readFileSync(join(NEW, "manifest.json"), "utf8")) as {
  year: number;
  base_year: number;
  lines: { congress: number; states: string[]; chambers: Array<{ state: string; layer: string; source: string }> };
  projection: { state: { params: Record<string, unknown> } };
  digests: Record<string, unknown>;
  files: Record<string, { bytes: number; objects: Record<string, number> }>;
};
const oldManifest = JSON.parse(readFileSync(join(OLD, "manifest.json"), "utf8")) as typeof manifest;

describe("the folder a map file is read from", () => {
  it("turns at noon Eastern on 3 January 2027, the instant the nightly's Congress does", () => {
    assert.equal(LINES_2026_FROM_MS, congressStartMs(120));
    assert.equal(new Date(LINES_2026_FROM_MS).toISOString(), "2027-01-03T17:00:00.000Z");
  });

  it("a listed file: 2024 until that instant, 2026 from it", () => {
    for (const file of ["tx.json", "ut-counties.json", "us-cd.json", "mi-sldu.json", "mi-counties.json"]) {
      assert.equal(mapUrl(file, LINES_2026_FROM_MS - 1), `/maps/2024/${file}`);
      assert.equal(mapUrl(file, LINES_2026_FROM_MS), `/maps/2026/${file}`);
    }
  });

  it("every other file stays 2024's", () => {
    for (const file of ["wa.json", "wa-counties.json", "tx-sldu.json", "tx-sldl.json", "us-states.json", "us-places.json", "mo.json", "mi.json", "mi-sldl.json", "ms-sldu.json", "ms-sldl.json", "ms-counties.json"]) {
      assert.equal(mapUrl(file, LINES_2026_FROM_MS + 1), `/maps/2024/${file}`);
    }
  });

  it("today's clock asks for no 2026 file", () => {
    const today = Date.UTC(2026, 11, 27);
    for (const file of LINES_2026_FILES) assert.equal(mapUrl(file, today), `/maps/2024/${file}`);
  });

  it("a page view keeps the instant it first asked at", () => {
    const src = readFileSync(join(__dirname, "..", "..", "..", "app", "districts", "components", "map-data.ts"), "utf8");
    assert.match(src, /let viewAt: number \| null = null;/);
    assert.match(src, /mapUrl\(file, \(viewAt \?\?= Date\.now\(\)\)\)/);
    assert.equal(src.match(/mapUrl\(/g)!.length, 1, "one place builds a map file's address");
    assert.equal(src.match(/Date\.now\(\)/g)!.length, 1, "and one read of the clock");
  });
});

describe("the 2026 folder", () => {
  it("holds the listed files and its manifest, and nothing else", () => {
    assert.deepEqual(readdirSync(NEW).sort(), [...LINES_2026_FILES, "manifest.json"].sort());
    assert.deepEqual(Object.keys(manifest.files).sort(), [...LINES_2026_FILES].sort());
    for (const f of LINES_2026_FILES) assert.ok(existsSync(join(OLD, f)), `${f} takes the place of a 2024 file`);
    assert.equal(manifest.lines.congress, 120);
    assert.deepEqual(manifest.lines.states.map((s) => s.toLowerCase()), [...LINES_2026_STATES]);
    assert.deepEqual(manifest.lines.chambers.map((x) => [x.state.toLowerCase(), x.layer]), LINES_2026_CHAMBERS.map((x) => [...x]));
    assert.deepEqual(manifest.lines.chambers.map((x) => x.source), ["tl_2026_26_sldu.zip"]);
  });

  it("is small: each file under 400 KB, the folder under 2 MB", () => {
    const sizes = readdirSync(NEW).map((f) => statSync(join(NEW, f)).size);
    assert.ok(Math.max(...sizes) <= 400_000);
    assert.ok(sizes.reduce((a, b) => a + b, 0) <= 2_000_000);
  });

  it("the layer table's counts hold in both folders", () => {
    for (const st of [...LINES_2026_STATES, ...LINES_2026_CHAMBERS.map(([st]) => st)]) {
      for (const layer of LAYERS) {
        const file = layerFile(st, layer);
        if (LINES_2026_FILES.has(file)) assert.equal(read(NEW, file).objects[layer]!.geometries.length, layerCount(st, layer), `${file} ${layer}`);
      }
    }
  });

  it("the same districts, by id, GEOID, name and label; other shapes", () => {
    for (const file of LINES_2026_FILES) {
      const [was, is] = [read(OLD, file), read(NEW, file)];
      assert.deepEqual(Object.keys(is.objects), Object.keys(was.objects), file);
      for (const name of Object.keys(was.objects)) {
        const props = (t: Topo) => t.objects[name]!.geometries.map(({ properties: { d: _d, ...p } }) => p);
        assert.deepEqual(props(is), props(was), `${file} ${name}`);
      }
    }
    assert.deepEqual(manifest.digests["cd"], oldManifest.digests["cd"]);
    for (const layer of ["sldu", "sldl", "counties"]) assert.deepEqual(manifest.digests[layer], oldManifest.digests[layer], layer);
  });

  it("a chamber's file lies on its state's 2024 outline, and its shapes are other ones", () => {
    for (const [st, layer] of LINES_2026_CHAMBERS) {
      assert.deepEqual(manifest.projection.state.params[st.toUpperCase()], oldManifest.projection.state.params[st.toUpperCase()], st);
      const [was, is] = [OLD, NEW].map((dir) => decodeObject(read(dir, `${st}-${layer}.json`), layer));
      const span = (shapes: typeof was) => [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(...shapes!.map((x) => x.bbox[i]!)));
      span(is).forEach((v, i) => assert.ok(Math.abs(v - span(was)[i]!) < 1, `${st}-${layer} side ${i}`));
      const before = new Map(was!.map((x) => [x.g, x.bbox]));
      const moved = is!.filter((x) => x.bbox.some((v, i) => Math.abs(v - before.get(x.g)![i]!) > 1)).map((x) => x.g).sort();
      assert.ok(moved.length > 0, `${st}-${layer}: some district moved`);
      const redrawn = new Set(["26001", "26002", "26003", "26004", "26005", "26006", "26007", "26008", "26009", "26010", "26011", "26013", "26023", "26024"]);
      assert.deepEqual(moved.filter((g) => !redrawn.has(g)), [], "only the 14 the audit names");
    }
  });

  it("a state's file lies on its 2024 legislative files: the same frame and outline", () => {
    for (const st of LINES_2026_STATES) {
      const ST = st.toUpperCase();
      assert.deepEqual(manifest.projection.state.params[ST], oldManifest.projection.state.params[ST], ST);
      const box = (dir: string) => decodeObject(read(dir, `${st}.json`), "state")[0]!.bbox;
      box(NEW).forEach((v, i) => assert.ok(Math.abs(v - box(OLD)[i]!) < 1, `${st} outline side ${i}`));
    }
  });

  it("a county lists districts of its state; its legislative ones are 2024's", () => {
    let changed = 0;
    for (const st of LINES_2026_STATES) {
      const cds = new Set(read(NEW, `${st}.json`).objects["cd"]!.geometries.map((g) => g.properties.g));
      const was = new Map(read(OLD, `${st}-counties.json`).objects["counties"]!.geometries.map((g) => [g.properties.g, g.properties.d!]));
      const listed = new Set<string>();
      for (const { properties: p } of read(NEW, `${st}-counties.json`).objects["counties"]!.geometries) {
        const before = was.get(p.g)!;
        assert.ok(p.d!.cd.length > 0, `${p.g} lists a district`);
        for (const g of p.d!.cd) {
          assert.ok(cds.has(g), `${p.g} lists ${g}`);
          listed.add(g);
        }
        assert.deepEqual([p.d!.sldu, p.d!.sldl], [before.sldu, before.sldl], `${p.g}'s legislative districts`);
        if (JSON.stringify(p.d!.cd) !== JSON.stringify(before.cd)) changed++;
      }
      assert.equal(listed.size, cds.size, `${st}: every district is some county's`);
    }
    assert.ok(changed > 100, `${changed} counties list other districts`);
  });

  it("a chamber's counties list its new districts; the other layers' are 2024's", () => {
    for (const [st, layer] of LINES_2026_CHAMBERS) {
      const ids = new Set(read(NEW, `${st}-${layer}.json`).objects[layer]!.geometries.map((g) => g.properties.g));
      const was = new Map(read(OLD, `${st}-counties.json`).objects["counties"]!.geometries.map((g) => [g.properties.g, g.properties.d!]));
      const listed = new Set<string>();
      const changed: string[] = [];
      for (const { properties: p } of read(NEW, `${st}-counties.json`).objects["counties"]!.geometries) {
        const before = was.get(p.g)!;
        for (const other of ["cd", "sldu", "sldl"] as const) if (other !== layer) assert.deepEqual(p.d![other], before[other], `${p.g} ${other}`);
        assert.ok(p.d![layer].length > 0 && p.d![layer].every((g) => ids.has(g)), `${p.g} lists districts of the file`);
        for (const g of p.d![layer]) listed.add(g);
        if (JSON.stringify(p.d![layer]) !== JSON.stringify(before[layer])) changed.push(p.g);
      }
      assert.equal(listed.size, ids.size, `${st}: every district is some county's`);
      assert.ok(changed.length > 0 && changed.every((g) => ["26049", "26087", "26099", "26125", "26163"].includes(g)), `changed: ${changed.join(", ")}`);
    }
  });
});
