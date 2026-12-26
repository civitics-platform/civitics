/** The three files old-rows.test.ts and old-rows.clone.test.ts both read (cc-499 D). */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const file = (name: string): string =>
  readFileSync(join(__dirname, "../../../../../scripts", `fix1298-old-rows-${name}.sql`), "utf8").replace(/\r\n/g, "\n");

export const READ = file("read");
export const DELETE = file("delete");
export const REVERT = file("revert");
