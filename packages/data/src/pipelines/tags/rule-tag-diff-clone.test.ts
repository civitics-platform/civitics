/**
 * FIX-1517 — the diff write against real rows on the local clone.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/pipelines/tags/rule-tag-diff-clone.test.ts
 *
 * Skipped without CIVITICS_CLONE_TESTS=1 (CI has no database). Each case opens
 * its own connection and transaction, plants its own rows under synthetic
 * entity ids (entity_tags has no foreign key), and ROLLS BACK.
 *
 * Judging only planted rows: every read filters on the planted ids, and each
 * case runs writeTagDiff with the tagger's REAL scope constant ANDed with
 * `entity_id = ANY(<planted ids>)`. The narrowing keeps the stale delete off
 * the clone's own ~100k rule rows (and their row locks off any tagger running
 * beside it); the scope's own predicate still decides, row by row, among the
 * planted rows — which is what the outside-the-scope cases test. The full
 * scopes are pinned as text by rule-tag-diff.test.ts and exercised whole by the
 * audit's tagger runs.
 *
 * Planted "existing" rows carry created_at = now() − 1 day, as last night's
 * rows would: rows created by the case's own transaction read as inserted by
 * the counts (created_at = now()), which is the point of the count.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "pg";
import {
  FE_INDUSTRY_SCOPE,
  OFFICIAL_RULE_SCOPE,
  PROPOSAL_RULE_SCOPE,
  writeTagDiff,
  type TagInsert,
  type TagWriteCount,
} from "./rules";
import { cloneDsn } from "../../__tests__/lib/clone-db";

const LOCAL_DSN = cloneDsn();

const id = (n: number) => `c4230000-0000-4000-8000-${String(n).padStart(12, "0")}`;

type Row = {
  id: string;
  created_at: string;
  ctid: string;
  entity_type: string;
  entity_id: string;
  tag: string;
  tag_category: string;
  display_label: string;
  display_icon: string | null;
  visibility: string;
  generated_by: string;
  confidence: string | null;
  ai_model: string | null;
  pipeline_version: string | null;
  metadata: unknown;
};

async function inTx(
  t: { skip: (m: string) => void },
  fn: (c: Client) => Promise<void>,
): Promise<void> {
  if (process.env["CIVITICS_CLONE_TESTS"] !== "1") {
    t.skip("set CIVITICS_CLONE_TESTS=1 to run against the local clone");
    return;
  }
  const c = new Client({ connectionString: LOCAL_DSN, connectionTimeoutMillis: 2500, application_name: "fix1517_clone_test" });
  await c.connect();
  try {
    await c.query("BEGIN");
    await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
}

type Plant = Partial<Omit<Row, "id" | "created_at" | "ctid">> &
  Pick<Row, "entity_type" | "entity_id" | "tag" | "tag_category" | "generated_by">;

/** Plants rows as last night's: created_at = now() − 1 day. */
async function plant(c: Client, rows: Plant[]): Promise<void> {
  for (const r of rows) {
    await c.query(
      `INSERT INTO public.entity_tags
         (entity_type, entity_id, tag, tag_category, display_label, display_icon, visibility,
          generated_by, confidence, ai_model, pipeline_version, metadata, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, now() - interval '1 day')`,
      [
        r.entity_type, r.entity_id, r.tag, r.tag_category, r.display_label ?? r.tag,
        r.display_icon ?? null, r.visibility ?? "primary", r.generated_by, r.confidence ?? "1.00",
        r.ai_model ?? null, r.pipeline_version ?? "v1", JSON.stringify(r.metadata ?? {}),
      ],
    );
  }
}

async function rows(c: Client, ids: string[]): Promise<Row[]> {
  return (
    await c.query<Row>(
      `SELECT id::text, created_at::text, ctid::text, entity_type, entity_id::text, tag, tag_category,
              display_label, display_icon, visibility, generated_by, confidence::text, ai_model,
              pipeline_version, metadata
         FROM public.entity_tags
        WHERE entity_id = ANY($1::uuid[])
        ORDER BY entity_id, entity_type, tag_category, tag, generated_by`,
      [ids],
    )
  ).rows;
}

const key = (r: Pick<Row, "entity_type" | "entity_id" | "tag" | "tag_category">) =>
  `${r.entity_type}|${r.entity_id}|${r.tag}|${r.tag_category}`;

/** The tagger's real scope, narrowed to the planted ids (see the header). */
const narrowed = (scope: string, ids: string[]) =>
  `(${scope}) AND entity_id = ANY('{${ids.join(",")}}'::uuid[])`;

const feTag = (entity_id: string, tag: string, over: Partial<TagInsert> = {}): TagInsert => ({
  entity_type: "financial_entity",
  entity_id,
  tag,
  tag_category: "industry",
  display_label: tag,
  display_icon: null,
  visibility: "primary",
  generated_by: "rule",
  confidence: 0.8,
  pipeline_version: "v1",
  metadata: { matched_count: 1 },
  ...over,
});

const identity = (w: TagWriteCount) => w.written_inserted + w.written_updated + w.unchanged + w.kept;

test("clone: an unchanged row keeps its id, created_at and tuple (ctid); a changed row is updated in place; a stale row is deleted", async (t) => {
  await inTx(t, async (c) => {
    const [E1, E2, E3] = [id(1), id(2), id(3)];
    const ids = [E1, E2, E3];
    await plant(c, [
      // unchanged: equal to the fresh row in all seven written columns
      { entity_type: "financial_entity", entity_id: E1, tag: "defense", tag_category: "industry", generated_by: "rule",
        confidence: "0.80", metadata: { matched_count: 1 } },
      // changed: the fresh row moves display_label and metadata
      { entity_type: "financial_entity", entity_id: E2, tag: "defense", tag_category: "industry", generated_by: "rule",
        display_label: "Old label", confidence: "0.80", metadata: { matched_count: 1 } },
      // stale: no fresh row holds this key
      { entity_type: "financial_entity", entity_id: E3, tag: "energy", tag_category: "industry", generated_by: "rule",
        confidence: "0.80", metadata: { matched_count: 1 } },
    ]);
    const before = new Map((await rows(c, ids)).map((r) => [key(r), r]));

    const fresh = [
      feTag(E1, "defense"),
      feTag(E2, "defense", { metadata: { matched_count: 2 } }),
      feTag(E3, "health"), // a new key for E3
    ];
    const w = await writeTagDiff(c, narrowed(FE_INDUSTRY_SCOPE, ids), fresh);

    assert.deepEqual(w, {
      upserted: 3, kept: 0, deleted_stale: 1, written_inserted: 1, written_updated: 1, unchanged: 1,
    });
    assert.equal(identity(w), w.upserted, "inserted + updated + unchanged + kept = rows processed");

    const after = new Map((await rows(c, ids)).map((r) => [key(r), r]));
    const k1 = `financial_entity|${E1}|defense|industry`;
    assert.deepEqual(after.get(k1), before.get(k1), "the unchanged row is byte-identical, ctid included (no new tuple)");

    const k2 = `financial_entity|${E2}|defense|industry`;
    const b2 = before.get(k2)!;
    const a2 = after.get(k2)!;
    assert.equal(a2.id, b2.id, "updated in place: same id");
    assert.equal(a2.created_at, b2.created_at, "updated in place: same created_at");
    assert.notEqual(a2.ctid, b2.ctid, "a new tuple version was written");
    assert.equal(a2.display_label, "defense");
    assert.deepEqual(a2.metadata, { matched_count: 2 });

    assert.ok(!after.has(`financial_entity|${E3}|energy|industry`), "the stale row is deleted");
    assert.ok(after.has(`financial_entity|${E3}|health|industry`), "the new key is inserted");
    assert.equal(after.size, 3);
  });
});

test("clone: a row of another provenance on a fresh key is kept, untouched, and counted", async (t) => {
  await inTx(t, async (c) => {
    const E4 = id(4);
    await plant(c, [
      { entity_type: "financial_entity", entity_id: E4, tag: "tech", tag_category: "industry", generated_by: "ai",
        confidence: "0.93", ai_model: "claude-haiku-4-5-20251001", metadata: { reasoning: "fixture: ai judgment" } },
    ]);
    const before = await rows(c, [E4]);
    const w = await writeTagDiff(c, narrowed(FE_INDUSTRY_SCOPE, [E4]), [feTag(E4, "tech")]);
    assert.deepEqual(w, {
      upserted: 1, kept: 1, deleted_stale: 0, written_inserted: 0, written_updated: 0, unchanged: 0,
    });
    assert.deepEqual(await rows(c, [E4]), before, "the ai row is byte-identical, ctid included (no new tuple)");
  });
});

test("clone: a key moving rule → curated and back ends each time with the fresh provenance", async (t) => {
  await inTx(t, async (c) => {
    const E5 = id(5);
    const scope = narrowed(FE_INDUSTRY_SCOPE, [E5]);
    await plant(c, [
      { entity_type: "financial_entity", entity_id: E5, tag: "finance", tag_category: "industry", generated_by: "rule",
        confidence: "0.80", metadata: { matched_count: 1 } },
    ]);
    const [planted] = await rows(c, [E5]);

    const curated = feTag(E5, "finance", {
      generated_by: "curated", confidence: 1.0, metadata: { source: "fixture", audited_sector: "bank", fec_committee_id: "C00000000" },
    });
    const w1 = await writeTagDiff(c, scope, [curated]);
    assert.deepEqual(w1, {
      upserted: 1, kept: 0, deleted_stale: 1, written_inserted: 1, written_updated: 0, unchanged: 0,
    });
    const r1 = await rows(c, [E5]);
    assert.equal(r1.length, 1);
    assert.equal(r1[0]!.generated_by, "curated", "the override's provenance, not the old rule row kept by FIX-1259's guard");
    assert.notEqual(r1[0]!.id, planted!.id, "the rule row was deleted and the curated row inserted");

    const w2 = await writeTagDiff(c, scope, [feTag(E5, "finance")]);
    assert.deepEqual(w2, {
      upserted: 1, kept: 0, deleted_stale: 1, written_inserted: 1, written_updated: 0, unchanged: 0,
    });
    const r2 = await rows(c, [E5]);
    assert.equal(r2.length, 1);
    assert.equal(r2[0]!.generated_by, "rule");
  });
});

test("clone: rows outside the financial scope are untouched — another entity_type, an ai row, a non-industry rule row", async (t) => {
  await inTx(t, async (c) => {
    const E6 = id(6);
    await plant(c, [
      // inside the scope, and not in the (empty) fresh set → deleted (D6)
      { entity_type: "financial_entity", entity_id: E6, tag: "health", tag_category: "industry", generated_by: "rule" },
      { entity_type: "financial_entity", entity_id: E6, tag: "labor", tag_category: "industry", generated_by: "curated" },
      // outside it
      { entity_type: "proposal", entity_id: E6, tag: "national", tag_category: "scope", generated_by: "rule" },
      { entity_type: "financial_entity", entity_id: E6, tag: "tech", tag_category: "industry", generated_by: "ai",
        ai_model: "fixture-model" },
      { entity_type: "financial_entity", entity_id: E6, tag: "size_large", tag_category: "size", generated_by: "rule" },
    ]);
    const before = await rows(c, [E6]);
    const w = await writeTagDiff(c, narrowed(FE_INDUSTRY_SCOPE, [E6]), []);
    assert.equal(w.deleted_stale, 2, "the rule and curated industry rows");
    const after = await rows(c, [E6]);
    assert.deepEqual(
      after,
      before.filter((r) => !(r.tag_category === "industry" && ["rule", "curated"].includes(r.generated_by))),
      "every row outside the scope is byte-identical",
    );
  });
});

test("clone: the proposal and official scopes delete only their own rule rows; officials own every category", async (t) => {
  await inTx(t, async (c) => {
    const [P, O] = [id(7), id(8)];
    await plant(c, [
      { entity_type: "proposal", entity_id: P, tag: "national", tag_category: "scope", generated_by: "rule" },
      { entity_type: "proposal", entity_id: P, tag: "environment", tag_category: "topic", generated_by: "ai" },
      { entity_type: "official", entity_id: P, tag: "veteran", tag_category: "pattern", generated_by: "rule" },
      { entity_type: "official", entity_id: O, tag: "veteran", tag_category: "pattern", generated_by: "rule",
        visibility: "secondary", metadata: { years_in_office: 8, through: "2026-12-14" } },
      { entity_type: "official", entity_id: O, tag: "finance", tag_category: "industry", generated_by: "rule" },
      { entity_type: "official", entity_id: O, tag: "defense", tag_category: "topic", generated_by: "ai" },
    ]);
    const before = await rows(c, [P, O]);

    // Proposals: an empty fresh set deletes the proposal rule row only.
    const wp = await writeTagDiff(c, narrowed(PROPOSAL_RULE_SCOPE, [P, O]), []);
    assert.equal(wp.deleted_stale, 1);

    // Officials: the fresh set holds the tenure tag, a day later; the industry
    // rule row is stale (the scope has no category filter, FIX-897).
    const tenure: TagInsert = {
      entity_type: "official", entity_id: O, tag: "veteran", tag_category: "pattern",
      display_label: "veteran", display_icon: null, visibility: "secondary", generated_by: "rule",
      confidence: 1.0, pipeline_version: "v1", metadata: { years_in_office: 8, through: "2026-12-15" },
    };
    const wo = await writeTagDiff(c, narrowed(OFFICIAL_RULE_SCOPE, [P, O]), [tenure]);
    assert.deepEqual(wo, {
      upserted: 1, kept: 0, deleted_stale: 2, written_inserted: 0, written_updated: 1, unchanged: 0,
    }, "P's official rule row and O's industry rule row are stale; the tenure row moves its `through`");

    const after = await rows(c, [P, O]);
    const gone = new Set([
      `proposal|${P}|national|scope`, `official|${P}|veteran|pattern`, `official|${O}|finance|industry`,
    ]);
    const untouched = before.filter((r) => !gone.has(key(r)) && !(r.entity_id === O && r.tag === "veteran"));
    assert.deepEqual(
      after.filter((r) => !(r.entity_id === O && r.tag === "veteran")),
      untouched,
      "both ai rows are byte-identical",
    );
    const vet = after.find((r) => r.entity_id === O && r.tag === "veteran")!;
    const vetBefore = before.find((r) => r.entity_id === O && r.tag === "veteran")!;
    assert.equal(vet.id, vetBefore.id);
    assert.equal(vet.created_at, vetBefore.created_at);
    assert.deepEqual(vet.metadata, { years_in_office: 8, through: "2026-12-15" });
  });
});
