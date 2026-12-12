#!/usr/bin/env node
// scripts/fix-add.mjs
//
// pnpm fix:add — atomically append a new FIX bullet to docs/FIXES.md and
// print the allocated FIX-ID to stdout.
//
// Replaces the manual "grep for next free ID, hand-format bullet" recipe
// used by every CC prompt to date. Both Craig and CC call this script so
// bullet shape stays consistent.
//
// Decisions encoded here (see FIX-362):
//   - Args-based interface; no $EDITOR interactive mode in v1.
//   - Next free ID = max(FIXES.md, done.log, fixes-archive.md) + 1 — same
//     allocator as fixes-housekeep.mjs. FIX-771 folds in origin/main's
//     FIXES.md; FIX-1506 (cc-404) every local branch's and every other
//     worktree's, so an id filed but not landed yet is not handed out twice.
//   - Optimistic concurrency: read FIXES.md → hash → format → re-read →
//     write iff hash unchanged. One retry. Then bail (solo-dev scale).
//   - Section match is case-insensitive substring on `^## ` headers.
//     Zero or multiple matches → exit 1 with the section list.
//   - Insertion point is after the last `- ` bullet in the matched section,
//     before the next `^## ` header. Empty sections insert right after the
//     header line.
//   - Bullet shape:
//       - {severity} {size} — **{title}** — {body} <!--id:FIX-NNN--> <!--lane:{lane}-->
//     (no checkbox: FIX-1016). The lane marker (FIX-1243) follows the id marker
//     on the same line; `--lane` is REQUIRED and must be one of
//     docs/cc/cc.config.json's `lanes` — the board places the bullet by it.
//   - Writes via tmp + atomic rename. Writes LF unconditionally.
//
// Usage:
//   pnpm fix:add \
//     --title "Short title" \
//     --severity "🟠" \
//     --size "S" \
//     --section "INFRASTRUCTURE & PERFORMANCE" \
//     --lane ops \
//     --body "Long markdown body referencing [[FIX-NNN]] cross-refs..."
//
// Output (stdout): the allocated FIX-ID, e.g. "FIX-362". Errors → stderr.

import { execSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { captureTrunkState, abortOnTrunkMove } from "./lib/trunk-guard.mjs";
import { formatFixBullet, parseFixBullet, SECTION_RE } from "./lib/fixes-md.mjs";
import { loadCcConfig } from "./lib/cc-config.mjs";

const REPO_ROOT = execSync("git rev-parse --show-toplevel").toString().trim();
const FIXES_PATH = resolve(REPO_ROOT, "docs/FIXES.md");
const DONE_PATH = resolve(REPO_ROOT, "docs/done.log");
const ARCHIVE_PATH = resolve(REPO_ROOT, "docs/archive/fixes-archive.md");

const ALLOWED_SEVERITY = new Set(["🔴", "🟠", "🟡", "🟢", "⬜"]);
const ALLOWED_SIZE = new Set(["S", "M", "L", "XL"]);

// FIX-1016: `findInsertionIdx` looks for the LAST bullet in a section so the
// new one lands adjacent to it. Its old test was `/^\s*- \[/` — the checkbox —
// which after the strip matches nothing, silently relocating every new bullet
// to the top of its section, immediately under the header. `parseFixBullet`
// (shared, scripts/lib/fixes-md.mjs) is the replacement.
const isBullet = (line) => parseFixBullet(line) !== null;

function die(msg, code = 1) {
  process.stderr.write(`fix:add — ${msg}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) {
      die(`flag --${key} requires a value`);
    }
    out[key] = val;
    i++;
  }
  return out;
}

function usage() {
  process.stderr.write(
    [
      "Usage: pnpm fix:add \\",
      '  --title "Short title" \\',
      '  --severity "🟠" \\',
      '  --size "S" \\',
      '  --section "INFRASTRUCTURE & PERFORMANCE" \\',
      "  --lane ops \\",
      '  --body "Long markdown body..."',
      "",
      "  --severity: one of 🔴 🟠 🟡 🟢 ⬜",
      "  --size:     one of S, M, L, XL",
      "  --section:  case-insensitive substring match on a `^## ` header",
      "  --lane:     one of docs/cc/cc.config.json's lanes (required — FIX-1243)",
      "",
      "Prints the allocated FIX-ID to stdout on success.",
      "",
    ].join("\n"),
  );
}

function readLf(path) {
  // FIX-361: tolerate CRLF on read; writes stay LF unconditionally.
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

function hashOf(s) {
  return createHash("sha256").update(s).digest("hex");
}

// FIX-368: on FIXES.md and fixes-archive.md, count `<!--id:FIX-NNN-->` markers
// ONLY — the canonical handle per CLAUDE.md FIXES Workflow. Cross-refs
// (`[[FIX-NNN]]`) and prose mentions in bullet bodies are decorative and must
// not consume IDs. Bug observed on FIX-363 ship (2026-05-25): `[[FIX-362]]`
// forward-ref in FIX-361's body bumped the counter via the old loose
// `/FIX-\d{3}/g`, burning FIX-362. `\d+` (not `\d{3}`) future-proofs past 999.
export function markerIds(text) {
  const out = [];
  for (const m of text.matchAll(/<!--id:FIX-(\d+)-->/g)) out.push(parseInt(m[1], 10));
  return out;
}

// done.log has no markers — every `FIX-NNN` there is a real allocation (column
// 2 ID or a referenced ID in the note). Keep the loose scan so audit-orphaned
// IDs (logged completions whose live marker has gone missing) still block
// re-allocation.
export function looseIds(text) {
  const out = [];
  for (const m of text.match(/FIX-\d+/g) || []) out.push(parseInt(m.slice(4), 10));
  return out;
}

/**
 * Check a `--lane` value against the configured lanes (FIX-1243). Returns null
 * when fine, else the reason. `bugs` is the board's pseudo-lane for the BUGS
 * section, not a lane a bullet can name — it is refused by not being in the list.
 */
export function laneArgProblem(lane, lanes) {
  if (lane === undefined || lane === null || lane === "") return "missing --lane";
  if (!lanes.includes(lane)) return `--lane must be one of ${lanes.join(", ")} (got "${lane}")`;
  return null;
}

const maxOf = (nums) => nums.reduce((m, n) => (n > m ? n : m), 0);

/**
 * Pure next-id computation across every id source — no git, no fs, so it is
 * unit-testable. `origin` is the origin/main FIXES.md text (markers only); pass
 * "" when unavailable. `others` (FIX-1506, cc-404) is the FIXES.md text of
 * every local branch and every other worktree's working copy — what is filed
 * but not landed yet (markers only). Returns { nextId, localMax, originMax,
 * othersMax, othersMaxAt } so the caller can warn on divergence and name
 * where an id above this tree and origin/main was found (`othersMaxAt` is
 * the index into `others`, -1 when none is above).
 */
export function computeNextId({ fixes, done = "", archive = "", origin = "", others = [] }) {
  const localMax = maxOf(markerIds(fixes));
  const originMax = maxOf(markerIds(origin));
  let othersMax = 0;
  let othersMaxAt = -1;
  others.forEach((text, i) => {
    const m = maxOf(markerIds(text ?? ""));
    if (m > othersMax) {
      othersMax = m;
      othersMaxAt = i;
    }
  });
  const max = Math.max(localMax, maxOf(looseIds(done)), maxOf(markerIds(archive)), originMax, othersMax);
  if (othersMax <= Math.max(localMax, originMax)) othersMaxAt = -1;
  return { nextId: `FIX-${String(max + 1).padStart(3, "0")}`, localMax, originMax, othersMax, othersMaxAt };
}

/**
 * `git worktree list --porcelain` → each worktree's path (FIX-1506). Pure.
 */
export function parseWorktreePorcelain(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) out.push(line.slice("worktree ".length).trim());
  }
  return out;
}

/**
 * `git cat-file --batch` output for the requests `names` (one `<ref>:<path>`
 * each, in order) → [{ name, text }], `text` null for a missing object
 * (FIX-1506). Sizes are bytes, so the output is read as a Buffer. Pure.
 */
export function parseCatFileBatch(buf, names) {
  const out = [];
  let pos = 0;
  for (const name of names) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl === -1) break;
    const header = buf.subarray(pos, nl).toString("utf8");
    pos = nl + 1;
    if (header.endsWith(" missing") || header.endsWith(" ambiguous")) {
      out.push({ name, text: null });
      continue;
    }
    const size = parseInt(header.split(" ")[2], 10);
    if (!Number.isFinite(size)) break;
    out.push({ name, text: buf.subarray(pos, pos + size).toString("utf8") });
    pos += size + 1; // the content, then its trailing newline
  }
  return out;
}

// FIX-771: a worktree's working-tree docs/FIXES.md is stale for the whole life
// of the worktree, so allocating from it alone races a concurrent hand-add (or
// another session's fix:add) on main — the FIX-762/766 collision, de-collided
// in dd26c0f0. Fold in origin/main:docs/FIXES.md. Best-effort: a quiet,
// time-bounded fetch then a show; offline / no-origin / detached degrades to
// the working tree alone (prior behavior). Markers only, per FIX-368.
function readOriginMainFixes() {
  try {
    execSync("git fetch origin --quiet", { stdio: "ignore", timeout: 15000 });
  } catch {
    // Offline / no remote — a previously-fetched origin/main may still resolve.
    // FIX-1271: but say so. Silence here is how a stale allocation collides.
    process.stderr.write(
      "fix:add — WARN origin/main unreachable — allocation is LOCAL-ONLY " +
        "(collision risk; re-check the id against origin before any trailer)\n",
    );
  }
  try {
    return execSync("git show origin/main:docs/FIXES.md", { encoding: "utf8", timeout: 15000 });
  } catch {
    return ""; // no origin/main ref (fresh clone / detached / renamed default)
  }
}

// FIX-1506 (cc-404): this tree and origin/main are not every id in use. A
// concurrent prompt files its FIX in its own worktree and lands it later, so
// on 2026-12-11 three runs filing at once drew the same ids until one landed.
// Worktrees share one object store and one refs/heads, and fix:add writes its
// tree at once, so the ids not landed yet are readable here: (a) every local
// branch's committed docs/FIXES.md, in one `git cat-file --batch` process, and
// (b) every other worktree's working copy, from disk. Markers only (FIX-368).
// Best-effort and bounded: a failed read is a WARN line, never an abort.
const MAX_BRANCH_REFS = 200;
const READ_TIMEOUT_MS = 5000;
const FIXES_REL = "docs/FIXES.md";

function warnLine(msg) {
  process.stderr.write(`fix:add — WARN ${msg}\n`);
}

const firstLine = (e) => String(e?.message ?? e).split("\n")[0];

export function readUnlandedFixes({ repoRoot = REPO_ROOT, warn = warnLine } = {}) {
  const t0 = Date.now();
  const texts = [];
  const labels = [];

  try {
    const refs = execFileSync("git", ["for-each-ref", "--format=%(refname:short)", "refs/heads"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: READ_TIMEOUT_MS,
    })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, MAX_BRANCH_REFS);
    if (refs.length > 0) {
      const names = refs.map((r) => `${r}:${FIXES_REL}`);
      const buf = execFileSync("git", ["cat-file", "--batch"], {
        cwd: repoRoot,
        input: names.join("\n") + "\n",
        timeout: READ_TIMEOUT_MS,
        maxBuffer: 256 * 1024 * 1024,
      });
      for (const { name, text } of parseCatFileBatch(buf, names)) {
        if (text === null) continue;
        texts.push(text);
        labels.push(`branch ${name.slice(0, -(FIXES_REL.length + 1))}`);
      }
    }
  } catch (e) {
    warn(`could not read the local branches' ${FIXES_REL} (${firstLine(e)}) — allocating without them`);
  }

  try {
    const norm = (p) => {
      const r = resolve(p);
      return process.platform === "win32" ? r.toLowerCase() : r;
    };
    const here = norm(repoRoot);
    const porcelain = execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: READ_TIMEOUT_MS,
    });
    for (const p of parseWorktreePorcelain(porcelain)) {
      if (norm(p) === here) continue;
      const file = resolve(p, FIXES_REL);
      try {
        if (!existsSync(file)) continue;
        texts.push(readFileSync(file, "utf8"));
        labels.push(`worktree ${p}`);
      } catch (e) {
        warn(`could not read ${file} (${firstLine(e)}) — allocating without it`);
      }
    }
  } catch (e) {
    warn(`could not list the worktrees (${firstLine(e)}) — allocating without their working copies`);
  }

  return { texts, labels, ms: Date.now() - t0 };
}

function allocateNextId() {
  const unlanded = readUnlandedFixes();
  const { nextId, localMax, originMax, othersMax, othersMaxAt } = computeNextId({
    fixes: readLf(FIXES_PATH),
    done: existsSync(DONE_PATH) ? readLf(DONE_PATH) : "",
    archive: existsSync(ARCHIVE_PATH) ? readLf(ARCHIVE_PATH) : "",
    origin: readOriginMainFixes(),
    others: unlanded.texts,
  });
  if (originMax > localMax) {
    process.stderr.write(
      `fix:add — ⚠ origin/main docs/FIXES.md reaches FIX-${String(originMax).padStart(3, "0")} but this ` +
        `working tree only reaches FIX-${String(localMax).padStart(3, "0")}. Allocating above origin/main ` +
        `to avoid a collision — rebase/pull to sync the working tree.\n`,
    );
  }
  if (othersMaxAt >= 0) {
    process.stderr.write(
      `fix:add — FIX-${String(othersMax).padStart(3, "0")} is already filed on ${unlanded.labels[othersMaxAt]}, ` +
        `not landed yet — allocating above it.\n`,
    );
  }
  if (unlanded.ms > 2000) {
    warnLine(`reading the unlanded branches and worktrees took ${(unlanded.ms / 1000).toFixed(1)} s`);
  }
  return nextId;
}

function findSectionRange(lines, sectionQuery) {
  // Case-insensitive substring match on `^## ` headers. Skip STRATEGIC
  // PILLARS / COMPLETED — same exclusions other scripts honor.
  const q = sectionQuery.trim().toLowerCase();
  const matches = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(SECTION_RE);
    if (!m) continue;
    const name = m[1];
    const lower = name.toLowerCase();
    if (lower.includes(q)) matches.push({ idx: i, name });
  }
  if (matches.length === 0) {
    const all = lines.filter((l) => SECTION_RE.test(l)).map((l) => l.replace(/^##\s+/, "").trim());
    die(
      `no section matches "${sectionQuery}". Available sections:\n  ` +
        all.map((s) => `- ${s}`).join("\n  "),
    );
  }
  if (matches.length > 1) {
    die(
      `ambiguous --section "${sectionQuery}" matches:\n  ` +
        matches.map((m) => `- ${m.name}`).join("\n  "),
    );
  }
  const start = matches[0].idx;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (SECTION_RE.test(lines[i])) {
      end = i;
      break;
    }
  }
  return { start, end, name: matches[0].name };
}

function findInsertionIdx(lines, start, end) {
  // After the last bullet line in [start+1, end). If none, immediately after
  // the section header (start+1). Skips trailing `---` separator and any
  // trailing blank lines so the new bullet lands adjacent to the existing
  // bullet block rather than dangling at the bottom of the section.
  let lastBullet = -1;
  for (let i = start + 1; i < end; i++) {
    if (isBullet(lines[i])) lastBullet = i;
  }
  if (lastBullet === -1) return start + 1;
  return lastBullet + 1;
}

// Bullet shape lives in scripts/lib/fixes-md.mjs so the writer and every reader
// agree by construction. FIX-1016: no `[ ]` — a bullet carries prose and an id
// marker, and status is derived from docs/done.log.
const formatBullet = formatFixBullet;

function writeAtomic(path, content) {
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, path);
}

// ── main ─────────────────────────────────────────────────────────────
// FIX-771: gate the CLI behind a direct-invocation guard so importing this
// module (scripts/test-fix-add.mjs) exercises the pure allocator helpers
// without triggering an allocation/write. Mirrors scripts/fixes-sync.mjs.
function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help !== undefined || Object.keys(args).length === 0) {
    usage();
    process.exit(1);
  }

  const required = ["title", "severity", "size", "section", "lane", "body"];
  const missing = required.filter((k) => !args[k]);
  if (missing.length) {
    usage();
    die(`missing required flag(s): ${missing.map((k) => `--${k}`).join(", ")}`);
  }

  if (!ALLOWED_SEVERITY.has(args.severity)) {
    die(`--severity must be one of ${[...ALLOWED_SEVERITY].join(" ")} (got "${args.severity}")`);
  }
  if (!ALLOWED_SIZE.has(args.size)) {
    die(`--size must be one of ${[...ALLOWED_SIZE].join(", ")} (got "${args.size}")`);
  }
  let lanes;
  try {
    lanes = loadCcConfig().lanes;
  } catch (e) {
    die(`could not read the lanes from cc.config.json: ${e.message}`);
  }
  const laneWhy = laneArgProblem(args.lane, lanes);
  if (laneWhy) die(laneWhy);

  const MAX_RETRIES = 1;
  let attempt = 0;
  let writtenId = null;
  while (attempt <= MAX_RETRIES) {
    const before = readLf(FIXES_PATH);
    const beforeHash = hashOf(before);
    const lines = before.split("\n");
    const range = findSectionRange(lines, args.section);
    const id = allocateNextId();
    // Captured AFTER allocateNextId, deliberately: that call runs its own
    // `git fetch origin` and folds origin/main's markers into the allocation
    // (FIX-771), so a trunk advance it consumes is already handled and must not
    // read as a collision. The window this guards is the one that matters —
    // between deciding the ID and writing the bullet.
    const trunkBefore = captureTrunkState();
    const bullet = formatBullet({
      severity: args.severity,
      size: args.size,
      title: args.title,
      body: args.body,
      id,
      lane: args.lane,
    });
    const insertAt = findInsertionIdx(lines, range.start, range.end);
    const next = [...lines.slice(0, insertAt), bullet, ...lines.slice(insertAt)].join("\n");

    // Re-read to detect concurrent writers. Hash check beats stat-based mtime
    // because two writes in the same wall-clock millisecond would both look
    // unchanged via mtime.
    const recheck = readLf(FIXES_PATH);
    if (hashOf(recheck) !== beforeHash) {
      attempt++;
      if (attempt > MAX_RETRIES) {
        die(
          "FIXES.md changed between read and write after retry — another writer may be active. Re-run.",
        );
      }
      continue;
    }
    // The hash re-check above catches a concurrent writer that already landed
    // in the working tree; this catches one whose work is in git but not yet in
    // this file — a commit on the shared checkout, or a push another session
    // fetched. Both are needed: neither sees the other's case.
    abortOnTrunkMove(trunkBefore, {
      operation: `fix:add (append ${id} to docs/FIXES.md)`,
      files: ["docs/FIXES.md"],
    });
    writeAtomic(FIXES_PATH, next);
    writtenId = id;
    break;
  }

  process.stdout.write(`${writtenId}\n`);
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main();
