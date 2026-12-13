/**
 * FIX-1510 (cc-413) — the encoding choice for a Census shapefile, and that the
 * loaders' open reads a UTF-8 `.dbf` as UTF-8 when its `.cpg` says so.
 *
 * The fixture is a one-record shapefile written here byte by byte (a point and
 * a NAME field holding "Doña Ana County" as UTF-8), so the test reads a real
 * `.dbf` through the `shapefile` package and needs no download.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cpgPathFor, dbfEncoding, openCensusShapefile, shapefileEncoding } from "./census-shapefile";

test("shapefileEncoding: UTF-8 when the .cpg says so, else Windows-1252", () => {
  assert.equal(shapefileEncoding("UTF-8"), "utf-8");
  assert.equal(shapefileEncoding("UTF8"), "utf-8");
  assert.equal(shapefileEncoding("utf-8\r\n"), "utf-8");
  assert.equal(shapefileEncoding(null), "windows-1252"); // no .cpg
  assert.equal(shapefileEncoding(undefined), "windows-1252");
  assert.equal(shapefileEncoding(""), "windows-1252");
  assert.equal(shapefileEncoding("1252"), "windows-1252");
  assert.equal(shapefileEncoding("ISO-8859-1"), "windows-1252");
});

const NAME = "Doña Ana County";

/** A one-record shapefile: a point, and NAME (C, 40) holding `NAME` as UTF-8. */
function writeFixture(dir: string, cpg: string | null): { shp: string; dbf: string } {
  // .shp — 100-byte header, then one Point record (8-byte header + 20 bytes).
  const shp = Buffer.alloc(128);
  shp.writeInt32BE(9994, 0);
  shp.writeInt32BE(128 / 2, 24); // file length in 16-bit words
  shp.writeInt32LE(1000, 28);
  shp.writeInt32LE(1, 32); // Point
  shp.writeDoubleLE(-106.8, 36); shp.writeDoubleLE(32.3, 44);
  shp.writeDoubleLE(-106.8, 52); shp.writeDoubleLE(32.3, 60);
  shp.writeInt32BE(1, 100); // record number
  shp.writeInt32BE(20 / 2, 104); // content length in words
  shp.writeInt32LE(1, 108);
  shp.writeDoubleLE(-106.8, 112);
  shp.writeDoubleLE(32.3, 120);

  // .dbf — dBASE III: 32-byte header, one 32-byte field descriptor, 0x0D, one record, 0x1A.
  const fieldLen = 40;
  const headerLen = 32 + 32 + 1;
  const recordLen = 1 + fieldLen;
  const dbf = Buffer.alloc(headerLen + recordLen + 1, 0);
  dbf.writeUInt8(0x03, 0);
  dbf.writeUInt32LE(1, 4);
  dbf.writeUInt16LE(headerLen, 8);
  dbf.writeUInt16LE(recordLen, 10);
  dbf.write("NAME", 32, "ascii");
  dbf.write("C", 32 + 11, "ascii");
  dbf.writeUInt8(fieldLen, 32 + 16);
  dbf.writeUInt8(0x0d, 64);
  const rec = headerLen;
  dbf.fill(0x20, rec, rec + recordLen);
  Buffer.from(NAME, "utf8").copy(dbf, rec + 1);
  dbf.writeUInt8(0x1a, rec + recordLen);

  const shpPath = join(dir, "fixture.shp");
  const dbfPath = join(dir, "fixture.dbf");
  writeFileSync(shpPath, shp);
  writeFileSync(dbfPath, dbf);
  if (cpg !== null) writeFileSync(join(dir, "fixture.cpg"), cpg);
  return { shp: shpPath, dbf: dbfPath };
}

async function firstName(shp: string, dbf: string): Promise<unknown> {
  const source = await openCensusShapefile(shp, dbf);
  const { done, value } = await source.read();
  assert.equal(done, false);
  assert.ok(value.geometry, "the point reads back");
  return value.properties?.["NAME"];
}

test("openCensusShapefile reads a UTF-8 .dbf as UTF-8 when its .cpg says UTF-8", async () => {
  const dir = mkdtempSync(join(tmpdir(), "census-shapefile-"));
  try {
    const { shp, dbf } = writeFixture(dir, "UTF-8");
    assert.equal(cpgPathFor(dbf), join(dir, "fixture.cpg"));
    assert.equal(dbfEncoding(dbf), "utf-8");
    assert.equal(await firstName(shp, dbf), NAME);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("with no .cpg the same bytes read as Windows-1252: the double-encoded name FIX-1510 stored", async () => {
  const dir = mkdtempSync(join(tmpdir(), "census-shapefile-"));
  try {
    const { shp, dbf } = writeFixture(dir, null);
    assert.equal(cpgPathFor(dbf), null);
    assert.equal(dbfEncoding(dbf), "windows-1252");
    assert.equal(await firstName(shp, dbf), "DoÃ±a Ana County");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
