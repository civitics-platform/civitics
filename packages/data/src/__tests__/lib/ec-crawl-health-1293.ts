/**
 * What ec-crawl-health-1293.test.ts and ec-crawl-health-1293.clone.test.ts both read (FIX-1505).
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { body, read } from "./migration-text";

export const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
export const MIGRATIONS = path.join(ROOT, "supabase", "migrations");

/** Exactly one file per suffix. Lazy, so a missing file fails each test, not the load. */
export function one(suffix: string): string {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
}
export const NEW = () => one("_fix1293_ec_crawl_health_reads_staged_cycle.sql");

export const SIG = "CREATE OR REPLACE FUNCTION public.get_ec_crawl_health(";
/** prod's prosrc at cc-241 read 3 = the 20261010030000 file's body. */
export const OLD_MD5 = "7c837519c78b25f38a550cde4bb3947a";

export const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");
export const newBody = () => body(NEW(), SIG);
