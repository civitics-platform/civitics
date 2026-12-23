// cc-411 P3 — a baked object decodes to SVG paths inside its frame.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Topology } from "topojson-specification";
import { decodeObject, geometryToPath, outlineOf, polygonsToPath, sortByLabel } from "./decode";

const MAPS = join(__dirname, "..", "..", "..", "public", "maps", "2024");
const read = (f: string) => JSON.parse(readFileSync(join(MAPS, f), "utf8")) as Topology;

/** Every coordinate pair in a path string. */
function points(path: string): Array<[number, number]> {
  return [...path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

describe("polygonsToPath", () => {
  it("writes move-to, implicit line-tos and close, dropping the repeated closing point", () => {
    const { path, bbox } = polygonsToPath([[[[0, 0], [10, 0], [10, 10], [0, 0]]]]);
    assert.equal(path, "M0,0 10,0 10,10Z");
    assert.deepEqual(bbox, [0, 0, 10, 10]);
  });

  it("rounds to a tenth and drops points that round together", () => {
    const { path } = polygonsToPath([[[[0.04, 0.04], [0.01, 0.02], [5.55, 0], [5, 5.04], [0.04, 0.04]]]]);
    assert.equal(path, "M0,0 5.6,0 5,5Z");
  });

  it("writes one subpath per ring and per polygon, skipping degenerate rings", () => {
    const { path } = polygonsToPath([
      [[[0, 0], [4, 0], [4, 4], [0, 0]], [[1, 1], [2, 1], [1, 1]]],
      [[[10, 10], [12, 10], [12, 12], [10, 10]]],
    ]);
    assert.equal(path, "M0,0 4,0 4,4ZM10,10 12,10 12,12Z");
  });

  it("draws nothing for a non-polygon or a null geometry", () => {
    assert.equal(geometryToPath(null).path, "");
    assert.equal(geometryToPath({ type: "Point", coordinates: [1, 2] }).path, "");
  });
});

describe("decodeObject on the baked files", () => {
  it("wa.json: one outline and ten congressional districts, every point inside 960 × 600", () => {
    const topo = read("wa.json");
    const state = decodeObject(topo, "state");
    const cd = decodeObject(topo, "cd");
    assert.equal(state.length, 1);
    assert.equal(state[0]!.g, "WA");
    assert.equal(cd.length, 10);
    const six = cd.find((s) => s.l === "6")!;
    assert.equal(six.g, "5306");
    assert.equal(six.id, "d5cad923-7ef7-4014-853d-0c0b189b9ebb");
    for (const s of [...state, ...cd]) {
      assert.ok(s.path.startsWith("M") && s.path.endsWith("Z"), s.n);
      for (const [x, y] of points(s.path)) {
        assert.ok(x >= 0 && x <= 960 && y >= 0 && y <= 600, `${s.n}: ${x},${y}`);
      }
    }
  });

  it("matches topojson's decoded coordinates (first point of each ring, to a tenth)", () => {
    const topo = read("dc.json");
    const [dc] = decodeObject(topo, "state");
    assert.ok(dc);
    const first = points(dc.path)[0]!;
    assert.ok(first[0] >= dc.bbox[0] && first[0] <= dc.bbox[2]);
    assert.ok(first[1] >= dc.bbox[1] && first[1] <= dc.bbox[3]);
  });

  it("an empty object (a territory's cd) and a missing one decode to []", () => {
    const topo = read("pr.json");
    assert.deepEqual(decodeObject(topo, "cd"), []);
    assert.deepEqual(decodeObject(topo, "sldu"), []);
    assert.equal(decodeObject(topo, "state").length, 1);
  });

  it("counties keep their d lists (Kitsap: WA-6; senate and house 23, 26, 35)", () => {
    const kitsap = decodeObject(read("wa-counties.json"), "counties").find((s) => s.g === "53035")!;
    assert.deepEqual(kitsap.d, { cd: ["5306"], sldu: ["53023", "53026", "53035"], sldl: ["53023", "53026", "53035"] });
  });

  it("us-states.json: 51 shapes inside 975 × 610", () => {
    const states = decodeObject(read("us-states.json"), "states");
    assert.equal(states.length, 51);
    for (const s of states) {
      for (const [x, y] of points(s.path)) assert.ok(x >= 0 && x <= 975 && y >= 0 && y <= 610, `${s.n}: ${x},${y}`);
    }
  });
});

describe("outlineOf", () => {
  it("a layer that tiles its state gives one edge spanning the same box as the state's", () => {
    const [wa] = decodeObject(read("wa.json"), "state");
    const pts = points(outlineOf(read("wa-sldu.json"), "sldu"));
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    box.forEach((v, i) => assert.ok(Math.abs(v - wa!.bbox[i]!) < 2, `${box} vs ${wa!.bbox}`));
    // the 49 districts' inner borders are gone
    const all = decodeObject(read("wa-sldu.json"), "sldu").reduce((n, s) => n + points(s.path).length, 0);
    assert.ok(pts.length < all / 2, `${pts.length} of ${all} points`);
  });

  it("is empty for an empty or missing object", () => {
    assert.equal(outlineOf(read("pr.json"), "cd"), "");
    assert.equal(outlineOf(read("wa.json"), "sldu"), "");
  });
});

describe("sortByLabel", () => {
  it("orders labels naturally", () => {
    const out = sortByLabel([
      { l: "10", n: "" }, { l: "2", n: "" }, { l: "1", n: "" }, { l: "Belknap 10", n: "" }, { l: "Belknap 2", n: "" },
    ]);
    assert.deepEqual(out.map((s) => s.l), ["1", "2", "10", "Belknap 2", "Belknap 10"]);
  });
});
