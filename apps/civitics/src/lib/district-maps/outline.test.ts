// cc-455 — a layer's outer edge stands for its state's outline.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Topology } from "topojson-specification";
import { decodeObject } from "./decode";
import { outlineOf } from "./outline";

const MAPS = join(__dirname, "..", "..", "..", "public", "maps", "2024");
const read = (f: string) => JSON.parse(readFileSync(join(MAPS, f), "utf8")) as Topology;

/** Every coordinate pair in a path string. */
function points(path: string): Array<[number, number]> {
  return [...path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
}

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
