/** What old-rows.test.ts and old-rows.clone.test.ts both read (cc-499 D, cc-503 C). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const scripts = join(__dirname, "../../../../../scripts");
const file = (name: string): string => readFileSync(join(scripts, `fix1298-old-rows-${name}.sql`), "utf8").replace(/\r\n/g, "\n");

export const READ = file("read");
export const DELETE = file("delete");
export const REVERT = file("revert");
export const PROVE = file("prove");

/** The rule itself, which scripts/fix1298-old-rows-check.mjs runs. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const rule = (): Promise<any> => import(pathToFileURL(join(scripts, "lib/usaspending-old-rows.mjs")).href);
