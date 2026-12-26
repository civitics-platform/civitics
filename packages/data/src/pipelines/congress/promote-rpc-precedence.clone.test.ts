/**
 * The clone cases of promote-rpc-precedence.test.ts: what the live database carries and does.
 * Each opens it through lib/clone-db.ts, so they run only with
 * CIVITICS_CLONE_TESTS=1, one file at a time (FIX-1505).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { QueryResult } from "pg";
import { openClone } from "../../__tests__/lib/clone-db";

// ---------------------------------------------------------------------------
// Behavioural anchor — skipped when no database is reachable.
// ---------------------------------------------------------------------------

type Case = {
  name:    string;
  elected: Record<string, unknown>;
  cand:    Record<string, unknown>;
  expect:  { live: string; prior: string[] | null };
};

const CASES: Case[] = [
  {
    // The Mark Harris shape, exactly: two H-prefix ids for two NC districts.
    name:    "elected holds a different id — candidate's wins, elected's is filed as prior",
    elected: { congress_gov: "X000001", fec_candidate_id: "H4XX08066" },
    cand:    { fec_candidate_id: "H6XX09200" },
    expect:  { live: "H6XX09200", prior: ["H4XX08066"] },
  },
  {
    name:    "elected holds no id — nothing is appended",
    elected: { congress_gov: "X000002" },
    cand:    { fec_candidate_id: "S4XX00555" },
    expect:  { live: "S4XX00555", prior: null },
  },
  {
    name:    "both hold the same id — no self-append",
    elected: { congress_gov: "X000003", fec_candidate_id: "S0XX00137" },
    cand:    { fec_candidate_id: "S0XX00137" },
    expect:  { live: "S0XX00137", prior: null },
  },
  {
    // The concatenation would silently drop the elected row's own prior array
    // whenever the candidate has one too, and the elected row is deleted.
    name:    "both carry prior arrays — the union survives",
    elected: { congress_gov: "X000004", fec_candidate_id: "H8XX03238", prior_fec_candidate_ids: ["H0XX27085"] },
    cand:    { fec_candidate_id: "S4XX00282", prior_fec_candidate_ids: ["S8XX00210"] },
    expect:  { live: "S4XX00282", prior: ["S8XX00210", "H0XX27085", "H8XX03238"] },
  },
];

test("FIX-1195: promote_candidate_to_elected keeps every id it touches", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  try {
    await client.query("BEGIN");
    const jur = await client.query<{ id: string }>("SELECT id FROM jurisdictions LIMIT 1");
    const jurisdictionId = jur.rows[0]?.id;
    assert.ok(jurisdictionId, "no jurisdictions row to hang the fixtures off");

    for (const c of CASES) {
      const ins = async (tier: string, role: string, src: Record<string, unknown>) =>
        (await client.query<{ id: string }>(
          `INSERT INTO officials (jurisdiction_id, full_name, role_title, tier, source_ids)
           VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
          [jurisdictionId, `FIX1195 ${c.name}`, role, tier, JSON.stringify(src)],
        )).rows[0]!.id;

      const electedId = await ins("elected", "Representative", c.elected);
      const candId    = await ins("candidate", "Candidate for Representative", c.cand);

      await client.query("SELECT public.promote_candidate_to_elected($1, $2)", [electedId, candId]);

      const after: QueryResult<{ source_ids: Record<string, unknown> }> = await client.query(
        "SELECT source_ids FROM officials WHERE id = $1", [candId],
      );
      const src = after.rows[0]!.source_ids;

      assert.equal(src["fec_candidate_id"], c.expect.live, `${c.name}: live id`);
      if (c.expect.prior === null) {
        assert.equal(src["prior_fec_candidate_ids"], undefined, `${c.name}: no prior array`);
      } else {
        assert.deepEqual(src["prior_fec_candidate_ids"], c.expect.prior, `${c.name}: priors`);
      }
      assert.equal(src["merged_fec_candidate_ids"], undefined, `${c.name}: nothing retired`);

      const gone: QueryResult = await client.query("SELECT 1 FROM officials WHERE id = $1", [electedId]);
      assert.equal(gone.rowCount, 0, `${c.name}: the elected row is deleted`);
    }
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
});

// FIX-1279 — the cc-194 shape: the survivor is the FEC candidate stub, whose
// name fields are the FEC legal name ("ASHLEY ARENHOLZ", district "02"). For a
// sitting member congress.gov is authoritative, so the six identity fields read
// the elected row first. The FIX-1195 invariant (the stub's own live id) holds.
test("FIX-1279: the survivor adopts the elected row's name, district, photo and website", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  try {
    await client.query("BEGIN");
    const jur = await client.query<{ id: string }>("SELECT id FROM jurisdictions LIMIT 1");
    const jurisdictionId = jur.rows[0]?.id;
    assert.ok(jurisdictionId, "no jurisdictions row to hang the fixtures off");

    const ins = async (row: Record<string, unknown>) =>
      (await client.query<{ id: string }>(
        `INSERT INTO officials (jurisdiction_id, full_name, first_name, last_name, district_name,
                                photo_url, website_url, role_title, tier, source_ids)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb) RETURNING id`,
        [jurisdictionId, row["full_name"], row["first_name"], row["last_name"], row["district_name"],
         row["photo_url"], row["website_url"], row["role_title"], row["tier"], JSON.stringify(row["source_ids"])],
      )).rows[0]!.id;

    const electedId = await ins({
      full_name: "Ashley Hinson", first_name: "Ashley", last_name: "Hinson", district_name: "District 2",
      photo_url: "https://e.example/hinson.jpg", website_url: "https://e.example",
      role_title: "Representative", tier: "elected", source_ids: { congress_gov: "X001279" },
    });
    const candId = await ins({
      full_name: "ASHLEY ARENHOLZ", first_name: "ASHLEY", last_name: "ARENHOLZ", district_name: "02",
      photo_url: null, website_url: null,
      role_title: "Candidate for Representative", tier: "candidate", source_ids: { fec_candidate_id: "H2XX02279" },
    });

    await client.query("SELECT public.promote_candidate_to_elected($1, $2)", [electedId, candId]);

    const after = await client.query<Record<string, unknown>>(
      `SELECT full_name, first_name, last_name, district_name, photo_url, website_url, tier, source_ids
         FROM officials WHERE id = $1`,
      [candId],
    );
    const r = after.rows[0]!;
    assert.equal(r["full_name"], "Ashley Hinson", "full_name");
    assert.equal(r["first_name"], "Ashley", "first_name");
    assert.equal(r["last_name"], "Hinson", "last_name");
    assert.equal(r["district_name"], "District 2", "district_name");
    assert.equal(r["photo_url"], "https://e.example/hinson.jpg", "photo_url");
    assert.equal(r["website_url"], "https://e.example", "website_url");
    assert.equal(r["tier"], "elected");
    const src = r["source_ids"] as Record<string, unknown>;
    assert.equal(src["fec_candidate_id"], "H2XX02279", "the survivor keeps its own live id (FIX-1195)");
    assert.equal(src["congress_gov"], "X001279");
    const gone = await client.query("SELECT 1 FROM officials WHERE id = $1", [electedId]);
    assert.equal(gone.rowCount, 0, "the elected row is deleted");
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
});

// FIX-1278 — the deleted id gets a forwarding address, and an older redirect
// that pointed AT the deleted row is re-pointed to the survivor, so the table
// stays single-hop and the edge never walks a chain.
test("FIX-1278: the promotion records the retired id and collapses chains", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  try {
    await client.query("BEGIN");
    const jur = await client.query<{ id: string }>("SELECT id FROM jurisdictions LIMIT 1");
    const jurisdictionId = jur.rows[0]?.id;
    assert.ok(jurisdictionId, "no jurisdictions row to hang the fixtures off");

    const ins = async (tier: string, role: string, src: Record<string, unknown>) =>
      (await client.query<{ id: string }>(
        `INSERT INTO officials (jurisdiction_id, full_name, role_title, tier, source_ids)
         VALUES ($1, 'FIX1278 chain', $2, $3, $4::jsonb) RETURNING id`,
        [jurisdictionId, role, tier, JSON.stringify(src)],
      )).rows[0]!.id;

    const electedId = await ins("elected", "Representative", { congress_gov: "X001278" });
    const candId    = await ins("candidate", "Candidate for Representative", { fec_candidate_id: "H2XX01278" });

    // An id retired by some earlier merge, forwarding to the row about to go.
    const earlier = (await client.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;
    await client.query(
      "INSERT INTO public.official_redirects (old_id, new_id, reason) VALUES ($1, $2, 'test:earlier')",
      [earlier, electedId],
    );

    await client.query("SELECT public.promote_candidate_to_elected($1, $2)", [electedId, candId]);

    const rows = (await client.query<{ old_id: string; new_id: string; reason: string }>(
      `SELECT old_id, new_id, reason FROM public.official_redirects
        WHERE old_id = ANY($1::uuid[]) OR new_id = ANY($1::uuid[]) ORDER BY reason`,
      [[electedId, candId, earlier]],
    )).rows;
    assert.deepEqual(rows, [
      { old_id: electedId, new_id: candId, reason: "promotion" },
      { old_id: earlier,   new_id: candId, reason: "test:earlier" },
    ], "exactly the retired id -> survivor, plus the earlier redirect re-pointed (no row targets the deleted id)");
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
});

// FIX-1427 — a data flag on the retired id moves to the survivor; on a
// collision (one reader, one reason, both rows) the candidate's row wins; a
// flag of another entity_type that happens to carry the same uuid is left; the
// redirect row is still filed. A service_role caller still promotes when no
// flag collides (it holds no DELETE on data_flags, so the DELETE runs only on
// a real collision).
test("FIX-1427: the promotion moves data_flags, the candidate's row winning a collision", async (t) => {
  const client = await openClone(t);
  if (!client) return;
  try {
    await client.query("BEGIN");
    const jur = await client.query<{ id: string }>("SELECT id FROM jurisdictions LIMIT 1");
    const jurisdictionId = jur.rows[0]?.id;
    assert.ok(jurisdictionId, "no jurisdictions row to hang the fixtures off");
    // A flagger under the 20-a-day cap (the BEFORE INSERT trigger counts the last 24 hours).
    const flagger = (await client.query<{ id: string }>(
      `SELECT u.id FROM public.users u
        WHERE (SELECT count(*) FROM public.data_flags d
                WHERE d.flagger_user_id = u.id AND d.created_at > now() - interval '24 hours') < 10
        ORDER BY u.id LIMIT 1`,
    )).rows[0]?.id;
    if (!flagger) {
      t.skip("no users row to flag with");
      return;
    }

    const ins = async (tier: string, role: string, src: Record<string, unknown>) =>
      (await client.query<{ id: string }>(
        `INSERT INTO officials (jurisdiction_id, full_name, role_title, tier, source_ids)
         VALUES ($1, 'FIX1427 flags', $2, $3, $4::jsonb) RETURNING id`,
        [jurisdictionId, role, tier, JSON.stringify(src)],
      )).rows[0]!.id;
    const flag = async (entityType: string, entityId: string, reason: string) =>
      (await client.query<{ id: string }>(
        `INSERT INTO public.data_flags (entity_type, entity_id, reason, flagger_user_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [entityType, entityId, reason, flagger],
      )).rows[0]!.id;

    const electedId = await ins("elected", "Representative", { congress_gov: "X001427" });
    const candId    = await ins("candidate", "Candidate for Representative", { fec_candidate_id: "H2XX01427" });

    const moves     = await flag("official", electedId, "misspelled");   // no twin → moves
    const loser     = await flag("official", electedId, "wrong");        // twin on the candidate → deleted
    const winner    = await flag("official", candId,    "wrong");        // the candidate's → kept
    const otherType = await flag("proposal", electedId, "outdated");     // not an official ref → untouched

    const res = (await client.query<{ r: { total_fks_moved: number } }>(
      "SELECT public.promote_candidate_to_elected($1, $2) AS r", [electedId, candId],
    )).rows[0]!.r;
    assert.ok(res.total_fks_moved >= 1, "the moved flag is counted");

    const rows = (await client.query<{ id: string; entity_type: string; entity_id: string; reason: string }>(
      "SELECT id, entity_type, entity_id, reason FROM public.data_flags WHERE id = ANY($1::uuid[]) ORDER BY reason",
      [[moves, loser, winner, otherType]],
    )).rows;
    assert.deepEqual(rows, [
      { id: moves,     entity_type: "official", entity_id: candId,    reason: "misspelled" },
      { id: otherType, entity_type: "proposal", entity_id: electedId, reason: "outdated" },
      { id: winner,    entity_type: "official", entity_id: candId,    reason: "wrong" },
    ], "moved, untouched, and the candidate's row kept; the elected's colliding row is gone");
    const orphans = await client.query(
      "SELECT 1 FROM public.data_flags WHERE entity_type = 'official' AND entity_id = $1", [electedId],
    );
    assert.equal(orphans.rowCount, 0, "no official flag keeps the retired id");

    const redirect = await client.query<{ new_id: string; reason: string }>(
      "SELECT new_id, reason FROM public.official_redirects WHERE old_id = $1", [electedId],
    );
    assert.deepEqual(redirect.rows, [{ new_id: candId, reason: "promotion" }], "the redirect is still filed");

    // service_role, no colliding flag: the guarded DELETE never executes, so the promotion runs.
    const e2 = await ins("elected", "Representative", { congress_gov: "X001428" });
    const c2 = await ins("candidate", "Candidate for Representative", { fec_candidate_id: "H2XX01428" });
    const f2 = await flag("official", e2, "other");
    await client.query("SAVEPOINT sr");
    await client.query("SET LOCAL ROLE service_role");
    await client.query("SELECT public.promote_candidate_to_elected($1, $2)", [e2, c2]);
    await client.query("RESET ROLE");
    const moved2 = await client.query<{ entity_id: string }>("SELECT entity_id FROM public.data_flags WHERE id = $1", [f2]);
    assert.equal(moved2.rows[0]?.entity_id, c2, "service_role promotes and moves the flag");
  } finally {
    await client.query("ROLLBACK").catch(() => {});
    await client.end().catch(() => {});
  }
});
