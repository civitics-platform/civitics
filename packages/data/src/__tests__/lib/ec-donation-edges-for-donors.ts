/**
 * What ec-donation-edges-for-donors.test.ts and ec-donation-edges-for-donors.clone.test.ts both read (FIX-1505).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { read, stripComments } from "./migration-text";

export const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
export const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
export const REVERT_PATH = path.join(ROOT, "scripts", "fix1525-revert-ec-donation-edges-tie-break.sql");
/** md5(prosrc): 20261003020000's body, and FIX-1525's (the clone since cc-451). */
export const OLD_MD5 = "0b1f9fe9aea5e0eb35267d2e40191b44";
export const NEW_MD5 = "1f93285596dd4a36b59236fdec20ff14";

/** H3: the newest file under supabase/migrations/ that creates `name`, comments aside. */
export function newestDefiner(name: string): string {
  const re = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(`);
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()
    .filter((f) => re.test(stripComments(read(path.join(MIGRATIONS, f)))));
  assert.ok(hits.length > 0, `no migration creates ${name}`);
  return hits[hits.length - 1]!;
}

export const REPAIR_FILE = newestDefiner("rebuild_ec_donation_edges_for_donors");
export const REPAIR_SRC = read(path.join(MIGRATIONS, REPAIR_FILE));
export const REVERT_SRC = read(REVERT_PATH);
