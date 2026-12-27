/**
 * FIX-1477 (cc-347), FIX-1577 (cc-511) — the three SQL readers carry W1 in their
 * bodies, tied to the one switch.
 *
 * FIX-1470 withheld LittleSis edges that touch an official from every PostgREST
 * read; find_entity_path (pathfinder, snapshot) and get_group_connections (the
 * sunburst's group read) are SQL bodies, so 20261201000000 put W1's SQL twin in
 * each edge read. packages/db/src/withheld-edges.ts exports that text as
 * WITHHELD_EDGE_SQL_PREDICATE. official_is_content_bearing (a page's noindex, the
 * sitemap's officials) is the third, since 20261227004000.
 *
 * Text (always): the migration carries the predicate on find_entity_path's four
 * expansions and in get_group_connections' WHERE before its LIMIT; the revert
 * file carries the old bodies without it.
 *
 * Clone (CIVITICS_CLONE_TESTS=1): while WITHHOLD_OFFICIAL_EXTERNAL_EDGES is true
 * the LIVE bodies contain the predicate, and when it is false they must not —
 * so FIX-1471 (show the edges again) fails here until
 * scripts/fix1477-revert-withheld-edges-sql.sql and
 * scripts/fix1577-revert-content-bearing.sql are on the database. Then the
 * behaviour: find_entity_path(Rep. Jimmy Panetta, Central Intelligence Agency, 1)
 * returns no row, the non-official external pair SMITH, LANTY L -> Wachovia
 * Corporation (edge 59bdbed4…) still returns its one-hop path, and
 * get_group_connections for Panetta returns none of his withheld edges.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Client } from "pg";
import {
  WITHHOLD_OFFICIAL_EXTERNAL_EDGES,
  WITHHELD_EDGE_SQL_PREDICATE,
  WITHHELD_EVIDENCE_SOURCE,
} from "@civitics/db";
import { body, read, stripComments } from "./lib/migration-text";
import { cloneDsn } from "./lib/clone-db";

const REPO = path.join(__dirname, "..", "..", "..", "..");
const MIGRATION = path.join(REPO, "supabase", "migrations", "20261201000000_fix1477_withheld_edges_sql_readers.sql");
const REVERT = path.join(REPO, "scripts", "fix1477-revert-withheld-edges-sql.sql");
const CB_MIGRATION = path.join(REPO, "supabase", "migrations", "20261227004000_fix1577_content_bearing_without_withheld_edges.sql");
const CB_REVERT = path.join(REPO, "scripts", "fix1577-revert-content-bearing.sql");
const CB_SIG = "CREATE OR REPLACE FUNCTION public.official_is_content_bearing(";
const FEP_SIG = "CREATE OR REPLACE FUNCTION public.find_entity_path(";
const GGC_SIG = "CREATE OR REPLACE FUNCTION public.get_group_connections(";
const LOCAL_DSN = cloneDsn();
const LANTY_EDGE = "59bdbed4-1140-4971-a851-df0a870c9a94";

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
/** Occurrences of the predicate in a body, whitespace-normalised, comments ignored. */
const count = (src: string) => squash(stripComments(src)).split(squash(WITHHELD_EDGE_SQL_PREDICATE)).length - 1;

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

test("the predicate is W1: the evidence_source the JS twin withholds, either end an official", () => {
  assert.ok(WITHHELD_EDGE_SQL_PREDICATE.includes(`ec.evidence_source = '${WITHHELD_EVIDENCE_SOURCE}'`));
  assert.ok(WITHHELD_EDGE_SQL_PREDICATE.includes("ec.from_type = 'official' OR ec.to_type = 'official'"));
  assert.ok(WITHHELD_EDGE_SQL_PREDICATE.startsWith("NOT ("));
});

test("migration: find_entity_path carries it on all four expansions, get_group_connections before its LIMIT", () => {
  const src = read(MIGRATION);
  const fep = body(src, FEP_SIG);
  assert.equal(count(fep), 4, "find_entity_path: one predicate per expansion");
  assert.equal((fep.match(/JOIN public\.entity_connections ec ON/g) ?? []).length, 4, "four expansions");
  const ggc = body(src, GGC_SIG);
  assert.equal(count(ggc), 1);
  const flat = squash(stripComments(ggc));
  assert.ok(flat.indexOf(squash(WITHHELD_EDGE_SQL_PREDICATE)) < flat.indexOf("ORDER BY"), "the cut sits before ORDER BY / LIMIT");
});

test("revert: the old bodies, without the predicate", () => {
  const src = read(REVERT);
  assert.equal(count(body(src, FEP_SIG)), 0);
  assert.equal(count(body(src, GGC_SIG)), 0);
  assert.ok(src.includes("FIX-1471"), "the revert's header names FIX-1471");
});

test("official_is_content_bearing: the migration carries it once, its revert does not and names FIX-1471", () => {
  assert.equal(count(body(read(CB_MIGRATION), CB_SIG)), 1);
  const revert = read(CB_REVERT);
  assert.equal(count(body(revert, CB_SIG)), 0);
  assert.ok(revert.includes("FIX-1471") && revert.includes("fix1477-revert-withheld-edges-sql.sql"), "the revert's header names FIX-1471 and the other revert");
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  try {
    await c.connect();
    return c;
  } catch {
    t.skip("local Docker DB unreachable");
    return null;
  }
}

test("clone: the live bodies agree with WITHHOLD_OFFICIAL_EXTERNAL_EDGES", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    const src = async (regproc: string) =>
      (await c.query<{ s: string }>(`SELECT prosrc AS s FROM pg_proc WHERE oid = '${regproc}'::regprocedure`)).rows[0]!.s;
    const fep = count(await src("public.find_entity_path(uuid,uuid,integer)"));
    const ggc = count(await src("public.get_group_connections(uuid[],integer)"));
    const cb = count(await src("public.official_is_content_bearing(uuid)"));
    if (WITHHOLD_OFFICIAL_EXTERNAL_EDGES) {
      assert.equal(fep, 4, "the switch withholds, so find_entity_path's four expansions must carry the cut");
      assert.equal(ggc, 1, "the switch withholds, so get_group_connections must carry the cut");
      assert.equal(cb, 1, "the switch withholds, so official_is_content_bearing must not count a withheld edge");
    } else {
      assert.equal(fep, 0, "the switch shows the edges: push scripts/fix1477-revert-withheld-edges-sql.sql");
      assert.equal(ggc, 0, "the switch shows the edges: push scripts/fix1477-revert-withheld-edges-sql.sql");
      assert.equal(cb, 0, "the switch shows the edges: push scripts/fix1577-revert-content-bearing.sql");
    }
  } finally {
    await c.end();
  }
});

test("clone: Panetta -> CIA has no one-hop path; SMITH, LANTY L -> Wachovia still does", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    if (!WITHHOLD_OFFICIAL_EXTERNAL_EDGES) { t.skip("the switch shows the edges"); return; }
    const pan = (await c.query<{ id: string }>(
      `SELECT id::text FROM public.officials WHERE source_ids->>'congress_gov' = 'P000613'`)).rows[0]?.id;
    const cia = (await c.query<{ id: string }>(
      `SELECT ec.to_id::text AS id FROM public.entity_connections ec
         JOIN public.financial_entities fe ON fe.id = ec.to_id
        WHERE ec.from_id = $1 AND fe.display_name = 'Central Intelligence Agency'
          AND ec.evidence_source = 'external_relationships' LIMIT 1`, [pan])).rows[0]?.id;
    if (!pan || !cia) { t.skip("the clone holds no Panetta -> CIA external edge"); return; }
    const rows = (await c.query(`SELECT * FROM public.find_entity_path($1, $2, 1)`, [pan, cia])).rows;
    assert.deepEqual(rows, [], "the withheld appointment edge is not a path");

    const lanty = (await c.query<{ a: string; b: string }>(
      `SELECT from_id::text AS a, to_id::text AS b FROM public.entity_connections WHERE id = $1`, [LANTY_EDGE])).rows[0];
    if (!lanty) { t.skip("the clone holds no 59bdbed4… edge"); return; }
    const kept = (await c.query<{ hop: number; connection_type: string | null }>(
      `SELECT hop, connection_type FROM public.find_entity_path($1, $2, 1) ORDER BY hop`, [lanty.a, lanty.b])).rows;
    assert.equal(kept.length, 2, "a one-hop path is two rows");
    assert.equal(kept[1]!.connection_type, "appointment");
  } finally {
    await c.end();
  }
});

test("clone: get_group_connections returns none of Panetta's withheld edges, and every edge it keeps", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    if (!WITHHOLD_OFFICIAL_EXTERNAL_EDGES) { t.skip("the switch shows the edges"); return; }
    const pan = (await c.query<{ id: string }>(
      `SELECT id::text FROM public.officials WHERE source_ids->>'congress_gov' = 'P000613'`)).rows[0]?.id;
    if (!pan) { t.skip("no Panetta row on the clone"); return; }
    const withheld = (await c.query<{ k: string }>(
      `SELECT ec.to_id::text || '|' || ec.connection_type AS k FROM public.entity_connections ec
        WHERE ec.from_id = $1 AND ec.evidence_source = 'external_relationships'
          AND (ec.from_type = 'official' OR ec.to_type = 'official')`, [pan])).rows.map((r) => r.k);
    if (withheld.length === 0) { t.skip("Panetta has no withheld edge on the clone"); return; }
    const keptN = Number((await c.query<{ n: string }>(
      `SELECT count(*) AS n FROM public.entity_connections ec WHERE ec.from_id = $1
          AND NOT (ec.evidence_source = 'external_relationships' AND (ec.from_type = 'official' OR ec.to_type = 'official'))`,
      [pan])).rows[0]!.n);
    const got = (await c.query<{ k: string }>(
      `SELECT to_id::text || '|' || connection_type AS k FROM public.get_group_connections(ARRAY[$1]::uuid[], $2)`,
      [pan, keptN + withheld.length + 10])).rows.map((r) => r.k);
    const set = new Set(got);
    assert.deepEqual(withheld.filter((k) => set.has(k)), [], "a withheld edge came back");
    assert.equal(got.length, keptN, "the group read returns every edge W1 keeps");
  } finally {
    await c.end();
  }
});
