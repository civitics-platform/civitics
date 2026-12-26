/**
 * What fix1291-reaper-heartbeat.test.ts and fix1291-reaper-heartbeat.clone.test.ts both read (FIX-1505).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

export const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
export const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
export const SUFFIX = "_fix1291_reaper_heartbeat_usaspending_hold.sql";
export const SIGNATURE = "CREATE OR REPLACE FUNCTION public.reap_stale_sync_log(stale_minutes INT DEFAULT 10)";

export const read = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

export function migration(): string {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(SUFFIX));
  assert.equal(hits.length, 1, `expected exactly one *${SUFFIX}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
}

/** The routine body between `AS $$` and the closing `$$`. */
export function body(src: string): string {
  const i = src.indexOf(SIGNATURE);
  assert.notEqual(i, -1, "reap_stale_sync_log not found");
  const m = src.slice(i).match(/AS (\$\w*\$)([\s\S]*?)\1/);
  assert.ok(m, "no dollar-quoted body");
  return m[2] as string;
}
