/**
 * cc-549 (FIX-1469) — the release of LittleSis's name-made ties, and its way back.
 *
 * Pure: the file is whole or refused, never overwritten, and holds each row as the
 * database printed it; the scripts' flags and host.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), inside one BEGIN … ROLLBACK, over rows this file
 * makes under a source and two keys of its own, so the clone's LittleSis rows and
 * its switch are neither read nor touched.
 *
 * Runs via:  tsx --test src/pipelines/littlesis/release.test.ts
 */

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Client } from "pg";
import { openClone } from "../../__tests__/lib/clone-db";
import { parseArgs, target } from "../../scripts/remediate-littlesis-ties";
import { LITTLESIS, readKept, readUndo, release, restore, standing, writeUndo, type Kept, type Scope } from "./release";

/** A folder of the case's own, gone when the case ends. */
function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "ls-release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const KEPT: Kept = { tie: ['{"n": 12345678901234567890, "x": 1.50}', '{"a": "tab\\tand\\nline"}'], relationship: ['{"id": 1}'], official: [], state: ["{}"] };

test("the file: each row to the byte, and none overwritten", (t) => {
  const dir = folder(t), at = new Date("2027-01-02T03:04:05.678Z");
  const file = writeUndo(dir, "127.0.0.1", "littlesis", KEPT, at);
  assert.equal(file, join(dir, "127.0.0.1.20270102T030405Z.undo.gz"));
  const { head, kept } = readUndo(file);
  assert.deepEqual(kept, KEPT);
  assert.deepEqual([head.host, head.source, head.run, head.counts], ["127.0.0.1", "littlesis", at.toISOString(), { tie: 2, relationship: 1, official: 0, state: 1 }]);
  assert.throws(() => writeUndo(dir, "127.0.0.1", "littlesis", KEPT, at), /EEXIST/);
});

test("a file cut short, short of a row, or of something else is no way back", (t) => {
  const dir = folder(t), file = writeUndo(dir, "h", "littlesis", KEPT);
  const text = gunzipSync(readFileSync(file)).toString("utf8");
  const as = (s: string): string => { const f = join(dir, "other.gz"); writeFileSync(f, gzipSync(s)); return f; };
  assert.throws(() => readUndo(as(text.replace(/end\n$/, ""))), /cut short/);
  assert.throws(() => readUndo(as(text.replace(/relationship\t.*\n/, ""))), /holds 0 of 1 relationship rows/);
  assert.throws(() => readUndo(as(text.replace("littlesis-ties", "usaspending"))), /is not a LittleSis release's file/);
  const half = join(dir, "half.gz");
  writeFileSync(half, readFileSync(file).subarray(0, 60));
  assert.throws(() => readUndo(half));
});

test("the scripts: two flags, an unknown one is an error, and the host is the one pg would dial", () => {
  assert.deepEqual(parseArgs([]), { apply: false, allowProd: false, files: [] });
  assert.deepEqual(parseArgs(["--", "f.gz", "--apply", "--allow-prod"]), { apply: true, allowProd: true, files: ["f.gz"] });
  for (const a of ["--aply", "--force", "--dry-run"]) assert.throws(() => parseArgs([a]), /unknown argument/);
  assert.deepEqual(target("postgresql://u:p@127.0.0.1:54322/postgres"), { host: "127.0.0.1", local: true });
  assert.deepEqual(target("postgresql://u:p@127.0.0.1/postgres?host=db.example.com"), { host: "db.example.com", local: false });
  assert.deepEqual([LITTLESIS.source, LITTLESIS.stateKey, LITTLESIS.switchKey, LITTLESIS.minTies, LITTLESIS.maxTies], ["littlesis", "littlesis_state", "littlesis_ids_apply", 35000, 45000]);
});

// ── Over the clone ──────────────────────────────────────────────────────────

const SCOPE: Scope = { source: "zz_release_test", stateKey: "zz_release_test_state", switchKey: "zz_release_test_apply", minTies: 4, maxTies: 4 };
const id = (n: number): string => `00000000-0000-4000-8000-00000550${String(n).padStart(4, "0")}`;
const SEEN = "2026-05-01T01:02:03.456789+00:00";
const url = (n: number): string => `https://littlesis.org/entities/${n}`;

/** Every row of the test's, each column, but for an official's updated_at. */
async function all(c: Client): Promise<unknown> {
  return (await c.query(
    `SELECT jsonb_build_object(
       'ties', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.source, r.external_id) FROM external_source_refs r WHERE r.source = $1 OR r.entity_id = ANY($2::uuid[])),
       'rels', (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.source, r.source_id) FROM external_relationships r WHERE r.source = $1 OR r.from_id = ANY($2::uuid[])),
       'officials', (SELECT jsonb_agg(to_jsonb(o) - 'updated_at' ORDER BY o.id) FROM officials o WHERE o.id = ANY($2::uuid[])),
       'state', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.key) FROM pipeline_state p WHERE p.key LIKE 'zz_release_test%')) AS a`,
    [SCOPE.source, [1, 2, 3, 4, 5].map(id)])).rows[0].a;
}

test("the release and its way back", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  /** Runs it where it has to fail, and says how. */
  const refused = async (run: () => Promise<unknown>): Promise<string> => {
    await c.query("SAVEPOINT r");
    try { await run(); return "it ran"; } catch (err) { return (err as Error).message; } finally { await c.query("ROLLBACK TO SAVEPOINT r"); }
  };
  const tie = (ls: number, type: string, on: string, metadata: object, source = SCOPE.source, seen = SEEN) => c.query(
    "INSERT INTO external_source_refs (source, external_id, entity_type, entity_id, source_url, last_seen_at, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7)", [source, String(ls), type, on, url(ls), seen, metadata]);
  const rel = (n: string, from: [string, string], to: [string, string], source = SCOPE.source) => c.query(
    `INSERT INTO external_relationships (source, source_id, from_type, from_id, to_type, to_id, connection_type, raw_category, match_confidence, amount_cents, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, 'member_of', '3', 'medium', 9007199254740993, '{"n": 1.50}')`, [source, n, ...from, ...to]);
  const source = async (n: number) => (await c.query("SELECT primary_source AS s, primary_source_url AS u FROM officials WHERE id = $1", [id(n)])).rows[0];
  try {
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    const place = (await c.query("SELECT id FROM jurisdictions LIMIT 1")).rows[0].id;
    for (const [n, ids, primary, ls] of [
      [1, { fec_candidate_id: "H0ZZ00001" }, SCOPE.source, 101],   // a candidate: the FEC is its source
      [2, { congress_gov: "Z000002" }, "congress_gov", 102],        // another source, and it stays
      [3, {}, SCOPE.source, 103],                                    // tied by an id
      [4, {}, SCOPE.source, 104],                                    // one tie of each kind, and the page names the one that goes
      [5, {}, SCOPE.source, 105],                                    // nothing else names it
    ] as const) {
      await c.query(`INSERT INTO officials (id, full_name, role_title, jurisdiction_id, source_ids, primary_source, primary_source_url, primary_source_last_seen_at)
                     VALUES ($1, 'Zz Test', 'Test', $2, $3, $4, $5, $6)`, [id(n), place, ids, primary, url(ls), SEEN]);
    }
    await tie(102, "official", id(2), { bioguide: true }, "congress_gov");
    for (const [ls, on] of [[101, 1], [102, 2], [104, 4], [105, 5]] as const) await tie(ls, "official", id(on), { confidence: "high" });
    await tie(103, "official", id(3), { confidence: "high", by: "bioguide" });
    await tie(106, "official", id(4), { confidence: "high", by: "fec" }, SCOPE.source, "2026-04-01T00:00:00Z");
    await tie(107, "financial_entity", id(9), { confidence: "medium" });
    await rel("r1", ["official", id(1)], ["financial_entity", id(9)]);
    await rel("r2", ["financial_entity", id(9)], ["official", id(3)]);
    await rel("r3", ["financial_entity", id(9)], ["financial_entity", id(8)]);
    await rel("zz-r4", ["official", id(1)], ["financial_entity", id(9)], "zz_other_source");
    await c.query("INSERT INTO pipeline_state (key, value, updated_at) VALUES ($1, '{\"entities_sha\": \"abc\"}', $2)", [SCOPE.stateKey, SEEN]);
    const before = await all(c);

    assert.match(await refused(() => readKept(c, { ...SCOPE, minTies: 5, maxTies: 9 })), /^4 ties to an official carry no metadata\.by, and the release takes 5 to 9/);
    assert.match(await refused(() => readKept(c, { ...SCOPE, minTies: 1, maxTies: 3 })), /the release takes 1 to 3/);
    assert.deepEqual(await all(c), before);

    // What is kept goes through the file, as it does in the script.
    const kept = readUndo(writeUndo(folder(t), "127.0.0.1", SCOPE.source, await readKept(c, SCOPE))).kept;
    assert.deepEqual(Object.values(kept).map((r) => r.length), [4, 2, 4, 1]);
    // A file that lacks a row the release would delete stops it.
    assert.match(await refused(() => release(c, { ...kept, tie: kept.tie.slice(1) }, SCOPE)), /^4 tie rows deleted, and the file keeps 3/);

    const done = await release(c, kept, SCOPE);
    assert.deepEqual(done, { ties: 4, officialsLetGo: 4, relationships: 2, sources: { ...done.sources } });
    assert.deepEqual(done.sources, { [SCOPE.source]: 2, fec: 1, none: 1 });
    assert.deepEqual([await source(1), await source(2), await source(3), await source(4), await source(5)], [
      { s: "fec", u: "https://www.fec.gov/data/candidate/H0ZZ00001/" }, { s: "congress_gov", u: url(102) }, { s: SCOPE.source, u: url(103) }, { s: SCOPE.source, u: url(106) }, { s: null, u: null }]);
    const left = await all(c) as { ties: { source: string; external_id: string }[]; rels: { source_id: string }[]; state: { key: string; value: unknown }[] };
    assert.deepEqual(left.ties.map((r) => `${r.source === SCOPE.source ? "" : r.source}${r.external_id}`).sort(), ["103", "106", "107", "congress_gov102"]);
    assert.deepEqual(left.rels.map((r) => r.source_id), ["zz-r4", "r3"]);
    assert.deepEqual(left.state.map((r) => [r.key, r.value]), [[SCOPE.switchKey, { enabled: true }]]);

    // A second release refuses, whatever the switch says.
    assert.match(await refused(() => readKept(c, SCOPE)), /zz_release_test_apply is there already .*Nothing was written/);
    assert.match(await refused(async () => { await c.query("UPDATE pipeline_state SET value = '{\"enabled\": false}' WHERE key = $1", [SCOPE.switchKey]); await readKept(c, SCOPE); }), /is there already/);

    assert.deepEqual(await standing(c, kept), {
      tie: { asKept: 0, changed: 0, absent: 4 }, relationship: { asKept: 0, changed: 0, absent: 2 }, official: { asKept: 1, changed: 3, absent: 0 }, state: { asKept: 0, changed: 0, absent: 1 } });
    await restore(c, kept, SCOPE);
    assert.deepEqual(await all(c), before, "the way back leaves every row as it was");
    await restore(c, kept, SCOPE);
    assert.deepEqual(await all(c), before, "and a second one changes nothing");

    // After an import: a kept row still ends as it was, and what the import wrote under other keys stays.
    await release(c, kept, SCOPE);
    await tie(101, "financial_entity", id(8), { confidence: "hop1" });
    await rel("r1", ["financial_entity", id(8)], ["financial_entity", id(9)]);
    await rel("r5", ["financial_entity", id(8)], ["financial_entity", id(7)]);
    await c.query("INSERT INTO pipeline_state (key, value) VALUES ($1, '{\"entities_sha\": \"def\"}')", [SCOPE.stateKey]);
    await restore(c, kept, SCOPE);
    const after = await all(c) as { rels: { source_id: string }[] };
    assert.deepEqual({ ...after, rels: after.rels.filter((r) => r.source_id !== "r5") }, before);
    assert.equal(after.rels.length, (before as typeof after).rels.length + 1);
  } finally {
    await c.query("ROLLBACK").catch(() => undefined);
    await c.end();
  }
});
