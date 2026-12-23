// cc-455 K5 — selected wins over yours, yours over lit and dim.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { shapeStatus } from "./shape-status";

describe("shapeStatus", () => {
  const yours = new Set(["6"]);
  it("selected, then yours, then lit or dim, then base", () => {
    assert.equal(shapeStatus("6", { selected: "6", yours, lit: new Set(["6"]) }), "selected");
    assert.equal(shapeStatus("6", { selected: "7", yours, lit: new Set(["6"]) }), "yours");
    assert.equal(shapeStatus("6", { yours, lit: new Set(["7"]) }), "yours");
    assert.equal(shapeStatus("7", { yours, lit: new Set(["7"]) }), "lit");
    assert.equal(shapeStatus("8", { yours, lit: new Set(["7"]) }), "dim");
    assert.equal(shapeStatus("8", { yours }), "base");
  });

  it("without yours it is what /districts drew before (cc-411)", () => {
    assert.equal(shapeStatus("1", { selected: "1", lit: null }), "selected");
    assert.equal(shapeStatus("1", { selected: null, lit: new Set(["1"]) }), "lit");
    assert.equal(shapeStatus("1", { selected: null, lit: new Set() }), "dim");
    assert.equal(shapeStatus("1", { selected: null, lit: null }), "base");
  });
});
