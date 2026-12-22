/**
 * FIX-1211 — rebuild_ec_donation_edges_for_donors(uuid[]).
 *
 * Runs via:  tsx --test src/__tests__/ec-donation-edges-for-donors.test.ts
 *
 * (v) Drift, against the migration TEXT — no database, so it runs in CI. The
 *     function's two aggregations are a COPY of rebuild_ec_donations_incr_window
 *     with only the predicate changed. If either side's strength expression,
 *     relationship_type list, evidence cap or column list moves, this goes red
 *     rather than letting a scoped repair write a different edge than the crawl
 *     would.
 *     FIX-1504 (cc-445 H3): each side is its function's NEWEST definer under
 *     supabase/migrations/, found by scanning, not a named file (until cc-445 the
 *     window was 20260819030000_fix1069's, which FIX-1441's 20261122000000
 *     replaced, so the check guarded a body prod no longer ran). A tripwire names
 *     both files: a later definer turns it red until someone re-reads this check.
 *     H4: per arm, the agg CTE (predicate lines aside), the INSERT's column list
 *     and its SELECT from agg; the INSERT's target aside (the window builds a temp
 *     set and merges; the repair deletes its donors' edges and inserts).
 *     Pointed at FIX-1441's body, FIX-1211's repair differed in the evidence
 *     order alone: D5's `, fr.id` tie-break, on both arms. FIX-1525 is that
 *     catch-up: held by cc-445, a migration since cc-451 (…_fix1525_1_…) and the
 *     repair's newest definer. The cases compare it with the window, pin the two
 *     lines it moved in 20261003020000's body, and check that it is the one
 *     FIX-1525 migration and supabase/held/ holds no copy.
 *
 * (i) Behavioural, against the local prod-clone, inside one transaction that is
 *     ROLLED BACK — the function does not COMMIT, so nothing persists. Synthetic
 *     donors (random uuids; FR has no FK), so no real edge is touched. DOUBLY
 *     gated like the other heavy files: skips when the local DB is unreachable,
 *     and requires CIVITICS_DB_HEAVY_TESTS=1 (FIX-1263). Every (i) case holds
 *     the entity_connections_rebuild advisory key — the holder case at session
 *     level, the rolled-back cases as the function's transaction-level lock
 *     until ROLLBACK (the drain case for ~25 s) — and prod_session_state()
 *     counts any backend's writer key, so a concurrent file's claim test
 *     (src/lib/prod-session.test.ts) is refused. The heavy run serialises
 *     files (run-tests.mjs, --test-concurrency=1), so they never overlap there.
 *     cc-445 H8, cc-451: the FIX-1525 cases re-apply its migration inside that
 *     transaction, on a clone that already holds it; the old body, where a case
 *     needs it, comes from the revert.
 *
 * The wrong-but-green line (rule 105): after the donation row is deleted the
 *     edge still reads 215399 / 2 — the pre-FIX-1211 state, which no writer
 *     repairs — and the test asserts that BEFORE calling the function.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Client } from "pg";

import { drainFrRewrite } from "../lib/fr-rewrite-drain";
import { header, read, stripComments } from "./lib/migration-text";

const ROOT = path.join(__dirname, "..", "..", "..", "..");
const MIGRATIONS = path.join(ROOT, "supabase", "migrations");

const LOCAL_DSN =
  process.env["SUPABASE_DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const HEAVY = process.env["CIVITICS_DB_HEAVY_TESTS"] === "1";

const REPAIR_SIG = "FUNCTION public.rebuild_ec_donation_edges_for_donors(p_from_ids uuid[])";
const WINDOW_SIG = "FUNCTION public.rebuild_ec_donations_incr_window(";

/** FIX-1525 (cc-445 H6): the repair's catch-up; a migration since cc-451, found by its suffix. */
const NEW_FIX = "FIX-1525";
const NEW_SUFFIX = "_fix1525_1_ec_donation_edges_for_donors_tie_break.sql";
const OLD_FILE = "20261003020000_fix1211_scoped_donation_edge_rebuild.sql";
const REVERT_PATH = path.join(ROOT, "scripts", "fix1525-revert-ec-donation-edges-tie-break.sql");
/** md5(prosrc): 20261003020000's body, and FIX-1525's (the clone since cc-451). */
const OLD_MD5 = "0b1f9fe9aea5e0eb35267d2e40191b44";
const NEW_MD5 = "1f93285596dd4a36b59236fdec20ff14";

const OLD_ORDER_LINE = "      (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST))[1:100] AS evidence_ids";
const NEW_ORDER_LINE = "      (ARRAY_AGG(fr.id ORDER BY fr.occurred_at DESC NULLS LAST, fr.id))[1:100] AS evidence_ids";

function body(src: string, sig: string): string {
  const i = src.indexOf(sig);
  assert.notEqual(i, -1, `${sig} not found`);
  // fix1069 quotes its body with $$, the newer files with $function$.
  const m = src.slice(i).match(/AS (\$(?:function)?\$)([\s\S]*?)\1/);
  assert.ok(m, "no dollar-quoted body");
  return m[2]!;
}

/** H3: the newest file under supabase/migrations/ that creates `name`, comments aside. */
function newestDefiner(name: string): string {
  const re = new RegExp(`CREATE (?:OR REPLACE )?FUNCTION public\\.${name}\\(`);
  const hits = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()
    .filter((f) => re.test(stripComments(read(path.join(MIGRATIONS, f)))));
  assert.ok(hits.length > 0, `no migration creates ${name}`);
  return hits[hits.length - 1]!;
}

const REPAIR_FILE = newestDefiner("rebuild_ec_donation_edges_for_donors");
const WINDOW_FILE = newestDefiner("rebuild_ec_donations_incr_window");
const REPAIR_SRC = read(path.join(MIGRATIONS, REPAIR_FILE));
const OLD_SRC = read(path.join(MIGRATIONS, OLD_FILE));
const REVERT_SRC = read(REVERT_PATH);
/** The repair as the migrations leave it (FIX-1525's), as 20261003020000 wrote it, and the window. */
const LIVE = body(REPAIR_SRC, REPAIR_SIG);
const OLD = body(OLD_SRC, REPAIR_SIG);
const WINDOW = body(read(path.join(MIGRATIONS, WINDOW_FILE)), WINDOW_SIG);

/** Drop the predicate lines — the one place the copy is allowed to differ. */
function normalised(block: string): string {
  return block
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .filter(
      (l) =>
        // incr_window's windowed dirty-set join
        !l.startsWith("INNER JOIN public.ec_donations_incr_dirty d") &&
        !l.startsWith("ON d.from_type = fr.from_type AND d.from_id = fr.from_id") &&
        !l.startsWith("AND d.from_id >= p_lo") &&
        !l.startsWith("AND (p_hi IS NULL OR d.from_id < p_hi)") &&
        // FIX-1211's donor list
        l !== "AND fr.from_type = 'financial_entity'" &&
        l !== "AND fr.from_id = ANY (p_from_ids)",
    )
    .join("\n");
}

/**
 * H4: one arm — the `WITH agg AS ( … )` CTE, the INSERT's column list and its SELECT
 * from agg, the INSERT's target aside (the window inserts into its temp set, the
 * repair into entity_connections through an `inserted` CTE).
 */
const ARM = /WITH agg AS \(\n([\s\S]*?)\n\s*\)(?:, inserted AS \(\n)?\s*INSERT INTO \S+ \(\n([\s\S]*?)\n\s*\)\n\s*SELECT\n([\s\S]*?)\n\s*FROM agg a/g;
type Arm = { agg: string; cols: string; sel: string };
const arms = (b: string): Arm[] =>
  [...b.matchAll(ARM)].map((m) => ({ agg: normalised(m[1]!), cols: normalised(m[2]!), sel: normalised(m[3]!) }));

/** Lines of `b` not in `a` and of `a` not in `b`, as multisets. */
function lineDiff(a: string, b: string): { removed: string[]; added: string[] } {
  const count = (s: string) => {
    const m = new Map<string, number>();
    for (const l of s.split("\n")) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  };
  const ca = count(a), cb = count(b);
  const removed: string[] = [], added: string[] = [];
  for (const [l, n] of ca) for (let i = 0; i < n - (cb.get(l) ?? 0); i++) removed.push(l);
  for (const [l, n] of cb) for (let i = 0; i < n - (ca.get(l) ?? 0); i++) added.push(l);
  return { removed, added };
}

const md5 = (s: string) => crypto.createHash("md5").update(s, "utf8").digest("hex");

// ---------------------------------------------------------------------------
// (v) drift
// ---------------------------------------------------------------------------

test("(v) H3 tripwire: the newest definers are FIX-1441's window and FIX-1525's repair", () => {
  assert.equal(WINDOW_FILE, "20261122000000_fix1441_ec_donations_incr_window_merge.sql",
    "a later file defines the window: re-read this check against it");
  assert.ok(REPAIR_FILE.endsWith(NEW_SUFFIX), `a later file defines the repair (${REPAIR_FILE}): re-read this check against it`);
});

test("(v) the repair's two arms are the window's, predicate and INSERT target aside", () => {
  const a = arms(LIVE);
  const b = arms(WINDOW);
  assert.equal(a.length, 2, "expected the donation and the opposition arm");
  assert.equal(b.length, 2, "rebuild_ec_donations_incr_window changed shape");
  for (const [i, name] of ["donation", "opposition"].entries()) {
    assert.equal(a[i]!.agg, b[i]!.agg, `${name} arm's agg drifted from the crawl's`);
    assert.equal(a[i]!.cols, b[i]!.cols, `${name} arm's column list drifted from the crawl's`);
    assert.equal(a[i]!.sel, b[i]!.sel, `${name} arm's edge row drifted from the crawl's`);
  }
});

test("(v) FIX-1525's body differs from 20261003020000's in exactly the two ORDER BYs; header and grants equal", () => {
  assert.equal(md5(OLD), OLD_MD5);
  assert.equal(md5(LIVE), NEW_MD5);
  assert.deepEqual(lineDiff(OLD, LIVE), { removed: [OLD_ORDER_LINE, OLD_ORDER_LINE], added: [NEW_ORDER_LINE, NEW_ORDER_LINE] });
  assert.equal(header(REPAIR_SRC, REPAIR_SIG), header(OLD_SRC, REPAIR_SIG), "signature, RETURNS, LANGUAGE, SECURITY DEFINER, SET search_path");
  for (const g of [
    "REVOKE ALL ON FUNCTION public.rebuild_ec_donation_edges_for_donors(uuid[]) FROM PUBLIC, anon, authenticated;",
    "GRANT EXECUTE ON FUNCTION public.rebuild_ec_donation_edges_for_donors(uuid[]) TO service_role;",
  ]) {
    assert.ok(OLD_SRC.includes(g) && REPAIR_SRC.includes(g), g);
  }
  // The guard admits both bodies; the read-back wants the new one.
  assert.ok(REPAIR_SRC.includes(`IF v_md5 IS DISTINCT FROM '${OLD_MD5}' AND v_md5 IS DISTINCT FROM '${NEW_MD5}' THEN`));
  assert.ok(REPAIR_SRC.includes(`IF v_md5 IS DISTINCT FROM '${NEW_MD5}'\n`));
  // No SET but the function's own search_path (its CREATE, header compared above), and no transaction of its own.
  const outside = stripComments(REPAIR_SRC).replace(/CREATE OR REPLACE FUNCTION[\s\S]*?\$function\$;/g, "");
  assert.doesNotMatch(outside, /^\s*(SET|RESET|BEGIN;|COMMIT;)/m);
});

test("(v) FIX-1525's file is a migration and the only one that is FIX-1525's; its header says so; supabase/held/ holds no copy (cc-451)", () => {
  const all = fs.readdirSync(MIGRATIONS);
  assert.deepEqual(all.filter((f) => /fix1525/i.test(f)), [REPAIR_FILE], "exactly one migration file is FIX-1525's");
  // FIX-1458's file, pushed with it, names it once in its header.
  assert.deepEqual(all.filter((f) => read(path.join(MIGRATIONS, f)).includes(NEW_FIX) && !/_fix1458_1_/.test(f)), [REPAIR_FILE]);
  assert.match(REPAIR_SRC, /^-- A MIGRATION\. Built and held by cc-445 in supabase\/held\/; cc-451 moved it here$/m);
  assert.doesNotMatch(REPAIR_SRC, /NOT A MIGRATION YET/);
  const held = path.join(ROOT, "supabase", "held");
  assert.deepEqual(fs.existsSync(held) ? fs.readdirSync(held).filter((f) => /fix1525/i.test(f)) : [], [], "supabase/held/ holds no FIX-1525 file");
});

test("(v) the strength expression, the relationship_type lists and the window's evidence cap, on both bodies", () => {
  const strength = /LEAST\(0\.999, GREATEST\(0\.001,\s+LOG\(10, GREATEST\(a\.total_cents \/ 100\.0, 1\.0\)\) \/ 8\.0\s+\)\)::numeric\(4,3\)/g;
  const cap = /\(ARRAY_AGG\(fr\.id ORDER BY fr\.occurred_at DESC NULLS LAST, fr\.id\)\)\[1:100\]/g;
  for (const [name, src] of [["repair", LIVE], ["window", WINDOW]] as const) {
    assert.equal((src.match(strength) ?? []).length, 2, `${name}: strength`);
    assert.equal((src.match(cap) ?? []).length, 2, `${name}: the window's evidence cap`);
    assert.match(src, /WHERE fr\.relationship_type IN \('donation', 'ie_support'\)/);
    assert.match(src, /WHERE fr\.relationship_type = 'ie_oppose'/);
  }
});

test("(v) the lock is the crawl's key, transaction-scoped, 55P03 when held; the delete scope and the grants (both bodies)", () => {
  for (const [b, src] of [[OLD, OLD_SRC], [LIVE, REPAIR_SRC]] as const) {
    assert.match(b, /pg_try_advisory_xact_lock\(hashtext\('entity_connections_rebuild'\)::bigint\)/);
    assert.match(b, /ERRCODE = '55P03'/);
    // The delete is scoped by donor AND by the derived classes it rebuilds.
    assert.match(b, /ec\.from_id = ANY \(p_from_ids\)/);
    assert.match(b, /ec\.connection_type IN \('donation', 'opposition'\)/);
    assert.match(b, /ec\.evidence_source = 'financial_relationships'/);
    // No watermark moves: it is a repair of named donors, not a crawl window.
    assert.doesNotMatch(b, /pipeline_state/);
    assert.match(src, /REVOKE ALL ON FUNCTION public\.rebuild_ec_donation_edges_for_donors\(uuid\[\]\) FROM PUBLIC, anon, authenticated;/);
    assert.match(src, /GRANT EXECUTE ON FUNCTION public\.rebuild_ec_donation_edges_for_donors\(uuid\[\]\) TO service_role;/);
  }
});

test("(v) the revert is 20261003020000's body byte for byte, header too, guarded both ways, and drops nothing", () => {
  assert.equal(body(REVERT_SRC, REPAIR_SIG), OLD);
  assert.equal(header(REVERT_SRC, REPAIR_SIG), header(OLD_SRC, REPAIR_SIG));
  assert.ok(REVERT_SRC.includes(`IF v_md5 IS DISTINCT FROM '${NEW_MD5}' AND v_md5 IS DISTINCT FROM '${OLD_MD5}' THEN`));
  assert.ok(REVERT_SRC.includes(`IF v_md5 IS DISTINCT FROM '${OLD_MD5}'\n`));
  assert.doesNotMatch(stripComments(REVERT_SRC).replace(/AS \$function\$[\s\S]*?\$function\$;/g, ""), /\bDROP\b/i);
  assert.match(REVERT_SRC, /It DROPS NOTHING/);
});

// ---------------------------------------------------------------------------
// (i) behavioural, local clone, rolled back
// ---------------------------------------------------------------------------

async function connect(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (!HEAVY) {
    t.skip("set CIVITICS_DB_HEAVY_TESTS=1 to run against the local clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 3000 });
  try {
    await c.connect();
  } catch {
    t.skip("local Docker Postgres not reachable");
    return null;
  }
  const f = await c.query(
    `SELECT 1 FROM pg_proc WHERE proname = 'rebuild_ec_donation_edges_for_donors'`);
  if (f.rowCount === 0) {
    await c.end();
    t.skip("20261003020000 not applied locally");
    return null;
  }
  return c;
}

type Edge = { id: string; connection_type: string; amount_cents: string; evidence_count: number; strength: string; evidence_ids: string[] };

async function edges(c: Client, donor: string): Promise<Edge[]> {
  const r = await c.query<Edge>(
    `SELECT id, connection_type::text, amount_cents::text, evidence_count, strength::text, evidence_ids::text[]
       FROM public.entity_connections
      WHERE from_type = 'financial_entity' AND from_id = $1 ORDER BY connection_type`,
    [donor],
  );
  return r.rows;
}

async function fr(c: Client, rt: string, donor: string, official: string, cents: number): Promise<string> {
  const r = await c.query<{ id: string }>(
    `INSERT INTO public.financial_relationships
       (relationship_type, from_type, from_id, to_type, to_id, amount_cents, occurred_at, metadata)
     VALUES ($1::public.financial_relationship_type, 'financial_entity', $2, 'official', $3, $4, '2026-04-30', '{"source":"fix1211-test"}')
     RETURNING id`,
    [rt, donor, official, cents],
  );
  return r.rows[0]!.id;
}

async function call(c: Client, donors: string[] | null) {
  const r = await c.query<{ connection_type: string; edges_deleted: string; edges_inserted: string }>(
    `SELECT connection_type, edges_deleted::text, edges_inserted::text
       FROM public.rebuild_ec_donation_edges_for_donors($1::uuid[])`,
    [donors],
  );
  return Object.fromEntries(r.rows.map((x) => [x.connection_type, [Number(x.edges_deleted), Number(x.edges_inserted)]]));
}

async function liveMd5(c: Client): Promise<string> {
  return (await c.query<{ m: string }>(
    `SELECT md5(prosrc) AS m FROM pg_proc WHERE oid = 'public.rebuild_ec_donation_edges_for_donors(uuid[])'::regprocedure`)).rows[0]!.m;
}

/** cc-445 H8: apply a file inside the caller's transaction; its NOTICEs, in order. */
async function apply(c: Client, sql: string): Promise<string[]> {
  const notices: string[] = [];
  const on = (n: { message?: string }) => notices.push(n.message ?? "");
  c.on("notice", on);
  try {
    await c.query(sql);
  } finally {
    c.off("notice", on);
  }
  return notices;
}

/** The four fixtures (cc-445: one function, so the live body and the re-applied file each run them). */
async function fourFixtures(c: Client): Promise<void> {
  const ids = (await c.query<{ a: string; b: string; d: string; o: string }>(
    `SELECT gen_random_uuid()::text a, gen_random_uuid()::text b, gen_random_uuid()::text d, gen_random_uuid()::text o`,
  )).rows[0]!;

  // A — db99c5ef's shape: a $654 donation and a $1,499.99 ie_support.
  const don = await fr(c, "donation", ids.a, ids.o, 65400);
  const ie = await fr(c, "ie_support", ids.a, ids.o, 149999);
  assert.deepEqual(await call(c, [ids.a]), { donation: [0, 1], opposition: [0, 0] });
  const [seed] = await edges(c, ids.a);
  assert.equal(seed!.amount_cents, "215399");
  assert.equal(seed!.evidence_count, 2);
  assert.equal(seed!.strength, "0.417");

  // The deletion the FIX-1106 pac apply made. Nothing re-derives the edge.
  await c.query(`DELETE FROM public.financial_relationships WHERE id = $1`, [don]);
  const [stale] = await edges(c, ids.a);
  assert.equal(stale!.amount_cents, "215399", "the pre-FIX-1211 state: the deleted $654 is still counted");

  assert.deepEqual(await call(c, [ids.a]), { donation: [1, 1], opposition: [0, 0] });
  const after = await edges(c, ids.a);
  assert.equal(after.length, 1);
  assert.equal(after[0]!.connection_type, "donation");
  assert.equal(after[0]!.amount_cents, "149999");
  assert.equal(after[0]!.evidence_count, 1);
  assert.equal(after[0]!.strength, "0.397");
  assert.deepEqual(after[0]!.evidence_ids, [ie]);
  assert.notEqual(after[0]!.id, stale!.id, "DELETE + INSERT: the edge id changes");

  // B — only an ie_oppose row -> one 'opposition' edge, no donation edge.
  await fr(c, "ie_oppose", ids.b, ids.o, 50000);
  assert.deepEqual(await call(c, [ids.b]), { donation: [0, 0], opposition: [0, 1] });
  const opp = await edges(c, ids.b);
  assert.deepEqual(opp.map((e) => [e.connection_type, e.amount_cents]), [["opposition", "50000"]]);

  // D — an edge whose donor has no FR rows left: deleted, nothing re-derived.
  await c.query(
    `INSERT INTO public.entity_connections (from_type, from_id, to_type, to_id, connection_type, amount_cents,
                                            evidence_count, evidence_source, evidence_ids)
     VALUES ('financial_entity', $1, 'official', $2, 'donation', 1000, 1, 'financial_relationships',
             ARRAY[gen_random_uuid()])`,
    [ids.d, ids.o],
  );
  assert.deepEqual(await call(c, [ids.d]), { donation: [1, 0], opposition: [0, 0] });
  assert.equal((await edges(c, ids.d)).length, 0);

  // Empty and NULL lists are no-ops, not "every donor".
  assert.deepEqual(await call(c, []), { donation: [0, 0], opposition: [0, 0] });
  assert.deepEqual(await call(c, null), { donation: [0, 0], opposition: [0, 0] });
}

/**
 * `n` FR rows of one donor to one official on one date, inserted in DESCENDING id
 * order, so a sort that leaves ties alone returns them in the reverse of the
 * window's order.
 */
async function tied(c: Client, rt: string, donor: string, official: string, n: number, date: string): Promise<void> {
  await c.query(
    `INSERT INTO public.financial_relationships
       (id, relationship_type, from_type, from_id, to_type, to_id, amount_cents, occurred_at, metadata)
     SELECT g.u, $1::public.financial_relationship_type, 'financial_entity', $2, 'official', $3, 1000, $4::date,
            '{"source":"cc-445-test"}'
       FROM (SELECT gen_random_uuid() AS u FROM generate_series(1, $5::int)) g
      ORDER BY g.u DESC`,
    [rt, donor, official, date, n],
  );
}

/** The window's evidence expression over the donor's rows of one arm. */
async function expected(c: Client, donor: string, arm: "donation" | "opposition"): Promise<string[]> {
  const types = arm === "donation" ? "('donation', 'ie_support')" : "('ie_oppose')";
  return (await c.query<{ ids: string[] }>(
    `SELECT (ARRAY_AGG(id ORDER BY occurred_at DESC NULLS LAST, id))[1:100]::text[] AS ids
       FROM public.financial_relationships
      WHERE from_type = 'financial_entity' AND from_id = $1 AND relationship_type IN ${types}`,
    [donor],
  )).rows[0]!.ids;
}

test("(i) the four fixtures: partial, opposition-only, no rows, and the empty call", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    await fourFixtures(c);
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});

test("(i) a held EC rebuild lock raises 55P03", async (t) => {
  const c = await connect(t);
  if (!c) return;
  const holder = new Client({ connectionString: LOCAL_DSN });
  await holder.connect();
  try {
    const got = await holder.query<{ ok: boolean }>(
      `SELECT pg_try_advisory_lock(hashtext('entity_connections_rebuild')::bigint) AS ok`);
    if (!got.rows[0]!.ok) {
      t.skip("the local EC crawl holds the lock right now");
      return;
    }
    await assert.rejects(
      c.query(`SELECT * FROM public.rebuild_ec_donation_edges_for_donors(ARRAY[gen_random_uuid()])`),
      { code: "55P03" },
    );
  } finally {
    await holder.query(`SELECT pg_advisory_unlock(hashtext('entity_connections_rebuild')::bigint)`);
    await holder.end();
    await c.end();
  }
});

test("(i) the drain's call path repairs a partial edge end to end", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const ids = (await c.query<{ a: string; o: string }>(
      `SELECT gen_random_uuid()::text a, gen_random_uuid()::text o`)).rows[0]!;
    const don = await fr(c, "donation", ids.a, ids.o, 65400);
    const ie = await fr(c, "ie_support", ids.a, ids.o, 149999);
    await call(c, [ids.a]);
    await c.query(`DELETE FROM public.financial_relationships WHERE id = $1`, [don]);
    await c.query(`CREATE TEMP TABLE _fix1211_aff (id uuid) ON COMMIT DROP`);
    await c.query(`CREATE TEMP TABLE _fix1211_don (id uuid) ON COMMIT DROP`);

    const { ran } = await drainFrRewrite(
      c,
      { affectedTable: "_fix1211_aff", affectedIdColumn: "id", donorTable: "_fix1211_don", deletedFrRowIds: [don] },
      { prod: false, defer: true, printTable: false, ecLockRetryMs: 0 },
    );
    assert.deepEqual(ran, ["entity_connections delete stale money edges", "rebuild_ec_donation_edges_for_donors(partial)"]);
    const after = await edges(c, ids.a);
    assert.deepEqual(after.map((e) => [e.amount_cents, e.evidence_count, e.strength, e.evidence_ids]),
      [["149999", 1, "0.397", [ie]]]);
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});

test("(i) the clone runs FIX-1525's body; its file re-applied is the guard's no-op, and the four fixtures pass on it", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    assert.equal(await liveMd5(c), NEW_MD5, "the clone is behind or ahead of the migrations");
    const notices = await apply(c, REPAIR_SRC);
    assert.equal(await liveMd5(c), NEW_MD5);
    assert.deepEqual(notices, [
      `[fix1525] guard: rebuild_ec_donation_edges_for_donors is already this file's ${NEW_MD5}; the CREATE below writes the same body`,
      `[fix1525] read-back ok: rebuild_ec_donation_edges_for_donors md5(prosrc) ${OLD_MD5} -> ${NEW_MD5}`,
    ]);
    await fourFixtures(c);
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});

test("(i) on a tie, evidence_ids is the window's expression on both arms; over a hundred, the expression's hundred", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    const ids = (await c.query<{ a: string; b: string; o: string }>(
      `SELECT gen_random_uuid()::text a, gen_random_uuid()::text b, gen_random_uuid()::text o`)).rows[0]!;
    // Donor a: three donation rows and three ie_oppose rows, each set on one date.
    await tied(c, "donation", ids.a, ids.o, 3, "2026-04-30");
    await tied(c, "ie_oppose", ids.a, ids.o, 3, "2026-04-30");
    // Donor b: 105 donation rows to one official, 60 on 04-30 and 45 on 04-29, so the
    // hundredth row falls inside the 04-29 tie.
    await tied(c, "donation", ids.b, ids.o, 60, "2026-04-30");
    await tied(c, "donation", ids.b, ids.o, 45, "2026-04-29");
    const want = {
      don: await expected(c, ids.a, "donation"),
      opp: await expected(c, ids.a, "opposition"),
      big: await expected(c, ids.b, "donation"),
    };

    // The old body first (the revert's), for the record only: its order on a tie is the sort's.
    await apply(c, REVERT_SRC);
    assert.equal(await liveMd5(c), OLD_MD5);
    await call(c, [ids.a, ids.b]);
    const old = [...(await edges(c, ids.a)), ...(await edges(c, ids.b))].map((e) => e.evidence_ids);
    const same = [want.don, want.opp, want.big].map((w, i) => JSON.stringify(w) === JSON.stringify(old[i]));
    t.diagnostic(`old body (${OLD_MD5}) against the expression — donation / opposition / 105 rows: ${same.map((s) => (s ? "equal" : "differs")).join(" / ")}`);

    await apply(c, REPAIR_SRC);
    assert.equal(await liveMd5(c), NEW_MD5);
    assert.deepEqual(await call(c, [ids.a, ids.b]), { donation: [2, 2], opposition: [1, 1] });
    const a = await edges(c, ids.a);
    assert.deepEqual(a.map((e) => [e.connection_type, e.evidence_count]), [["donation", 3], ["opposition", 3]]);
    assert.deepEqual(a[0]!.evidence_ids, want.don, "donation arm: the window's order");
    assert.deepEqual(a[1]!.evidence_ids, want.opp, "opposition arm: the window's order");
    const [big] = await edges(c, ids.b);
    assert.equal(big!.evidence_count, 105);
    assert.equal(big!.evidence_ids.length, 100);
    assert.deepEqual(big!.evidence_ids, want.big, "the kept hundred are the expression's");
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});

test("(i) the revert puts 20261003020000's body back; over it the file replaces it, and applied again is a guard no-op", async (t) => {
  const c = await connect(t);
  if (!c) return;
  try {
    await c.query("BEGIN");
    await apply(c, REVERT_SRC);
    assert.equal(await liveMd5(c), OLD_MD5);
    const first = await apply(c, REPAIR_SRC);
    assert.equal(await liveMd5(c), NEW_MD5);
    assert.deepEqual(first, [
      `[fix1525] guard: rebuild_ec_donation_edges_for_donors ${OLD_MD5} (FIX-1211's), replaced below`,
      `[fix1525] read-back ok: rebuild_ec_donation_edges_for_donors md5(prosrc) ${OLD_MD5} -> ${NEW_MD5}`,
    ]);
    const again = await apply(c, REPAIR_SRC);
    assert.equal(await liveMd5(c), NEW_MD5);
    assert.deepEqual(again, [
      `[fix1525] guard: rebuild_ec_donation_edges_for_donors is already this file's ${NEW_MD5}; the CREATE below writes the same body`,
      `[fix1525] read-back ok: rebuild_ec_donation_edges_for_donors md5(prosrc) ${OLD_MD5} -> ${NEW_MD5}`,
    ]);
    const back = await apply(c, REVERT_SRC);
    assert.equal(await liveMd5(c), OLD_MD5);
    assert.deepEqual(back, [
      `[fix1525-revert] guard: rebuild_ec_donation_edges_for_donors ${NEW_MD5} (the held file's), put back below`,
      `[fix1525-revert] read-back ok: rebuild_ec_donation_edges_for_donors md5(prosrc) ${NEW_MD5} -> ${OLD_MD5}`,
    ]);
    const cfg = (await c.query<{ cfg: string[] | null; sec: boolean }>(
      `SELECT proconfig AS cfg, prosecdef AS sec FROM pg_proc WHERE oid = 'public.rebuild_ec_donation_edges_for_donors(uuid[])'::regprocedure`)).rows[0]!;
    assert.deepEqual(cfg, { cfg: ["search_path=public"], sec: true });
  } finally {
    await c.query("ROLLBACK");
    await c.end();
  }
});
