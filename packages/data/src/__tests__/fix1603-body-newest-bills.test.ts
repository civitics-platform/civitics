/**
 * FIX-1603 (cc-543), FIX-1604 (cc-544) — a body's page lists its newest bills first.
 *
 * get_gb_page_live ordered a body's active bills introduced_at DESC NULLS FIRST
 * and took fifteen, so the House's page and the Senate's listed fifteen bills
 * with no day and never the newest. The held file puts the undated last, settles
 * a tie by id, and lets a vetoed, an overridden and a tabled bill stand in the
 * closed list. That list went by updated_at, the moment we last wrote the row;
 * it goes by the bill's own last action, and each entry carries that day.
 *
 * Text (always): the two orders, the closed list's statuses and its one new key
 * are the whole change.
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
  now: "3dcf8a9dc9e479b0a7ba9190c481c3f9",
  grants: [
    "REVOKE ALL ON FUNCTION public.get_gb_page_live(uuid) FROM PUBLIC;",
    "GRANT EXECUTE ON FUNCTION public.get_gb_page_live(uuid) TO anon, authenticated, service_role;",
  ],
};
const HOUSE = "6dc41b0b-98c9-4d06-9148-cc911b67b718";
const SENATE = "14ed162d-19c6-436a-8991-f4506c48de4a";
const BOARD = "7c0574f7-c5de-4d38-aa02-49093a7e1ee0";
const ACTIVE = "('introduced', 'in_committee', 'passed_committee', 'floor_vote')";
const CLOSED = "('enacted', 'signed', 'failed', 'withdrawn', 'vetoed', 'veto_overridden', 'tabled')";

test("the pins, the revert's body, the attributes and grants, no row written", () => assertHeldPair(H));

test("the change is the two lists' orders, in the read and in the array, and the closed list's three statuses and its day", () => {
  assert.deepEqual(changedLines(oldBody(H), newBody(H)), {
    removed: [
      ") ORDER BY p.introduced_at DESC NULLS FIRST)",
      "ORDER BY introduced_at DESC NULLS FIRST",
      "'metadata', p.metadata,",
      ") ORDER BY p.updated_at DESC NULLS FIRST)",
      "SELECT id, title, status, type, introduced_at, summary_plain, metadata, updated_at",
      "AND status IN ('enacted', 'signed', 'failed', 'withdrawn')",
      "ORDER BY updated_at DESC NULLS FIRST",
    ],
    added: [
      ") ORDER BY p.introduced_at DESC NULLS LAST, p.id)",
      "ORDER BY introduced_at DESC NULLS LAST, id",
      "'metadata', p.metadata, 'last_action_at', p.last_action_at,",
      ") ORDER BY p.last_action_at DESC NULLS LAST, p.id)",
      "SELECT id, title, status, type, introduced_at, summary_plain, metadata, last_action_at",
      "AND status IN ('enacted', 'signed', 'failed', 'withdrawn',",
      "'vetoed', 'veto_overridden', 'tabled')",
      "ORDER BY last_action_at DESC NULLS LAST, id",
    ],
  });
});

type Bill = { id: string; status: string; introduced_at: string | null; last_action_at?: string | null };
type Page = Record<string, unknown> & { active_proposals: Bill[]; recent_proposals: Bill[] };

test("clone: each body's newest bills first, undated last; its closed bills by their last action, with the day; the rest of the answer is as it was", async (t) => {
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
        const closed: Array<{ id: string; d: string | null }> = (await c.query<{ id: string; d: string | null }>(
          `SELECT id::text, last_action_at::text AS d FROM public.proposals WHERE governing_body_id = $1 AND status IN ${CLOSED}
            ORDER BY last_action_at IS NULL, last_action_at DESC, id LIMIT 5`, [id])).rows;
        assert.deepEqual(n.recent_proposals.map((p) => ({ id: p.id, d: p.last_action_at })), closed, `${id}: the closed by their own last action, each with its day`);
        return n;
      };
      for (const id of bodies) {
        const [n, w] = [await ordered(id), await was(id)];
        assert.deepEqual(Object.keys(n).sort(), Object.keys(w).sort(), id);
        assert.deepEqual(others(n), others(w), id);
        // an entry of the closed list is the old one and the day: the same keys, and the same values where both list the bill
        for (const p of n.recent_proposals) {
          const { last_action_at: _d, ...entry } = p;
          const old = w.recent_proposals.find((q) => q.id === p.id);
          if (old) assert.deepEqual(entry, old, p.id);
          assert.ok("last_action_at" in p, p.id);
        }
        assert.ok(w.recent_proposals.every((p) => !("last_action_at" in p)), `${id}: the old body has no such key`);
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

      // a vetoed bill of San Francisco's Board. Writing its row, as any re-read of ours
      // does, moves nothing; a last action of today puts it first.
      const vetoed = (await c.query<{ id: string }>(
        `SELECT id::text FROM public.proposals WHERE status = 'vetoed' AND governing_body_id = $1 ORDER BY id LIMIT 1`, [BOARD])).rows[0];
      assert.ok(vetoed, "a vetoed bill of San Francisco's");
      const before = (await now(BOARD)).recent_proposals;
      await c.query("UPDATE public.proposals SET updated_at = now() + interval '1 day' WHERE id = $1", [vetoed.id]);
      assert.deepEqual((await now(BOARD)).recent_proposals, before, "a row we wrote again is where it was");
      const today: string = (await c.query<{ d: string }>(
        "UPDATE public.proposals SET last_action_at = current_date WHERE id = $1 RETURNING last_action_at::text AS d", [vetoed.id])).rows[0]!.d;
      const [n, w] = [await ordered(BOARD), await was(BOARD)];
      assert.deepEqual([n.recent_proposals[0]!.id, n.recent_proposals[0]!.status, n.recent_proposals[0]!.last_action_at], [vetoed.id, "vetoed", today]);
      assert.ok(!w.recent_proposals.some((p) => p.id === vetoed.id), "the old body never listed it");
      assert.equal(n.recent_proposals.length, 5);
    });
  } finally {
    await c.end();
  }
});
