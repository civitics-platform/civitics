// cc-411 P11 — the URL to the view and back; unknown values dropped.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { NATION, parseView, serializeView } from "./url-state";

describe("parseView", () => {
  it("reads the full view", () => {
    assert.deepEqual(parseView("?state=wa&layer=sldu&d=53026&county=53035"), {
      state: "wa", layer: "sldu", d: "53026", county: "53035",
    });
  });

  it("is the nation with no state or an unknown one", () => {
    assert.deepEqual(parseView(""), NATION);
    assert.deepEqual(parseView("?state=zz&layer=cd"), NATION);
    assert.deepEqual(parseView("?layer=cd&d=5306"), NATION);
  });

  it("takes the state in either case", () => {
    assert.equal(parseView("?state=WA").state, "wa");
  });

  it("falls back to the place's first layer for a layer it does not have", () => {
    assert.equal(parseView("?state=wa").layer, "cd");
    assert.equal(parseView("?state=ne&layer=sldl").layer, "cd");
    assert.equal(parseView("?state=pr&layer=cd").layer, "counties");
    assert.equal(parseView("?state=wa&layer=bogus").layer, "cd");
  });

  it("drops a malformed d or county", () => {
    const v = parseView("?state=wa&d=<script>&county=5303");
    assert.equal(v.d, null);
    assert.equal(v.county, null);
  });
});

describe("serializeView", () => {
  it("is empty for the nation and round-trips a state view", () => {
    assert.equal(serializeView(NATION), "");
    const q = "?state=wa&layer=sldl&d=53026&county=53035";
    assert.equal(serializeView(parseView(q)), q);
    assert.equal(serializeView({ state: "dc", layer: "cd", d: null, county: null }), "?state=dc&layer=cd");
  });
});
