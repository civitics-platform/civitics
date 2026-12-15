/**
 * FIX-1517 — the rule taggers write only the rows that changed.
 *
 * Runs via:  tsx --test src/pipelines/tags/rule-tag-diff.test.ts
 *
 * No database: the text of the scopes and of the tagger's wiring, and the
 * ORDER of statements inside one tagger's transaction, driven through a fake
 * client. What the statements do to real rows is rule-tag-diff-clone.test.ts
 * (clone-gated; this file is not, so run-tests.mjs keeps it in the concurrent
 * pass), and the whole tagger against the clone is
 * docs/audits/2026-12-15-tag-rules-diff-write.md.
 *
 * The invariants this keeps from the tree's own comments:
 *   - FIX-945 / FIX-949: one transaction a tagger; a throw anywhere inside it
 *     rolls back, and nothing after the throw is issued.
 *   - FIX-443: the reads happen before the transaction opens (not testable
 *     here; the taggers' code order, unchanged by FIX-1517).
 *   - FIX-916: the curated industry rows stay owned by the financial tagger.
 *   - FIX-1259: provenance is part of the match, so a row of another writer is
 *     neither deleted nor overwritten.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Client } from "pg";
import {
  FE_CURATED_INDUSTRY_SCOPE,
  FE_INDUSTRY_SCOPE,
  FE_RULE_INDUSTRY_SCOPE,
  OFFICIAL_RULE_SCOPE,
  PROPOSAL_RULE_SCOPE,
  runTagRebuildTransaction,
  tagRulesMetadata,
  writeTagDiff,
  ZERO_TAG_WRITE,
  type TagInsert,
} from "./rules";

// `__dirname`, not `import.meta.dirname`: tsx transforms this file to CJS.
const REPO = path.join(__dirname, "..", "..", "..", "..", "..");
const MIGRATIONS = path.join(REPO, "supabase", "migrations");
const RULES = path.join(__dirname, "rules.ts");

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------
// D2 — the inline predicate, pinned to the function it replaces
// ---------------------------------------------------------------------------

/** The newest migration that (re)defines the function, and the WHERE of its DELETE. */
function clearFunctionPredicate(): { file: string; where: string } {
  const sig = "CREATE OR REPLACE FUNCTION public.clear_financial_entity_rule_tags(";
  const files = fs
    .readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) => fs.readFileSync(path.join(MIGRATIONS, f), "utf8").includes(sig));
  assert.ok(files.length > 0, "no migration defines clear_financial_entity_rule_tags");
  const file = files[files.length - 1] as string;
  const src = fs.readFileSync(path.join(MIGRATIONS, file), "utf8").replace(/\r\n/g, "\n");
  const rest = src.slice(src.indexOf(sig));
  const body = rest.match(/AS \$\$([\s\S]*?)\$\$/);
  assert.ok(body, `${file}: no $$-quoted body after the signature`);
  const del = (body[1] as string).match(/DELETE FROM public\.entity_tags\s+WHERE([\s\S]*?);/);
  assert.ok(del, `${file}: the body has no DELETE FROM public.entity_tags WHERE …;`);
  return { file, where: squash(del[1] as string) };
}

test("D2: the financial rule scope is clear_financial_entity_rule_tags(['industry'])'s predicate, word for word", () => {
  const { file, where } = clearFunctionPredicate();
  assert.equal(
    where,
    "entity_type = 'financial_entity' AND generated_by = 'rule' AND tag_category = ANY(p_categories)",
    `${file}: the function's predicate moved — re-read FE_RULE_INDUSTRY_SCOPE against it`,
  );
  assert.equal(
    FE_RULE_INDUSTRY_SCOPE,
    where.replace("ANY(p_categories)", "ANY(ARRAY['industry'])"),
    "the inline rule scope must be the function's predicate with p_categories = ['industry']",
  );
});

test("D2: the other scopes are exactly the clears they replace", () => {
  assert.equal(PROPOSAL_RULE_SCOPE, "entity_type = 'proposal' AND generated_by = 'rule'");
  // Unscoped by category on purpose (FIX-897): it owns pattern AND industry.
  assert.equal(OFFICIAL_RULE_SCOPE, "entity_type = 'official' AND generated_by = 'rule'");
  // clearCuratedIndustryTags' predicate until FIX-1517 (FIX-916).
  assert.equal(
    FE_CURATED_INDUSTRY_SCOPE,
    "entity_type = 'financial_entity' AND tag_category = 'industry' AND generated_by = 'curated'",
  );
  assert.equal(FE_INDUSTRY_SCOPE, `(${FE_RULE_INDUSTRY_SCOPE}) OR (${FE_CURATED_INDUSTRY_SCOPE})`);
});

test("wiring: each tagger writes through writeTagDiff with its own scope, and no clear survives", () => {
  const src = fs.readFileSync(RULES, "utf8");
  const fn = (name: string) => {
    const i = src.indexOf(`async function ${name}(`);
    assert.notEqual(i, -1, `${name} not found`);
    const next = src.indexOf("\nexport async function ", i + 1);
    const nextPrivate = src.indexOf("\nasync function ", i + 1);
    const ends = [next, nextPrivate].filter((n) => n > i);
    return src.slice(i, ends.length ? Math.min(...ends) : undefined);
  };
  assert.match(fn("tagProposals"), /writeTagDiff\(client, PROPOSAL_RULE_SCOPE, allTags\)/);
  assert.match(fn("tagOfficials"), /writeTagDiff\(client, OFFICIAL_RULE_SCOPE, allTags\)/);
  assert.match(fn("tagFinancialEntities"), /writeTagDiff\(client, FE_INDUSTRY_SCOPE, withOverrides\)/);
  for (const name of ["tagProposals", "tagOfficials", "tagFinancialEntities"]) {
    const body = fn(name);
    assert.ok(!/DELETE FROM public\.entity_tags/.test(body), `${name} must not issue its own DELETE`);
    assert.ok(!/upsertTags\(/.test(body), `${name} must write through writeTagDiff, not upsertTags alone`);
    assert.ok(
      !/SELECT public\.clear_financial_entity_rule_tags/.test(body),
      `${name} must not call the clear function (FIX-1517 D2)`,
    );
  }
});

// ---------------------------------------------------------------------------
// D1 — the order inside one tagger's transaction, on a fake client
// ---------------------------------------------------------------------------

type Call = { text: string; params: unknown[] | undefined };

/** Records every statement; answers the counts SELECT; can reject one statement. */
function fakeClient(
  opts: { failOn?: (sql: string) => boolean; rowCount?: number; counts?: Record<string, number> } = {},
) {
  const calls: Call[] = [];
  const client = {
    query: async (text: string, params?: unknown[]) => {
      calls.push({ text, params });
      const verb = text.trim().split(/\s+/)[0]!.toUpperCase();
      if (opts.failOn?.(text)) throw new Error(`simulated failure: ${verb}`);
      if (verb === "SELECT") return { rows: [opts.counts ?? { kept: 0, own: 0, inserted: 0 }], rowCount: 1 };
      return { rows: [], rowCount: opts.rowCount ?? 0 };
    },
  };
  return { client: client as unknown as Client, calls };
}

const verbs = (calls: Call[]) => calls.map((c) => c.text.trim().split(/\s+/)[0]!.toUpperCase());

const STAGE = ["DROP", "INSERT", "ANALYZE"]; // DROP … ; CREATE TEMP TABLE …, then the keys, then stats
const isStage = (sql: string) => sql.includes("pg_temp.tag_rules_fresh") && /^\s*INSERT/.test(sql);
const isUpsert = (sql: string) => /^\s*INSERT/.test(sql) && sql.includes("ON CONFLICT");

const fresh = (entity_id: string, tag: string, generated_by: "rule" | "curated" = "rule"): TagInsert => ({
  entity_type: "financial_entity",
  entity_id,
  tag,
  tag_category: "industry",
  display_label: tag,
  display_icon: null,
  visibility: "primary",
  generated_by,
  confidence: 0.8,
  pipeline_version: "v1",
  metadata: { matched_count: 1 },
});

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b2";
const SET = [fresh(A, "finance"), fresh(B, "energy", "curated")];

test("D1: BEGIN, stage the keys, the stale delete, the upsert, the counts, COMMIT — on one client", async () => {
  const { client, calls } = fakeClient({ rowCount: 1, counts: { kept: 0, own: 2, inserted: 1 } });
  const out = await runTagRebuildTransaction(client, (c) => writeTagDiff(c, FE_INDUSTRY_SCOPE, SET));
  assert.deepEqual(verbs(calls), ["BEGIN", ...STAGE, "DELETE", "INSERT", "SELECT", "COMMIT"]);
  assert.ok(isUpsert(calls[5]!.text), "the second INSERT is the upsert");
  assert.deepEqual(out, {
    upserted: 2, kept: 0, written_inserted: 1, written_updated: 0, unchanged: 1, deleted_stale: 1,
  });
});

test("D2: the stale delete is the scope minus the staged fresh set, matched on the key AND generated_by", async () => {
  const { client, calls } = fakeClient();
  await runTagRebuildTransaction(client, (c) => writeTagDiff(c, FE_INDUSTRY_SCOPE, SET));
  const stage = calls.find((c) => isStage(c.text))!;
  assert.ok(squash(stage.text).includes("unnest($1::text[], $2::uuid[], $3::text[], $4::text[], $5::text[])"));
  assert.deepEqual(stage.params, [
    ["financial_entity", "financial_entity"],
    [A, B],
    ["finance", "energy"],
    ["industry", "industry"],
    ["rule", "curated"],
  ]);
  const del = calls.find((c) => /^\s*DELETE/.test(c.text))!;
  const text = squash(del.text);
  assert.ok(
    text.startsWith(
      `DELETE FROM public.entity_tags e WHERE (${FE_INDUSTRY_SCOPE}) AND NOT EXISTS ( SELECT 1 FROM pg_temp.tag_rules_fresh f WHERE`,
    ),
    text,
  );
  for (const col of ["entity_type", "entity_id", "tag", "tag_category", "generated_by"]) {
    assert.ok(text.includes(`f.${col} = e.${col}`), `the anti-join must match ${col}`);
  }
  const count = calls.find((c) => /^\s*SELECT/.test(c.text))!;
  assert.match(squash(count.text), /FROM pg_temp\.tag_rules_fresh f CROSS JOIN LATERAL \( SELECT .* LIMIT 1\) e$/);
});

test("D1: a failed staging rolls back before the delete", async () => {
  const { client, calls } = fakeClient({ failOn: isStage });
  await assert.rejects(
    runTagRebuildTransaction(client, (c) => writeTagDiff(c, PROPOSAL_RULE_SCOPE, SET)),
    /simulated failure: INSERT/,
  );
  assert.deepEqual(verbs(calls), ["BEGIN", "DROP", "INSERT", "ROLLBACK"]);
});

test("D1: a failed stale delete rolls back before any upsert", async () => {
  const { client, calls } = fakeClient({ failOn: (s) => /^\s*DELETE/.test(s) });
  await assert.rejects(
    runTagRebuildTransaction(client, (c) => writeTagDiff(c, PROPOSAL_RULE_SCOPE, SET)),
    /simulated failure: DELETE/,
  );
  assert.deepEqual(verbs(calls), ["BEGIN", ...STAGE, "DELETE", "ROLLBACK"]);
});

test("D1: a failed upsert rolls back — the delete is not committed without its writes", async () => {
  // bulkUpsert logs a failed chunk and counts it; upsertTags throws on it.
  const { client, calls } = fakeClient({ failOn: isUpsert });
  await assert.rejects(
    runTagRebuildTransaction(client, (c) => writeTagDiff(c, OFFICIAL_RULE_SCOPE, SET)),
    /entity_tags bulk upsert: 2 row\(s\) failed/,
  );
  assert.deepEqual(verbs(calls), ["BEGIN", ...STAGE, "DELETE", "INSERT", "ROLLBACK"]);
});

test("D1: a failed count rolls back too — nothing commits without its counts", async () => {
  const { client, calls } = fakeClient({ failOn: (s) => /^\s*SELECT/.test(s) });
  await assert.rejects(
    runTagRebuildTransaction(client, (c) => writeTagDiff(c, FE_INDUSTRY_SCOPE, SET)),
    /simulated failure: SELECT/,
  );
  assert.deepEqual(verbs(calls), ["BEGIN", ...STAGE, "DELETE", "INSERT", "SELECT", "ROLLBACK"]);
});

test("D6: an empty fresh set still runs the delete over the whole scope, as the clear did", async () => {
  const { client, calls } = fakeClient({ rowCount: 7 });
  const out = await runTagRebuildTransaction(client, (c) => writeTagDiff(c, PROPOSAL_RULE_SCOPE, []));
  assert.deepEqual(verbs(calls), ["BEGIN", ...STAGE, "DELETE", "COMMIT"]);
  assert.deepEqual(calls.find((c) => isStage(c.text))!.params, [[], [], [], [], []]);
  assert.deepEqual(out, { ...ZERO_TAG_WRITE, deleted_stale: 7 });
});

// ---------------------------------------------------------------------------
// D5 — the tag_rules row's metadata
// ---------------------------------------------------------------------------

test("D5: kept_* keep their names and values; the four new counts sit beside them, per tagger and in total", () => {
  const w = (n: number) => ({
    upserted: 10 * n, kept: n, deleted_stale: 2 * n, written_inserted: 3 * n, written_updated: 4 * n,
    unchanged: 10 * n - n - 3 * n - 4 * n,
  });
  const m = tagRulesMetadata({ proposals: w(1), financial_entities: w(2), officials: w(3) });
  assert.deepEqual(
    [m.kept_proposals, m.kept_financial_entities, m.kept_officials, m.kept_total],
    [1, 2, 3, 6],
    "FIX-1273's keys, read by receipts-daily.ts Q_TAG_RULES_KEPT",
  );
  assert.equal(m.deleted_stale_total, 12);
  assert.equal(m.written_inserted_total, 18);
  assert.equal(m.written_updated_total, 24);
  assert.equal(m.unchanged_total, 12);
  assert.equal(Object.keys(m).length, 20);
  for (const t of ["proposals", "financial_entities", "officials", "total"]) {
    const sum = m[`written_inserted_${t}`]! + m[`written_updated_${t}`]! + m[`unchanged_${t}`]! + m[`kept_${t}`]!;
    assert.equal(sum, t === "total" ? 60 : 10 * { proposals: 1, financial_entities: 2, officials: 3 }[t]!);
  }
});
