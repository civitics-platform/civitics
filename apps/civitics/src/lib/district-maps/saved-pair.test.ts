// cc-455 K11 — a congressional shape to the pair the Desk saves, and back.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Topology } from "topojson-specification";
import { decodeObject } from "./decode";
import { MAP_YEAR } from "./layers-2024";
import { districtOfLabel, pairLabel, pairOfShape, shapeOfPair, stateIsWholePick } from "./saved-pair";

const MAPS = join(__dirname, "..", "..", "..", "public", "maps", String(MAP_YEAR));

describe("a shape and its saved pair", () => {
  it("reads a number, and no number from At-large", () => {
    assert.equal(districtOfLabel("6"), 6);
    assert.equal(districtOfLabel("52"), 52);
    assert.equal(districtOfLabel("At-large"), null);
    assert.equal(districtOfLabel("0"), null);
    assert.equal(districtOfLabel("06"), null);
    assert.deepEqual(pairOfShape("wa", { l: "6" }), { home_state: "WA", home_district: 6 });
    assert.deepEqual(pairOfShape("ak", { l: "At-large" }), { home_state: "AK", home_district: null });
  });

  it("every congressional shape of every place makes the round trip", () => {
    let shapes = 0;
    let files = 0;
    const bad: string[] = [];
    for (const file of readdirSync(MAPS)) {
      const m = /^([a-z]{2})\.json$/.exec(file);
      if (!m) continue;
      files++;
      const st = m[1]!;
      const cd = decodeObject(JSON.parse(readFileSync(join(MAPS, file), "utf8")) as Topology, "cd");
      assert.equal(stateIsWholePick(st), cd.length <= 1, st);
      for (const s of cd) {
        shapes++;
        const pair = pairOfShape(st, s);
        if (pair.home_state !== st.toUpperCase()) bad.push(`${file} ${s.n}: ${pair.home_state}`);
        if (cd.length > 1 && pair.home_district === null) bad.push(`${file} ${s.n}: no number`);
        if (shapeOfPair(cd, pair.home_district)?.id !== s.id) bad.push(`${file} ${s.n}: comes back as another`);
      }
    }
    assert.deepEqual(bad, []);
    assert.equal(files, 56);
    assert.equal(shapes, 436);
  });

  it("a pair that names no shape finds none", () => {
    const two = [{ l: "1" }, { l: "2" }];
    assert.equal(shapeOfPair(two, null), null);
    assert.equal(shapeOfPair(two, 3), null);
    assert.equal(shapeOfPair([], null), null);
    // one seat: that shape, whatever number an old pair carries
    assert.equal(shapeOfPair([{ l: "At-large" }], 1)?.l, "At-large");
  });

  it("says a pair in words", () => {
    assert.equal(pairLabel("wa", 6), "WA-6");
    assert.equal(pairLabel("AK", null), "Alaska, at large");
    assert.equal(pairLabel("PR", null), "Puerto Rico");
    assert.equal(pairLabel("WA", null), "Washington, no district picked");
  });
});
