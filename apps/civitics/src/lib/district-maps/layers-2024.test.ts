// cc-411 P4 — the committed layer counts are the manifest's. A re-bake that
// adds, drops or resizes a layer fails here until layers-2024.ts moves with it.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LAYER_COUNTS_2024,
  LAYERS,
  MAP_YEAR,
  defaultLayer,
  layerFile,
  layersOf,
  mapUrl,
} from "./layers-2024";
import { US_PLACES, SMALL_PLACES } from "../us-places-list";

const MAPS = join(__dirname, "..", "..", "..", "public", "maps", String(MAP_YEAR));

interface ManifestFile {
  objects: Record<string, number>;
}
const manifest = JSON.parse(readFileSync(join(MAPS, "manifest.json"), "utf8")) as {
  year: number;
  files: Record<string, ManifestFile>;
  not_written: Record<string, string>;
};

describe("layers-2024 (P4)", () => {
  it("is the manifest's year", () => {
    assert.equal(manifest.year, MAP_YEAR);
  });

  it("lists exactly the 56 places of us-places-list", () => {
    const places = US_PLACES.map(([c]) => c.toLowerCase()).sort();
    assert.deepEqual(Object.keys(LAYER_COUNTS_2024).sort(), places);
    assert.equal(places.length, 56);
    for (const s of SMALL_PLACES) assert.ok(places.includes(s.toLowerCase()), s);
  });

  it("matches every file's object counts, 0 for a file not written", () => {
    const diffs: string[] = [];
    for (const [st, counts] of Object.entries(LAYER_COUNTS_2024)) {
      LAYERS.forEach((layer, i) => {
        const file = layerFile(st, layer);
        const m = manifest.files[file];
        const want = m ? (m.objects[layer] ?? 0) : 0;
        if (!m && !(file in manifest.not_written) && layer !== "cd") diffs.push(`${file}: neither written nor in not_written`);
        if (counts[i] !== want) diffs.push(`${file} ${layer}: constant ${counts[i]}, manifest ${want}`);
      });
      if (!manifest.files[layerFile(st, "state")]?.objects["state"]) diffs.push(`${st}.json: no state outline`);
    }
    assert.deepEqual(diffs, []);
  });

  it("names every per-place file the manifest holds", () => {
    const known = new Set<string>();
    for (const st of Object.keys(LAYER_COUNTS_2024)) for (const l of LAYERS) known.add(layerFile(st, l));
    const extra = Object.keys(manifest.files).filter(
      (f) => !known.has(f) && !["us-states.json", "us-cd.json", "us-places.json"].includes(f),
    );
    assert.deepEqual(extra, []);
  });

  it("gives the tabs a place has, Congressional first", () => {
    assert.deepEqual(layersOf("WA"), ["cd", "sldu", "sldl", "counties"]);
    assert.deepEqual(layersOf("ne"), ["cd", "sldu", "counties"]);
    assert.deepEqual(layersOf("dc"), ["cd", "counties"]);
    assert.deepEqual(layersOf("pr"), ["counties"]);
    assert.deepEqual(layersOf("gu"), ["counties"]);
    assert.equal(defaultLayer("pr"), "counties");
    assert.equal(defaultLayer("wa"), "cd");
    assert.deepEqual(layersOf("zz"), []);
  });

  it("builds every URL from the year (lines-2026.test.ts has the files that turn)", () => {
    const now = Date.UTC(2026, 11, 27);
    assert.equal(mapUrl(layerFile("WA", "cd"), now), "/maps/2024/wa.json");
    assert.equal(mapUrl(layerFile("wa", "sldl"), now), "/maps/2024/wa-sldl.json");
    assert.equal(mapUrl(layerFile("wa", "counties"), now), "/maps/2024/wa-counties.json");
  });
});
