/**
 * FIX-1603 (cc-543) — a body's page lists its newest bills first.
 *
 * get_gb_page_live ordered a body's active bills introduced_at DESC NULLS FIRST
 * and took fifteen, so the House's page and the Senate's listed fifteen bills
 * with no day and never the newest. The held file puts the undated last, settles
 * a tie by id, and lets a vetoed, an overridden and a tabled bill stand in the
 * closed list.
 *
 * Text (always): the two orders and the closed list's statuses are the whole change.
 * Clone (CIVITICS_CLONE_TESTS=1), in a transaction that is rolled back, beside
 * the old body as pg_temp.page_was: see each case.
 *
 * Runs via:  CIVITICS_CLONE_TESTS=1 tsx --test src/__tests__/fix1603-body-newest-bills.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { openClone } from "./lib/clone-db";
import { assertHeldPair, changedLines, createOldAs, newBody, oldBody, withHeldApplied, type HeldFunction } from "./lib/held-function";

const H: HeldFunction = {
  name: "fix1603_body_page_newest_bills_first",
  tag: "fix1603",
  fn: "get_gb_page_live",
  signature: "public.get_gb_page_live(uuid)",
  before: "20260627001000_fix681_agency_gb_page_cache.sql",
  old: "11d841b15bf2e3fb48d830ef194ad361",
  now: "426e34b136c96a85371b9c2b8639b669",
  grants: [
    "REVOKE ALL ON FUNCTION public.get_gb_page_live(uuid) FROM PUBLIC;",
    "GRANT EXECUTE ON FUNCTION public.get_gb_page_live(uuid) TO anon, authenticated, service_role;",
  ],
};
const HOUSE = "6dc41b0b-98c9-4d06-9148-cc911b67b718";
const SENATE = "14ed162d-19c6-436a-8991-f4506c48de4a";
const ACTIVE = "('introduced', 'in_committee', 'passed_committee', 'floor_vote')";

test("the pins, the revert's body, the attributes and grants, no row written", () => assertHeldPair(H));

test("the change is the active list's order, in the read and in the array, and the closed list's three statuses", () => {
  assert.deepEqual(changedLines(oldBody(H), newBody(H)), {
    removed: [
      ") ORDER BY p.introduced_at DESC NULLS FIRST)",
      "ORDER BY introduced_at DESC NULLS FIRST",
      "AND status IN ('enacted', 'signed', 'failed', 'withdrawn')",
    ],
    added: [
      ") ORDER BY p.introduced_at DESC NULLS LAST, p.id)",
      "ORDER BY introduced_at DESC NULLS LAST, id",
      "AND status IN ('enacted', 'signed', 'failed', 'withdrawn',",
      "'vetoed', 'veto_overridden', 'tabled')",
    ],
  });
});

type Bill = { id: string; status: string; introduced_at: string | null };
type Page = Record<string, unknown> & { active_proposals: Bill[]; recent_proposals: Bill[] };

test("clone: each body's newest bills first, undated last; a vetoed bill can be listed; the rest of the answer is as it was", async (t) => {
  const c = await openClone(t);
  if (!c) return;
  try {
    await c.query("SET statement_timeout = '60s'");
    await createOldAs(c, H, "page_was");
    await withHeldApplied(c, H, async () => {
      const page = async (fn: string, id: string) => (await c.query<{ p: Page }>(`SELECT ${fn}($1) AS p`, [id])).rows[0]!.p;
      const now = (id: string) => page("public.get_gb_page_live", id);
      const was = (id: string) => page("pg_temp.page_was", id);
      /** Every key but the two lists, and both answers' keys. */
      const others = ({ active_proposals: _a, recent_proposals: _r, ...rest }: Page) => rest;

      for (const [name, id] of [["House", HOUSE], ["Senate", SENATE]] as const) {
        const newest: string | null = (await c.query<{ d: string | null }>(
          `SELECT max(introduced_at)::text AS d FROM public.proposals WHERE governing_body_id = $1 AND status IN ${ACTIVE}`, [id])).rows[0]!.d;
        const list = (await now(id)).active_proposals;
        assert.ok(newest, `${name}: a bill with a day`);
        assert.equal(list[0]!.introduced_at, newest, `${name}: the first is the newest`);
        assert.equal(list.length, 15);
        t.diagnostic(`${name}: first ${list[0]!.introduced_at}; undated listed ${(await was(id)).active_proposals.filter((b) => !b.introduced_at).length} before, ${list.filter((b) => !b.introduced_at).length} now`);
      }

      // the sixty bodies with the most bills
      const bodies: string[] = (await c.query<{ id: string }>(
        `SELECT governing_body_id::text AS id FROM public.proposals WHERE governing_body_id IS NOT NULL
          GROUP BY 1 ORDER BY count(*) DESC, 1 LIMIT 60`)).rows.map((r) => r.id);
      const ordered = async (id: string): Promise<Page> => {
        const n = await now(id);
        const want: string[] = (await c.query<{ id: string }>(
          `SELECT id::text FROM public.proposals WHERE governing_body_id = $1 AND status IN ${ACTIVE}
            ORDER BY introduced_at IS NULL, introduced_at DESC, id LIMIT 15`, [id])).rows.map((r) => r.id);
        assert.deepEqual(n.active_proposals.map((p) => p.id), want, `${id}: dated first, newest first, undated last, id second`);
        return n;
      };
      for (const id of bodies) {
        const [n, w] = [await ordered(id), await was(id)];
        assert.deepEqual(Object.keys(n).sort(), Object.keys(w).sort(), id);
        assert.deepEqual(others(n), others(w), id);
      }
      t.diagnostic(`${bodies.length} bodies: every other key as it was`);

      // No body of the clone has both an undated bill and fewer than fifteen dated ones,
      // so the Senate is given one: all but four of its active bills lose their day.
      await c.query(
        `UPDATE public.proposals SET introduced_at = NULL WHERE governing_body_id = $1 AND status IN ${ACTIVE}
            AND id NOT IN (SELECT id FROM public.proposals WHERE governing_body_id = $1 AND status IN ${ACTIVE}
                            ORDER BY introduced_at DESC NULLS LAST, id LIMIT 4)`, [SENATE]);
      assert.deepEqual((await ordered(SENATE)).active_proposals.map((p) => p.introduced_at !== null),
        Array.from({ length: 15 }, (_, i) => i < 4), "four with a day, then eleven without");

      // a vetoed bill of San Francisco's Board, touched so that it is the last one written
      const vetoed = (await c.query<{ id: string; body: string }>(
        `SELECT p.id::text, p.governing_body_id::text AS body FROM public.proposals p
           JOIN public.governing_bodies g ON g.id = p.governing_body_id JOIN public.jurisdictions j ON j.id = g.jurisdiction_id
          WHERE p.status = 'vetoed' AND g.name = 'Board of Supervisors' AND j.name = 'San Francisco' ORDER BY p.id LIMIT 1`)).rows[0];
      assert.ok(vetoed, "a vetoed bill of San Francisco's");
      await c.query("UPDATE public.proposals SET updated_at = now() WHERE id = $1", [vetoed.id]);
      const [n, w] = [await now(vetoed.body), await was(vetoed.body)];
      assert.deepEqual([n.recent_proposals[0]!.id, n.recent_proposals[0]!.status], [vetoed.id, "vetoed"]);
      assert.ok(!w.recent_proposals.some((p) => p.id === vetoed.id), "the old body never listed it");
      assert.equal(n.recent_proposals.length, 5);
    });
  } finally {
    await c.end();
  }
});
