// cc-411 P6 — zoom and pan as viewBox arithmetic.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_ZOOM,
  clampViewBox,
  clientDeltaToFrame,
  clientToFrame,
  panBy,
  viewBoxString,
  zoomAt,
  zoomCentre,
  zoomOf,
  type ViewBox,
} from "./viewbox";

const BASE: ViewBox = { x: 0, y: 0, w: 960, h: 600 };
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

describe("viewBox zoom", () => {
  it("zooms in around the centre by the factor", () => {
    const vb = zoomCentre(BASE, BASE, 2);
    assert.deepEqual(vb, { x: 240, y: 150, w: 480, h: 300 });
    assert.equal(zoomOf(vb, BASE), 2);
  });

  it("keeps the point under the pointer fixed", () => {
    const vb = zoomAt(BASE, BASE, 4, 300, 200);
    // (300,200) sits at the same fraction of the view before and after.
    assert.ok(near((300 - vb.x) / vb.w, 300 / 960));
    assert.ok(near((200 - vb.y) / vb.h, 200 / 600));
  });

  it("never zooms out past the frame, nor in past MAX_ZOOM", () => {
    assert.deepEqual(zoomCentre(BASE, BASE, 0.5), BASE);
    let vb = BASE;
    for (let i = 0; i < 20; i++) vb = zoomCentre(vb, BASE, 2);
    assert.equal(zoomOf(vb, BASE), MAX_ZOOM);
  });

  it("zooming out near an edge stays inside the frame", () => {
    const zoomed = zoomAt(BASE, BASE, 4, 950, 590);
    const out = zoomAt(zoomed, BASE, 0.75, zoomed.x, zoomed.y);
    assert.ok(out.x >= 0 && out.y >= 0 && out.x + out.w <= 960 + 1e-9 && out.y + out.h <= 600 + 1e-9);
  });
});

describe("viewBox pan", () => {
  it("moves the view against the drag and clamps at the frame", () => {
    const vb = zoomCentre(BASE, BASE, 2); // 240,150 480x300
    assert.deepEqual(panBy(vb, BASE, 100, 50), { x: 140, y: 100, w: 480, h: 300 });
    assert.deepEqual(panBy(vb, BASE, 1000, 1000), { x: 0, y: 0, w: 480, h: 300 });
    assert.deepEqual(panBy(vb, BASE, -1000, -1000), { x: 480, y: 300, w: 480, h: 300 });
  });

  it("does not move the unzoomed frame", () => {
    assert.deepEqual(panBy(BASE, BASE, 50, 50), BASE);
  });

  it("clamps a stray view back into the frame's aspect", () => {
    assert.deepEqual(clampViewBox({ x: -10, y: -10, w: 2000, h: 50 }, BASE), BASE);
  });
});

describe("client ↔ frame", () => {
  it("maps a client point under xMidYMid meet, letterboxed", () => {
    // 960x600 drawn into 480x400: scale 0.5, 50px bands above and below.
    const rect = { left: 10, top: 20, width: 480, height: 400 };
    assert.deepEqual(clientToFrame(rect, BASE, 10, 70), { x: 0, y: 0 });
    assert.deepEqual(clientToFrame(rect, BASE, 490, 370), { x: 960, y: 600 });
    assert.deepEqual(clientDeltaToFrame(rect, BASE, 10, -4), { dx: 20, dy: -8 });
  });

  it("accounts for the zoomed view", () => {
    const vb = zoomCentre(BASE, BASE, 2);
    const rect = { left: 0, top: 0, width: 960, height: 600 };
    assert.deepEqual(clientToFrame(rect, vb, 0, 0), { x: 240, y: 150 });
    assert.deepEqual(clientDeltaToFrame(rect, vb, 10, 10), { dx: 5, dy: 5 });
  });

  it("prints a compact viewBox", () => {
    assert.equal(viewBoxString({ x: 1 / 3, y: 0, w: 960, h: 600 }), "0.33 0 960 600");
  });
});
