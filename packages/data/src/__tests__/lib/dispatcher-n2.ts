/**
 * What dispatcher-n2.test.ts and dispatcher-n2.clone.test.ts both read (FIX-1505).
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { read } from "./migration-text";

export const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
export const MIGRATIONS = path.join(ROOT, "supabase", "migrations");

/** Exactly one file per suffix. Lazy, so a missing file fails each test, not the load. */
export function one(suffix: string): string {
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(suffix));
  assert.equal(hits.length, 1, `expected exactly one *${suffix}, found ${hits.join(", ") || "none"}`);
  return read(path.join(MIGRATIONS, hits[0] as string));
}
export const N2 = () => one("_fix1336_n2_nightly_start_blackout_retired_yield_next_due.sql");

/** The LAST definition of a routine in a file: CREATE through its closing dollar-quote. */
export function definition(src: string, name: string, kind: "FUNCTION" | "PROCEDURE" = "FUNCTION"): string {
  const i = src.lastIndexOf(`CREATE OR REPLACE ${kind} public.${name}(`);
  assert.notEqual(i, -1, `${name} is defined`);
  const tag = /AS (\$[a-z_]*\$)/.exec(src.slice(i))!;
  const a = i + tag.index + tag[0].length;
  return src.slice(i, src.indexOf(tag[1]!, a));
}
/** What pg_proc.prosrc will hold: everything between the dollar-quotes. */
export function prosrc(src: string, name: string, kind: "FUNCTION" | "PROCEDURE" = "FUNCTION"): string {
  const d = definition(src, name, kind);
  const tag = /AS (\$[a-z_]*\$)/.exec(d)!;
  return d.slice(tag.index + tag[0].length);
}
export const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");
