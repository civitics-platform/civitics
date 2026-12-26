/**
 * What weekly-size-tags-merge.test.ts and weekly-size-tags-merge.clone.test.ts both read (FIX-1505).
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

export const ROOT = path.join(__dirname, "..", "..", "..", "..", "..");
export const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
export const PRIOR = path.join(MIGRATIONS, "20261001010000_fix1248_weekly_size_tags_merge.sql");

export const read = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

/** A routine's body, between its opening and closing dollar-quote. */
export function body(src: string, signature: string): string {
  const i = src.indexOf(signature);
  assert.notEqual(i, -1, `routine not found: ${signature}`);
  const m = src.slice(i).match(/AS \$(function|procedure)\$([\s\S]*?)\$\1\$/);
  assert.ok(m, `no dollar-quoted body after ${signature}`);
  return m[2] as string;
}

/** `--` comments removed, so an anchor never matches prose. */
export const stripComments = (s: string) => s.replace(/--[^\n]*/g, "");

export const SCAN_CALL = "public.rebuild_financial_entity_size_tags_scan()";
export const WEEKLY_IF = "IF p_cadence = 'weekly' THEN";
export const SET_64 = "SET work_mem = '64MB';";
export const SET_256 = "SET work_mem = '256MB';";
export const GATE = "public.box_backoff_gate('rule-taggers-weekly', 600)";
export const LOCK = "pg_try_advisory_lock(c_lock_key)";

/** Everything wrong with D1 in a procedure definition; [] = the FIX-1284 + cc-210 M1 shape. */
export function workMemProblems(def: string): string[] {
  const p: string[] = [];
  const code = stripComments(def);
  const scan = code.indexOf(SCAN_CALL);
  if (scan < 0) return ["no _scan call"];
  const branch = code.lastIndexOf(WEEKLY_IF, scan);
  const running = code.indexOf("VALUES ('run_rule_taggers', 'running'");
  // cc-210 M1 — the daily's SET is 64MB now (it was 256MB through FIX-1284).
  if (code.includes(SET_256)) p.push("the daily still reads 256MB (cc-210 M1: 64MB)");
  const daily = code.indexOf(SET_64);
  if (!(daily >= 0 && daily < running)) p.push("no SET work_mem = '64MB' before the running row (the daily's)");
  const weekly = code.indexOf(SET_64, branch);
  if (!(branch > running && weekly > branch && weekly < scan)) {
    p.push("no SET work_mem = '64MB' between the weekly branch and the _scan call");
  }
  const n = code.split(SET_64).length - 1;
  if (n !== 2) p.push(`${n} SETs of work_mem 64MB (want 2: the daily's, then the weekly's own)`);
  return p;
}

/** Everything wrong with D2 in a procedure definition; [] = the FIX-1284 shape. */
export function gateProblems(def: string): string[] {
  const p: string[] = [];
  const code = stripComments(def);
  const gate = code.indexOf(GATE);
  const lock = code.indexOf(LOCK);
  if (gate < 0) return ["no box_backoff_gate('rule-taggers-weekly', 600)"];
  if (!(lock > gate)) p.push("gate after the lock (P1-A: a waiting firing must hold nothing)");
  const cond = code.lastIndexOf(WEEKLY_IF, gate);
  if (cond < 0 || /\bEND IF;/.test(code.slice(cond, gate))) p.push("the gate is not inside a weekly-only IF");
  if (!/'box saturated after %s s: %s'/.test(code)) p.push("skip_reason is not the P1-A vocabulary");
  const ret = code.indexOf("RETURN;", gate);
  if (!(ret > gate && ret < lock)) p.push("the skip does not RETURN before the lock");
  if (/box_is_saturated\(/.test(code)) p.push("reads box_is_saturated directly (the gate is the one reader)");
  return p;
}
