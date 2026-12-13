/**
 * FIX-1510 (cc-413) — one way to open a Census shapefile.
 *
 * The `shapefile` package decodes a `.dbf` as Windows-1252 unless it is told
 * otherwise. Census TIGER and cartographic-boundary `.dbf` files are UTF-8 and
 * ship a `.cpg` beside the `.dbf` that says so. jurisdictions-boundary-backfill
 * and districts-tiger opened their files with no encoding, so "Doña Ana County"
 * was stored as "DoÃ±a Ana County", and 16 Puerto Rico municipios the same way.
 * The district-maps bake (cc-410) read the `.cpg` and saw the difference.
 *
 * The rule is the bake's: read the `.cpg` that sits beside the `.dbf` (same
 * basename); UTF-8 when it says UTF-8 (`UTF-8`, `UTF8`, any case), otherwise
 * Windows-1252, which is also what a file with no `.cpg` gets. Every Census
 * shapefile reader opens its files through `openCensusShapefile`, so the
 * choice is made in one place.
 */

import { existsSync, readFileSync } from "node:fs";
import { open as openShapefile } from "shapefile";

export type ShapefileEncoding = "utf-8" | "windows-1252";

/** The encoding a `.cpg`'s text names: UTF-8 when it says so, else Windows-1252. */
export function shapefileEncoding(cpgText: string | null | undefined): ShapefileEncoding {
  return cpgText != null && /utf-?8/i.test(cpgText.trim()) ? "utf-8" : "windows-1252";
}

/** The `.cpg` beside a `.dbf` (same basename, `.cpg` or `.CPG`), or null when there is none. */
export function cpgPathFor(dbfPath: string): string | null {
  const stem = dbfPath.replace(/\.dbf$/i, "");
  for (const ext of [".cpg", ".CPG"]) {
    if (existsSync(stem + ext)) return stem + ext;
  }
  return null;
}

/** The encoding a `.dbf` is read with: its `.cpg`'s, or Windows-1252 with none. */
export function dbfEncoding(dbfPath: string): ShapefileEncoding {
  const cpg = cpgPathFor(dbfPath);
  return shapefileEncoding(cpg ? readFileSync(cpg, "utf8") : null);
}

/** `shapefile.open(shp, dbf)` with the `.dbf` decoded in the encoding its `.cpg` names. */
export function openCensusShapefile(shpPath: string, dbfPath: string): ReturnType<typeof openShapefile> {
  return openShapefile(shpPath, dbfPath, { encoding: dbfEncoding(dbfPath) });
}
