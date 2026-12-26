#!/usr/bin/env node
// The data suite's mechanical census (cc-395 M4). Read-only; prints one JSON
// document to stdout. It never connects to a database: the clone's side is a
// file written beforehand by one --local statement, passed with --clone.
//
//   node scripts/data-suite-census.mjs --clone docs/audits/<date>-data-suite-census.clone.json
//
// For every *.test.ts under packages/data/src:
//   pass (2 by the runner's own rule, packages/data/clone-class.mjs; else 1),
//   lines, `test(` / `it(` / `describe(` counts, whether it names CIVITICS_DB_HEAVY_TESTS,
//   the migration, held, script and other repo files it names (string literals
//   resolved against `git ls-files`: a full migration name, a 14-digit version, a
//   `_suffix.sql` a test matches with endsWith, a basename), whether it lists the
//   migrations directory, every 32-hex literal (live on the clone as some public
//   routine's md5(prosrc), an old pin PIN_LINEAGE maps forward, or neither), the
//   lineage helpers it imports, the commit and date that created it (git log
//   --follow) and how many later commits touched it, and for a fixNNNN-named file
//   the FIX's status from docs/done.log. History is one `git log -M --name-status`
//   walk that follows renames, newest first (one call, not one per file).
// For every migration a test names: its version, the objects it CREATEs (or
// replaces), and for each object whether this file is the newest migration that
// defines it, or which later file is. Objects are read from the file text with
// comments stripped: routines, views, tables, indexes, triggers, cron.schedule
// names. A definition built in dynamic SQL is not seen.
import { readFileSync, existsSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { isCloneClass } from "../packages/data/clone-class.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = "packages/data/src";

const argv = process.argv.slice(2);
const cloneArg = argv[argv.indexOf("--clone") + 1];
if (!argv.includes("--clone") || !cloneArg) {
  console.error("usage: node scripts/data-suite-census.mjs --clone <clone.json>");
  process.exit(2);
}

function git(args) {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}
const read = (rel) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

// ── the repo's files, by basename ─────────────────────────────────────────────
const tracked = git(["ls-files"]).split("\n").filter(Boolean);
const byBase = new Map();
for (const f of tracked) {
  const b = basename(f);
  if (!byBase.has(b)) byBase.set(b, []);
  byBase.get(b).push(f);
}
const migrationFiles = tracked.filter((f) => /^supabase\/migrations\/[^/]+\.sql$/.test(f)).sort();
const heldFiles = tracked.filter((f) => /^supabase\/held\/.*\.sql$/.test(f)).sort();
const versionOf = (f) => basename(f).split("_")[0];
const sqlFiles = [...migrationFiles, ...heldFiles];
const byVersion = new Map(migrationFiles.map((f) => [versionOf(f), f]));

// ── the clone ─────────────────────────────────────────────────────────────────
const clone = JSON.parse(readFileSync(cloneArg, "utf8"));
const liveMd5 = new Map();
for (const r of clone.routines ?? []) {
  if (!liveMd5.has(r.md5)) liveMd5.set(r.md5, []);
  liveMd5.get(r.md5).push(r.proname);
}

// ── PIN_LINEAGE, read from its file ──────────────────────────────────────────
const mtText = read(`${SRC}/__tests__/lib/migration-text.ts`);
const pinBlock = mtText.slice(mtText.indexOf("PIN_LINEAGE"), mtText.indexOf("};", mtText.indexOf("PIN_LINEAGE")));
const PIN = Object.fromEntries([...pinBlock.matchAll(/"?([0-9a-f]{32})"?\s*:\s*"([0-9a-f]{32})"/g)].map((m) => [m[1], m[2]]));
const currentPin = (h) => {
  let now = h;
  for (let i = 0; PIN[now] && i < 16; i++) now = PIN[now];
  return now;
};

// ── done.log: a FIX's derived status ─────────────────────────────────────────
const doneRows = new Map();
for (const line of read("docs/done.log").split("\n")) {
  const m = line.match(/^(\d{4}-\d{2}-\d{2}) \| (FIX-\d+) \| (\S+) \| (\S+) \|/);
  if (!m) continue;
  if (!doneRows.has(m[2])) doneRows.set(m[2], []);
  doneRows.get(m[2]).push({ date: m[1], sha: m[3], verified: m[4] });
}
function fixStatus(id) {
  const rows = doneRows.get(id) ?? [];
  const last = rows[rows.length - 1];
  if (!last || last.sha === "reopen") return { id, status: "open", closed_on: null, verified: null, rows: rows.length };
  return { id, status: "closed", closed_on: last.date, verified: last.verified, sha: last.sha, rows: rows.length };
}

// ── migration objects ────────────────────────────────────────────────────────
const stripSql = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
const norm = (n) => n.replace(/"/g, "").replace(/^public\./i, "").toLowerCase();
function objectsOf(sql) {
  const s = stripSql(sql);
  const out = new Set();
  const add = (kind, name) => out.add(`${kind}:${norm(name)}`);
  for (const m of s.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+([\w."]+)\s*\(/gi)) add("routine", m[1]);
  for (const m of s.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?(MATERIALIZED\s+)?VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)/gi)) add(m[1] ? "matview" : "view", m[2]);
  for (const m of s.matchAll(/CREATE\s+(?:UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)/gi)) add("table", m[1]);
  for (const m of s.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)\s+ON/gi)) add("index", m[1]);
  for (const m of s.matchAll(/CREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+([\w."]+)/gi)) add("trigger", m[1]);
  for (const m of s.matchAll(/cron\.schedule\(\s*'([^']+)'/gi)) add("cron", m[1]);
  return [...out].sort();
}
// object → the migrations that define it, in version order
const definers = new Map();
const objectsByFile = new Map();
for (const f of [...migrationFiles, ...heldFiles]) {
  const objs = objectsOf(read(f));
  objectsByFile.set(f, objs);
  if (!f.startsWith("supabase/migrations/")) continue;
  for (const o of objs) {
    if (!definers.has(o)) definers.set(o, []);
    definers.get(o).push(f);
  }
}

// ── the test files ───────────────────────────────────────────────────────────
const testFiles = tracked.filter((f) => f.startsWith(`${SRC}/`) && f.endsWith(".test.ts")).sort();

function namedFiles(text, self) {
  const reads = { migrations: new Set(), held: new Set(), scripts: new Set(), other: new Set(), ambiguous: new Set(), unresolved: new Set() };
  const place = (f) => {
    if (f === self) return;
    if (f.startsWith("supabase/migrations/")) reads.migrations.add(f);
    else if (f.startsWith("supabase/held/")) reads.held.add(f);
    else if (f.startsWith("scripts/")) reads.scripts.add(f);
    else reads.other.add(f);
  };
  // Import specifiers name modules, not files read as text.
  const body = text.replace(/^\s*import[^;]*;/gm, "").replace(/\bfrom\s+["'][^"']+["']/g, "");
  for (const m of body.matchAll(/(\d{14}_[A-Za-z0-9_]+\.sql)/g)) {
    const hit = sqlFiles.filter((f) => basename(f) === m[1]);
    if (hit.length) hit.forEach(place);
    else reads.unresolved.add(m[1]);
  }
  for (const m of body.matchAll(/["'`/](\d{14})(?=["'`_])/g)) {
    if (byVersion.has(m[1])) place(byVersion.get(m[1]));
  }
  // A suffix a test matches with endsWith: `_fix1361_….sql`, or the same without its underscore.
  for (const m of body.matchAll(/["'`](_?[a-z][a-z0-9_]*\.sql)["'`]/g)) {
    if (byBase.has(m[1])) continue;
    const hit = sqlFiles.filter((f) => f.endsWith(m[1].startsWith("_") ? m[1] : `_${m[1]}`));
    if (hit.length) hit.forEach(place);
    else reads.unresolved.add(m[1]);
  }
  for (const m of body.matchAll(/["'`/]([A-Za-z0-9][A-Za-z0-9_.-]*\.(?:sql|mjs|cjs|ts|md|yml|yaml|json|sh|ps1|toml))["'`]/g)) {
    if (/^\d{14}_/.test(m[1])) continue;
    if (/^_?[a-z][a-z0-9_]*\.sql$/.test(m[1]) && !byBase.has(m[1])) continue; // the suffix loop's
    const hit = byBase.get(m[1]) ?? [];
    if (hit.length === 1) place(hit[0]);
    else if (hit.length > 1) {
      // A scripts/ or supabase/ copy when there is one; else the name is ambiguous (index.ts).
      const pref = hit.filter((f) => f.startsWith("scripts/") || f.startsWith("supabase/"));
      if (pref.length) pref.forEach(place);
      else reads.ambiguous.add(`${m[1]} (${hit.length} files)`);
    } else reads.unresolved.add(m[1]);
  }
  return Object.fromEntries(Object.entries(reads).map(([k, v]) => [k, [...v].sort()]));
}

// One walk of the history, newest first, following renames (what `git log --follow`
// does per file, in one call): a commit touches a file under the name it had then.
const commits = [];
for (const chunk of git(["log", "-M", "--name-status", "--format=@@%h|%aI"]).split("@@").slice(1)) {
  const [head, ...rest] = chunk.split("\n");
  const [sha, at] = head.split("|");
  const changes = rest.filter(Boolean).map((l) => l.split("\t"));
  commits.push({ sha, at, changes });
}
function history(f) {
  let name = f;
  const touched = [];
  for (const c of commits) {
    let hit = false;
    let renamedFrom = null;
    for (const ch of c.changes) {
      const st = ch[0];
      if ((st.startsWith("R") || st.startsWith("C")) && ch[2] === name) {
        hit = true;
        if (st.startsWith("R")) renamedFrom = ch[1];
      } else if (ch[1] === name && !st.startsWith("R") && !st.startsWith("C")) hit = true;
    }
    if (hit) touched.push(c);
    if (renamedFrom) name = renamedFrom;
  }
  const first = touched[touched.length - 1];
  return { created_sha: first?.sha ?? null, created_at: first?.at ?? null, later_commits: Math.max(touched.length - 1, 0) };
}

const files = [];
const migrationsRead = new Set();
for (const f of testFiles) {
  const text = read(f);
  const pass = isCloneClass(text) ? 2 : 1;
  const reads = namedFiles(text, f);
  reads.migrations.forEach((m) => migrationsRead.add(m));
  reads.held.forEach((m) => migrationsRead.add(m));
  const hex = [...new Set(text.match(/\b[0-9a-f]{32}\b/g) ?? [])].map((h) => {
    const live = liveMd5.get(h) ?? null;
    const pinTo = PIN[h] ? currentPin(h) : null;
    return {
      md5: h,
      live: Boolean(live),
      live_as: live,
      pin_old: Boolean(pinTo),
      pin_current: pinTo,
      pin_current_live: pinTo ? liveMd5.has(pinTo) : null,
    };
  });
  const fixId = basename(f).match(/fix(\d{3,4})/i);
  files.push({
    file: f,
    pass,
    lines: (text.match(/\n/g) ?? []).length + (text === "" || text.endsWith("\n") ? 0 : 1),
    test_calls: (text.match(/\btest\(/g) ?? []).length,
    it_calls: (text.match(/\bit\(/g) ?? []).length,
    describe_calls: (text.match(/\bdescribe\(/g) ?? []).length,
    heavy: text.includes("CIVITICS_DB_HEAVY_TESTS"),
    lists_migrations_dir: /readdirSync\([^)]*MIGRATIONS|readdirSync\([^)]*["']migrations["']/.test(text),
    reads,
    reads_migration_text: reads.migrations.length + reads.held.length > 0 || /readdirSync\([^)]*MIGRATIONS|readdirSync\([^)]*["']migrations["']/.test(text),
    hex32: hex,
    hex32_live: hex.filter((h) => h.live).length,
    imports: {
      withCurrentPins: /\bwithCurrentPins\b/.test(text),
      atCurrentPins: /\batCurrentPins\b/.test(text),
      MOVED_LINEAGE: /\bMOVED_LINEAGE\b|\bmovedState\b/.test(text),
      fix_state: [...new Set([...text.matchAll(/lib\/(fix\d+-state)/g)].map((m) => m[1]))],
    },
    ...history(f),
    fix: fixId ? fixStatus(`FIX-${Number(fixId[1])}`) : null,
  });
}

const migrations = [...migrationsRead].sort().map((f) => {
  const objs = objectsByFile.get(f) ?? [];
  const objects = objs.map((o) => {
    const defs = definers.get(o) ?? [];
    const newest = defs[defs.length - 1] ?? null;
    return { object: o, newest: newest === f, newest_definer: newest === f ? null : newest };
  });
  return {
    file: f,
    version: versionOf(f),
    held: f.startsWith("supabase/held/"),
    objects,
    // A file that creates no object (row writes, cron MOVEs) is data-only: null, not false.
    data_only: objects.length === 0,
    newest_for_all: objects.length === 0 ? null : objects.every((o) => o.newest),
    superseded_objects: objects.filter((o) => !o.newest).length,
  };
});

const count = (xs, p) => xs.filter(p).length;
const doc = {
  generated_by: "scripts/data-suite-census.mjs (cc-395 M4)",
  head: git(["rev-parse", "--short=8", "HEAD"]).trim(),
  clone: { file: cloneArg.split("\\").join("/"), read_at: clone.read_at, head: clone.head, migrations: clone.migrations, routines: (clone.routines ?? []).length },
  totals: {
    test_files: files.length,
    pass1_files: count(files, (f) => f.pass === 1),
    pass2_files: count(files, (f) => f.pass === 2),
    heavy_files: count(files, (f) => f.heavy),
    test_lines: files.reduce((a, f) => a + f.lines, 0),
    files_reading_migration_text: count(files, (f) => f.reads_migration_text),
    files_importing_withCurrentPins: count(files, (f) => f.imports.withCurrentPins),
    migration_files_named: migrations.length,
    migrations_in_tree: migrationFiles.length,
    held_in_tree: heldFiles.length,
  },
  files,
  migrations,
};
process.stdout.write(`${JSON.stringify(doc, null, 1)}\n`);
