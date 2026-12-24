// cc-465 H (FIX-1539) — the Desk after Back shows the saved pick. The router's
// kept copy of the page brings back the very object the pick was made on; a
// page rendered anew brings another.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { currentPair, supersede, type StoredPair } from "./stored-pair";

const DESK = join(__dirname, "..", "..", "..", "app", "desk");
const code = (...file: string[]) =>
  readFileSync(join(DESK, ...file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const WA6 = { home_state: "WA", home_district: 6 };
const AK = { home_state: "AK", home_district: null };

describe("the pair a page of the Desk shows", () => {
  it("is the stored one until a pick, and the pick when the same copy comes back", () => {
    const page: StoredPair = { pair: null };
    assert.equal(currentPair(page), null);
    supersede(page, WA6);
    assert.deepEqual(currentPair(page), WA6);
    supersede(page, AK);
    assert.deepEqual(currentPair(page), AK, "the last pick");
  });

  it("a cleared pair stays cleared, rather than falling back to the stored one", () => {
    const page: StoredPair = { pair: WA6 };
    supersede(page, null);
    assert.equal(currentPair(page), null);
  });

  it("a page rendered anew is not covered by a pick made on an older copy", () => {
    const old: StoredPair = { pair: null };
    supersede(old, WA6);
    assert.deepEqual(currentPair({ pair: AK }), AK, "another tab's pick, read from the server");
    assert.equal(currentPair({ pair: null }), null, "another user's Desk");
  });

  it("the provider starts from it and marks it at each save; the picker starts from the same pair", () => {
    const pair = code("components", "HomePair.tsx");
    assert.match(pair, /useState\(\(\) => currentPair\(stored\)\)/);
    assert.match(pair, /supersede\(stored, next\);\s*setShown\(next\);/);
    assert.match(pair, /const \[first\] = useState\(pair\);/, "fixed at mount, so a save adds no read");
    assert.match(pair, /initialState=\{first\?\.home_state \?\? null\}/);
    assert.match(pair, /initialDistrict=\{first\?\.home_district \?\? null\}/);
    assert.doesNotMatch(pair, /fetch\(|router|location/);
  });
});
