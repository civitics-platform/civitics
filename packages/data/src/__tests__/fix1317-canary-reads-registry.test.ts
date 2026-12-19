/**
 * FIX-1317 (cc-371, rebuilt by cc-390) — the canary's pipeline list takes a
 * returned job's cadence from job_registry. Built and held (cc-371, cc-390),
 * moved into the migrations for the push by cc-394:
 *   supabase/migrations/20261211001000_fix1317_canary_reads_job_registry.sql
 *   scripts/fix1317-revert-canary-reads-registry.sql      (its revert)
 *
 * Runs via:  tsx --test src/__tests__/fix1317-canary-reads-registry.test.ts
 *
 * Text (no DB, run in CI): two migrations, file 1 below the sweeps file, and
 * supabase/held/ holds no FIX-1317 file; above file 1 only FIX-1516's file 1
 * (20261219003000, cc-442) creates or replaces the function and nothing does
 * above that, so its body (93f5950c…) is the live pin (cc-401); file 1's body is
 * FIX-1221's (20260920160000) plus the C1–C3 lines and nothing else; the revert
 * carries FIX-1221's body byte for byte; C2's text is one text in the body and
 * in C4's guard; C4 reads each of the ten notes in parts (its lead, the
 * mirrors clause, its one `Revert:` pointer) and no md5 of a note (cc-390, R1),
 * the file's parts are the revert's, and on prod's five notes from the
 * before-file the replacement keeps the verdict and its inverse gives every
 * byte back; the seven C5 notes still cross-check by md5; no guard reads a
 * hold (cc-253).
 *
 * Clone (CIVITICS_CLONE_TESTS=1), each case one rolled-back transaction that
 * applies the file's text inside it and plants its own data_sync_log rows
 * for every pipeline it asserts on (PROMPT_TEMPLATE §Database, cc-369):
 *   C6  every listed pipeline reads the same before and after, cadence_source
 *       override → registry on the ten and nowhere else; on the clone the ten
 *       new notes are cc-371's literals byte for byte;
 *   the bullet's sentence: one registry write moves donor_rollup_refresh;
 *   C3  a returned job with no override row is not an orphan;
 *   C2  a walker, an `at`-only pipeline and front_door_watch read as before
 *       (and FIX-1516's file 1 on top reads the walker from registry, W3);
 *   C5  the crawls read 24 and the sweeps 744, source override;
 *   a held and a retired row (and a session hold on one of the ten) NULL both
 *   thresholds; the guards refuse; the revert gives the first answer back;
 *   the file and the revert apply under the gate's session hold, and the
 *   release's sweep (`cadence_hours IS NULL` on the session's note only)
 *   deletes none of the seventeen;
 *   R6  prod's five notes planted whole: each verdict kept byte for byte, the
 *       clause and the pointer replaced, the revert gives every byte back
 *       (the case that would have caught cc-380's stop);
 *   R3  over the sweeps file's state (the five NULL with its note) the file
 *       writes nothing, and its revert refuses until the sweeps revert runs.
 *
 * The sweeps file (cc-380 H3, built by cc-390), the migration above file 1:
 *   supabase/migrations/20261211002000_fix1317_2_sweeps_take_registry_cadence.sql
 *   scripts/fix1317-revert-sweeps-registry-cadence.sql   (runs first)
 * Text: its notes chain file 1's C5 → its own → its revert; its guard reads
 * file 1's md5 and C2's text; no function, no hold read. Clone: after file 1
 * and under the gate's session hold it applies; released, the five read
 * 730 / 1,095 / 1,825 from registry and nothing else moves; the revert gives
 * every byte back but updated_at; it refuses the old body and a row in neither
 * state; Item 4's order (file 1 twice, it twice, file 1 again) writes nothing
 * on the last; the reverts in order give the first state back.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { read, stripComments } from "./lib/migration-text";
import { SESSION_HOLD_NOTE, SESSION_HOLD_PREFIX } from "../lib/prod-session";
import { fix1317ToOld } from "./lib/fix1317-state";
import {
  FILE1_NAME as FIX1516_FILE1_NAME, FILE1_PATH as FIX1516_FILE1_PATH, FILE1 as FIX1516_FILE1, LIST_NEW as FIX1516_LIST_NEW,
} from "./lib/fix1516-clone";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");
const HELD = path.join(ROOT, "supabase", "held");
const FILE1_NAME = "20261211001000_fix1317_canary_reads_job_registry.sql";
const SWEEPS_NAME = "20261211002000_fix1317_2_sweeps_take_registry_cadence.sql";
const FILE1_PATH = path.join(MIGRATIONS, FILE1_NAME);
const REVERT_FILE = path.join(ROOT, "scripts", "fix1317-revert-canary-reads-registry.sql");
const FIX1221 = path.join(MIGRATIONS, "20260920160000_fix1221_1222_1223_registry_era_retention_burst_weight.sql");
const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const SWEEPS_PATH = path.join(MIGRATIONS, SWEEPS_NAME);
const SWEEPS_REVERT_FILE = path.join(ROOT, "scripts", "fix1317-revert-sweeps-registry-cadence.sql");

const FILE = () => read(FILE1_PATH);
const REVERT = () => read(REVERT_FILE);
const SWEEPS_FILE = () => read(SWEEPS_PATH);
const SWEEPS_REVERT = () => read(SWEEPS_REVERT_FILE);
const md5 = (s: string) => crypto.createHash("md5").update(s, "utf8").digest("hex");

const OLD = "56287b117254af747145384038b4b2ea";  // FIX-1221's body, the clone's and (read by the push prompt) prod's
const NEW = "b0cf44e02c85c128ac6a644b545a1277";  // this file's
const SIG = "CREATE OR REPLACE FUNCTION public.list_scheduled_rollup_pipelines(p_lookback_days integer DEFAULT 90)";

/** C4: the ten copies, at the cadence C2 gives (equal to the copy). */
const TEN: Record<string, number> = {
  agency_staffing_rollup_refresh: 168, contract_flow_rollups_rebuild: 168, donor_party_rollup_refresh: 168,
  donor_rollup_refresh: 12, financial_entity_inbound_rollup: 24, group_donor_rollup_refresh: 168,
  official_vote_stats_rebuild: 24, treemap_individuals_global_refresh: 168, refresh_derived_mvs: 24, run_rule_taggers: 24,
};
/** C5: seven rows keep their number. */
const SEVEN: Record<string, number> = {
  donation_edge_orphan_sweep: 744, donor_party_rollup_orphan_sweep: 744, donor_rollup_orphan_sweep: 744,
  entity_connection_stats_orphan_sweep: 744, financial_entity_totals_reconcile: 744,
  entity_connections_rebuild: 24, financial_entity_totals_refresh: 24,
};
const WALKER = "congress_bill_details";        // github_actions, stale_after 2 hours
const AT_ONLY = "platform_counts_daily";        // pg_cron, `at 53 3 * * *` only
const FRONT_DOOR = "front_door_watch";          // override 0.25, no registry row
const HELD_ROW = "usaspending_bulk";            // a human hold (FIX-1291)
const RETIRED_ROW = "recipient_count_reconcile";
const KEYS = ["cadence_hours", "report_after_hours", "escalate_after_hours", "orphan", "held", "retired"] as const;

function body(src: string): string {
  const i = src.indexOf(SIG);
  assert.notEqual(i, -1, "the signature");
  const a = src.indexOf("AS $function$", i) + "AS $function$".length;
  return src.slice(a, src.indexOf("$function$;", a));
}
function header(src: string): string {
  const i = src.indexOf(SIG);
  return src.slice(i, src.indexOf("AS $function$", i));
}
/** The VALUES rows of a `WITH <name>(…) AS (VALUES …)` block, first occurrence. */
function valuesRows(src: string, name: string): string[][] {
  const i = src.indexOf(`WITH ${name}(`);
  assert.notEqual(i, -1, `WITH ${name}(`);
  const block = src.slice(src.indexOf("(VALUES", i), src.indexOf("\n  )", i));
  const rows: string[][] = [];
  for (const m of block.matchAll(/\(((?:'(?:[^']|'')*'|[^()'])*)\)/g)) {
    const cells = [...m[1]!.matchAll(/'((?:[^']|'')*)'|([^,\s][^,]*)/g)].map((c) =>
      c[1] !== undefined ? c[1].replace(/''/g, "'") : c[2]!.trim());
    rows.push(cells);
  }
  return rows;
}
const prefix = (note: string) => note.slice(0, note.indexOf(" — ") + 3);

/** C4's parts, one row a pipeline: `INSERT INTO pg_temp.fix1317_c4 (…) VALUES …;` (cc-390, R1). */
type Parts = { pipeline: string; wasHours: number; lead: string; wasClause: string; nowClause: string; revertTo: string };
function c4Rows(src: string): Parts[] {
  const i = src.indexOf("INSERT INTO pg_temp.fix1317_c4 (pipeline, was_hours, lead, was_clause, now_clause, revert_to) VALUES");
  assert.notEqual(i, -1, "the fix1317_c4 INSERT");
  const block = src.slice(i, src.indexOf("');\n", i) + 2);
  const rows: Parts[] = [];
  for (const m of block.slice(block.indexOf("VALUES") + 6).matchAll(/\(((?:'(?:[^']|'')*'|[^()'])*)\)/g)) {
    const c = [...m[1]!.matchAll(/'((?:[^']|'')*)'|([^,\s][^,]*)/g)].map((x) => (x[1] !== undefined ? x[1].replace(/''/g, "'") : x[2]!.trim()));
    assert.equal(c.length, 6, m[0]);
    rows.push({ pipeline: c[0]!, wasHours: Number(c[1]), lead: c[2]!, wasClause: c[3]!, nowClause: c[4]!, revertTo: c[5]! });
  }
  return rows;
}
const R_INS = "scripts/fix1317-revert-canary-reads-registry.sql, then ";
const count = (s: string, t: string) => s.split(t).length - 1;
/** The file's replacement and the revert's inverse, as their SQL computes them. */
const apply = (w: Parts, note: string) =>
  w.lead + w.nowClause + note.slice((w.lead + w.wasClause).length).replace(`Revert: ${w.revertTo}`, `Revert: ${R_INS}${w.revertTo}`);
const inverse = (w: Parts, note: string) =>
  w.lead + w.wasClause + note.slice((w.lead + w.nowClause).length).replace(`Revert: ${R_INS}${w.revertTo}`, `Revert: ${w.revertTo}`);
/** The old state C4 accepts (the guard's first branch, without the cadence). */
const isOld = (w: Parts, note: string) => note.startsWith(w.lead + w.wasClause) && count(note, "Revert: ") === 1 && note.includes(`Revert: ${w.revertTo}`);
const isNew = (w: Parts, note: string) => note.startsWith(w.lead + w.nowClause) && count(note, "Revert: ") === 1 && note.includes(`Revert: ${R_INS}${w.revertTo}`);
const verdict = (note: string) => /verdict \(([^)]*)\)/.exec(note)?.[1];

/** cc-380's read of prod, committed: prod's five notes whole, the seventeen md5s. */
const BEFORE = path.join(ROOT, "docs", "audits", "2026-12-09-fix1317-prod-before.json");
const prodBefore = () => JSON.parse(fs.readFileSync(BEFORE, "utf8")) as {
  rows: Array<{ pipeline: string; cadence_hours: number; note_md5: string }>;
  cc380_stop: { prod_notes: Record<string, string>; clone_note_md5: Record<string, string> };
};
/** The ten notes cc-371's literals carried: what the rebuilt file writes on the clone, byte for byte. */
const CC371_NEW_MD5 = [
  "a60e97c7ec332775f02db3d98282defa", "db06710586c6bbd1e9411cbc36748399", "05a83f9b5c941df0a652b37cef1349ce",
  "86c6a359ed976e8eff2c795393745a25", "01c85b0ad5e6809826fed60787d6285a", "f12463a88d6402cbc28c6e838c210111",
  "bd11b6610b95d43529fba093a5d0074f", "d18369c574554a888150bb2a648c90c8", "28bd8f3898a63015668e81680c88d52d",
  "a92ebd7ea9025eecea08500bf8f110e4",
];
const SWEEPS = ["donation_edge_orphan_sweep", "donor_party_rollup_orphan_sweep", "donor_rollup_orphan_sweep",
  "entity_connection_stats_orphan_sweep", "financial_entity_totals_reconcile"];

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

/** A migration's 14-digit version. */
const v = (f: string) => f.slice(0, 14);

/** A statement that creates or replaces the function, read with `--` comments stripped. */
const REDEFINES = /\bCREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?list_scheduled_rollup_pipelines\s*\(/i;

/** The migrations in `dir` above `version` that create or replace list_scheduled_rollup_pipelines. */
function redefinersAbove(dir: string, version: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f) && v(f) > version)
    .filter((f) => REDEFINES.test(stripComments(read(path.join(dir, f)))))
    .sort();
}

/**
 * cc-401 (F6) — the real tripwire the "above every other migration" assert
 * stood in for. The live body is pinned at the newest migration that creates
 * or replaces the function, so a later redefinition turns it red on purpose,
 * with the remedy in the message. File 1's body (NEW) was the pin from cc-394
 * to cc-442; since cc-442 it is FIX-1516's file 1 (LIVE = 93f5950c…), and
 * PIN_LINEAGE carries b0cf44e0… → 93f5950c….
 */
const LIVE_NAME = FIX1516_FILE1_NAME;
const LIVE = FIX1516_LIST_NEW;
function assertLiveBodyIsPinned(dir: string, version: string): void {
  const later = redefinersAbove(dir, version);
  assert.deepEqual(
    later,
    [],
    `a migration above ${LIVE_NAME} creates or replaces list_scheduled_rollup_pipelines: ` +
      `${later.join(", ")}. The pinned live body (LIVE = ${LIVE}) is no longer the live one. ` +
      `Move the pin to the newest of these: this file's LIVE_NAME / LIVE and lib/fix1317-state.ts's ` +
      `live md5s, with the old md5 added to PIN_LINEAGE in __tests__/lib/migration-text.ts.`,
  );
}

test("two migrations, file 1 below the sweeps file, and supabase/held/ holds no FIX-1317 file (cc-394)", () => {
  assert.ok(fs.existsSync(FILE1_PATH));
  assert.ok(fs.existsSync(SWEEPS_PATH));
  for (const sql of [FILE(), SWEEPS_FILE()]) assert.doesNotMatch(sql, /NOT A MIGRATION YET/);
  const held = fs.existsSync(HELD) ? fs.readdirSync(HELD).filter((f) => /fix1317/i.test(f)) : [];
  assert.deepEqual(held, [], "supabase/held/ holds no FIX-1317 file");
  assert.ok(v(FILE1_NAME) < v(SWEEPS_NAME), "file 1 below the sweeps file");
  // cc-401 (F6): the `named` equality and the "both above every other migration"
  // assert are gone. The next migration to land failed the second, and any later
  // migration that names FIX-1317 in a comment failed the first. What they stood
  // in for is the case below.
});

// cc-442: the pin moved. Above file 1 exactly FIX-1516's file 1 redefines the
// function, nothing redefines it above that one, and its body is LIVE.
test("the live body: above file 1 only FIX-1516's file 1 (20261219003000) creates or replaces list_scheduled_rollup_pipelines, none above it does, and its body is 93f5950c (cc-401, pin moved by cc-442)", () => {
  assert.deepEqual(redefinersAbove(MIGRATIONS, v(FILE1_NAME)), [LIVE_NAME]);
  assertLiveBodyIsPinned(MIGRATIONS, v(LIVE_NAME));
  assert.equal(md5(body(read(FIX1516_FILE1_PATH))), LIVE);
  assert.equal(header(read(FIX1516_FILE1_PATH)), header(FILE()), "FIX-1516 restates file 1's header");
});

test("that assertion goes red: pointed at FIX-1221 it names file 1 and FIX-1516's; pointed at file 1 it names FIX-1516's; in temp data it names a later redefinition and ignores a comment (cc-401)", () => {
  // The same assertion, pinned at FIX-1221's version: file 1 and FIX-1516's
  // file 1 are above it and create the function, so it must fail and name both.
  assert.deepEqual(redefinersAbove(MIGRATIONS, v(path.basename(FIX1221))), [FILE1_NAME, LIVE_NAME]);
  assert.throws(() => assertLiveBodyIsPinned(MIGRATIONS, v(path.basename(FIX1221))), /move the pin/i);
  assert.throws(() => assertLiveBodyIsPinned(MIGRATIONS, v(FILE1_NAME)), new RegExp(LIVE_NAME));

  // The test's own temp data, never supabase/migrations/: the live file, a later
  // redefinition, and a later file that only mentions the function in a comment.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc401-fix1317-"));
  try {
    fs.copyFileSync(FIX1516_FILE1_PATH, path.join(tmp, LIVE_NAME));
    fs.writeFileSync(
      path.join(tmp, "20991231000000_later_redefinition.sql"),
      "CREATE OR REPLACE FUNCTION public.list_scheduled_rollup_pipelines(p_lookback_days integer DEFAULT 90)\n" +
        " RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;\n",
    );
    fs.writeFileSync(
      path.join(tmp, "20991231000001_mentions_it.sql"),
      "-- CREATE OR REPLACE FUNCTION public.list_scheduled_rollup_pipelines( is FIX-1317's (comment only)\nSELECT 1;\n",
    );
    assert.deepEqual(redefinersAbove(tmp, v(LIVE_NAME)), ["20991231000000_later_redefinition.sql"]);
    assert.throws(() => assertLiveBodyIsPinned(tmp, v(LIVE_NAME)), /20991231000000_later_redefinition\.sql/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the bodies: the revert's is FIX-1221's byte for byte; file 1's is it plus C1–C3 and nothing else; one header", () => {
  const was = body(read(FIX1221));
  assert.equal(md5(was), OLD);
  assert.equal(body(REVERT()), was, "the revert restores the tree's text");
  const now = body(FILE());
  assert.equal(md5(now), NEW);
  assert.equal(header(FILE()), header(read(FIX1221)));
  assert.equal(header(REVERT()), header(read(FIX1221)));
  // Take the C1–C3 lines out again and FIX-1221's body is what is left.
  const back = now
    .replace(/ {4}-- FIX-1317 — the registry's cadence\.[\s\S]*? {4}registry AS \([\s\S]*?\n {4}\),\n/, "")
    .replace("             rg.registry_h                  AS registry_cadence_h,\n", "")
    .replace("      LEFT JOIN registry     rg ON rg.pipeline = c.pipeline\n", "")
    .replace(/ {13}-- FIX-1317 — an override row's cadence first[^\n]*\n[^\n]*\n[^\n]*\n/, "")
    .replace("r.override_cadence_h, r.registry_cadence_h, r.declared_h", "r.override_cadence_h, r.declared_h")
    .replace("               WHEN r.registry_cadence_h IS NOT NULL THEN 'registry'\n", "")
    .replace(/ {13}-- FIX-1317 — a pipeline the registry gives[^\n]*\n[^\n]*\n/, "")
    .replace("              AND NOT r.has_override\n              AND r.registry_cadence_h IS NULL) AS orphan", "              AND NOT r.has_override) AS orphan");
  assert.equal(back, was);
  assert.ok(now.includes("cron_job_first_seen"), "cron-job-run-details-retention's clone cases key on this token");
});

test("C2 is one text: the body's registry CTE and C4's guard read the rule the same way", () => {
  const sql = FILE();
  const fromBody = / {4}registry AS \(\n {6}(SELECT j\.pipeline,[\s\S]*?GROUP BY j\.pipeline)\n {4}\),/.exec(body(sql));
  assert.ok(fromBody);
  const c4 = sql.slice(sql.indexOf("── 2. C4"), sql.indexOf("── 3. C5"));
  assert.ok(c4.includes(`  WITH registry AS (\n      ${fromBody[1]}\n  )`), "C4's guard carries the body's C2 text");
  const c2 = fromBody[1]!;
  assert.match(c2, /WHERE j\.runner = 'pg_cron' AND j\.pipeline IS NOT NULL/);
  assert.match(c2, /public\.cron_cadence_hours\(substring\(j\.deadline_rule FROM '\^by\\s\+\(\.\+\)\$'\)\)/);
  assert.match(c2, /trim_scale\(ROUND\(min\(/, "several rows give the smallest");
  assert.doesNotMatch(c2, /\bat\b|dead_tuples|github_actions/);
});

test("C4's ten in parts (cc-390, R1): the file's parts are the revert's; each lead keeps its prefix, each old clause mirrors and each new one does not, each pointer names a revert on disk; no md5 of a note in C4 or in the revert's ten", () => {
  const ten = c4Rows(FILE());
  assert.deepEqual(c4Rows(REVERT()), ten, "the revert carries the file's parts");
  assert.deepEqual(ten.map((w) => w.pipeline).sort(), Object.keys(TEN).sort());
  for (const w of ten) {
    assert.equal(w.wasHours, TEN[w.pipeline], `${w.pipeline}: hours`);
    assert.match(prefix(w.lead), /^FIX-\d+ \(cc-\d+\) — $/, `${w.pipeline}: the prefix the older reverts match on`);
    assert.match(w.wasClause, /mirrors/, `${w.pipeline}: the old note was a copy`);
    assert.doesNotMatch(w.nowClause, /mirrors/, `${w.pipeline}: the note stops calling it a copy`);
    assert.match(w.nowClause, /FIX-1317 \(cc-371\)[\s\S]*cadence_hours is NULL and the row stays for a hold or a retirement$/, w.pipeline);
    assert.notEqual(w.wasClause[0], w.nowClause[0], `${w.pipeline}: the two states part at the clause's first character`);
    assert.match(w.revertTo, /^scripts\/fix\d+-revert-[a-z0-9-]+\.sql$/);
    assert.ok(fs.existsSync(path.join(ROOT, w.revertTo)), `${w.pipeline}: ${w.revertTo} exists`);
    assert.doesNotMatch(w.lead + w.wasClause + w.nowClause, /Revert: /, `${w.pipeline}: no pointer inside the parts`);
  }
  const c4 = FILE().slice(FILE().indexOf("── 2. C4"), FILE().indexOf("── 3. C5"));
  assert.doesNotMatch(stripComments(c4), /md5\(/, "C4 reads no md5");
  const rev = REVERT();
  const revTen = rev.slice(rev.indexOf("── The ten"), rev.indexOf("  WITH back(")) +
    rev.slice(rev.indexOf("  -- The ten: the clause"), rev.lastIndexOf("  WITH back("));
  assert.doesNotMatch(stripComments(revTen), /md5\(/, "the revert's ten read no md5");
});

test("R1 / R2 on prod's five notes (the before-file, cc-380): the old state is recognised, the verdict and every byte after the clause are kept, the pointer gains this file's revert, and the inverse gives every byte back", () => {
  const ten = new Map(c4Rows(FILE()).map((w) => [w.pipeline, w]));
  const b = prodBefore();
  const five = Object.entries(b.cc380_stop.prod_notes);
  assert.deepEqual(five.map(([p]) => p).sort(),
    ["contract_flow_rollups_rebuild", "donor_party_rollup_refresh", "group_donor_rollup_refresh", "run_rule_taggers", "treemap_individuals_global_refresh"]);
  for (const [p, note] of five) {
    const w = ten.get(p)!;
    assert.equal(md5(note), b.rows.find((r) => r.pipeline === p)!.note_md5, `${p}: the note whole is the one prod's md5 names`);
    assert.notEqual(md5(note), b.cc380_stop.clone_note_md5[p], `${p}: prod's note is not the clone's`);
    assert.ok(isOld(w, note), `${p}: C4 accepts prod's note`);
    const now = apply(w, note);
    assert.ok(isNew(w, now), `${p}: the new note is in this file's state`);
    assert.ok(!isOld(w, now) && !isNew(w, note), `${p}: the two states never overlap`);
    assert.equal(inverse(w, now), note, `${p}: revert(apply(note)) = note`);
    assert.equal(prefix(now), prefix(note), `${p}: the prefix`);
    assert.equal(verdict(now), verdict(note), `${p}: prod's verdict is kept`);
    const tail = (s: string, head: string) => s.slice(head.length);
    assert.equal(tail(now, w.lead + w.nowClause).replace(`Revert: ${R_INS}`, "Revert: "), tail(note, w.lead + w.wasClause),
      `${p}: every byte after the clause is the row's own`);
  }
});

test("C5's seven still cross-check by md5 (their notes are equal on prod and the clone); the five sweeps carry the sweeps file's note (R3), and the read-back admits it", () => {
  const c5 = FILE().slice(FILE().indexOf("── 3. C5"));
  const seven = valuesRows(c5, "want");
  const back = valuesRows(REVERT(), "back");
  assert.deepEqual(seven.map((r) => r[0]).sort(), Object.keys(SEVEN).sort());
  assert.deepEqual(back.map((r) => r[0]).sort(), Object.keys(SEVEN).sort());
  const b = prodBefore();
  for (const [p, hours, wasMd5, note, sweepsNote] of seven) {
    const [, nowHours, nowMd5, , wasHours, wasNote] = back.find((r) => r[0] === p)!;
    assert.equal(Number(hours!.replace("::numeric", "")), SEVEN[p!], `${p}: hours`);
    assert.equal(Number(wasHours!.replace("::numeric", "")), SEVEN[p!], `${p}: the revert's hours`);
    assert.equal(nowHours, `${SEVEN[p!]}::numeric`, `${p}: the state FIX-1317 leaves`);
    assert.equal(md5(wasNote!), wasMd5, `${p}: file 1's guard md5 is the revert's old note`);
    assert.equal(wasMd5, b.rows.find((r) => r.pipeline === p)!.note_md5, `${p}: and prod's (cc-380)`);
    assert.equal(md5(note!), nowMd5, `${p}: the revert's guard is file 1's new note`);
    assert.equal(prefix(note!), prefix(wasNote!), `${p}: the prefix the older reverts match on`);
    assert.doesNotMatch(note!, /mirrors/, `${p}: the note stops calling it a copy`);
    assert.match(wasNote!, /mirrors/, `${p}: the old note was a copy`);
    if (SWEEPS.includes(p!)) {
      assert.equal(prefix(sweepsNote!), prefix(note!), `${p}: the sweeps file's note keeps the prefix`);
      assert.match(sweepsNote!, /cadence_hours is NULL/);
      assert.match(sweepsNote!, /Revert: scripts\/fix1317-revert-sweeps-registry-cadence\.sql \(this note\), then scripts\/fix1317-revert-canary-reads-registry\.sql, then /);
      assert.ok(FILE().includes(`('${p}', '${md5(sweepsNote!)}')`), `${p}: the read-back admits the sweeps file's note`);
    } else {
      assert.equal(sweepsNote, "NULL::text", `${p}: a crawl has no sweeps state`);
    }
  }
  // The UPDATE's block is the guard's without the sweeps column.
  const upd = valuesRows(c5.slice(c5.indexOf("WITH want", c5.indexOf("INTO v_bad"))), "want");
  assert.deepEqual(upd, seven.map((r) => r.slice(0, 4)));
});

test("cc-253: no guard in either file reads a hold, so both apply under the gate's session hold", () => {
  for (const sql of [FILE(), REVERT()]) {
    const code = stripComments(sql.replace(body(sql), ""));
    assert.doesNotMatch(code, /held_since|hold_reason/);
  }
  assert.match(FILE(), /IF v_n NOT IN \(0, 10\) THEN/);
  assert.match(FILE(), /IF v_n NOT IN \(0, 7\) THEN/);
  assert.match(REVERT(), /IF NOT \(\(v_n10 = 0 AND v_n7 = 0\) OR \(v_n10 = 10 AND v_n7 = 7\)\) THEN/);
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

type El = Record<string, unknown> & { pipeline: string };
type Answer = { pipelines: El[]; orphans: unknown[] };

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  return c;
}
/** One rolled-back transaction; the registry's table lock first (r9's reason). */
async function inTx(t: { skip: (m: string) => void }, fn: (c: Client, notices: string[]) => Promise<void>): Promise<void> {
  const c = await clone(t);
  if (!c) return;
  const notices: string[] = [];
  c.on("notice", (n) => notices.push(n.message ?? ""));
  try {
    await c.query("BEGIN");
    try {
      await c.query("LOCK TABLE public.job_registry IN SHARE ROW EXCLUSIVE MODE");
      // A clone that carries the files (a rehearsal, or the push) starts each case
      // from the old state: the two reverts in order, inside this transaction (cc-390).
      await fix1317ToOld(c);
      assert.equal(await fnMd5(c), OLD, "the case starts on FIX-1221's body");
      await fn(c, notices);
    } finally {
      await c.query("ROLLBACK");
    }
  } finally {
    await c.end();
  }
}
const fnMd5 = async (c: Client) =>
  (await c.query("SELECT md5(prosrc) AS m FROM pg_proc WHERE proname = 'list_scheduled_rollup_pipelines' AND pronamespace = 'public'::regnamespace")).rows[0].m as string;
async function answer(c: Client): Promise<Answer> {
  return (await c.query("SELECT public.list_scheduled_rollup_pipelines() AS r")).rows[0].r as Answer;
}
const byPipeline = (a: Answer) => new Map(a.pipelines.map((e) => [e.pipeline, e]));
/** A closure one hour ago (and one a day before it), so the pipeline is listed with has_closures. */
async function plant(c: Client, pipelines: string[], meta: Record<string, unknown> = { source: "pg_cron", cc371: true }): Promise<void> {
  await c.query(
    `INSERT INTO public.data_sync_log (pipeline, started_at, completed_at, rows_inserted, rows_updated, status, metadata)
     SELECT p, now() - make_interval(hours => h), now() - make_interval(hours => h) + interval '30 seconds', 1, 0, 'complete', $2::jsonb
       FROM unnest($1::text[]) p, unnest(ARRAY[1, 25]) h`,
    [pipelines, JSON.stringify(meta)],
  );
}
async function plantAll(c: Client): Promise<void> {
  await plant(c, [...Object.keys(TEN), ...Object.keys(SEVEN), AT_ONLY, FRONT_DOOR, HELD_ROW, RETIRED_ROW]);
  await plant(c, [WALKER], { github_workflow: "bill-details.yml", github_run_id: "cc371", cc371: true });
}
/** A statement that must fail, inside a savepoint so the case's transaction survives. */
async function refuses(c: Client, sql: string, want: RegExp): Promise<void> {
  await c.query("SAVEPOINT r");
  let err: Error | null = null;
  try { await c.query(sql); } catch (e) { err = e as Error; }
  await c.query("ROLLBACK TO SAVEPOINT r");
  assert.ok(err, `expected a refusal matching ${want}`);
  assert.match(err!.message, want);
}
const rows17 = async (c: Client) =>
  (await c.query(
    "SELECT pipeline, cadence_hours::text AS h, note, held_since IS NOT NULL AS held FROM public.rollup_watch_overrides WHERE pipeline = ANY ($1) ORDER BY pipeline",
    [[...Object.keys(TEN), ...Object.keys(SEVEN)]],
  )).rows as Array<{ pipeline: string; h: string | null; note: string; held: boolean }>;

test("clone C6: every listed pipeline reads the same before and after the file; cadence_source override → registry on the ten, nowhere else", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    const before = await answer(c);
    await c.query(FILE());
    assert.equal(await fnMd5(c), NEW);
    const after = await answer(c);
    assert.deepEqual(after.orphans, before.orphans);
    const b = byPipeline(before), a = byPipeline(after);
    assert.deepEqual([...a.keys()].sort(), [...b.keys()].sort(), "the same pipelines listed");
    const moved: string[] = [];
    for (const [p, was] of b) {
      const now = a.get(p)!;
      for (const k of KEYS) assert.deepEqual(now[k], was[k], `${p}.${k}`);
      const { cadence_source: s0, ...rest0 } = was;
      const { cadence_source: s1, ...rest1 } = now;
      assert.deepEqual(rest1, rest0, `${p}: every other key`);
      if (s0 !== s1) {
        assert.deepEqual([s0, s1], ["override", "registry"], p);
        moved.push(p);
      }
    }
    assert.deepEqual(moved.sort(), Object.keys(TEN).sort(), "exactly the ten change source");
    for (const [p, h] of Object.entries(TEN)) {
      const e = a.get(p)!;
      assert.equal(e["cadence_hours"], h, p);
      assert.equal(e["report_after_hours"], h * 1.5, `${p}: report`);
      assert.equal(e["escalate_after_hours"], h * 2.5, `${p}: escalate`);
      assert.equal(e["orphan"], false, p);
    }
    assert.ok(notices.some((n) => /^\[fix1317\] read-back ok: md5 b0cf44e0.*cadence_source override -> registry on 10 /.test(n)), notices.join("\n"));
    for (const r of await rows17(c)) {
      assert.equal(r.h, r.pipeline in TEN ? null : String(SEVEN[r.pipeline]), `${r.pipeline}: cadence_hours`);
    }
    // On the clone the parts write, byte for byte, the ten notes cc-371's literals carried.
    const ten = (await rows17(c)).filter((r) => r.pipeline in TEN).map((r) => md5(r.note)).sort();
    assert.deepEqual(ten, [...CC371_NEW_MD5].sort());
  });
});

test("clone, the bullet's sentence: with the file, one registry write — donor-rollup-refresh to stale_after 6 hours — reads 6 / 9.0 / 15.0 from registry; before it, the copy still answered 12", async (t) => {
  await inTx(t, async (c) => {
    await plant(c, ["donor_rollup_refresh"]);
    await c.query("SAVEPOINT pre");
    await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 6 hours' WHERE job = 'donor-rollup-refresh'");
    const old = byPipeline(await answer(c)).get("donor_rollup_refresh")!;
    assert.deepEqual([old["cadence_hours"], old["cadence_source"]], [12, "override"], "today a dial move is two writes");
    await c.query("ROLLBACK TO SAVEPOINT pre");
    await c.query(FILE());
    const n = await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 6 hours' WHERE job = 'donor-rollup-refresh'");
    assert.equal(n.rowCount, 1);
    const e = byPipeline(await answer(c)).get("donor_rollup_refresh")!;
    assert.deepEqual(
      [e["cadence_hours"], e["report_after_hours"], e["escalate_after_hours"], e["cadence_source"], e["orphan"]],
      [6, 9.0, 15.0, "registry", false],
    );
  });
});

test("clone C3: a returned job with no override row is not an orphan — one of the ten's row deleted, and a synthetic job that never had one", async (t) => {
  await inTx(t, async (c) => {
    const P = "zz_fix1317_returned";
    await plant(c, ["group_donor_rollup_refresh", P]);
    await c.query(
      `INSERT INTO public.job_registry (job, runner, pipeline, unit_shape, unit_call, priority, deadline_rule, cost_class, note)
       VALUES ('zz-fix1317-returned', 'pg_cron', $1, 'atomic', 'CALL public.zz_fix1317_none();', 3, 'stale_after 6 hours', 'cpu', 'cc-371 synthetic')`,
      [P],
    );
    await c.query("DELETE FROM public.rollup_watch_overrides WHERE pipeline = 'group_donor_rollup_refresh'");
    const was = byPipeline(await answer(c));
    assert.equal(was.get(P)!["orphan"], true, "the old body: pg_cron rows, no active job, no override row");
    assert.equal(was.get("group_donor_rollup_refresh")!["orphan"], was.get("group_donor_rollup_refresh")!["has_active_job"] !== true);
    // C4 expects all ten rows; with one deleted it refuses (the guard), so the body alone is applied here.
    await refuses(c, FILE(), /\[fix1317\] C4: neither the copy this file was built on nor its own state: group_donor_rollup_refresh \(cadence no row, note -, registry 168\)/);
    const sql = FILE();
    await c.query(sql.slice(0, sql.indexOf("-- ── 2. C4")) + "DROP TABLE pg_temp.fix1317_before;");
    assert.equal(await fnMd5(c), NEW);
    const now = byPipeline(await answer(c));
    for (const [p, h] of [[P, 6], ["group_donor_rollup_refresh", 168]] as const) {
      const e = now.get(p)!;
      assert.deepEqual([e["orphan"], e["cadence_hours"], e["cadence_source"], e["escalate_after_hours"]], [false, h, "registry", h * 2.5], p);
    }
    const orphans = (await answer(c)).orphans as Array<{ pipeline: string }>;
    assert.ok(!orphans.some((o) => o.pipeline === P || o.pipeline === "group_donor_rollup_refresh"));
  });
});

// cc-442: FIX-1516's W3 inverts the walker's exclusion (a github_actions
// stale_after row reads GREATEST(h, 24) from registry). File 1's own
// exclusion is asserted as it was; then FIX-1516's file 1, applied on top in
// the same transaction, moves the walker to registry 24 and neither other.
test("clone C2's exclusions: a walker, an `at`-only pipeline and front_door_watch read exactly as before, none from registry; FIX-1516's W3 then reads the walker from registry, the other two unchanged", async (t) => {
  await inTx(t, async (c) => {
    await plantAll(c);
    const b = byPipeline(await answer(c));
    await c.query(FILE());
    const a = byPipeline(await answer(c));
    for (const p of [WALKER, AT_ONLY, FRONT_DOOR]) {
      assert.ok(b.get(p), `${p} listed`);
      assert.deepEqual(a.get(p), b.get(p), p);
      assert.notEqual(a.get(p)!["cadence_source"], "registry", p);
    }
    assert.equal(a.get(WALKER)!["driver"], "github_actions");
    assert.equal(a.get(FRONT_DOOR)!["cadence_hours"], 0.25);
    await c.query(FIX1516_FILE1());
    assert.equal(await fnMd5(c), LIVE);
    const w = byPipeline(await answer(c));
    assert.deepEqual(
      [w.get(WALKER)!["cadence_hours"], w.get(WALKER)!["cadence_source"], w.get(WALKER)!["report_after_hours"], w.get(WALKER)!["escalate_after_hours"]],
      [24, "registry", 36, 60],
      "W3: the walker's stale_after 2 hours, floored at 24",
    );
    for (const p of [AT_ONLY, FRONT_DOOR]) assert.deepEqual(w.get(p), a.get(p), `${p} is not a github_actions registry row`);
  });
});

test("clone C5: the two crawls read 24 and the five sweeps 744, source override; their notes stop calling it a copy", async (t) => {
  await inTx(t, async (c) => {
    await plantAll(c);
    await c.query(FILE());
    const a = byPipeline(await answer(c));
    for (const [p, h] of Object.entries(SEVEN)) {
      const e = a.get(p)!;
      assert.deepEqual([e["cadence_hours"], e["cadence_source"]], [h, "override"], p);
      assert.equal(e["report_after_hours"], h * 1.5, p);
    }
    for (const r of await rows17(c)) {
      if (r.pipeline in SEVEN) assert.doesNotMatch(r.note, /mirrors/, r.pipeline);
    }
  });
});

test("clone: a held row, a retired row and a session hold on one of the ten still NULL both thresholds", async (t) => {
  await inTx(t, async (c) => {
    await plantAll(c);
    await c.query(FILE());
    await c.query(
      "UPDATE public.rollup_watch_overrides SET held_since = now(), hold_reason = 'prod session held: cc-371 test' WHERE pipeline = 'official_vote_stats_rebuild'",
    );
    const a = byPipeline(await answer(c));
    for (const [p, kind] of [[HELD_ROW, "held"], [RETIRED_ROW, "retired"], ["official_vote_stats_rebuild", "held"]] as const) {
      const e = a.get(p)!;
      assert.equal(e[kind], true, p);
      assert.deepEqual([e["report_after_hours"], e["escalate_after_hours"]], [null, null], p);
    }
    assert.deepEqual([a.get("official_vote_stats_rebuild")!["cadence_hours"], a.get("official_vote_stats_rebuild")!["cadence_source"]], [24, "registry"]);
  });
});

test("clone, the guards: the file refuses on another body; C4 refuses a row that is not the copy, and a registry rule that no longer equals it; each writes nothing", async (t) => {
  await inTx(t, async (c) => {
    const rows = await rows17(c);
    // Another body: FIX-1221's with one comment line added.
    const other = REVERT().slice(REVERT().indexOf(SIG), REVERT().indexOf("$function$;") + "$function$;".length)
      .replace("DECLARE\n", "DECLARE\n  -- cc-371: another body\n");
    await c.query(other);
    const moved = await fnMd5(c);
    assert.notEqual(moved, OLD);
    await refuses(c, FILE(), new RegExp(`list_scheduled_rollup_pipelines md5 ${moved} is neither FIX-1221's ${OLD} nor this file's ${NEW}`));
    assert.equal(await fnMd5(c), moved);
    await c.query(REVERT().slice(REVERT().indexOf(SIG), REVERT().indexOf("$function$;") + "$function$;".length));
    assert.equal(await fnMd5(c), OLD);

    await c.query("SAVEPOINT g");
    await c.query("UPDATE public.rollup_watch_overrides SET cadence_hours = 167 WHERE pipeline = 'group_donor_rollup_refresh'");
    await refuses(c, FILE(), /C4: neither the copy this file was built on nor its own state: group_donor_rollup_refresh \(cadence 167, note mirrors clause \/ its pointer, registry 168\)/);
    await c.query("ROLLBACK TO SAVEPOINT g");

    // The parts (cc-390): a note whose clause moved, whose pointer names another
    // revert, or that carries a second pointer is refused; the verdict is free.
    await c.query("UPDATE public.rollup_watch_overrides SET note = replace(note, 'mirrors', 'copies') WHERE pipeline = 'agency_staffing_rollup_refresh'");
    await c.query("UPDATE public.rollup_watch_overrides SET note = replace(note, 'Revert: scripts/fix1380-', 'Revert: scripts/fix9999-') WHERE pipeline = 'group_donor_rollup_refresh'");
    await c.query("UPDATE public.rollup_watch_overrides SET note = note || ' Revert: scripts/x.sql' WHERE pipeline = 'official_vote_stats_rebuild'");
    await refuses(c, FILE(), new RegExp(
      "C4: neither the copy this file was built on nor its own state: " +
      "agency_staffing_rollup_refresh \\(cadence 168, note neither clause / its pointer, registry 168\\); " +
      "group_donor_rollup_refresh \\(cadence 168, note mirrors clause / another pointer, registry 168\\); " +
      "official_vote_stats_rebuild \\(cadence 24, note mirrors clause / 2 Revert: pointers, registry 24\\) —"));
    await c.query("ROLLBACK TO SAVEPOINT g");

    await c.query("UPDATE public.job_registry SET deadline_rule = 'stale_after 6 hours' WHERE job = 'donor-rollup-refresh'");
    await refuses(c, FILE(), /C4: neither the copy this file was built on nor its own state: donor_rollup_refresh \(cadence 12, note mirrors clause \/ its pointer, registry 6\)/);
    assert.equal(await fnMd5(c), OLD, "the refusal rolled the body back with it");
    assert.deepEqual(await rows17(c), rows);
  });
});

test("clone R6 (cc-390): prod's five notes planted whole from the before-file — the file keeps each verdict byte for byte and replaces only the clause and the pointer; the revert gives every byte back but updated_at", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    const prod = prodBefore().cc380_stop.prod_notes;
    for (const [p, note] of Object.entries(prod)) {
      const n = await c.query("UPDATE public.rollup_watch_overrides SET note = $2 WHERE pipeline = $1 AND cadence_hours = $3", [p, note, TEN[p]]);
      assert.equal(n.rowCount, 1, p);
    }
    const planted = await rows17(c);
    const ten = new Map(c4Rows(FILE()).map((w) => [w.pipeline, w]));
    await c.query(FILE());
    assert.ok(notices.includes("[fix1317] C4: 10 of the ten override rows gave up their cadence"), notices.join("\n"));
    const after = await rows17(c);
    for (const [p, note] of Object.entries(prod)) {
      const w = ten.get(p)!;
      const now = after.find((r) => r.pipeline === p)!;
      assert.equal(now.h, null, p);
      assert.equal(now.note, apply(w, note), `${p}: the SQL's note is the parts' replacement`);
      assert.equal(verdict(now.note), verdict(note), `${p}: prod's verdict tail is kept`);
      assert.ok(now.note.startsWith(w.lead + w.nowClause) && !now.note.includes(w.wasClause), `${p}: the clause replaced`);
      assert.ok(now.note.includes(`Revert: ${R_INS}${w.revertTo}`) && count(now.note, "Revert: ") === 1, `${p}: the pointer replaced`);
      assert.equal(now.note.slice((w.lead + w.nowClause).length).replace(`Revert: ${R_INS}`, "Revert: "), note.slice((w.lead + w.wasClause).length),
        `${p}: every other byte is the row's own`);
    }
    await c.query(REVERT());
    assert.equal(await fnMd5(c), OLD);
    assert.deepEqual(await rows17(c), planted, "every byte but updated_at");
  });
});

test("clone R3 (cc-390): over the sweeps file's state (the five NULL with its note) the file is a NOTICE and writes no row; its revert refuses until the sweeps revert has run", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    await c.query(FILE());
    const c5 = FILE().slice(FILE().indexOf("── 3. C5"));
    const sweepsNote = new Map(valuesRows(c5, "want").filter((r) => SWEEPS.includes(r[0]!)).map((r) => [r[0]!, r[4]!] as [string, string]));
    assert.equal(sweepsNote.size, 5);
    for (const [p, note] of sweepsNote) {
      await c.query("UPDATE public.rollup_watch_overrides SET cadence_hours = NULL, note = $2 WHERE pipeline = $1", [p, note]);
    }
    const stamp = async () =>
      (await c.query("SELECT pipeline, cadence_hours::text AS h, note, updated_at::text AS u FROM public.rollup_watch_overrides ORDER BY pipeline")).rows;
    const was = await stamp();
    notices.length = 0;
    await c.query(FILE());
    assert.deepEqual(notices.filter((n) => /^\[fix1317\] (C4|C5|read-back)/.test(n)).map((n) => n.replace(/; \d+ pipelines listed.*/, "")), [
      "[fix1317] C4: 0 of the ten override rows gave up their cadence",
      "[fix1317] C5: 0 of the seven override rows re-noted, cadence kept",
      "[fix1317] read-back ok: md5 b0cf44e02c85c128ac6a644b545a1277",
    ]);
    assert.deepEqual(await stamp(), was, "no row written, updated_at included");
    await refuses(c, REVERT(), /\[fix1317-revert\] neither FIX-1317's state nor the old one: donation_edge_orphan_sweep \(cadence NULL, note md5 7a2a7e75\);[\s\S]* — if the five sweeps read NULL, scripts\/fix1317-revert-sweeps-registry-cadence\.sql runs first/);
  });
});

test("clone: the revert after the file gives the function's first answer back key for key, and the seventeen rows; each file applies twice", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    const first = await answer(c);
    const rows = await rows17(c);
    await c.query(FILE());
    await c.query(FILE());
    assert.ok(notices.some((n) => n === "[fix1317] C4: 0 of the ten override rows gave up their cadence"), "idempotent");
    assert.equal(await fnMd5(c), NEW);
    await c.query(REVERT());
    await c.query(REVERT());
    assert.ok(notices.some((n) => n === "[fix1317-revert] 0 of the seventeen rows restored"), "idempotent");
    assert.equal(await fnMd5(c), OLD);
    const again = await answer(c);
    assert.deepEqual(again, first, "key for key");
    assert.deepEqual(await rows17(c), rows);
  });
});

test("clone, cc-253: under the gate's session hold on all seventeen rows, the file applies and reads back; the release's sweep keeps all seventeen; the revert applies", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    await c.query(
      "UPDATE public.rollup_watch_overrides SET held_since = now(), hold_reason = $2 WHERE pipeline = ANY ($1)",
      [[...Object.keys(TEN), ...Object.keys(SEVEN)], `${SESSION_HOLD_PREFIX}cc-371 rehearsal`],
    );
    await c.query(FILE());
    assert.ok(notices.some((n) => /^\[fix1317\] read-back ok: .*override -> registry on 10 /.test(n)), notices.join("\n"));
    const a = byPipeline(await answer(c));
    for (const p of Object.keys(TEN)) {
      assert.deepEqual([a.get(p)!["held"], a.get(p)!["report_after_hours"], a.get(p)!["cadence_source"]], [true, null, "registry"], p);
    }
    assert.ok((await rows17(c)).every((r) => r.held), "the holds stand");
    // The release: clearGuardedHolds()'s UPDATE and deleteInertHoldRows()'s DELETE
    // (prod-session.ts; dispatch_one_unit's D-h sweep is the same pair). The DELETE
    // reads `cadence_hours IS NULL`, but only on a row carrying the session's note:
    // the ten NULL rows carry their own, so none is swept.
    await c.query("UPDATE public.rollup_watch_overrides SET held_since = NULL, hold_reason = NULL, updated_at = now() WHERE hold_reason LIKE $1", [`${SESSION_HOLD_PREFIX}%`]);
    await c.query(
      "DELETE FROM public.rollup_watch_overrides WHERE note = $1 AND held_since IS NULL AND retired_at IS NULL AND cadence_hours IS NULL",
      [SESSION_HOLD_NOTE],
    );
    const after = await rows17(c);
    assert.equal(after.length, 17, "the release's sweep deletes none of the seventeen");
    assert.deepEqual(after.filter((r) => r.h === null).map((r) => r.pipeline).sort(), Object.keys(TEN).sort());
    assert.ok(after.every((r) => !r.held));
    await c.query(REVERT());
    assert.equal(await fnMd5(c), OLD);
  });
});

// ---------------------------------------------------------------------------
// The sweeps file (cc-380 H3, built by cc-390): the five monthly sweeps take
// the registry's 730 h. The migration above file 1; its revert runs first.
// ---------------------------------------------------------------------------

test("the sweeps file, text: the migration above file 1; its old notes are file 1's C5 notes and its new notes file 1's sweeps_note; the revert is its inverse; the guard reads file 1's md5 and C2's text; no function body; no hold read; file 1's revert names it first", () => {
  const s = SWEEPS_FILE();
  const r = SWEEPS_REVERT();
  assert.match(s, /^-- supabase\/migrations\/20261211002000_fix1317_2_sweeps_take_registry_cadence\.sql — /);
  assert.doesNotMatch(s, /CREATE OR REPLACE FUNCTION/, "the sweeps file touches no function");
  assert.doesNotMatch(r, /CREATE OR REPLACE FUNCTION/, "nor does its revert");
  assert.match(s, /IF v_m IS DISTINCT FROM 'b0cf44e02c85c128ac6a644b545a1277' THEN/);
  for (const sql of [s, r]) assert.doesNotMatch(stripComments(sql), /held_since|hold_reason/);
  // C2: the same text as file 1's body.
  const c2 = / {4}registry AS \(\n {6}(SELECT j\.pipeline,[\s\S]*?GROUP BY j\.pipeline)\n {4}\),/.exec(body(FILE()))![1]!;
  assert.ok(s.includes(`  ), registry AS (\n      ${c2}\n  )`), "the sweeps file's guard carries the body's C2 text");
  // The notes: file 1's C5 → the sweeps file → its revert.
  const c5 = FILE().slice(FILE().indexOf("── 3. C5"));
  const f1 = new Map(valuesRows(c5, "want").filter((x) => SWEEPS.includes(x[0]!)).map((x) => [x[0]!, x] as [string, string[]]));
  const want = valuesRows(s, "want");
  const want2 = valuesRows(s.slice(s.indexOf("WITH want", s.indexOf("INTO v_bad"))), "want");
  const back = valuesRows(r, "back");
  const back2 = valuesRows(r.slice(r.indexOf("WITH back", r.indexOf("INTO v_bad"))), "back");
  assert.deepEqual(want2, want, "the guard's rows are the UPDATE's");
  assert.deepEqual(back2, back, "the revert's guard rows are its UPDATE's");
  assert.deepEqual(want.map((x) => x[0]).sort(), [...SWEEPS].sort());
  assert.deepEqual(back, want, "the revert carries (pipeline, file 1's note, the sweeps file's note), the same rows");
  for (const [p, wasNote, note] of want) {
    const [, , , f1Note, f1Sweeps] = f1.get(p!)!;
    assert.equal(wasNote, f1Note, `${p}: the old note is the one file 1 leaves`);
    assert.equal(note, f1Sweeps, `${p}: the new note is the one file 1's C5 admits (R3)`);
    assert.equal(prefix(note!), prefix(wasNote!), `${p}: the prefix fix1383's revert matches on`);
    assert.match(prefix(note!), /^FIX-1383 \(cc-263\) — $/);
    assert.match(note!, /730 h through cron_cadence_hours\(\) \(report 1,095 h, escalate 1,825 h\)/);
    assert.doesNotMatch(note!, /744/);
    assert.ok(s.includes(`('${p}', '${md5(note!)}')`), `${p}: the read-back's md5 is the new note's`);
    assert.ok(r.includes(`('${p}', 744, '${md5(wasNote!)}')`), `${p}: the revert's read-back md5 is file 1's note`);
  }
  assert.match(s, /IF v_n NOT IN \(0, 5\) THEN/);
  assert.match(r, /IF v_n NOT IN \(0, 5\) THEN/);
  // File 1's revert names this one first, in its header.
  const head = REVERT().slice(0, REVERT().indexOf("DO $$"));
  assert.match(head, /FIRST, when the sweeps file \(supabase\/migrations\/20261211002000_fix1317_2_sweeps_take_registry_cadence\.sql\)\n-- has run: scripts\/fix1317-revert-sweeps-registry-cadence\.sql\./);
});

test("clone, the sweeps file (H3): after file 1 and under the gate's session hold on the five, it applies and reads back; the release keeps the five; then planted closures read 730 / 1,095 / 1,825 from registry and every other pipeline as before; the sweeps revert gives every byte back but updated_at", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    await c.query(FILE());
    const afterFile1 = await rows17(c);
    const was = await answer(c);
    await c.query(
      "UPDATE public.rollup_watch_overrides SET held_since = now(), hold_reason = $2 WHERE pipeline = ANY ($1)",
      [SWEEPS, `${SESSION_HOLD_PREFIX}cc-390 rehearsal`],
    );
    await c.query(SWEEPS_FILE());
    assert.ok(notices.includes("[fix1317-sweeps] 5 of the five sweeps gave up 744 for the registry's cadence"), notices.join("\n"));
    assert.ok(notices.some((n) => /^\[fix1317-sweeps\] read-back ok: \d+ pipelines listed, none other moved; 5 of the five listed/.test(n)), notices.join("\n"));
    // The release (prod-session.ts's pair): the five carry their own note, so the sweep deletes none.
    await c.query("UPDATE public.rollup_watch_overrides SET held_since = NULL, hold_reason = NULL, updated_at = now() WHERE hold_reason LIKE $1", [`${SESSION_HOLD_PREFIX}%`]);
    await c.query(
      "DELETE FROM public.rollup_watch_overrides WHERE note = $1 AND held_since IS NULL AND retired_at IS NULL AND cadence_hours IS NULL",
      [SESSION_HOLD_NOTE],
    );
    const rows = await rows17(c);
    assert.equal(rows.length, 17, "the release's sweep deletes none of the seventeen");
    assert.deepEqual(rows.filter((r) => r.h === null).map((r) => r.pipeline).sort(), [...Object.keys(TEN), ...SWEEPS].sort());
    const a = byPipeline(await answer(c));
    const b = byPipeline(was);
    for (const p of SWEEPS) {
      const e = a.get(p)!;
      assert.deepEqual([e["cadence_hours"], e["cadence_source"], e["report_after_hours"], e["escalate_after_hours"], e["held"]], [730, "registry", 1095, 1825, false], p);
    }
    for (const [p, e] of b) if (!SWEEPS.includes(p)) assert.deepEqual(a.get(p), e, p);
    await c.query(SWEEPS_REVERT());
    assert.deepEqual(await rows17(c), afterFile1, "every byte but updated_at");
    assert.equal(await fnMd5(c), NEW, "the sweeps revert touches no function");
  });
});

test("clone, the sweeps file's order and guards: refused on the old body; refused on a row in neither state; each file twice is a NOTICE; file 1 after it writes nothing (R3); the two reverts in order give the first state back", async (t) => {
  await inTx(t, async (c, notices) => {
    await plantAll(c);
    const first = await answer(c);
    const rows = await rows17(c);
    await refuses(c, SWEEPS_FILE(), /\[fix1317-sweeps\] list_scheduled_rollup_pipelines md5 56287b117254af747145384038b4b2ea is not FIX-1317's b0cf44e02c85c128ac6a644b545a1277/);
    await c.query(FILE());
    await c.query("SAVEPOINT s");
    await c.query("UPDATE public.rollup_watch_overrides SET cadence_hours = 720 WHERE pipeline = 'donor_rollup_orphan_sweep'");
    await refuses(c, SWEEPS_FILE(), /\[fix1317-sweeps\] neither the row file 1 left nor this file's state: donor_rollup_orphan_sweep \(cadence 720, note md5 d82edf0e, registry 730\)/);
    await c.query("ROLLBACK TO SAVEPOINT s");
    // Item 4's order: file 1 twice, the sweeps file twice, file 1 once more.
    await c.query(FILE());
    await c.query(SWEEPS_FILE());
    await c.query(SWEEPS_FILE());
    assert.ok(notices.includes("[fix1317-sweeps] 0 of the five sweeps gave up 744 for the registry's cadence"), "idempotent");
    const stamp = async () =>
      (await c.query("SELECT pipeline, cadence_hours::text AS h, note, updated_at::text AS u FROM public.rollup_watch_overrides ORDER BY pipeline")).rows;
    const before = await stamp();
    notices.length = 0;
    await c.query(FILE());
    assert.ok(notices.includes("[fix1317] C4: 0 of the ten override rows gave up their cadence"), notices.join("\n"));
    assert.ok(notices.includes("[fix1317] C5: 0 of the seven override rows re-noted, cadence kept"), notices.join("\n"));
    assert.deepEqual(await stamp(), before, "file 1 after the sweeps file writes no row");
    // The reverts: file 1's refuses first, then sweeps → file 1 in order.
    await refuses(c, REVERT(), /scripts\/fix1317-revert-sweeps-registry-cadence\.sql runs first/);
    await c.query(SWEEPS_REVERT());
    await c.query(SWEEPS_REVERT());
    assert.ok(notices.includes("[fix1317-sweeps-revert] 0 of the five sweeps restored to 744"), "idempotent");
    await c.query(REVERT());
    assert.equal(await fnMd5(c), OLD);
    assert.deepEqual(await rows17(c), rows);
    assert.deepEqual(await answer(c), first, "key for key");
  });
});
