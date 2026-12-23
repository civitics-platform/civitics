/**
 * cc-455 K10 — a map pick writes a preference and nothing else.
 *
 * The picker's module is read as source: every request it makes is listed
 * here, and the only one that writes is the PUT of the saved pair. No grant,
 * no coordinate, no verification.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DESK = join(__dirname, "..", "..", "..", "app", "desk", "components");
const DISTRICTS = join(__dirname, "..", "..", "..", "app", "districts", "components");

/** A module's code, comments stripped, so prose cannot satisfy or trip an anchor. */
function code(dir: string, file: string): string {
  return readFileSync(join(dir, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

/** Every fetch( call as [url, method]. */
function requests(src: string): Array<[string, string]> {
  return [...src.matchAll(/fetch\(\s*(["'`])(.*?)\1\s*(?:,\s*\{([\s\S]*?)\n?\s*\}\s*)?\)/g)].map((m) => [
    m[2]!,
    /method:\s*["'](\w+)["']/.exec(m[3] ?? "")?.[1] ?? "GET",
  ]);
}

describe("the picker's writes (K10)", () => {
  const picker = code(DESK, "DistrictPicker.tsx");

  it("one write, the preferences PUT; one read, the representatives", () => {
    assert.equal((picker.match(/\bfetch\(/g) ?? []).length, 2, "two requests in the module");
    assert.deepEqual(requests(picker), [
      ["/api/graph/my-representatives", "GET"],
      ["/api/profile/preferences", "PUT"],
    ]);
    assert.equal((picker.match(/method:/g) ?? []).length, 1);
  });

  it("sends the saved pair as it is: a state and a number", () => {
    assert.match(picker, /body: JSON\.stringify\(pair\)/);
    const pair = readFileSync(join(__dirname, "saved-pair.ts"), "utf8");
    const fields = /export interface SavedPair \{([\s\S]*?)\}/.exec(pair)![1]!;
    assert.deepEqual([...fields.matchAll(/^\s*(\w+):/gm)].map((m) => m[1]), ["home_state", "home_district"]);
  });

  it("names no grant, no coordinate, no other client", () => {
    for (const banned of [/entity_grants/, /verify-constituent/, /geolocation/, /\blat\b|\blng\b/, /createClient|supabase/i, /sendBeacon|XMLHttpRequest/]) {
      assert.doesNotMatch(picker, banned);
    }
  });

  it("the parts it draws with write nothing", () => {
    for (const [dir, file] of [
      [DESK, "YourStateMap.tsx"],
      [DISTRICTS, "MapCanvas.tsx"],
      [DISTRICTS, "NationView.tsx"],
      [DISTRICTS, "ShapeList.tsx"],
      [DISTRICTS, "map-data.ts"],
    ] as const) {
      assert.doesNotMatch(code(dir, file), /method:|sendBeacon|XMLHttpRequest/, file);
    }
  });

  it("the view never goes into the URL", () => {
    assert.doesNotMatch(picker, /history\.|router\.|serializeView|location\./);
  });
});
