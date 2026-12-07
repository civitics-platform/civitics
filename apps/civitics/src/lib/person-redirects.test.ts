// FIX-1475 (cc-370, G6) — the person list's resolver and the officials
// redirect decision the middleware asks. No network: fetch is a fake per list,
// time a settable clock (the official-redirects.test.ts pattern).

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRedirectResolver, ROW_CAP, type RedirectResolver } from "./official-redirects";
import { createPersonRedirectResolver, decideOfficialRedirect, PERSON_REDIRECTS } from "./person-redirects";

const HAG = "ee4b5b14-6d76-4ec4-998b-a66a0a4e9ffe";
const HAG_SEN = "0e5c0b25-7ee7-4763-bb99-337fee90c680";
const VANCE = "2721374b-cafa-4fe0-b340-fafbc1aeefe4";
const VANCE_VP = "b9ad6389-68cf-45ec-bea9-e669c958d4a8";
const UNLINKED = "5201c5c4-7b93-4042-a74f-d494a20e74de";
const SURVIVOR = "893a581e-4fc0-4190-b43f-6afafc7aa917";
const URL_ = "https://proj.supabase.co";
const KEY = "sb_publishable_test";

let clock = 1_700_000_000_000;
let calls: string[] = [];
let logs: string[] = [];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const fakeFetch = (respond: () => Response | Promise<Response>): typeof fetch =>
  (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return respond();
  }) as typeof fetch;

const personRow = (from: string, to: string) => ({ official_id: from, people: { primary_official_id: to } });
const PERSON_LIST = [personRow(HAG_SEN, HAG), personRow(VANCE_VP, VANCE)];

function person(fetchImpl: typeof fetch): RedirectResolver {
  return createPersonRedirectResolver({
    supabaseUrl: URL_, publishableKey: KEY, fetchImpl, now: () => clock, log: (m) => logs.push(m),
  });
}
function retired(rows: Array<{ old_id: string; new_id: string }>): RedirectResolver {
  return createRedirectResolver({
    supabaseUrl: URL_, publishableKey: KEY, fetchImpl: fakeFetch(() => json(rows)), now: () => clock, log: (m) => logs.push(m),
  });
}
const q = (s = "") => new URLSearchParams(s);

beforeEach(() => {
  clock = 1_700_000_000_000;
  calls = [];
  logs = [];
});

describe("person-redirects resolver", () => {
  it("reads the links that are not a person's page row, with each person's page id, at the row cap", async () => {
    const r = person(fakeFetch(() => json(PERSON_LIST)));
    await r.resolve(HAG_SEN);
    assert.deepEqual(calls, [
      `${URL_}/rest/v1/official_person_links?select=official_id,people!person_id(primary_official_id)&evidence_kind=neq.primary_bioguide&limit=${ROW_CAP}`,
    ]);
    assert.equal(PERSON_REDIRECTS.name, "person-redirects");
  });

  it("an other record resolves to the person's page; the page row and an unlinked id resolve to nothing", async () => {
    const r = person(fakeFetch(() => json([...PERSON_LIST, personRow(HAG, HAG)])));
    assert.equal(await r.resolve(HAG_SEN), HAG);
    assert.equal(await r.resolve(HAG_SEN.toUpperCase()), HAG, "UUID_RE is case-insensitive");
    assert.equal(await r.resolve(HAG), null, "a self row is dropped");
    assert.equal(await r.resolve(UNLINKED), null);
    assert.equal(calls.length, 1, "one list read for every lookup inside the TTL");
  });

  it("a failed list fails open and logs once under its own prefix", async () => {
    const r = person(fakeFetch(() => json({ message: "boom" }, 503)));
    assert.equal(await r.resolve(HAG_SEN), null);
    assert.equal(await r.resolve(VANCE_VP), null);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /^\[person-redirects\] list read failed \(HTTP 503\)/);
  });

  it("a malformed list fails open: a non-array body, and rows it cannot read", async () => {
    const r = person(fakeFetch(() => json({ code: "PGRST200", message: "Could not find a relationship" })));
    assert.equal(await r.resolve(HAG_SEN), null);
    assert.match(logs[0]!, /^\[person-redirects\] list read failed \(non-array body\)/);

    logs = [];
    const r2 = person(fakeFetch(() => json([{ official_id: HAG_SEN }, { people: { primary_official_id: HAG } }, null, personRow(VANCE_VP, VANCE)])));
    assert.equal(await r2.resolve(HAG_SEN), null);
    assert.equal(await r2.resolve(VANCE_VP), VANCE);
    assert.equal(logs.length, 0);
  });

  it("a list at the row cap is served and flagged", async () => {
    const rows = Array.from({ length: ROW_CAP }, (_, i) => personRow(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, HAG));
    const r = person(fakeFetch(() => json(rows)));
    assert.equal(await r.resolve("00000000-0000-4000-8000-000000000007"), HAG);
    assert.match(logs[0]!, /^\[person-redirects\] list at the 1,000-row cap/);
  });
});

describe("decideOfficialRedirect", () => {
  it("an other record → 307 to the person's page at that record's row", async () => {
    const d = await decideOfficialRedirect(HAG_SEN, q(), { retired: retired([]), person: person(fakeFetch(() => json(PERSON_LIST))) });
    assert.deepEqual(d, { status: 307, pathname: `/officials/${HAG}`, hash: `#record-${HAG_SEN}` });
  });

  it("the anchor is the lowercase id whatever the request's case", async () => {
    const d = await decideOfficialRedirect(VANCE_VP.toUpperCase(), q(), { retired: retired([]), person: person(fakeFetch(() => json(PERSON_LIST))) });
    assert.deepEqual(d, { status: 307, pathname: `/officials/${VANCE}`, hash: `#record-${VANCE_VP}` });
  });

  it("the person's page and an unlinked official render (null)", async () => {
    const p = person(fakeFetch(() => json(PERSON_LIST)));
    assert.equal(await decideOfficialRedirect(HAG, q(), { retired: retired([]), person: p }), null);
    assert.equal(await decideOfficialRedirect(UNLINKED, q(), { retired: retired([]), person: p }), null);
  });

  it("?record=1 skips the 307 and never reads the person list", async () => {
    const p = person(fakeFetch(() => json(PERSON_LIST)));
    calls = [];
    assert.equal(await decideOfficialRedirect(HAG_SEN, q("record=1"), { retired: retired([]), person: p }), null);
    assert.equal(calls.filter((c) => c.includes("official_person_links")).length, 0);
    const d = await decideOfficialRedirect(HAG_SEN, q("record=0"), { retired: retired([]), person: p });
    assert.equal(d?.status, 307, "only record=1 skips");
  });

  it("the retired-official 308 wins when both lists hold an id, ?record=1 or not", async () => {
    const both = [personRow(HAG_SEN, HAG)];
    for (const s of ["", "record=1"]) {
      const d = await decideOfficialRedirect(HAG_SEN, q(s), {
        retired: retired([{ old_id: HAG_SEN, new_id: SURVIVOR }]),
        person: person(fakeFetch(() => json(both))),
      });
      assert.deepEqual(d, { status: 308, pathname: `/officials/${SURVIVOR}` });
    }
  });

  it("a failed person list fails open: the record renders", async () => {
    const d = await decideOfficialRedirect(HAG_SEN, q(), { retired: retired([]), person: person(fakeFetch(() => { throw new TypeError("fetch failed"); })) });
    assert.equal(d, null);
    assert.match(logs.at(-1)!, /^\[person-redirects\] list read failed \(TypeError: fetch failed\)/);
  });
});
