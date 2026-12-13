// cc-411 P10 — the search box's match and order.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fold, indexPlaces, matchRank, searchAll, type PlaceEntry, type SearchShape } from "./search";

const PLACES = indexPlaces(
  JSON.parse(readFileSync(join(__dirname, "..", "..", "..", "public", "maps", "2024", "us-places.json"), "utf8")) as PlaceEntry[],
);

const label = (r: ReturnType<typeof searchAll>[number]) =>
  r.type === "place" ? `${r.entry[3]} (${r.entry[1]})` : `${r.shape.layer}:${r.shape.l}`;

describe("fold and matchRank", () => {
  it("ignores case and accents", () => {
    assert.equal(fold("Doña Ana  County"), "dona ana county");
    assert.equal(fold("MAYAGÜEZ"), "mayaguez");
  });

  it("ranks starts-with before contains", () => {
    assert.equal(matchRank("kitsap county", "kit"), 0);
    assert.equal(matchRank("kitsap county", "county"), 1);
    assert.equal(matchRank("kitsap county", "king"), null);
  });
});

describe("searchAll over us-places.json", () => {
  it("finds Kitsap County with its state", () => {
    const r = searchAll(PLACES, [], "kitsap");
    assert.equal(r.length, 1);
    assert.deepEqual(r[0], { type: "place", entry: ["county", "WA", "53035", "Kitsap County"] });
  });

  it("caps at eight, starts-with first", () => {
    const r = searchAll(PLACES, [], "king");
    assert.equal(r.length, 8);
    for (const x of r) assert.ok(x.type === "place" && fold(x.entry[3]).startsWith("king"), label(x));
  });

  it("puts a state before counties of the same rank, and matches a postal code exactly", () => {
    const r = searchAll(PLACES, [], "washington");
    assert.equal(label(r[0]!), "Washington (WA)");
    assert.equal(label(searchAll(PLACES, [], "wa")[0]!), "Washington (WA)");
  });

  it("finds an accented name without the accent", () => {
    const r = searchAll(PLACES, [], "dona ana");
    assert.ok(r.some((x) => x.type === "place" && x.entry[2] === "35013"));
  });

  it("puts the open state's shapes first", () => {
    const shapes: SearchShape[] = [
      { layer: "sldu", g: "53026", n: "Washington Legislative (Senate) District 26", l: "26" },
      { layer: "sldu", g: "53002", n: "Washington Legislative (Senate) District 2", l: "2" },
      { layer: "sldl", g: "53026", n: "Washington Legislative (House) District 26", l: "26" },
    ];
    const r = searchAll(PLACES, shapes, "26");
    assert.deepEqual(r.map(label), ["sldu:26", "sldl:26"]);
    const two = searchAll(PLACES, shapes, "2");
    assert.equal(label(two[0]!), "sldu:26");
    assert.ok(two.length <= 8);
  });

  it("answers nothing for an empty query", () => {
    assert.deepEqual(searchAll(PLACES, [], "   "), []);
  });
});
