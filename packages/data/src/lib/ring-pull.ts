/**
 * FIX-1540 (cc-468) — fetch the ring files a folder lacks. R2 is only read, and
 * the folder only gains files: a name it already has is never fetched again.
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RING_PREFIX } from "./ring-bank";
import { joinBanks, parseBank, type Bank, type RingJoin } from "./ring-join";

/** The names bankRing writes. Any other key under the prefix is not ours to fetch. */
const RING_NAME = /^ring-\d{8}T\d{4}Z\.json$/;
/** Hand-taken banks are named the same way, but older ones need not be. */
const FOLDER_BANK = /^ring-.*\.json$/;

export interface RingStore {
  /** Null when R2 is unavailable or the list failed. */
  list(prefix: string): Promise<{ key: string; bytes: number | null }[] | null>;
  /** False for any failure. */
  download(key: string, destPath: string): Promise<boolean>;
}

export type RingPull =
  | { ok: true; listed: number; taken: { name: string; bytes: number | null }[]; failed: string[] }
  | { ok: false; reason: string };

export async function pullRing(dir: string, store: RingStore): Promise<RingPull> {
  const listed = await store.list(RING_PREFIX);
  if (listed === null) return { ok: false, reason: "R2 did not list ring/ (no credentials, or the call failed)" };
  mkdirSync(dir, { recursive: true });
  const have = new Set(readdirSync(dir));
  const taken: { name: string; bytes: number | null }[] = [];
  const failed: string[] = [];
  const wanted = listed
    .map((o) => ({ ...o, name: o.key.slice(RING_PREFIX.length) }))
    .filter((o) => RING_NAME.test(o.name) && !have.has(o.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const o of wanted) {
    // Under another name until it is whole: a cut-off file with the real name
    // would never be fetched again.
    const part = join(dir, `${o.name}.part`);
    if (await store.download(o.key, part)) {
      renameSync(part, join(dir, o.name));
      taken.push({ name: o.name, bytes: o.bytes });
    } else {
      rmSync(part, { force: true });
      failed.push(o.name);
    }
  }
  return { ok: true, listed: listed.length, taken, failed };
}

/** Every bank in the folder, joined, and the names of any that would not parse. */
export function joinFolder(dir: string): { join: RingJoin; unreadable: string[] } {
  const banks: Bank[] = [];
  const unreadable: string[] = [];
  for (const name of readdirSync(dir).filter((f) => FOLDER_BANK.test(f)).sort()) {
    const bank = parseBank(name, readFileSync(join(dir, name), "utf8"));
    if (bank === null) unreadable.push(name);
    else banks.push(bank);
  }
  return { join: joinBanks(banks), unreadable };
}
