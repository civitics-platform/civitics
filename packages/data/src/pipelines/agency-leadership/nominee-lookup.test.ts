/**
 * FIX-1436 — resolveNominee with a stubbed client: what each lookup outcome
 * writes. The rule under test is playbook §E13 (only an empty result inserts)
 * and, from cc-461, that a name is taken only among the rows already appointed
 * at the nomination's agency.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { noCounts, resolveNominee, type NominationCounts, type Resolving } from "./index";

type Res = { data: Array<Record<string, unknown>> | null; error: { message: string } | null };

interface Captured {
  inserts: Array<Record<string, unknown>>;
  updates: Array<{ values: Record<string, unknown>; id: string }>;
  lookups: Array<"key" | "name" | "appointed">;
}

/** Covers the shapes resolveNominee uses: select→filter|ilike→order→order (awaited), select→in→eq… (awaited), update→eq, insert→select→single. */
function fakeDb(byKey: Res, byName: Res, captured: Captured, appointed: Res = { data: [], error: null }) {
  const from = (table: string) => {
    if (table === "entity_connections") {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const e: any = { select: () => e, in: () => e, eq: () => e,
        then: (ok: (v: Res) => unknown, bad: (x: unknown) => unknown) => { captured.lookups.push("appointed"); return Promise.resolve(appointed).then(ok, bad); } };
      return e;
    }
    let kind: "key" | "name" = "key";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const q: any = {
      select: () => q,
      filter: () => ((kind = "key"), q),
      ilike: () => ((kind = "name"), q),
      order: () => q,
      then: (ok: (v: Res) => unknown, bad: (e: unknown) => unknown) => {
        captured.lookups.push(kind);
        return Promise.resolve(kind === "key" ? byKey : byName).then(ok, bad);
      },
      update: (values: Record<string, unknown>) => ({
        eq: (_col: string, id: string) => {
          captured.updates.push({ values, id });
          return Promise.resolve({ error: null });
        },
      }),
      insert: (values: Record<string, unknown>) => {
        captured.inserts.push(values);
        return { select: () => ({ single: () => Promise.resolve({ data: { id: "inserted-1" }, error: null }) }) };
      },
    };
    return q;
  };
  return { from };
}

const NOMINEE = { name: "Kevin Warsh", nominationId: "119-855-01", positionTitle: "Chairman of the Board of Governors", agency_id: "frs" };
const FED = "fed-jurisdiction";
const ok = (rows: Array<Record<string, unknown>>): Res => ({ data: rows, error: null });
const err = (message: string): Res => ({ data: null, error: { message } });
const counts = noCounts;
const run = (n: NominationCounts): Resolving => ({ counts: n, lines: [], appointed: new Set() });
const row = (id: string, source: string, source_ids: Record<string, unknown> = {}, created_at = "2026-05-07T00:00:00+00:00") =>
  ({ id, created_at, source_ids, role_title: "A post", is_active: true, metadata: { source } });
const holds = (...ids: string[]): Res => ok(ids.map((from_id) => ({ from_id })));
const captured = (): Captured => ({ inserts: [], updates: [], lookups: [] });

test("a failed lookup by nomination id writes nothing and counts failed", async () => {
  const c = captured();
  const n = counts();
  const id = await resolveNominee(fakeDb(err("statement timeout"), ok([]), c), NOMINEE, FED, run(n));
  assert.equal(id, null);
  assert.deepEqual(n, { ...counts(), failed: 1 });
  assert.deepEqual(c.inserts, []);
  assert.deepEqual(c.updates, []);
  assert.deepEqual(c.lookups, ["key"], "a failed key lookup does not fall through to the name");
});

test("a failed lookup by name writes nothing and counts failed", async () => {
  const c = captured();
  const n = counts();
  const id = await resolveNominee(fakeDb(ok([]), err("statement timeout"), c), NOMINEE, FED, run(n));
  assert.equal(id, null);
  assert.equal(n.failed, 1);
  assert.deepEqual(c.inserts, []);
  assert.deepEqual(c.updates, []);
});

test("two rows carry the nomination id: the oldest is used, the other counted", async () => {
  const c = captured();
  const n = counts();
  const id = await resolveNominee(
    fakeDb(
      ok([
        { id: "newer", created_at: "2026-07-06T04:00:00+00:00" },
        { id: "older", created_at: "2026-05-13T04:00:00+00:00" },
      ]),
      ok([]),
      c,
    ),
    NOMINEE,
    FED,
    run(n),
  );
  assert.equal(id, "older");
  assert.equal(n.duplicates, 1);
  assert.deepEqual(c.inserts, []);
  assert.deepEqual(c.lookups, ["key"]);
});

test("a failed read of who is appointed there writes nothing and counts failed", async () => {
  const c = captured();
  const n = counts();
  const id = await resolveNominee(fakeDb(ok([]), ok([row("plum", "plum_book")]), c, err("statement timeout")), NOMINEE, FED, run(n));
  assert.equal(id, null);
  assert.deepEqual(n, { ...counts(), failed: 1 });
  assert.deepEqual([c.inserts, c.updates], [[], []]);
});

test("the name matches rows and none is appointed at the agency: none taken, the nomination-keyed row inserted", async () => {
  const c = captured();
  const n = counts();
  const r = run(n);
  const id = await resolveNominee(fakeDb(ok([]), ok([row("plum", "plum_book"), row("fec", "fec_bulk_cn")]), c), NOMINEE, FED, r);
  assert.equal(id, "inserted-1");
  assert.deepEqual(n, { ...counts(), inserted: 1, same_name_elsewhere: 1 });
  assert.deepEqual(c.updates, [], "no same-name row is taken");
  assert.deepEqual(c.inserts[0]!["source_ids"], { congress_nomination_id: "119-855-01" });
  assert.deepEqual([r.lines[0]?.took, r.lines[0]?.old_rule], [null, null], "the old rule took neither of two");
});

test("one row of the name is appointed at the agency: taken with the nomination id merged in and nothing else (cc-469 G), no insert", async () => {
  const c = captured();
  const n = counts();
  const id = await resolveNominee(fakeDb(ok([]), ok([row("plum", "plum_book", { plum_id: "p1" })]), c, holds("plum")), NOMINEE, FED, run(n));
  assert.equal(id, "plum");
  assert.deepEqual(c.inserts, []);
  assert.equal(c.updates.length, 1);
  assert.equal(c.updates[0]!.id, "plum");
  assert.deepEqual(c.updates[0]!.values["source_ids"], { plum_id: "p1", congress_nomination_id: "119-855-01" });
  assert.deepEqual(Object.keys(c.updates[0]!.values).sort(), ["source_ids", "updated_at"], "never a name, a role or is_active");
  assert.deepEqual(n, counts());
});

test("several are appointed there: a nominations row, then a PLUM row, then any other, the oldest within a kind", async () => {
  const take = async (...rows: ReturnType<typeof row>[]) => {
    const n = counts();
    return [await resolveNominee(fakeDb(ok([]), ok(rows), captured(), holds(...rows.map((r) => r.id))), NOMINEE, FED, run(n)), n.ambiguous_name];
  };
  const fec = row("fec", "fec_bulk_cn", {}, "2025-01-01T00:00:00+00:00"), plum = row("plum", "plum_book"), nom = row("nom", "congress_nominations", {}, "2026-07-01T00:00:00+00:00");
  assert.deepEqual(await take(fec, plum, nom), ["nom", 1]);
  assert.deepEqual(await take(fec, plum), ["plum", 1]);
  assert.deepEqual(await take(row("late", "plum_book", {}, "2026-08-01T00:00:00+00:00"), plum), ["plum", 1]);
});

test("a Wikidata head's row is not taken by name, nor by a nomination id it carries", async () => {
  const wd = row("wd", "wikidata_agency_leadership", { wikidata_id: "Q1", congress_nomination_id: "119-855-01" });
  const c = captured();
  const n = counts();
  assert.equal(await resolveNominee(fakeDb(ok([wd]), ok([wd]), c, holds("wd")), NOMINEE, FED, run(n)), "inserted-1");
  assert.deepEqual(c.updates, []);
  assert.deepEqual(n, { ...counts(), inserted: 1, same_name_elsewhere: 1 });
});

test("absent by key and by name: inserted", async () => {
  const c = captured();
  const n = counts();
  const id = await resolveNominee(fakeDb(ok([]), ok([]), c), NOMINEE, FED, run(n));
  assert.equal(id, "inserted-1");
  assert.deepEqual(n, { ...counts(), inserted: 1 });
});

test("absent with no federal jurisdiction: nothing inserted, nothing counted (unchanged)", async () => {
  const c = captured();
  const n = counts();
  const id = await resolveNominee(fakeDb(ok([]), ok([]), c), NOMINEE, null, run(n));
  assert.equal(id, null);
  assert.deepEqual(c.inserts, []);
  assert.deepEqual(n, counts());
});

test("cc-482 D: a governor's row is not read at either step: the same answer, counts and line as with none stored", async (t) => {
  // Two runs are compared whole, and an update stamps updated_at: one instant for both.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-26T00:00:00Z") });
  const gov = row("gov", "wikidata_governors", { wikidata_id: "Q1", congress_nomination_id: "119-855-01" }, "2020-01-01T00:00:00+00:00");
  const resolve = async (byKey: ReturnType<typeof row>[], byName: ReturnType<typeof row>[], ...at: string[]) => {
    const c = captured(), r = run(counts());
    return { id: await resolveNominee(fakeDb(ok(byKey), ok(byName), c, holds(...at)), NOMINEE, FED, r), c, counts: r.counts, lines: r.lines };
  };
  const plum = row("plum", "plum_book");
  assert.deepEqual(await resolve([gov], []), await resolve([], []), "by the nomination's id");
  assert.deepEqual(await resolve([], [gov], "gov"), { ...await resolve([], []), c: { ...captured(), inserts: (await resolve([], [])).c.inserts, lookups: ["key", "name"] } }, "alone under the name, appointed there");
  assert.deepEqual(await resolve([], [gov, plum], "gov", "plum"), await resolve([], [plum], "gov", "plum"), "beside a PLUM Book row");
});
