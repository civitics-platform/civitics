// cc-455 K11 — which baked file and object hold a jurisdiction, against the files.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GeometryCollection, Topology } from "topojson-specification";
import { MAP_YEAR } from "./layers-2024";
import { chamberLayer, shapeSource } from "./jurisdiction-shape";

const MAPS = join(__dirname, "..", "..", "..", "public", "maps", String(MAP_YEAR));

function idsIn(file: string, object: string): string[] {
  const topo = JSON.parse(readFileSync(join(MAPS, file), "utf8")) as Topology;
  return (topo.objects[object] as GeometryCollection<{ id: string }>).geometries.map((g) => (g.properties as { id: string }).id);
}

describe("shapeSource", () => {
  it("finds a Washington user's five rows in the files that hold them", () => {
    // the five grants cc-407 lists for its verified user
    const rows = [
      ["64bf2ad8-6990-4e9b-8cd0-12953b71c705", "state", null, "wa.json", "state"],
      ["d5cad923-7ef7-4014-853d-0c0b189b9ebb", "district", "congressional", "wa.json", "cd"],
      ["ccb47d51-9553-4900-9765-5371b96673ae", "district", "upper", "wa-sldu.json", "sldu"],
      ["7a4c2c85-8893-44cb-b7c4-cde1b6b7d14b", "district", "lower", "wa-sldl.json", "sldl"],
      ["3181556b-178e-4c41-b893-a170835ea2f6", "county", null, "wa-counties.json", "counties"],
    ] as const;
    for (const [id, type, chamber, file, object] of rows) {
      const s = shapeSource({ type, chamber }, "WA");
      assert.equal(s?.file, file);
      assert.equal(s?.object, object);
      assert.ok(idsIn(file, object).includes(id), `${id} in ${file}`);
    }
  });

  it("takes the state's code in either case, and DC and a territory as state-like", () => {
    assert.equal(shapeSource({ type: "state", chamber: null }, "wa")?.file, "wa.json");
    assert.equal(shapeSource({ type: "federal_district", chamber: null }, "DC")?.object, "state");
    assert.equal(shapeSource({ type: "unincorporated_territory", chamber: null }, "PR")?.file, "pr.json");
  });

  it("names no file for a layer the bake did not write, a type nobody drew, or no state", () => {
    assert.equal(shapeSource({ type: "district", chamber: "lower" }, "NE"), null);
    assert.equal(shapeSource({ type: "district", chamber: "congressional" }, "PR"), null);
    assert.equal(shapeSource({ type: "district", chamber: null }, "WA"), null);
    assert.equal(shapeSource({ type: "city", chamber: null }, "WA"), null);
    assert.equal(shapeSource({ type: "state", chamber: null }, null), null);
    assert.equal(shapeSource({ type: "state", chamber: null }, "ZZ"), null);
  });

  it("names only files that exist", () => {
    for (const st of ["ne", "dc", "nh", "wa", "gu"]) {
      for (const j of [
        { type: "state", chamber: null },
        { type: "county", chamber: null },
        { type: "district", chamber: "congressional" },
        { type: "district", chamber: "upper" },
        { type: "district", chamber: "lower" },
      ]) {
        const s = shapeSource(j, st);
        if (s) assert.ok(existsSync(join(MAPS, s.file)), s.file);
      }
    }
  });

  it("maps the three chambers", () => {
    assert.deepEqual(["congressional", "upper", "lower", "senate", null].map(chamberLayer), ["cd", "sldu", "sldl", null, null]);
  });
});
