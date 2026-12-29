/**
 * A state's list of who serves in its legislature: OpenStates'
 * people/current/<state>.csv. The bulk import (people.ts) writes the people on
 * it, and membership.ts reads from the same answer who is no longer there.
 */

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as http from "http";
import * as https from "https";
import { pipeline } from "stream";
import { parse } from "csv-parse/sync";
import { errMsg } from "../utils";

const TMP_DIR = path.join(os.tmpdir(), "openstates-bulk");
const CSV_BASE = "https://data.openstates.org/people/current";

export interface PersonRow {
  id: string;
  name: string;
  current_party: string;
  current_district: string;
  current_chamber: string;
  links?: string;
  // remaining columns (given_name, family_name, gender, email, biography,
  // birth_date, death_date, image, sources, capitol_*, district_*, twitter,
  // youtube, instagram, facebook, wikidata) parsed but unused for now
}

export interface StateList { people: PersonRow[]; bytes: number }

/** The source keeps no file for the state. */
export class NotFoundError extends Error {
  constructor() { super("404"); }
}

export function safeUnlink(p: string): void {
  try { fs.unlinkSync(p); } catch { /* ignore */ }
}

export function deleteTmpDir(): void {
  try {
    if (fs.existsSync(TMP_DIR)) {
      for (const f of fs.readdirSync(TMP_DIR)) safeUnlink(path.join(TMP_DIR, f));
    }
  } catch { /* ignore */ }
}

/** The bytes written. A file that ends before the length its answer states is an error, never a shorter file: whoever it cuts off would read as having left. */
export function downloadFile(url: string, destPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const follow = (targetUrl: string): void => {
      (targetUrl.startsWith("http:") ? http : https).get(targetUrl, (res) => {
        const { statusCode, headers } = res;
        if (statusCode === 301 || statusCode === 302) {
          res.resume();
          follow(headers.location ?? targetUrl);
          return;
        }
        if (statusCode !== 200) {
          res.resume();
          reject(statusCode === 404 ? new NotFoundError() : new Error(`HTTP ${statusCode} — ${targetUrl}`));
          return;
        }
        const file = fs.createWriteStream(destPath);
        pipeline(res, file, (err) => {
          const stated = Number(headers["content-length"] ?? file.bytesWritten);
          const why = err ?? (stated === file.bytesWritten ? null : new Error(`${file.bytesWritten} of ${stated} bytes — ${targetUrl}`));
          if (why === null) { resolve(file.bytesWritten); return; }
          safeUnlink(destPath);
          reject(why);
        });
      }).on("error", reject);
    };
    follow(url);
  });
}

/** One request. Throws NotFoundError, or an Error that says what failed: a list is whole or there is none. */
export async function readStateList(abbr: string): Promise<StateList> {
  if (!fs.existsSync(TMP_DIR)) fs.mkdirSync(TMP_DIR, { recursive: true });
  const lower = abbr.toLowerCase(), dest = path.join(TMP_DIR, `${lower}.csv`);
  const bytes = await downloadFile(`${CSV_BASE}/${lower}.csv`, dest).catch((err: unknown) => {
    throw err instanceof NotFoundError ? err : new Error(`download failed — ${errMsg(err)}`);
  });
  try {
    return { people: parseStateList(fs.readFileSync(dest, "utf8")), bytes };
  } finally {
    safeUnlink(dest);
  }
}

export function parseStateList(csv: string): PersonRow[] {
  try {
    return parse(csv, { columns: true, skip_empty_lines: true, trim: true, relax_column_count: true }) as PersonRow[];
  } catch (err) {
    throw new Error(`CSV parse failed — ${errMsg(err)}`);
  }
}

export function chamberKey(chamber: string): "upper" | "lower" {
  const c = (chamber || "").toLowerCase();
  if (c === "lower") return "lower";
  // "upper" or "legislature" (Nebraska unicameral) → bucket as upper. NE's
  // unicameral seats are senators ("Senator John Smith"), and Census TIGER
  // only publishes SLDU (not SLDL) for NE — so the upper bucket matches both
  // the role title and the district boundary set.
  return "upper";
}
