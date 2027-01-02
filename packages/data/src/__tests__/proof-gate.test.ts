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
 * cc-406: a changed file is matched on gateText() (no comments, no function
 * bodies, a DO block's body kept), and a case names the pipeline_state keys it
 * reads in place of the table. G5's three pushes are pinned on the real files.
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
  gateText,
  parseMode,
  proofGate,
  type ChangedSet,
} from "./lib/proof-gate";

const SRC = path.join(__dirname, "..");
const ROOT = path.join(SRC, "..", "..", "..");
const read = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

const DECL = {
  objects: ["rebuild_entity_connection_stats_window", "entity_connection_stats_mv"],
  stateKeys: [] as string[],
  sources: ["supabase/migrations/20261122002000_fix1443_conn_windows_upper_bound_index_condition.sql", "scripts/fix1443-revert.sql"],
};
/** cc-406: a case that reads a pipeline_state row (fix1441's shape). */
const KEYED = {
  objects: ["rebuild_ec_donations_incr_window", "ec_donations_incr_dirty"],
  stateKeys: ["entity_connections_donations"],
  sources: [] as string[],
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

test("auto: a migration that names a declared object only in a comment skips it (cc-406: comments are not read)", () => {
  const d = decide(AUTO, changed([NEW_MIGRATION, "-- does not touch entity_connection_stats_mv\nSELECT 1;"]), DECL);
  assert.equal(d.run, false);
  assert.equal(d.on, null);
});

test("gateText (cc-406 H1): comments go first, then every dollar body but a DO block's; string literals stay", () => {
  const sql = [
    "-- a line comment names a $$ and entity_connection_stats_mv",
    "/* a block /* nested */ still a comment: entity_connection_stats_mv */ SELECT 1;",
    "CREATE FUNCTION public.f(p int) RETURNS int LANGUAGE sql AS $$ SELECT $1 + gone_empty $$;",
    "CREATE FUNCTION public.g() RETURNS void LANGUAGE plpgsql AS $function$ BEGIN PERFORM gone_tagged(); END $function$;",
    "COMMENT ON FUNCTION public.g() IS 'kept_literal';",
    "DO $$ BEGIN PERFORM kept_do(); EXECUTE $q$ SELECT kept_inner $q$; END $$;",
    "DO LANGUAGE plpgsql $do$ BEGIN PERFORM kept_language(); END $do$;",
    "SELECT a$b$ AS kept_identifier;",
    "CREATE FUNCTION public.h() RETURNS int AS $x$ SELECT kept_unterminated",
  ].join("\n");
  const t = gateText(sql);
  for (const gone of ["line comment", "nested", "entity_connection_stats_mv", "gone_empty", "gone_tagged"]) {
    assert.ok(!t.includes(gone), `${gone} is gone: ${t}`);
  }
  for (const kept of ["CREATE FUNCTION public.f(p int)", "kept_literal", "kept_do", "kept_inner", "kept_language", "kept_identifier", "kept_unterminated"]) {
    assert.ok(t.includes(kept), `${kept} stays: ${t}`);
  }
  assert.equal(gateText("SELECT 1;\n"), "SELECT 1;\n", "plain SQL is unchanged");
});

test("auto (cc-406): a function body that only calls a declared routine skips; its CREATE OR REPLACE header runs", () => {
  const caller = "CREATE OR REPLACE FUNCTION public.some_caller()\nRETURNS void LANGUAGE plpgsql AS $function$\nBEGIN\n  PERFORM public.rebuild_entity_connection_stats_window(NULL, NULL);\nEND\n$function$;";
  assert.equal(decide(AUTO, changed([NEW_MIGRATION, caller]), DECL).run, false);
  const header = "CREATE OR REPLACE FUNCTION public.rebuild_entity_connection_stats_window(p_lo uuid, p_hi uuid)\nRETURNS jsonb LANGUAGE plpgsql AS $function$\nBEGIN\n  RETURN NULL;\nEND\n$function$;";
  assert.deepEqual(decide(AUTO, changed([NEW_MIGRATION, header]), DECL), {
    run: true,
    reason: `${NEW_MIGRATION} names rebuild_entity_connection_stats_window`,
    on: `rebuild_entity_connection_stats_window in ${NEW_MIGRATION}`,
  });
});

test("auto (cc-406): an ALTER TABLE on a declared table runs; so does a top-level UPDATE of one", () => {
  const alter = "ALTER TABLE public.ec_donations_incr_dirty ADD COLUMN IF NOT EXISTS x int;";
  assert.equal(decide(AUTO, changed([NEW_MIGRATION, alter]), KEYED).on, `ec_donations_incr_dirty in ${NEW_MIGRATION}`);
  const update = "UPDATE public.entity_connection_stats_mv SET n = 0 WHERE false;";
  assert.equal(decide(AUTO, changed([NEW_MIGRATION, update]), DECL).on, `entity_connection_stats_mv in ${NEW_MIGRATION}`);
});

test("auto (cc-406): a DO block that rewrites a declared key runs; a function body that reads it skips", () => {
  const rewrite = "DO $$\nBEGIN\n  UPDATE public.pipeline_state SET value = '{}' WHERE key = 'entity_connections_donations';\nEND $$;";
  assert.deepEqual(decide(AUTO, changed([NEW_MIGRATION, rewrite]), KEYED), {
    run: true,
    reason: `${NEW_MIGRATION} names entity_connections_donations`,
    on: `entity_connections_donations in ${NEW_MIGRATION}`,
  });
  const reader = "CREATE OR REPLACE FUNCTION public.some_reader() RETURNS jsonb LANGUAGE sql AS $$\n  SELECT value FROM public.pipeline_state WHERE key = 'entity_connections_donations'\n$$;";
  assert.equal(decide(AUTO, changed([NEW_MIGRATION, reader]), KEYED).run, false);
});

test("auto (cc-406): a /* … */ mention skips; a file that names only pipeline_state and no declared key skips", () => {
  assert.equal(decide(AUTO, changed([NEW_MIGRATION, "/* rebuild_ec_donations_incr_window, entity_connections_donations */ SELECT 1;"]), KEYED).run, false);
  const other = "UPDATE public.pipeline_state SET value = value || '{\"enabled\": true}' WHERE key = 'search_index_person_rows';";
  const d = decide(AUTO, changed([NEW_MIGRATION, other]), KEYED);
  assert.equal(d.run, false);
  assert.match(d.reason, /touches none of what it proves/);
});

test("a list takes a state key as it takes an object (cc-406 H3)", () => {
  assert.deepEqual(decide(parseMode("entity_connections_donations"), changed(), KEYED), {
    run: true,
    reason: `${MODE_VAR} names entity_connections_donations`,
    on: "entity_connections_donations",
  });
  const miss = decide(parseMode("pipeline_state"), changed(), KEYED);
  assert.equal(miss.run, false);
  assert.match(miss.reason, /names none of its objects or keys/);
});

/** Entries added since cc-395's census: cc-543's rebuild of the search index. */
const ADDED_SINCE = ["fix1589 rebuild"];

test("G5 (cc-406 H5): the last three pushes' two migration files each, as auto reads them", () => {
  const PUSHES: [string, string[]][] = [
    ["cc-388", ["20261208002000", "20261208003000"]],
    ["cc-391", ["20261210001000", "20261210002000"]],
    ["cc-394", ["20261211001000", "20261211002000"]],
  ];
  const dir = path.join(ROOT, "supabase", "migrations");
  const all = fs.readdirSync(dir);
  const ran: Record<string, [string, string | null][]> = {};
  for (const [push, stamps] of PUSHES) {
    const files = stamps.map((s) => {
      const f = all.filter((x) => x.startsWith(`${s}_`));
      assert.equal(f.length, 1, `${s}: one file`);
      return { path: `supabase/migrations/${f[0]}`, text: read(path.join(dir, f[0]!)) };
    });
    ran[push] = Object.entries(CLONE_PROOFS)
      .filter(([key]) => !ADDED_SINCE.includes(key))
      .map(([key, d]) => [key, decide(AUTO, { ok: true, files }, d)] as const)
      .filter(([, r]) => r.run)
      .map(([key, r]) => [key, r.on]);
  }
  const seconds = (r: [string, string | null][]) => Math.round(r.reduce((a, [k]) => a + CLONE_PROOFS[k]!.seconds, 0) * 10) / 10;
  assert.deepEqual(Object.values(ran).map(seconds), [177.1, 52.7, 0]);
  const f1493 = "supabase/migrations/20261208002000_fix1493_1_crawl_unit_box_probe_after_vacuum.sql";
  assert.deepEqual(ran, {
    "cc-388": [["fix1493 (a) M5", f1493], ["fix1493 (f) M4", f1493]],
    "cc-391": [["fix1416 D8", "entity_search_index in supabase/migrations/20261210001000_fix1488_1_person_search_columns.sql"]],
    "cc-394": [],
  });
  // By its keys alone, (a) runs on the dials file: its DO block reads and updates the ec_crawl row.
  const dials = all.find((x) => x.startsWith("20261208003000_"))!;
  const onNames = decide(AUTO, changed([`supabase/migrations/${dials}`, read(path.join(dir, dials))]),
    { ...CLONE_PROOFS["fix1493 (a) M5"]!, objects: [], sources: [] });
  assert.equal(onNames.on, `ec_crawl in supabase/migrations/${dials}`);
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
    { objects: ["vote_roll_class"], stateKeys: [], sources: ["packages/data/src/pipelines/congress/passage-questions.json"] });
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

test("the eleven: cc-395's cases of 10 s or more, 1,456.1 s between them; and one added since", () => {
  const all = Object.entries(CLONE_PROOFS).filter(([k]) => !ADDED_SINCE.includes(k)).map(([, d]) => d);
  assert.equal(all.length, 11);
  assert.equal(Object.keys(CLONE_PROOFS).length, 11 + ADDED_SINCE.length);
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

test("every declaration (cc-406 H3): no pipeline_state or data_sync_log among its objects; each state key is a row a migration carries", () => {
  for (const [key, d] of Object.entries(CLONE_PROOFS)) {
    assert.ok(!d.objects.includes("pipeline_state") && !d.objects.includes("data_sync_log"), `${key}: the table, not its keys`);
    assert.ok(Array.isArray(d.stateKeys), `${key}: stateKeys`);
    assert.equal(new Set(d.stateKeys).size, d.stateKeys.length, `${key}: a key twice`);
    for (const k of d.stateKeys) {
      assert.match(k, /^[a-z_][a-z0-9_:.-]*$/, `${key}: ${k}`);
      assert.ok(!d.objects.includes(k), `${key}: ${k} is both an object and a key`);
    }
  }
  const migrations = fs.readdirSync(path.join(ROOT, "supabase", "migrations")).filter((f) => f.endsWith(".sql"));
  const corpus = migrations.map((f) => read(path.join(ROOT, "supabase", "migrations", f))).join("\n");
  const keys = new Set(Object.values(CLONE_PROOFS).flatMap((d) => d.stateKeys));
  for (const k of keys) assert.ok(corpus.includes(`'${k}'`), `no migration carries the key '${k}'`);
  // The six that read state, as cc-406 read them, and cc-543's rebuild.
  assert.deepEqual(
    Object.entries(CLONE_PROOFS).filter(([, d]) => d.stateKeys.length > 0).map(([k]) => k).sort(),
    ["fix1409 _votes_full", "fix1409 incremental", "fix1416 D8", "fix1441 08-20 landing", "fix1493 (a) M5", "fix1493 (f) M4", "fix1589 rebuild"],
  );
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
