/**
 * FIX-1589 (cc-543) — the search names each bill's own source.
 *
 * rebuild_entity_search_index wrote congress.gov for every proposal that is not
 * a regulation, so a city's bill, a state's and a court's opinion all carried
 * Congress as their source. The held file reads the row's own primary_source.
 *
 * Text (always): one CASE of the proposals' statement changes and nothing else;
 * each name is the host of the source registry's home page, a city's aside.
 * Clone (CIVITICS_CLONE_TESTS=1), in a transaction that is rolled back: after a
 * whole rebuild on the new body the counts by source are the table's own, and
 * every other column of every proposal's row is what the old statement writes.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1589-search-source.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SOURCE_REGISTRY } from "@civitics/db";
import { openClone } from "./lib/clone-db";
import { assertHeldPair, changedLines, newBody, oldBody, withHeldApplied, type HeldFunction } from "./lib/held-function";
import { proofGate } from "./lib/proof-gate";

const H: HeldFunction = {
  name: "fix1589_search_source_is_the_rows_own",
  tag: "fix1589",
  fn: "rebuild_entity_search_index",
  signature: "public.rebuild_entity_search_index()",
  before: "20261227001000_fix1558_search_level_dc_and_territories.sql",
  old: "534ce69ec76ad79c98c9523f0a9807a1",
  now: "3f5085be390b59011ebfb47e6782c794",
  grants: [
    "REVOKE ALL ON FUNCTION public.rebuild_entity_search_index() FROM PUBLIC, anon, authenticated;",
    "GRANT EXECUTE ON FUNCTION public.rebuild_entity_search_index() TO service_role;",
  ],
};

/** primary_source → the name the index stores. */
const SITES: Record<string, string> = {
  congress_gov: "congress.gov",
  regulations_gov: "regulations.gov",
  openstates: "openstates.org",
  courtlistener: "courtlistener.com",
};

test("the pins, the revert's body, the attributes and grants, no row written", () => assertHeldPair(H));

test("one CASE changes, and nothing else of the body", () => {
  const { removed, added } = changedLines(oldBody(H), newBody(H));
  assert.deepEqual(removed, ["CASE WHEN p.type::text = 'regulation' THEN 'regulations.gov' ELSE 'congress.gov' END,"]);
  assert.equal(added[0], "CASE");
  assert.deepEqual(added.slice(-2), ["ELSE NULL", "END,"]);
  for (const l of added.slice(1, -2)) assert.match(l, /^(WHEN|THEN|WHERE) /, l);
});

test("each site's name is the registry's home page, without www.", () => {
  const src = newBody(H);
  for (const [key, site] of Object.entries(SITES)) {
    assert.equal(new URL(SOURCE_REGISTRY[key]!.homepage_url!).host.replace(/^www\./, ""), site);
    assert.match(src, new RegExp(`WHEN p\\.primary_source = '${key}'\\s+THEN '${site.replace(/\./g, "\\.")}'`));
  }
});

test("clone: a rebuild stores each row's own source and no other column moves", { skip: proofGate("fix1589 rebuild") }, async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("SET statement_timeout = '5min'");
    await withHeldApplied(c, H, async () => {
      await c.query("SELECT public.rebuild_entity_search_index()");
      const got = (await c.query<{ site: string; n: number }>(
        `SELECT COALESCE(primary_source, '-') AS site, count(*)::int AS n FROM public.entity_search_index WHERE kind = 'proposal' GROUP BY 1`)).rows;
      // the same counts, read off the table by another road
      const want: Record<string, number> = {};
      for (const r of (await c.query<{ src: string | null; client: string | null; type: string; congress: boolean; n: number }>(
        `SELECT p.primary_source AS src, p.metadata->>'legistar_client' AS client, p.type::text AS type,
                bd.congress_number IS NOT NULL AS congress, count(*)::int AS n
           FROM public.proposals p LEFT JOIN public.bill_details bd ON bd.proposal_id = p.id
          WHERE p.type <> 'initiative' GROUP BY 1, 2, 3, 4`)).rows) {
        const site = r.src === null ? (r.type === "regulation" ? "regulations.gov" : r.congress ? "congress.gov" : "-")
          : r.src.startsWith("legistar:") ? (r.client ? `${r.client}.legistar.com` : "-")
          : SITES[r.src] ?? "-";
        want[site] = (want[site] ?? 0) + r.n;
      }
      assert.deepEqual(Object.fromEntries(got.map((r) => [r.site, r.n])), want);
      t.diagnostic(got.sort((a, b) => b.n - a.n).map((r) => `${r.site} ${r.n}`).join(" · "));

      // the old statement, on the same connection counts (_conn lives to the end of the transaction)
      await c.query("CREATE TEMP TABLE _was (LIKE public.entity_search_index INCLUDING DEFAULTS) ON COMMIT DROP");
      const arm = oldBody(H).match(/INSERT INTO public\.entity_search_index \(\n[^;]*?'proposal', p\.id[^;]*?;/);
      assert.ok(arm, "the proposals' statement");
      await c.query(arm[0].replace("INSERT INTO public.entity_search_index", "INSERT INTO _was"));
      const moved = (await c.query<{ rows: number; differ: number; missing: number }>(
        `SELECT count(*)::int AS rows,
                count(*) FILTER (WHERE to_jsonb(w) - 'primary_source' IS DISTINCT FROM to_jsonb(i) - 'primary_source')::int AS differ,
                count(*) FILTER (WHERE w.entity_id IS NULL OR i.entity_id IS NULL)::int AS missing
           FROM _was w
           FULL JOIN (SELECT * FROM public.entity_search_index WHERE kind = 'proposal') i ON i.entity_id = w.entity_id`)).rows[0]!;
      assert.ok(moved.rows > 0);
      assert.deepEqual({ differ: moved.differ, missing: moved.missing }, { differ: 0, missing: 0 });
      t.diagnostic(`${moved.rows} proposals compared, every column but the source`);
    });
  } finally {
    await c.end();
  }
});
