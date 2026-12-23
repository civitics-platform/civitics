// cc-455 K1/K11 — a frame fitted to one shape, inside its file's frame.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Topology } from "topojson-specification";
import { decodeObject } from "./decode";
import { fitFrame, PLACE_FRAME } from "./frame";
import { LAYERS, MAP_YEAR } from "./layers-2024";

const MAPS = join(__dirname, "..", "..", "..", "public", "maps", String(MAP_YEAR));
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

describe("fitFrame", () => {
  it("grows a shape by its own size on each side, in the frame's aspect", () => {
    const f = fitFrame([400, 250, 480, 300]);
    assert.ok(near(f.w, 240) && near(f.h, 150), JSON.stringify(f));
    assert.ok(near(f.x, 320) && near(f.y, 200), JSON.stringify(f));
  });

  it("takes the taller side when the shape is tall", () => {
    const f = fitFrame([400, 200, 410, 300]);
    assert.ok(near(f.h, 300) && near(f.w, 480));
  });

  it("slides back inside the frame at an edge rather than showing past it", () => {
    const f = fitFrame([0, 0, 60, 40]);
    assert.deepEqual([f.x, f.y], [0, 0]);
    const g = fitFrame([900, 560, 960, 600]);
    assert.ok(near(g.x + g.w, 960) && near(g.y + g.h, 600));
  });

  it("is the whole frame for a shape that fills it (Alaska)", () => {
    assert.deepEqual(fitFrame([10.1, 36.3, 950, 564.3]), PLACE_FRAME);
  });

  it("opens no deeper than /districts zooms: 60 units wide", () => {
    const f = fitFrame([500, 300, 501.1, 300.5]);
    assert.ok(near(f.w, 60) && near(f.h, 37.5));
  });

  it("holds every baked district whole, inside the frame, in the frame's aspect", () => {
    let seen = 0;
    const bad: string[] = [];
    for (const file of readdirSync(MAPS)) {
      if (!/^[a-z]{2}(-sldu|-sldl)?\.json$/.test(file)) continue;
      const topo = JSON.parse(readFileSync(join(MAPS, file), "utf8")) as Topology;
      for (const layer of LAYERS) {
        for (const s of decodeObject(topo, layer)) {
          seen++;
          const f = fitFrame(s.bbox);
          const [x0, y0, x1, y1] = s.bbox;
          const holds = f.x <= x0 + 1e-6 && f.y <= y0 + 1e-6 && f.x + f.w >= x1 - 1e-6 && f.y + f.h >= y1 - 1e-6;
          const inside = f.x >= 0 && f.y >= 0 && f.x + f.w <= 960 + 1e-6 && f.y + f.h <= 600 + 1e-6;
          if (!holds || !inside || !near(f.w / f.h, 1.6)) bad.push(`${file} ${s.n}`);
        }
      }
    }
    assert.deepEqual(bad, []);
    assert.equal(seen, 436 + 1942 + 4833, "every drawn district");
  });
});
