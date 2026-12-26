/**
 * The clone cases of ec-donation-edges-for-donors.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import { drainFrRewrite } from "../lib/fr-rewrite-drain";
import { OLD_MD5, NEW_MD5, REPAIR_SRC, REVERT_SRC } from "./lib/ec-donation-edges-for-donors";
import { cloneDsn, openClone } from "./lib/clone-db";

const HEAVY = process.env["CIVITICS_DB_HEAVY_TESTS"] === "1";

// ---------------------------------------------------------------------------
// (i) behavioural, local clone, rolled back
// ---------------------------------------------------------------------------

async function connect(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (!HEAVY) {
    t.skip("set CIVITICS_DB_HEAVY_TESTS=1 to run against the local clone");
    return null;
  }
  const c = await openClone(t);
  if (!c) return null;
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
  const holder = new Client({ connectionString: cloneDsn() });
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
