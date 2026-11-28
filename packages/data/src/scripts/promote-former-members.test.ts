/**
 * FIX-1464 (cc-344 Item 2) — promote-former-members: the CLI, the manifest's
 * database refusal, and the writes.
 *
 * Pure: `--apply` without `--manifest` is refused; a manifest whose `# db:`
 * names another database is refused; a rendered manifest reads back through
 * `readManifest` with its header intact.
 *
 * Clone (CIVITICS_CLONE_TESTS=1), every case inside one BEGIN … ROLLBACK with
 * the script's writes in SAVEPOINTs: an adopt writes exactly F4's fields and
 * leaves `fec_candidate_id` and every other `source_ids` / `metadata` key; an
 * F5 row keeps its tier, `is_active`, `role_title` and name; a guard miss (the
 * stub already carries a bioguide; its live id moved) writes nothing and is
 * counted; an insert makes one row and a second attempt none.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/scripts/promote-former-members.test.ts
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Client } from "pg";
import {
  applyEntry,
  applyManifest,
  dbIdentity,
  isLocalIdentity,
  loadWriteContext,
  manifestRefusal,
  MANIFEST_COLUMNS,
  parseCliArgs,
  PROVENANCE_KEY,
  renderManifest,
  type TxControl,
  type WriteContext,
} from "./promote-former-members";
import { readManifest, type ManifestRow } from "./remediation-manifest";
import { parseLegislatorTerms, planFormerMembers, formerMemberSet } from "../pipelines/congress/former-members";

const LOCAL_DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const LOCAL_ID = "postgres@127.0.0.1:54322/postgres";

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------

test("cli: --apply without --manifest is refused; so are two modes at once", () => {
  assert.match((parseCliArgs(["--apply"]) as { error: string }).error, /--apply needs --manifest/);
  assert.match((parseCliArgs(["--verify"]) as { error: string }).error, /--verify needs --manifest/);
  assert.match((parseCliArgs(["--apply", "--dry-run", "--manifest", "m.tsv"]) as { error: string }).error, /pick one/);
  assert.match((parseCliArgs(["--limit", "0"]) as { error: string }).error, /positive integer/);
  const d = parseCliArgs([]);
  assert.ok(!("error" in d));
  assert.equal(d.mode, "dry-run", "the default is the dry run");
  const a = parseCliArgs(["--apply", "--manifest", "m.tsv", "--only", "A000001,B000002", "--limit", "3", "--allow-prod"]);
  assert.ok(!("error" in a));
  assert.deepEqual([a.mode, a.manifest, a.only, a.limit, a.allowProd], ["apply", "m.tsv", ["A000001", "B000002"], 3, true]);
});

test("dbIdentity names user, host, port and database, never the password", () => {
  assert.equal(dbIdentity(LOCAL_DSN), LOCAL_ID);
  const prod = dbIdentity("postgresql://postgres.abcdef:s3cr%40t@aws-0-us-west-2.pooler.supabase.com:5432/postgres");
  assert.equal(prod, "postgres.abcdef@aws-0-us-west-2.pooler.supabase.com:5432/postgres");
  assert.ok(!prod.includes("s3cr"));
  assert.ok(isLocalIdentity(LOCAL_ID));
  assert.ok(!isLocalIdentity(prod));
});

function fixtureManifest(db: string): string {
  const listings = parseLegislatorTerms(
    JSON.parse(fs.readFileSync(path.join(__dirname, "..", "pipelines", "congress", "__fixtures__", "legislators-former-members.json"), "utf8")),
  );
  const set = formerMemberSet(listings, new Set());
  const plan = planFormerMembers(set, listings, []);
  const text = renderManifest(
    { db, built_at: "2026-11-28T00:00:00.000Z", historical_last_modified: "Thu, 24 Sep 2026 10:21:30 GMT", historical_etag: null, current_last_modified: null, current_etag: null },
    plan, new Map(set.map((m) => [m.bioguide, m])), new Map(),
  );
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cc344-")), "manifest.tsv");
  fs.writeFileSync(file, text);
  return file;
}

test("a manifest whose header names another database is refused; its own is not", () => {
  const m = readManifest(fixtureManifest(LOCAL_ID));
  assert.deepEqual(m.header, [...MANIFEST_COLUMNS]);
  assert.equal(manifestRefusal(m, LOCAL_ID), null);
  assert.match(manifestRefusal(m, "postgres.xyz@aws-0-us-west-2.pooler.supabase.com:5432/postgres")!, /was built on postgres@127\.0\.0\.1:54322\/postgres/);
  const noHeader = { ...m, comments: m.comments.filter((l) => !l.startsWith("# db:")) };
  assert.match(manifestRefusal(noHeader, LOCAL_ID)!, /no '# db:' line/);
  // With no claimant rows every member with an id inserts; the classes ride the manifest.
  assert.ok(m.rows.every((r) => r["class"] === "insert" || r["class"] === "hold_cross_bioguide"));
});

// ---------------------------------------------------------------------------
// Clone
// ---------------------------------------------------------------------------

const SAVEPOINT_TX: TxControl = {
  begin: async (c) => { await c.query("SAVEPOINT former_member"); },
  commit: async (c) => { await c.query("RELEASE SAVEPOINT former_member"); },
  rollback: async (c) => { await c.query("ROLLBACK TO SAVEPOINT former_member"); },
};

async function clone(t: { skip: (m: string) => void }): Promise<Client | null> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the migrated clone");
    return null;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500 });
  await c.connect();
  return c;
}

/** A synthetic candidate stub, as fec_bulk_cn mints one. */
async function insertStub(c: Client, ctx: WriteContext, live: string, yr: number): Promise<string> {
  const r = await c.query<{ id: string }>(
    `INSERT INTO public.officials (full_name, first_name, last_name, role_title, jurisdiction_id, tier, is_active, source_ids, metadata)
     VALUES ('ZZTEST STUBNAME', 'ZZTEST', 'STUBNAME', 'Candidate for Representative', $1::uuid, 'candidate', true,
             jsonb_build_object('fec_candidate_id', $2::text, 'fec_bulk_cn', 'keep-me'),
             jsonb_build_object('fec_election_yr', $3::int, 'state', 'TX', 'source', 'fec_bulk_cn'))
     RETURNING id::text`,
    [ctx.federalId, live, yr],
  );
  return r.rows[0]!.id;
}

function adoptRow(bioguide: string, id: string, live: string, currentCycle = false): ManifestRow {
  return {
    bioguide, class: "adopt", name: "Zed Q. Testmember", first_name: "Zed", last_name: "Testmember",
    chamber: "House", role_title: "Representative", state: "TX", district_name: "District 7", party: "democrat",
    term_start: "2021-01-03", term_end: "2023-01-03", official_id: id, expected_live: live,
    current_cycle: currentCycle ? "yes" : "", fec_election_yr: "2022", fec_ids: live, claimants: "", name_collision: "", reason: "",
  };
}

async function ctxOf(c: Client): Promise<WriteContext> {
  return loadWriteContext(c, { fix: "FIX-1464", at: "2026-11-28T00:00:00.000Z", feed_last_modified: "Thu, 24 Sep 2026 10:21:30 GMT", manifest: "test.tsv" });
}

async function inRollback(c: Client, fn: () => Promise<void>): Promise<void> {
  await c.query("BEGIN");
  try {
    await fn();
  } finally {
    await c.query("ROLLBACK");
  }
}

test("clone: an adopt writes exactly F4's fields and keeps fec_candidate_id and every other source_ids / metadata key", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const id = await insertStub(c, ctx, "H9ZZ99001", 2022);
      const before = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [id])).rows[0];
      const o = await applyEntry(c, adoptRow("Z990001", id, "H9ZZ99001"), ctx, SAVEPOINT_TX);
      assert.deepEqual(o, { kind: "adopted", id, current_cycle: false });
      const after = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [id])).rows[0];
      assert.deepEqual(after.source_ids, { ...before.source_ids, congress_gov: "Z990001" }, "a merge: every old key kept");
      assert.equal(after.source_ids.fec_candidate_id, "H9ZZ99001");
      const { [PROVENANCE_KEY]: prov, ...restMeta } = after.metadata;
      assert.deepEqual(restMeta, before.metadata, "every metadata key kept");
      assert.deepEqual(prov, {
        fix: "FIX-1464", at: "2026-11-28T00:00:00.000Z", feed_last_modified: "Thu, 24 Sep 2026 10:21:30 GMT",
        manifest: "test.tsv", mode: "adopt", stub_role_title: "Candidate for Representative",
      });
      assert.deepEqual(
        [after.tier, after.is_active, after.role_title, after.governing_body_id, after.jurisdiction_id, after.district_name, after.party],
        ["former", false, "Representative", ctx.houseId, ctx.stateIds.get("TX"), "District 7", "democrat"],
      );
      assert.deepEqual([after.full_name, after.first_name, after.last_name], ["Zed Q. Testmember", "Zed", "Testmember"]);
      assert.deepEqual(
        [after.term_start.toISOString().slice(0, 10), after.term_end.toISOString().slice(0, 10), after.website_url],
        ["2021-01-03", "2023-01-03", "https://www.congress.gov/member/Z990001"],
      );
      // Nothing else moved: compare every column but the written ones and updated_at.
      const written = new Set(["source_ids", "metadata", "tier", "is_active", "role_title", "governing_body_id", "jurisdiction_id",
        "district_name", "party", "full_name", "first_name", "last_name", "term_start", "term_end", "website_url", "updated_at",
        "primary_source", "primary_source_url", "primary_source_last_seen_at"]);
      for (const k of Object.keys(before)) if (!written.has(k)) assert.deepEqual(after[k], before[k], `column ${k} unchanged`);
      const xsr = (await c.query(`SELECT entity_type, entity_id::text, source_url FROM public.external_source_refs WHERE source = 'congress_gov' AND external_id = 'Z990001'`)).rows;
      assert.deepEqual(xsr, [{ entity_type: "official", entity_id: id, source_url: "https://www.congress.gov/member/Z990001" }]);
      assert.equal(after.primary_source, "congress_gov", "the refresh ran: congress_gov outranks fec");

      const again = await applyEntry(c, adoptRow("Z990001", id, "H9ZZ99001"), ctx, SAVEPOINT_TX);
      assert.deepEqual(again, { kind: "already_applied", id }, "a resumed run counts it, writes nothing");
    });
  } finally {
    await c.end();
  }
});

test("clone: an F5 row keeps its tier, is_active, role_title and name; gains the bioguide and website_url only", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const id = await insertStub(c, ctx, "H9ZZ99002", 2026);
      const before = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [id])).rows[0];
      const o = await applyEntry(c, adoptRow("Z990002", id, "H9ZZ99002", true), ctx, SAVEPOINT_TX);
      assert.deepEqual(o, { kind: "adopted", id, current_cycle: true });
      const after = (await c.query(`SELECT * FROM public.officials WHERE id = $1`, [id])).rows[0];
      assert.deepEqual(
        [after.tier, after.is_active, after.role_title, after.full_name, after.first_name, after.last_name, after.governing_body_id, after.jurisdiction_id, after.term_start],
        [before.tier, before.is_active, before.role_title, before.full_name, before.first_name, before.last_name, before.governing_body_id, before.jurisdiction_id, before.term_start],
      );
      assert.deepEqual(after.source_ids, { ...before.source_ids, congress_gov: "Z990002" });
      assert.equal(after.website_url, "https://www.congress.gov/member/Z990002");
      assert.equal(after.metadata[PROVENANCE_KEY].mode, "adopt_current_cycle");
    });
  } finally {
    await c.end();
  }
});

test("clone: a guard miss writes nothing and is counted — the stub carries a bioguide; its live id moved", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const bound = await insertStub(c, ctx, "H9ZZ99003", 2022);
      await c.query(`UPDATE public.officials SET source_ids = source_ids || '{"congress_gov":"Z990099"}' WHERE id = $1`, [bound]);
      const moved = await insertStub(c, ctx, "H9ZZ99004", 2022);
      const snap = async (): Promise<unknown[]> =>
        (await c.query(`SELECT id, xmin::text, source_ids, tier FROM public.officials WHERE id = ANY ($1::uuid[]) ORDER BY id`, [[bound, moved]])).rows;
      const before = await snap();
      const r = await applyManifest({
        client: c, ctx, tx: SAVEPOINT_TX, log: () => undefined,
        rows: [adoptRow("Z990003", bound, "H9ZZ99003"), adoptRow("Z990004", moved, "H9ZZ99999")],
      });
      assert.deepEqual([r.adopted, r.refused, r.already_applied], [0, 2, 0]);
      assert.deepEqual(r.refused_named, [
        { bioguide: "Z990003", reason: "carries_bioguide Z990099" },
        { bioguide: "Z990004", reason: "live_id_moved H9ZZ99004" },
      ]);
      assert.deepEqual(await snap(), before, "neither row was written");
    });
  } finally {
    await c.end();
  }
});

test("clone: an insert makes one row, and a second attempt none", async (t) => {
  const c = await clone(t);
  if (!c) return;
  try {
    await inRollback(c, async () => {
      const ctx = await ctxOf(c);
      const row: ManifestRow = {
        ...adoptRow("Z990005", "", ""), class: "insert", chamber: "Senate", role_title: "Senator", district_name: "", fec_ids: "S9ZZ99005",
      };
      const first = await applyEntry(c, row, ctx, SAVEPOINT_TX);
      assert.equal(first.kind, "inserted");
      const second = await applyEntry(c, row, ctx, SAVEPOINT_TX);
      assert.equal(second.kind, "already_applied");
      const rows = (await c.query(`SELECT * FROM public.officials WHERE source_ids->>'congress_gov' = 'Z990005'`)).rows;
      assert.equal(rows.length, 1);
      const r = rows[0];
      assert.deepEqual(
        [r.tier, r.is_active, r.is_verified, r.role_title, r.governing_body_id, r.jurisdiction_id, r.district_name, r.party, r.source_ids],
        ["former", false, false, "Senator", ctx.senateId, ctx.stateIds.get("TX"), null, "democrat", { congress_gov: "Z990005" }],
      );
      assert.equal(r.metadata[PROVENANCE_KEY].mode, "insert");
      // A claimant that appears after the dry run refuses the insert.
      const stub = await insertStub(c, ctx, "S9ZZ99006", 2022);
      const late = await applyEntry(c, { ...row, bioguide: "Z990006", fec_ids: "S9ZZ99006" }, ctx, SAVEPOINT_TX);
      assert.deepEqual(late, { kind: "refused", reason: "claimant_appeared: a row now claims one of the member's ids" });
      assert.ok(stub);
    });
  } finally {
    await c.end();
  }
});
