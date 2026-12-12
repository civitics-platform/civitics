/**
 * cc-402 — the clone proofs' gate (lib/proof-gate.ts), with no database.
 *
 * Runs via:  tsx --test src/__tests__/proof-gate.test.ts
 *
 * G4: the decision is a pure function of the mode, the changed files' text
 * and a declaration. G9: without the clone variable a gated case's skip is
 * false, so it skips inside its body as it always has. And every declaration
 * is held to its file, its case's test line, its sources on disk and object
 * names a migration carries.
 *
 * This file stays in pass 1: it never spells the clone variable out (it reads
 * CLONE_VAR), and the last case asserts that.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CLONE_PROOFS,
  CLONE_VAR,
  LOG_VAR,
  MODE_VAR,
  decide,
  parseMode,
  proofGate,
  type ChangedSet,
} from "./lib/proof-gate";

const SRC = path.join(__dirname, "..");
const ROOT = path.join(SRC, "..", "..", "..");
const read = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const DECL = {
  objects: ["rebuild_entity_connection_stats_window", "entity_connection_stats_mv"],
  sources: ["supabase/migrations/20261122002000_fix1443_conn_windows_upper_bound_index_condition.sql", "scripts/fix1443-revert.sql"],
};
const changed = (...files: [string, string | null][]): ChangedSet => ({ ok: true, files: files.map(([p, text]) => ({ path: p, text })) });
const AUTO = parseMode(undefined);
const NEW_MIGRATION = "supabase/migrations/20261212000000_fix9999_example.sql";

test("parseMode: unset, empty and auto are auto; all and none in any case; anything else is a comma list", () => {
  assert.deepEqual(parseMode(undefined), { kind: "auto" });
  assert.deepEqual(parseMode(""), { kind: "auto" });
  assert.deepEqual(parseMode(" Auto "), { kind: "auto" });
  assert.deepEqual(parseMode("ALL"), { kind: "all" });
  assert.deepEqual(parseMode("none"), { kind: "none" });
  assert.deepEqual(parseMode("Entity_Connection_Stats_MV, entity_search_conn_window,"), {
    kind: "list",
    names: ["entity_connection_stats_mv", "entity_search_conn_window"],
  });
});

test("all runs and none skips, whatever the branch holds; the skip names the variable", () => {
  const nothing = changed();
  assert.deepEqual(decide(parseMode("all"), nothing, DECL), { run: true, reason: `${MODE_VAR}=all`, on: null });
  const none = decide(parseMode("none"), changed([NEW_MIGRATION, "SELECT rebuild_entity_connection_stats_window();"]), DECL);
  assert.equal(none.run, false);
  assert.match(none.reason, new RegExp(`${MODE_VAR}=none`));
});

test("a list runs the cases that declare one of its names, and skips the rest with the variable named", () => {
  const hit = decide(parseMode("entity_search_conn_window,ENTITY_CONNECTION_STATS_MV"), changed(), DECL);
  assert.deepEqual(hit, { run: true, reason: `${MODE_VAR} names entity_connection_stats_mv`, on: "entity_connection_stats_mv" });
  const miss = decide(parseMode("entity_search_conn_window"), changed(), DECL);
  assert.equal(miss.run, false);
  assert.match(miss.reason, new RegExp(`${MODE_VAR}=entity_search_conn_window names none of its objects`));
});

test("auto: a migration that replaces a declared routine runs it, on that file and that name", () => {
  const sql = "CREATE OR REPLACE FUNCTION public.rebuild_entity_connection_stats_window(p_lo uuid, p_hi uuid)\nRETURNS jsonb";
  const d = decide(AUTO, changed(["docs/x.md", null], [NEW_MIGRATION, sql]), DECL);
  assert.deepEqual(d, {
    run: true,
    reason: `${NEW_MIGRATION} names rebuild_entity_connection_stats_window`,
    on: `rebuild_entity_connection_stats_window in ${NEW_MIGRATION}`,
  });
});

test("auto: a migration that names a declared object only in a comment runs it (naming errs toward running)", () => {
  const d = decide(AUTO, changed([NEW_MIGRATION, "-- does not touch entity_connection_stats_mv\nSELECT 1;"]), DECL);
  assert.equal(d.run, true);
  assert.equal(d.on, `entity_connection_stats_mv in ${NEW_MIGRATION}`);
});

test("auto: a migration that names nothing declared skips, and the reason names the variable", () => {
  const sql = "CREATE OR REPLACE FUNCTION public.rebuild_entity_connection_stats_window_v2() …\n-- xrebuild_entity_connection_stats_window\nSELECT entity_connection_stats_mv2;";
  const d = decide(AUTO, changed([NEW_MIGRATION, sql]), DECL);
  assert.equal(d.run, false, "a longer identifier is not the name");
  assert.match(d.reason, new RegExp(`${MODE_VAR}=all`));
  assert.match(d.reason, /touches none of what it proves \(1 changed file\(s\)\)/);
});

test("auto: only files under supabase/migrations/, supabase/held/ and scripts/ are read for a name", () => {
  const text = "rebuild_entity_connection_stats_window";
  assert.equal(decide(AUTO, changed(["docs/audits/x.md", text], ["packages/data/src/x.ts", text]), DECL).run, false);
  assert.equal(decide(AUTO, changed(["supabase/held/20261212000000_x.sql", text]), DECL).run, true);
  assert.equal(decide(AUTO, changed(["scripts/some-tool.mjs", text]), DECL).run, true);
  assert.equal(decide(AUTO, changed(["supabase/seed.sql", text]), DECL).run, false);
});

test("auto: a changed source runs it, even with no text (a deleted file) and outside the three dirs", () => {
  const d = decide(AUTO, changed(["scripts/fix1443-revert.sql", null]), DECL);
  assert.deepEqual(d, { run: true, reason: "scripts/fix1443-revert.sql changed (a source)", on: "scripts/fix1443-revert.sql" });
  const json = decide(AUTO, changed(["packages/data/src/pipelines/congress/passage-questions.json", null]),
    { objects: ["vote_roll_class"], sources: ["packages/data/src/pipelines/congress/passage-questions.json"] });
  assert.equal(json.run, true);
});

test("auto: when git cannot answer, every gated case runs and says why", () => {
  const d = decide(AUTO, { ok: false, why: "a shallow clone" }, DECL);
  assert.equal(d.run, true);
  assert.match(d.reason, /git cannot read the branch \(a shallow clone\): every gated case runs/);
  assert.equal(decide(parseMode("none"), { ok: false, why: "no origin/main" }, DECL).run, false, "only auto reads git");
});

test("proofGate (G9): without the clone variable it is false, so the case skips in its body as it always has", () => {
  for (const mode of [undefined, "none", "all", "auto", "entity_connection_stats_mv"]) {
    const env = mode === undefined ? {} : { [MODE_VAR]: mode };
    assert.equal(proofGate("fix1443 D4 (stats)", env, () => assert.fail("git is not read")), false, String(mode));
  }
  assert.throws(() => proofGate("no such case", {}), /no declaration "no such case"/);
});

test("proofGate with the clone: a skip value names the variable; a run is false; each decision is logged when asked", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "proof-gate-test-"));
  try {
    const log = path.join(dir, "gate.jsonl");
    const env = { [CLONE_VAR]: "1", [LOG_VAR]: log };
    const quiet = () => changed(["docs/x.md", null]);
    const skip = proofGate("fix1443 D4 (stats)", env, quiet);
    assert.equal(typeof skip, "string");
    assert.match(skip as string, new RegExp(MODE_VAR));
    assert.equal(proofGate("fix1443 D4 (stats)", { ...env, [MODE_VAR]: "all" }, quiet), false);
    assert.equal(proofGate("fix1443 D4 (search)", { ...env, [MODE_VAR]: "entity_search_conn_window" }, quiet), false);
    const lines = read(log).trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(lines.map((l) => [l.key, l.mode, l.run]), [
      ["fix1443 D4 (stats)", "auto", false],
      ["fix1443 D4 (stats)", "all", true],
      ["fix1443 D4 (search)", "entity_search_conn_window", true],
    ]);
    assert.equal(lines[0].file, "__tests__/fix1443-conn-windows-upper-bound.test.ts");
    assert.equal(lines[2].on, "entity_search_conn_window");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the eleven: cc-395's cases of 10 s or more, 1,456.1 s between them", () => {
  const all = Object.values(CLONE_PROOFS);
  assert.equal(all.length, 11);
  assert.equal(new Set(all.map((d) => d.file)).size, 8);
  assert.equal(Math.round(all.reduce((a, d) => a + d.seconds, 0) * 10) / 10, 1456.1);
  assert.ok(all.every((d) => d.seconds >= 10));
});

test("every declaration: its case's test line takes proofGate(<its key>), its sources exist, its objects are names a migration carries", () => {
  const migrations = fs.readdirSync(path.join(ROOT, "supabase", "migrations")).filter((f) => f.endsWith(".sql"));
  const corpus = migrations.map((f) => read(path.join(ROOT, "supabase", "migrations", f))).join("\n");
  for (const [key, d] of Object.entries(CLONE_PROOFS)) {
    const lines = read(path.join(SRC, d.file)).split("\n").filter((l) => l.startsWith(`test(${JSON.stringify(d.case).slice(0, -1)}`));
    assert.equal(lines.length, 1, `${key}: one test line starting "${d.case}" in ${d.file}`);
    assert.ok(lines[0]!.includes(`{ skip: proofGate(${JSON.stringify(key)}) }`), `${key}: ${lines[0]}`);
    assert.ok(d.objects.length > 0, key);
    assert.equal(new Set(d.objects).size, d.objects.length, `${key}: an object twice`);
    for (const o of d.objects) {
      assert.match(o, /^[a-z_][a-z0-9_]*$/, `${key}: ${o}`);
      assert.match(corpus, new RegExp(`(?<![A-Za-z0-9_])${o}(?![A-Za-z0-9_])`), `${key}: no migration names ${o}`);
    }
    for (const s of d.sources) assert.ok(fs.existsSync(path.join(ROOT, s)), `${key}: ${s} is not on disk`);
  }
});

test("every proofGate(…) in a test file names a declaration, and each declaration is used once", () => {
  const tests = (fs.readdirSync(SRC, { recursive: true }) as string[])
    .filter((f) => f.endsWith(".test.ts"))
    .map((f) => f.split(path.sep).join("/"))
    .filter((f) => f !== "__tests__/proof-gate.test.ts");
  const used: string[] = [];
  for (const f of tests) {
    for (const m of read(path.join(SRC, f)).matchAll(/proofGate\(("(?:[^"\\]|\\.)*")\)/g)) {
      const key = JSON.parse(m[1]!) as string;
      assert.ok(CLONE_PROOFS[key], `${f}: proofGate(${m[1]}) has no declaration`);
      assert.equal(CLONE_PROOFS[key]!.file, f, `${key} is declared for ${CLONE_PROOFS[key]!.file}, used in ${f}`);
      used.push(key);
    }
  }
  assert.deepEqual([...used].sort(), Object.keys(CLONE_PROOFS).sort());
});

test("this file stays in pass 1: it never spells the clone variable out", () => {
  assert.ok(!read(__filename).includes(CLONE_VAR));
});
