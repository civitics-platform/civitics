/**
 * FIX-1470 W4 — every entity_connections read is classified.
 *
 * LittleSis edges that touch an official are withheld from every public read
 * (packages/db/src/withheld-edges.ts). A read withholds them only if it calls
 * withoutWithheldEdges() in its WHERE, so this reads the source of every
 * non-test .ts / .tsx file under apps/civitics and packages/db/src and fails
 * on a `.from("entity_connections")` read that neither wraps its builder in
 * the helper nor matches an entry in withheld-edges-scan.allowlist.json
 * (beside this file, each entry with its reason). A read added next month
 * fails the suite until it is classified.
 *
 * Each read also carries its W3 answer as a comment — `withheld-edges (a|b|c):`
 * — on a line above it; a wrapped read answers (a) or (c), an allowlisted one
 * the answer its entry gives.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { VOTE_EDGE_TYPES } from "./graph-vote-tier";

const REPO = join(__dirname, "..", "..", "..", "..");
const ROOTS = [join(REPO, "apps", "civitics"), join(REPO, "packages", "db", "src")];
const SKIP_DIRS = new Set(["node_modules", ".next", "__tests__", "__fixtures__"]);
const READ_RE = /\.from\(\s*["'`]entity_connections["'`]\s*\)/g;
const ANSWER_RE = /withheld-edges \(([abc])\):/;
const ANSWER_LOOKBACK_LINES = 15;

type Entry = {
  file: string;
  anchor: string;
  reads: number;
  answer: "b" | "c";
  reason: string;
  types?: string[];
  evidence_source?: string;
  constant?: string;
};

const ALLOWLIST = JSON.parse(
  readFileSync(join(__dirname, "withheld-edges-scan.allowlist.json"), "utf8"),
) as { entries: Entry[] };

/** LittleSis's connection types, read off the pipeline's own map. */
function littleSisTypes(): Set<string> {
  const util = readFileSync(join(REPO, "packages", "data", "src", "pipelines", "littlesis", "util.ts"), "utf8");
  const block = /CATEGORY_TO_CONNECTION_TYPE[^=]*=\s*\{([\s\S]*?)\};/.exec(util);
  assert.ok(block, "CATEGORY_TO_CONNECTION_TYPE not found in littlesis/util.ts");
  return new Set([...(block[1] as string).matchAll(/:\s*"([a-z_]+)"/g)].map((m) => m[1] as string));
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.has(ent.name)) sourceFiles(join(dir, ent.name), out);
    } else if (/\.tsx?$/.test(ent.name) && !/\.test\.tsx?$/.test(ent.name) && !ent.name.endsWith(".d.ts")) {
      out.push(join(dir, ent.name));
    }
  }
  return out;
}

type Read = { file: string; line: number; wrapped: boolean; chain: string; answer: string | null };

/** The read's builder chain: from `.from(` to the end of its expression. */
function chainAt(src: string, start: number): string {
  let depth = 0;
  let i = start;
  for (; i < src.length && i < start + 2000; i++) {
    const ch = src[i];
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth < 0) break;
    } else if (depth === 0 && (ch === ";" || ch === ",")) break;
  }
  return src.slice(start, i);
}

function scan(): Read[] {
  const reads: Read[] = [];
  for (const root of ROOTS) {
    for (const abs of sourceFiles(root)) {
      const src = readFileSync(abs, "utf8");
      const file = relative(REPO, abs).split(sep).join("/");
      const lines = src.split("\n");
      for (const m of src.matchAll(READ_RE)) {
        const at = m.index as number;
        const lineStart = src.lastIndexOf("\n", at) + 1;
        const before = src.slice(lineStart, at);
        // A mention in a comment is not a read.
        if (/^\s*(\*|\/\/)/.test(before) || before.includes("//")) continue;
        const line = src.slice(0, at).split("\n").length;
        // Wrapped: the helper's open paren, then only the client expression.
        const wrapped = /withoutWithheldEdges\(\s*\(?[\w.]*(\s+as\s+\w+\))?\s*$/.test(src.slice(Math.max(0, at - 200), at));
        let answer: string | null = null;
        for (let l = line - 1; l >= Math.max(0, line - 1 - ANSWER_LOOKBACK_LINES); l--) {
          const a = ANSWER_RE.exec(lines[l] as string);
          if (a) {
            answer = a[1] as string;
            break;
          }
        }
        reads.push({ file, line, wrapped, chain: chainAt(src, at), answer });
      }
    }
  }
  return reads;
}

const READS = scan();

test("FIX-1470 W4: the scan finds the read sites (a scan that finds nothing passes nothing)", () => {
  // 32 at FIX-1470 (cc-343's site table).
  // 31 at FIX-1476 (cc-351, 2026-11-29): OfficialGraph's browser read went; it reads /api/graph/connections.
  assert.ok(READS.length >= 30, `only ${READS.length} reads found`);
  const files = new Set(READS.map((r) => r.file));
  for (const f of [
    "apps/civitics/app/api/graph/connections/route.ts",
    "apps/civitics/app/agencies/[slug]/components/AgencyGraph.tsx",
    "packages/db/src/queries/entity-connections.ts",
  ]) {
    assert.ok(files.has(f), `no read found in ${f}`);
  }
});

test("FIX-1476: the graph on an official's page holds no entity_connections read", () => {
  const files = new Set(READS.map((r) => r.file));
  assert.ok(!files.has("apps/civitics/app/officials/components/OfficialGraph.tsx"));
  assert.ok(!files.has("apps/civitics/app/officials/components/official-graph-model.ts"));
});

test("FIX-1470 W4: every entity_connections read calls withoutWithheldEdges() or is allowlisted with its reason", () => {
  const unclassified: string[] = [];
  const hits = new Map<Entry, Read[]>();
  for (const r of READS) {
    if (r.wrapped) continue;
    const entry = ALLOWLIST.entries.find((e) => e.file === r.file && r.chain.includes(e.anchor));
    if (!entry) {
      unclassified.push(`${r.file}:${r.line}`);
      continue;
    }
    hits.set(entry, [...(hits.get(entry) ?? []), r]);
  }
  assert.deepEqual(
    unclassified,
    [],
    `entity_connections reads that neither call withoutWithheldEdges() nor match withheld-edges-scan.allowlist.json:\n  ${unclassified.join("\n  ")}`,
  );
  for (const e of ALLOWLIST.entries) {
    const n = (hits.get(e) ?? []).length;
    assert.equal(n, e.reads, `allowlist entry ${e.file} \`${e.anchor}\` names ${e.reads} read(s); the tree has ${n} unwrapped`);
    assert.ok(e.reason.length > 20, `allowlist entry ${e.file} \`${e.anchor}\` needs its reason`);
  }
});

test("FIX-1470 W3: each read's comment gives its answer, and it agrees with what the read does", () => {
  for (const r of READS) {
    assert.ok(r.answer, `${r.file}:${r.line} carries no \`withheld-edges (a|b|c):\` comment above it`);
    if (r.wrapped) {
      assert.ok(r.answer === "a" || r.answer === "c", `${r.file}:${r.line} calls the helper but answers (${r.answer})`);
    } else {
      const entry = ALLOWLIST.entries.find((e) => e.file === r.file && r.chain.includes(e.anchor));
      assert.equal(r.answer, entry?.answer, `${r.file}:${r.line} answers (${r.answer}), its allowlist entry (${entry?.answer})`);
    }
  }
});

test("FIX-1470 W3: a (b) entry is pinned to types LittleSis never writes, or to another evidence_source", () => {
  const ls = littleSisTypes();
  assert.deepEqual(
    [...ls].sort(),
    ["affiliated_with", "appointment", "business_partner", "lobbying", "member_of", "owns", "parent_of"],
  );
  for (const e of ALLOWLIST.entries.filter((x) => x.answer === "b")) {
    const label = `${e.file} \`${e.anchor}\``;
    assert.ok(e.types || e.evidence_source, `${label}: a (b) entry names its types or its evidence_source`);
    if (e.evidence_source) {
      assert.notEqual(e.evidence_source, "external_relationships", label);
      assert.ok(e.anchor.includes(`"${e.evidence_source}"`), label);
    }
    for (const t of e.types ?? []) assert.ok(!ls.has(t), `${label}: ${t} is a LittleSis type`);
    if (e.constant === "VOTE_EDGE_TYPES") {
      assert.deepEqual([...(e.types ?? [])], [...VOTE_EDGE_TYPES], label);
    } else if (e.types) {
      // The anchor's own literals are the types it pins.
      const literals = [...e.anchor.matchAll(/"([a-z_]+)"/g)].map((m) => m[1] as string).filter((s) => s !== "connection_type");
      assert.deepEqual(literals, e.types, label);
    }
  }
});
