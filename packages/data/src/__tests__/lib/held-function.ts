/**
 * cc-543 — one function body, built and held: its file, its revert, its pins.
 *
 * A held file is supabase/held/<name>.sql with <name>_revert.sql beside it. The
 * push moves the first to supabase/migrations/<version>_<name>.sql and the
 * second to scripts/<name>_revert.sql, one `git mv` each, and both are found
 * here in either place: the tests that read them do not move with the files.
 *
 * "Before" is always the revert's body, never the live one, so a clone case
 * compares the same two bodies on a clone the push has reached and on one it
 * has not.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import { body, header, read } from "./migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");

export const md5 = (s: string) => crypto.createHash("md5").update(s).digest("hex");

export interface HeldFunction {
  /** The held file's name, without .sql. */
  name: string;
  /** The tag of its guard, its read-back and its dollar-free messages: fixNNNN. */
  tag: string;
  fn: string;
  /** For regprocedure: public.fn(types). */
  signature: string;
  /** The migration whose body it replaces. */
  before: string;
  old: string;
  now: string;
  grants: readonly string[];
}

const sig = (h: HeldFunction) => `CREATE OR REPLACE FUNCTION public.${h.fn}(`;

/** Exactly one of the two places holds it. */
function only(places: string[]): string {
  const hits = places.filter((p) => fs.existsSync(p));
  assert.equal(hits.length, 1, `one of ${places.join(", ")}; found ${hits.length}`);
  return read(hits[0]!);
}

export function heldFile(h: Pick<HeldFunction, "name">): string {
  const moved = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(`_${h.name}.sql`)).map((f) => path.join(MIGRATIONS, f));
  return only([path.join(ROOT, "supabase", "held", `${h.name}.sql`), ...moved]);
}

export const revertFile = (h: Pick<HeldFunction, "name">): string =>
  only([path.join(ROOT, "supabase", "held", `${h.name}_revert.sql`), path.join(ROOT, "scripts", `${h.name}_revert.sql`)]);

export const newBody = (h: HeldFunction) => body(heldFile(h), sig(h));
export const oldBody = (h: HeldFunction) => body(revertFile(h), sig(h));

/** The pins, the revert's body and header, the attributes and grants, and that neither file writes a row. */
export function assertHeldPair(h: HeldFunction): void {
  const file = heldFile(h), revert = revertFile(h), before = read(path.join(MIGRATIONS, h.before));
  assert.equal(md5(newBody(h)), h.now, `${h.name}: the new body's pin`);
  assert.equal(md5(oldBody(h)), h.old, `${h.name}: the old body's pin`);
  assert.equal(oldBody(h), body(before, sig(h)), "the revert's body is the migration's, byte for byte");
  for (const f of [file, revert]) {
    assert.equal(header(f, sig(h)), header(before, sig(h)), "language, volatility, SECURITY and every SET as they were");
    assert.ok(f.includes(h.old) && f.includes(h.now), "both files name both pins");
    for (const g of h.grants) assert.ok(f.includes(`\n${g}\n`), g);
    assert.match(f, /SET lock_timeout = '5s';[\s\S]*CREATE OR REPLACE FUNCTION[\s\S]*RESET lock_timeout;/);
    assert.match(f, new RegExp(`RAISE EXCEPTION '\\[${h.tag}(-revert)?\\] ${h.fn} md5 % is neither`));
    assert.match(f, new RegExp(`RAISE EXCEPTION '\\[${h.tag}(-revert)?\\] read-back failed`));
    const outside = f.replace(/AS \$function\$[\s\S]*?\$function\$/g, "").replace(/--[^\n]*/g, "").replace(/'[^']*'/g, "''");
    assert.equal(outside.match(/CREATE OR REPLACE FUNCTION/g)?.length, 1, "one function");
    assert.doesNotMatch(outside, /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP)\b/i);
    assert.doesNotMatch(outside, /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im);
  }
}

/** The lines one body has and the other has not, comments and spacing aside. */
export function changedLines(was: string, now: string): { removed: string[]; added: string[] } {
  const lines = (s: string) => s.split("\n").map((l) => l.replace(/--.*$/, "").replace(/\s+/g, " ").trim()).filter(Boolean);
  const minus = (a: string[], b: string[]) => {
    const left = [...b];
    return a.filter((l) => { const i = left.indexOf(l); if (i === -1) return true; left.splice(i, 1); return false; });
  };
  return { removed: minus(lines(was), lines(now)), added: minus(lines(now), lines(was)) };
}

export const liveMd5 = async (c: Client, h: HeldFunction): Promise<string> =>
  (await c.query<{ m: string }>(`SELECT md5(prosrc) AS m FROM pg_proc WHERE oid = $1::regprocedure`, [h.signature])).rows[0]!.m;

/**
 * The old body as pg_temp.<as>: this session's own, beside the function it was.
 * For a body that is read beside the new one without touching the live one.
 */
export async function createOldAs(c: Client, h: HeldFunction, as: string): Promise<void> {
  const head = header(revertFile(h), sig(h)).replace(`public.${h.fn}`, `pg_temp.${as}`);
  await c.query(`${head}AS $function$${oldBody(h)}$function$`);
}

/**
 * Runs the file, `during`, the file again and the revert, in one transaction that
 * is always rolled back: the clone ends with the function it had.
 */
export async function withHeldApplied(c: Client, h: HeldFunction, during: () => Promise<void>): Promise<void> {
  const was = await liveMd5(c, h);
  await c.query("BEGIN");
  try {
    await c.query(heldFile(h));
    assert.equal(await liveMd5(c, h), h.now);
    await during();
    await c.query(heldFile(h));
    assert.equal(await liveMd5(c, h), h.now, "a second application changes nothing");
    await c.query(revertFile(h));
    assert.equal(await liveMd5(c, h), h.old, "the revert puts the old body back");
  } finally {
    await c.query("ROLLBACK");
  }
  assert.equal(await liveMd5(c, h), was, "the clone has the function it had");
}
