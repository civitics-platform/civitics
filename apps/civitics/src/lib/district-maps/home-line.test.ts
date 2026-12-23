// cc-458 L5 — the Desk's header line follows a saved pick. The header and the
// picker share one value: the page puts the stored pair in, a save replaces
// it, and the line is printed from it. The modules are read as source.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homeLine } from "./saved-pair";

const DESK = join(__dirname, "..", "..", "..", "app", "desk");
const code = (...file: string[]) =>
  readFileSync(join(DESK, ...file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the Desk's header line", () => {
  it("prints the pair as it did: the state, and the number when there is one", () => {
    assert.equal(homeLine({ home_state: "WA", home_district: 6 }), "WA-6");
    assert.equal(homeLine({ home_state: "AK", home_district: null }), "AK");
    assert.equal(homeLine(null), null);
  });

  it("is drawn from the shared pair, not from the stored one", () => {
    const page = code("page.tsx");
    assert.match(page, /<HomePairProvider initial=\{homePair\}>/);
    assert.match(page, /\{constituentLine \? <p[^>]*>\{constituentLine\}<\/p> : <HomeLine \/>\}/);
    assert.equal((page.match(/prefs\.home_district/g) ?? []).length, 1, "the stored pair is read once, into the provider");
    const pair = code("components", "HomePair.tsx");
    assert.match(pair, /homeLine\(useContext\(HomePair\)\.pair\)/);
    assert.match(pair, /<DistrictPicker \{\.\.\.props\} onSaved=\{setPair\} \/>/);
    assert.doesNotMatch(pair, /fetch\(|router|location/);
    assert.match(code("components", "VerificationModule.tsx"), /<DeskDistrictPicker initialState/);
  });

  it("hears a save from the map only after it succeeded, and one from the list", () => {
    const picker = code("components", "DistrictPicker.tsx");
    const save = picker.slice(picker.indexOf("const save = useCallback"), picker.indexOf("const onState"));
    assert.ok(save.lastIndexOf('setStatus("error")') < save.indexOf("onSaved?.(pair)"), "past both failures");
    const list = picker.slice(picker.indexOf("function onListSaved"));
    assert.match(list, /onSaved\?\.\(pair\)/);
    assert.equal((picker.match(/onSaved\?\.\(/g) ?? []).length, 2);
  });
});
