/**
 * FIX-1580 (cc-543) — the path finder never holds a marked row.
 *
 * A row marked council_member false is a city employee who never sat on a
 * council (apps/civitics/src/lib/council-member.ts). find_entity_path walked
 * through such rows, ended at them and printed their names.
 *
 * Text (always): the two expansions and the two ends are the whole change, and
 * FIX-1477's withheld rule stands on all four edge reads.
 * Clone (CIVITICS_CLONE_TESTS=1), in a transaction that is rolled back, beside
 * the old body as pg_temp.path_was: from a donor to a marked row and back, no
 * path; two donors whose only join is a marked row, no path or a longer one that
 * does not hold it; pairs with no marked row on the way, the same path.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1580-path-finder-marked-rows.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { WITHHELD_EDGE_SQL_PREDICATE } from "@civitics/db";
import { openClone } from "./lib/clone-db";
import { assertHeldPair, changedLines, createOldAs, newBody, oldBody, withHeldApplied, type HeldFunction } from "./lib/held-function";

const H: HeldFunction = {
  name: "fix1580_path_finder_skips_marked_rows",
  tag: "fix1580",
  fn: "find_entity_path",
  signature: "public.find_entity_path(uuid,uuid,integer)",
  before: "20261201000000_fix1477_withheld_edges_sql_readers.sql",
  old: "2c0ebee7ec2fe3fd910fce6eb9badafa",
  now: "bf4c6a4787ce2e5b2b440cac97b17598",
  grants: [
    "REVOKE ALL ON FUNCTION public.find_entity_path(p_from_id uuid, p_to_id uuid, p_max_hops integer) FROM PUBLIC, anon, authenticated;",
    "GRANT EXECUTE ON FUNCTION public.find_entity_path(p_from_id uuid, p_to_id uuid, p_max_hops integer) TO service_role;",
  ],
};
const MARKED = "o.metadata->>'council_member' = 'false'";
const SHOWN_EDGE = WITHHELD_EDGE_SQL_PREDICATE;

test("the pins, the revert's body, the attributes and grants, no row written", () => assertHeldPair(H));

test("the change is the two ends and one lookup an expansion, never a scan of officials", () => {
  const { removed, added } = changedLines(oldBody(H), newBody(H));
  assert.deepEqual(removed, [
    "SELECT DISTINCT ON (n.node_id) 'a', n.node_id, n.node_type, n.prev_id, n.via_type, v_depth_a + 1",
    "SELECT DISTINCT ON (n.node_id) 'b', n.node_id, n.node_type, n.prev_id, n.via_type, v_depth_b + 1",
  ]);
  const lookup = "OR (SELECT o.metadata->>'council_member' FROM public.officials o WHERE o.id = d.node_id) IS DISTINCT FROM 'false'";
  assert.equal(added.filter((l) => l === lookup).length, 2, "one an expansion");
  assert.equal(added.filter((l) => l === "WHERE d.node_type IS DISTINCT FROM 'official'").length, 2, "only a node of type official");
  assert.equal(added.filter((l) => l.startsWith("IF EXISTS (SELECT 1 FROM public.officials o")).length, 1, "the ends");
  assert.equal(added.length, 17, added.join("\n"));
  assert.equal(newBody(H).split(SHOWN_EDGE).length - 1, 4, "the withheld rule on all four edge reads");
});

type Step = { entity_id: string; connection_type: string | null };

test("clone: no end and no step is a marked row; every other path is the one it was", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("SET statement_timeout = '30s'");
    await createOldAs(c, H, "path_was");
    await withHeldApplied(c, H, async () => {
      const walk = async (fn: string, a: string, b: string, hops: number): Promise<Step[]> =>
        (await c.query<Step>(`SELECT entity_id::text, connection_type FROM ${fn}($1, $2, $3) ORDER BY hop`, [a, b, hops])).rows;
      const was = (a: string, b: string, hops: number) => walk("pg_temp.path_was", a, b, hops);
      const now = (a: string, b: string, hops: number) => walk("public.find_entity_path", a, b, hops);
      const marked = new Set((await c.query<{ id: string }>(`SELECT o.id::text FROM public.officials o WHERE ${MARKED}`)).rows.map((r) => r.id));
      const holds = (p: Step[]) => p.some((s) => marked.has(s.entity_id));
      if (marked.size === 0) { t.skip("the clone holds no marked row"); return; }

      // 1. a donor and the marked row a donation was matched to
      const gifts = (await c.query<{ donor: string; marked: string }>(
        `SELECT DISTINCT ON (ec.to_id) ec.from_id::text AS donor, ec.to_id::text AS marked
           FROM public.entity_connections ec JOIN public.officials o ON o.id = ec.to_id AND ${MARKED}
          WHERE ec.to_type = 'official' AND ${SHOWN_EDGE}
          ORDER BY ec.to_id, ec.from_id LIMIT 5`)).rows;
      assert.ok(gifts.length > 0, "a marked row with a donation");
      for (const g of gifts) {
        assert.equal((await was(g.donor, g.marked, 1)).length, 2, "the old body answered it in one hop");
        assert.deepEqual(await now(g.donor, g.marked, 4), [], "to a marked row");
        assert.deepEqual(await now(g.marked, g.donor, 4), [], "from a marked row");
      }

      // 2. two donors with one neighbour in common, and that one marked
      const joined = (await c.query<{ a: string; b: string; via: string }>(
        `WITH gift AS (
           SELECT DISTINCT ec.from_id AS donor, ec.to_id AS via
             FROM public.entity_connections ec JOIN public.officials o ON o.id = ec.to_id AND ${MARKED}
            WHERE ec.to_type = 'official' AND ${SHOWN_EDGE}),
         small AS (
           SELECT g.donor, g.via FROM gift g
            WHERE (SELECT count(*) FROM (SELECT 1 FROM public.entity_connections x WHERE x.from_id = g.donor LIMIT 21) q) <= 20
              AND (SELECT count(*) FROM (SELECT 1 FROM public.entity_connections x WHERE x.to_id = g.donor LIMIT 21) q) <= 20),
         pair AS (
           SELECT DISTINCT ON (s.via) s.donor AS a, r.donor AS b, s.via
             FROM small s JOIN small r ON r.via = s.via AND r.donor > s.donor
            WHERE NOT EXISTS (
              SELECT 1 FROM (SELECT x.to_id AS n FROM public.entity_connections x WHERE x.from_id = s.donor
                             UNION ALL SELECT x.from_id FROM public.entity_connections x WHERE x.to_id = s.donor) p
                       JOIN (SELECT y.to_id AS n FROM public.entity_connections y WHERE y.from_id = r.donor
                             UNION ALL SELECT y.from_id FROM public.entity_connections y WHERE y.to_id = r.donor) q USING (n)
               WHERE p.n <> s.via)
              AND NOT EXISTS (SELECT 1 FROM public.entity_connections x
                               WHERE (x.from_id = s.donor AND x.to_id = r.donor) OR (x.from_id = r.donor AND x.to_id = s.donor))
            ORDER BY s.via, s.donor, r.donor)
         SELECT a::text, b::text, via::text FROM pair ORDER BY via LIMIT 5`)).rows;
      assert.ok(joined.length > 0, "two donors whose only join is a marked row");
      let longer = 0;
      for (const j of joined) {
        assert.deepEqual((await was(j.a, j.b, 2)).map((s) => s.entity_id), [j.a, j.via, j.b], "the old body named it");
        assert.deepEqual(await now(j.a, j.b, 2), []);
        const round = await now(j.a, j.b, 3);
        assert.ok(round.length === 0 || (round.length === 4 && !holds(round)), JSON.stringify(round));
        if (round.length > 0) longer++;
      }
      t.diagnostic(`${joined.length} pairs joined by a marked row alone: ${longer} have a longer path round it, ${joined.length - longer} have none within three hops`);

      // 3. members of Congress: the path is the one it was, step for step
      const members = (await c.query<{ id: string }>(
        `SELECT o.id::text FROM public.officials o WHERE o.is_active AND o.source_ids ? 'congress_gov' ORDER BY md5(o.id::text) LIMIT 12`)).rows.map((r) => r.id);
      let same = 0;
      for (let i = 0; i < 6; i++) {
        const before = await was(members[i]!, members[i + 6]!, 4);
        assert.ok(before.length > 0 && !holds(before), "a path with no marked row on it");
        assert.deepEqual(await now(members[i]!, members[i + 6]!, 4), before);
        same++;
      }
      t.diagnostic(`${same} pairs of members keep their path`);
    });
  } finally {
    await c.end();
  }
});
