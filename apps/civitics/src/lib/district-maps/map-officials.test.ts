/**
 * cc-505 (FIX-1553) — the graph's map colors a district by who sits there now.
 *
 * The route itself is called, over a stubbed PostgREST that applies the filters
 * it is sent (postgrest-stub.ts). The rows are the clone's shapes, 2026-12-26.
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { answers } from "../postgrest-stub";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["SUPABASE_SECRET_KEY"] = "test-key";

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

type District = { id: string; name: string; state_abbr: string; chamber: string; district_id: string; geom_geojson: string; floterial: boolean };
const district = (state_abbr: string, district_id: string, chamber = "congressional"): District =>
  ({ id: `${chamber}-${state_abbr}-${district_id}`, name: `${state_abbr} ${district_id}`, state_abbr, chamber, district_id, geom_geojson: `{"type":"Point","coordinates":[0,0]}`, floterial: false });

type Official = {
  id: string; party: string | null; role_title: string; is_active: boolean; district_name: string | null;
  source_ids: Record<string, string>; metadata: Record<string, string>; jurisdictions: { short_name: string; type: string };
};
const TYPE: Record<string, string> = { DC: "federal_district", PR: "unincorporated_territory" };
const member = (id: string, state: string, district_name: string | null, over: Partial<Official> = {}): Official => ({
  id, party: "democrat", role_title: "Representative", is_active: true, district_name, source_ids: { congress_gov: id }, metadata: {},
  jurisdictions: { short_name: state, type: TYPE[state] ?? "state" }, ...over,
});
const legislator = (id: string, at: District, over: Partial<Official> = {}): Official => ({
  id, party: "republican", role_title: "State Representative", is_active: true, district_name: null, source_ids: { openstates_id: id },
  metadata: { district_jurisdiction_id: at.id }, jurisdictions: { short_name: at.state_abbr, type: "state" }, ...over,
});

type Drawn = { districtId: string; measureValue: number | null; officialIds: string[]; primaryParty: string | null };
async function map(band: string, districts: District[], officials: Official[], fail = false) {
  const reads: URL[] = [];
  console.error = () => undefined;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.pathname.endsWith("/rpc/query_districts")) {
      const asked = JSON.parse(String(init?.body)) as { p_chamber: string; p_state: string };
      return json(districts.filter((d) => d.chamber === asked.p_chamber && d.state_abbr === asked.p_state));
    }
    if (url.pathname.endsWith("/jurisdictions")) return json([{ id: "ga", name: "Georgia" }]);
    reads.push(url);
    if (fail) return json({ message: "canceling statement due to statement timeout", code: "57014" }, 500);
    return json(answers(officials, url).map((o) => ({ ...o, ...o.metadata })));
  }) as typeof fetch;
  const { GET } = await import("../../../app/api/graph/voting-divergence/route");
  const res = await GET(new NextRequest(`http://localhost/api/graph/voting-divergence?bandLevel=${band}`));
  const body = await res.json();
  const drawn = Array.isArray(body) ? Object.fromEntries((body as Drawn[]).map((d) => [d.districtId.replace(/^\w+-/, ""), d.officialIds])) : null;
  return { res, body: body as Drawn[], drawn, reads };
}

test("D: a House district is its sitting member's, by state and number", async () => {
  const [ga13, ga14, ny4, wy, dc] = [district("GA", "13"), district("GA", "14"), district("NY", "04"), district("WY", "00"), district("DC", "98")];
  const { drawn, body, reads } = await map("congressional", [ga13, ga14, ny4, wy, dc], [
    // Left, and still holds the key the districts pipeline once wrote: draws nothing.
    member("scott", "GA", "District 13", { is_active: false, metadata: { district_jurisdiction_id: ga13.id } }),
    // Sits, and never had the key.
    member("ga-14", "GA", "District 14", { party: "republican" }),
    // Holds an old key to another district: the number decides.
    member("gillen", "NY", "04", { metadata: { district_jurisdiction_id: ga13.id } }),
    member("hageman", "WY", null, { party: "republican" }),
    member("norton", "DC", null),
    // Not House members of these districts, whatever their title or state.
    member("resident-commissioner", "PR", null),
    member("candidate", "GA", "District 13", { role_title: "Candidate for Representative", source_ids: {} }),
    member("state-rep", "GA", "District 13", { source_ids: { openstates_id: "x" }, metadata: { district_jurisdiction_id: ga13.id } }),
  ]);
  assert.deepEqual(drawn, { "GA-13": [], "GA-14": ["ga-14"], "NY-04": ["gillen"], "WY-00": ["hageman"], "DC-98": ["norton"] });
  const vacant = body.find((d) => d.districtId === ga13.id)!;
  assert.deepEqual([vacant.measureValue, vacant.primaryParty], [null, null], "the map's own words for it: no linked representative");
  assert.deepEqual(body.map((d) => d.measureValue), [null, 1, -1, 1, -1]);
  assert.equal(reads.length, 1, "one read of the members");
});

test("D: two members on one seat both count, and nobody colors two districts", async () => {
  const seats = [district("TX", "18"), district("TX", "19"), district("VT", "00")];
  const { drawn, body } = await map("congressional", seats, [
    member("leaving", "TX", "District 18"), member("arriving", "TX", "District 18", { party: "republican" }), member("tx-19", "TX", "District 19"),
    // An at-large state with two members is nobody's to guess.
    member("vt-a", "VT", null), member("vt-b", "VT", null),
  ]);
  assert.deepEqual(drawn, { "TX-18": ["arriving", "leaving"], "TX-19": ["tx-19"], "VT-00": [] });
  assert.equal(body[0]!.measureValue, 0, "one of each party reads Mixed");
  const colored = Object.values(drawn!).flat();
  assert.equal(new Set(colored).size, colored.length);
});

test("E: a state district is its active legislators', by the OpenStates id and the key: the eight plain titles too", async () => {
  const lower = (state: string) => district(state, "1", "lower"), upper = (state: string) => district(state, "1", "upper");
  const plain = [["NH", "Representative"], ["AZ", "Representative"], ["ND", "Representative"], ["NC", "Representative"], ["FL", "Representative"], ["GA", "Representative"]] as const;
  const states = plain.map(([st]) => lower(st));
  const low = await map("sld_l", [...states, lower("TX")], [
    ...states.map((d, i) => legislator(`rep-${d.state_abbr}`, d, { role_title: plain[i]![1] })),
    legislator("left", lower("TX"), { is_active: false }),
    legislator("no-key", lower("TX"), { metadata: {} }),
    // A House member's old key, should it ever name a state district.
    member("congress", "TX", "District 1", { metadata: { district_jurisdiction_id: lower("TX").id } }),
  ]);
  assert.deepEqual(low.drawn, { ...Object.fromEntries(states.map((d) => [`${d.state_abbr}-1`, [`rep-${d.state_abbr}`]])), "TX-1": [] });
  const up = await map("sld_u", [upper("OH"), upper("IL")], [
    legislator("koehler", upper("OH"), { role_title: "Senator" }), legislator("fowler", upper("IL"), { role_title: "Senator" }),
  ]);
  assert.deepEqual(up.drawn, { "OH-1": ["koehler"], "IL-1": ["fowler"] });
});

test("E: more legislators than one page holds are all read", async () => {
  const seats = Array.from({ length: 1300 }, (_, i) => district("NH", String(i).padStart(4, "0"), "lower"));
  const { drawn, reads } = await map("sld_l", seats, seats.map((d) => legislator(`o-${d.district_id}`, d)));
  assert.equal(Object.values(drawn!).filter((ids) => ids.length === 1).length, 1300);
  assert.equal(reads.length, 2);
});

test("the state band answers as it did: its rows, and no color", async () => {
  const { body, reads } = await map("state", [], [member("m", "GA", "District 1")]);
  assert.deepEqual([body.map((d) => [d.districtId, d.officialIds, d.measureValue]), reads.length], [[["ga", [], null]], 0]);
});

test("a read that fails is an error, never a map of empty seats, and is not held", async () => {
  const { res, body } = await map("congressional", [district("GA", "14")], [member("ga-14", "GA", "District 14")], true);
  assert.equal(res.status, 500);
  assert.match(JSON.stringify(body), /the sitting Representatives read failed/);
  assert.equal(res.headers.get("Vercel-CDN-Cache-Control"), null);
});
