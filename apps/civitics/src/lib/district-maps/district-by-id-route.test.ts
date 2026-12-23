// cc-455 K2 — GET /api/districts?id=: validated, public, edge-cached on the
// 200 only, and one query_districts call by id. The handler is called for
// real; PostgREST is a stubbed fetch.

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const ID = "d5cad923-7ef7-4014-853d-0c0b189b9ebb";
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function get(id: string, answer: { status: number; body: unknown }) {
  const calls: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input instanceof Request ? input.url : input), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const { GET } = await import("../../../app/api/districts/route");
  const res = await GET(new NextRequest(`http://localhost/api/districts?id=${encodeURIComponent(id)}`));
  return { res, calls, json: (await res.json()) as { features?: Array<{ id: string; geometry: { type: string } }> } };
}

const row = {
  id: ID, name: "Washington Congressional District 6", short_name: "WA-6", state_abbr: "WA",
  chamber: "congressional", district_id: "06",
  geom_geojson: '{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]]}',
};

describe("GET /api/districts?id=", () => {
  it("answers one feature, edge-cached five minutes, from one read by id", async () => {
    const { res, calls, json } = await get(ID, { status: 200, body: [row] });
    assert.equal(res.status, 200);
    assert.equal(json.features?.length, 1);
    assert.equal(json.features?.[0]?.id, ID);
    assert.equal(json.features?.[0]?.geometry.type, "Polygon");
    for (const h of ["CDN-Cache-Control", "Vercel-CDN-Cache-Control"]) {
      assert.equal(res.headers.get(h), "public, s-maxage=300, stale-while-revalidate=600");
    }
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.url, /\/rest\/v1\/rpc\/query_districts$/);
    assert.deepEqual(calls[0]!.body, { p_id: ID, p_simplify_tolerance: 0.0005, p_limit: 1 });
  });

  it("refuses a malformed id without a read, and caches no refusal", async () => {
    for (const bad of ["", "6", "53026", `${ID}'`]) {
      const { res, calls } = await get(bad, { status: 200, body: [row] });
      assert.equal(res.status, 400, bad);
      assert.equal(calls.length, 0);
      assert.equal(res.headers.get("CDN-Cache-Control"), null);
    }
  });

  it("answers 404 for no row and 500 for a failed read, neither cached", async () => {
    const none = await get(ID, { status: 200, body: [] });
    assert.equal(none.res.status, 404);
    assert.equal(none.res.headers.get("CDN-Cache-Control"), null);
    const failed = await get(ID, { status: 500, body: { message: "canceling statement due to statement timeout", code: "57014" } });
    assert.equal(failed.res.status, 500);
    assert.equal(failed.res.headers.get("CDN-Cache-Control"), null);
  });
});
