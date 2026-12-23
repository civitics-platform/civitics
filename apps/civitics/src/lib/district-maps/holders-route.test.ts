// cc-458 L1 — GET /api/districts/holders: its payload, its statuses and its
// cache policy, held while the read behind it became `readHolders`. The
// handler is called for real; PostgREST is a stubbed fetch. The rows are the
// clone's (2026-12-23).

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const WA6 = "d5cad923-7ef7-4014-853d-0c0b189b9ebb";
const PARENT = "64bf2ad8-6990-4e9b-8cd0-12953b71c705";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Answer = { status?: number; body: unknown };
const FAIL: Answer = { status: 500, body: { message: "canceling statement due to statement timeout", code: "57014" } };

/** Call the handler; `answers` are given to its reads in order. */
async function get(id: string, answers: Answer[]) {
  const reads: URL[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const a = answers[reads.length];
    reads.push(url);
    if (!a) throw new Error(`an unexpected read: ${url}`);
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const { GET } = await import("../../../app/api/districts/holders/route");
  const res = await GET(new NextRequest(`http://localhost/api/districts/holders?id=${encodeURIComponent(id)}`));
  return { res, reads, json: (await res.json()) as Record<string, unknown> };
}

const cd = (state: string | null, districtId: string, over: Record<string, unknown> = {}) => ({
  id: WA6, type: "district", name: `${state} ${districtId}`, short_name: `${state}-${districtId}`, census_geoid: null, parent_id: PARENT,
  metadata: { chamber: "congressional", district_id: districtId, ...(state ? { state_abbr: state } : {}) }, ...over,
});

const member = (id: string, full_name: string, district_name: string | null, role_title = "Representative") => ({
  id, full_name, role_title, party: "democrat", photo_url: null, district_name, metadata: {},
  jurisdictions: { short_name: "WA", type: "state" },
});

const EDGE = "public, s-maxage=300, stale-while-revalidate=600";

function assertHeld(res: Response) {
  assert.equal(res.status, 200);
  for (const h of ["CDN-Cache-Control", "Vercel-CDN-Cache-Control"]) assert.equal(res.headers.get(h), EDGE);
}

function assertNotHeld(res: Response, status: number) {
  assert.equal(res.status, status);
  assert.equal(res.headers.get("CDN-Cache-Control"), null);
}

describe("GET /api/districts/holders", () => {
  it("a congressional district: the state's sitting member for its number", async () => {
    const { res, reads, json } = await get(WA6, [
      { body: cd("WA", "06") },
      { body: [member("a", "Emily Randall", "District 6"), member("b", "Adam Smith", "District 9")] },
    ]);
    assertHeld(res);
    assert.deepEqual(json, {
      id: WA6, name: "WA 06", kind: "congressional",
      holders: [{ id: "a", full_name: "Emily Randall", role_title: "Representative", party: "democrat" }],
    });
    assert.equal(reads.length, 2);
    assert.match(reads[0]!.pathname, /\/jurisdictions$/);
    assert.match(reads[1]!.pathname, /\/officials$/);
    assert.equal(reads[1]!.searchParams.get("role_title"), "eq.Representative");
    assert.equal(reads[1]!.searchParams.get("jurisdictions.short_name"), "eq.WA");
  });

  it("a delegate's district (98) and an at-large seat (00): the state's only member", async () => {
    for (const n of ["98", "00"]) {
      const { res, json } = await get(WA6, [{ body: cd("DC", n) }, { body: [member("n", "Eleanor Holmes Norton", null)] }]);
      assertHeld(res);
      assert.deepEqual((json["holders"] as Array<{ id: string }>).map((h) => h.id), ["n"]);
    }
  });

  it("no member for the number is an empty list, and still a held 200", async () => {
    const { res, json } = await get(WA6, [{ body: cd("WA", "06") }, { body: [member("b", "Adam Smith", "District 9")] }]);
    assertHeld(res);
    assert.deepEqual(json["holders"], []);
  });

  it("a row with no state_abbr reads its parent's postal code first", async () => {
    const { res, reads, json } = await get(WA6, [
      { body: cd(null, "06") },
      { body: { short_name: "WA" } },
      { body: [member("a", "Emily Randall", "District 6")] },
    ]);
    assertHeld(res);
    assert.equal(reads.length, 3);
    assert.equal(reads[1]!.searchParams.get("id"), `eq.${PARENT}`);
    assert.equal((json["holders"] as unknown[]).length, 1);
  });

  it("a legislative district: the active officials that carry its key", async () => {
    const row = cd("WA", "026", { metadata: { chamber: "upper", state_abbr: "WA", district_id: "026" } });
    const { res, reads, json } = await get(WA6, [
      { body: row },
      { body: [{ id: "s", full_name: "Deb Krishnadasan", role_title: "State Senator", party: "democrat" }] },
    ]);
    assertHeld(res);
    assert.equal(json["kind"], "upper");
    assert.deepEqual(json["holders"], [{ id: "s", full_name: "Deb Krishnadasan", role_title: "State Senator", party: "democrat" }]);
    assert.equal(reads.length, 2);
    assert.equal(reads[1]!.searchParams.get("metadata->>district_jurisdiction_id"), `eq.${WA6}`);
    assert.equal(reads[1]!.searchParams.get("is_active"), "eq.true");
    assert.equal(reads[1]!.searchParams.get("order"), "full_name.asc");
  });

  it("a state: its senators; a county: nobody, with no second read", async () => {
    const state = await get(WA6, [
      { body: cd("WA", "", { type: "state", name: "Washington", short_name: "WA", metadata: {} }) },
      { body: [member("c", "Maria Cantwell", null, "Senator"), member("m", "Patty Murray", null, "Senator")] },
    ]);
    assertHeld(state.res);
    assert.equal(state.json["kind"], "state");
    assert.equal((state.json["holders"] as unknown[]).length, 2);
    assert.equal(state.reads[1]!.searchParams.get("role_title"), "eq.Senator");
    const county = await get(WA6, [{ body: cd("WA", "", { type: "county", name: "Kitsap County", short_name: "Kitsap", metadata: {} }) }]);
    assertHeld(county.res);
    assert.deepEqual([county.json["kind"], county.json["holders"], county.reads.length], ["county", [], 1]);
  });

  it("refuses a malformed id with no read, answers 404 for no row, and holds neither", async () => {
    const bad = await get("53026", []);
    assertNotHeld(bad.res, 400);
    assert.deepEqual([bad.json, bad.reads.length], [{ error: "id must be a jurisdiction uuid" }, 0]);
    const none = await get(WA6, [{ body: [] }]);
    assertNotHeld(none.res, 404);
    assert.deepEqual(none.json, { error: "No such jurisdiction" });
  });

  it("answers 500 and names the read that failed, and holds none of them", async () => {
    const cases: Array<[string, Answer[]]> = [
      ["the jurisdiction", [FAIL]],
      ["the parent jurisdiction", [{ body: cd(null, "06") }, FAIL]],
      ["the representatives", [{ body: cd("WA", "06") }, FAIL]],
      ["the senators", [{ body: cd("WA", "", { type: "state", short_name: "WA", metadata: {} }) }, FAIL]],
      ["the officials", [{ body: cd("WA", "026", { metadata: { chamber: "lower" } }) }, FAIL]],
    ];
    for (const [what, answers] of cases) {
      const { res, json } = await get(WA6, answers);
      assertNotHeld(res, 500);
      assert.deepEqual(json, { error: `Failed to read ${what}` });
    }
  });
});
