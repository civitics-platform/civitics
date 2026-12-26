/**
 * FIX-1505 — no test opens a database but through the gate: CIVITICS_CLONE_TESTS=1
 * and an address that is this machine's. The rule and its helper are in
 * lib/clone-db.ts, the scan in lib/clone-gate-scan.ts, and the part no scan can
 * see in packages/data/test-net-guard.cjs. No database.
 *
 * A file this fails opens one with `const c = await openClone(t); if (!c) return;`.
 * There is no list of exceptions: no file has needed one.
 *
 * Runs via:  tsx --test src/__tests__/clone-gate.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { type Finding, scanTestFile } from "./lib/clone-gate-scan";

const PKG = path.join(__dirname, "..", "..");
const SRC = path.join(PKG, "src");

const files = fs
  .readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map((f) => f.replace(/\\/g, "/"))
  .filter((f) => f.endsWith(".test.ts") || (f.startsWith("__tests__/") && f.endsWith(".ts")))
  // The helper is the gate, and the fixture is a script its test hands an address to.
  .filter((f) => f !== "__tests__/lib/clone-db.ts" && !f.startsWith("__tests__/fixtures/"))
  .sort();

const show = (f: string, x: Finding) => `${f}: ${x.problem === "no gate" ? "opens a database with no gate" : "its address may be another machine's"}: ${x.how} in "${x.where.slice(0, 90)}"`;

test("every test file opens a database only through the gate, and only this machine's", () => {
  assert.ok(files.length > 250, `the scan sees the suite (${files.length} files)`);
  const found = files.flatMap((f) => scanTestFile(f, fs.readFileSync(path.join(SRC, f), "utf8")).map((x) => show(f, x)));
  assert.deepEqual(found, []);
});

const scan = (src: string) => scanTestFile("made.test.ts", src).map((f) => [f.how, f.problem]);
const LOCAL = '"postgresql://postgres:postgres@127.0.0.1:54322/postgres"';

test("the scan sees each way a test opens one", () => {
  const bare = [["new Client()", "no gate"]];
  assert.deepEqual(scan(`import { Client } from "pg"; test("a", async () => { const c = new Client({ connectionString: ${LOCAL} }); });`), bare);
  assert.deepEqual(scan(`test("a", async () => { const { Client } = await import("pg"); new Client({ connectionString: ${LOCAL} }); });`), bare);
  assert.deepEqual(scan(`import pg from "pg"; test("a", async () => { new pg.Client({ connectionString: ${LOCAL} }); });`), bare);
  assert.deepEqual(scan(`async function connect() { return new Client({ connectionString: ${LOCAL} }); } test("a", async () => { await connect(); });`), bare, "through a function of the file's own");
  assert.deepEqual(scan(`test("a", async () => { await claimProdSession({ reason: "x" }); });`), [["claimProdSession()", "no gate"]]);
  assert.deepEqual(scan(`test("a", () => { spawnSync("docker", ["exec", "supabase_db_App", "psql"]); });`), [["spawnSync() with a database", "no gate"]]);
});

test("a gate in one case does not cover the next", () => {
  const src = `
    test("gated", async (t) => { const c = await openClone(t); if (!c) return; });
    test("not", async (t) => { const c = new Client({ connectionString: cloneDsn() }); });`;
  assert.deepEqual(scanTestFile("made.test.ts", src).map((f) => f.where), ["not"]);
});

test("a gated case passes; one whose address the environment picks does not", () => {
  const gated = (dsn: string) => `const DSN = ${dsn};
    test("a", async (t) => { if (process.env["CIVITICS_CLONE_TESTS"] !== "1") { t.skip("x"); return; } const c = new Client({ connectionString: DSN }); });`;
  assert.deepEqual(scan(gated("cloneDsn()")), []);
  assert.deepEqual(scan(gated(LOCAL)), []);
  assert.deepEqual(scan(gated(`process.env["SUPABASE_DB_URL"] ?? ${LOCAL}`)), [["new Client()", "address"]]);
  assert.deepEqual(scan(gated('"postgresql://postgres@db.example.com:5432/postgres"')), [["new Client()", "address"]]);
  assert.deepEqual(scan(`test("a", { skip: process.env["CIVITICS_CLONE_TESTS"] !== "1" }, async () => { new Client({ connectionString: cloneDsn() }); });`), []);
});

test("a type, a comment and a fake are not opens", () => {
  assert.deepEqual(scan(`import type { Client } from "pg"; /* new Client() */ test("a", () => { const c = {} as Client; use(c); });`), []);
});

// ---------------------------------------------------------------------------
// The guard, in a process of its own. 192.0.2.1 is TEST-NET-1: it routes nowhere.
// ---------------------------------------------------------------------------

function dial(address: string, clone: "0" | "1") {
  const [host, port] = address.split(" ");
  const r = spawnSync(
    process.execPath,
    ["--require", path.join(PKG, "test-net-guard.cjs"), "-e",
      `const s = require("node:net").connect({ host: ${JSON.stringify(host)}, port: ${port} }); s.on("error", (e) => { console.log(e.message); }); s.on("connect", () => { console.log("connected"); s.destroy(); });`],
    { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "", CIVITICS_CLONE_TESTS: clone }, timeout: 20_000 },
  );
  return { said: r.stdout.trim(), code: r.status };
}

test("the guard refuses another machine always, and the local database without the gate, and exits 1", () => {
  for (const clone of ["0", "1"] as const) {
    const away = dial("192.0.2.1 5432", clone);
    assert.match(away.said, /^\[test-net-guard\] refused 192\.0\.2\.1:5432: a test may open only this machine/);
    assert.equal(away.code, 1);
  }
  const shut = dial("127.0.0.1 54322", "0");
  assert.match(shut.said, /^\[test-net-guard\] refused 127\.0\.0\.1:54322: a test opens the local database only with CIVITICS_CLONE_TESTS=1/);
  assert.equal(shut.code, 1);
  // Any other local port is a test's own business: nothing listens on 1.
  const own = dial("127.0.0.1 1", "0");
  assert.doesNotMatch(own.said, /test-net-guard/);
  assert.equal(own.code, 0);
});

test("the runner preloads the guard, and puts every file that opens one in the serial pass", async () => {
  const runner = fs.readFileSync(path.join(PKG, "run-tests.mjs"), "utf8");
  assert.match(runner, /process\.env\.NODE_OPTIONS = [^\n]*--require \$\{JSON\.stringify\(guard\)\}/);
  assert.ok(runner.indexOf("process.env.NODE_OPTIONS =") < runner.indexOf("runPass(["), "before the first pass");
  const { isCloneClass } = (await import(pathToFileURL(path.join(PKG, "clone-class.mjs")).href)) as { isCloneClass: (t: string) => boolean };
  assert.equal(isCloneClass('import { openClone } from "../../__tests__/lib/clone-db";'), true);
  assert.equal(isCloneClass('import { cloneDsn } from "./lib/clone-db";'), true);
  assert.equal(isCloneClass('import { noDatabase } from "../lib/no-database";'), false);
});
