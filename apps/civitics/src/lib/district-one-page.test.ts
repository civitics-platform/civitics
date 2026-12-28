// cc-465 A–F (FIX-1538) — a district has one page, and the map can be found.
//
// The two layouts are called for real; PostgREST is a stubbed fetch and the
// rows are the clone's (2026-12-24). The pages and the client components are
// JSX, which this runner does not render, so what they draw is read as source;
// a link's href expression is taken from the source and evaluated on a
// district's row and a county's.

import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { jurisdictionHref } from "./jurisdiction-href";
import { jurisdictionTypePlural } from "./jurisdiction-words";
import { jurisdictionMapHref, PLACE_BY_FIPS } from "./district-maps/map-link";
import { LAYER_COUNTS_2024, MAP_YEAR } from "./district-maps/layers-2024";
import { parseView } from "./district-maps/url-state";
import { userJurisdictionHref } from "./user-districts";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const APP = join(__dirname, "..", "..", "app");
const code = (rel: string) =>
  readFileSync(join(APP, rel), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const WA6 = { id: "d5cad923-7ef7-4014-853d-0c0b189b9ebb", type: "district", name: "Washington Congressional District 6" };
const KITSAP = { id: "3181556b-178e-4c41-b893-a170835ea2f6", type: "county", name: "Kitsap County" };
const WA = { id: "64bf2ad8-6990-4e9b-8cd0-12953b71c705", type: "state", name: "Washington" };
const NOBODY = "00000000-0000-4000-8000-000000000000";

const realFetch = globalThis.fetch;
const realError = console.error;
afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

type Answer = { status?: number; body: unknown };
const TIMED_OUT: Answer = { status: 500, body: { message: "canceling statement due to statement timeout", code: "57014" } };
const NONE: Answer = { body: [] };

/** Render a layout with `answers` given to its reads in order: what it threw or returned, and the reads. */
async function layout(which: "jurisdictions" | "districts", id: string, answers: Answer[]) {
  const reads: URL[] = [];
  console.error = () => undefined; // the wrapper logs each degraded read
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const a = answers[reads.length];
    reads.push(url);
    if (!a) throw new Error(`an unexpected read: ${url}`);
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  const mod = which === "jurisdictions"
    ? await import("../../app/jurisdictions/[id]/layout")
    : await import("../../app/districts/[id]/layout");
  let answer: string;
  try {
    const out = await mod.default({ children: "the page", params: Promise.resolve({ id }) });
    answer = String(out);
  } catch (e) {
    answer = (e as { digest?: string }).digest ?? `threw ${(e as Error).message}`;
  }
  return { answer, reads };
}

describe("A — /jurisdictions/<a district> is a permanent redirect to its page", () => {
  it("a district's row redirects, permanently, on the reads the page makes", async () => {
    const { answer, reads } = await layout("jurisdictions", WA6.id, [NONE, { body: [WA6] }]);
    assert.match(answer, /^NEXT_REDIRECT;/);
    assert.ok(answer.includes(`;/districts/${WA6.id};308;`), answer);
    assert.deepEqual(reads.map((r) => r.pathname.split("/").pop()), ["jurisdiction_page_cache", "jurisdictions"]);
  });

  it("a county's row, and a state's from the cache, render the page with no read added", async () => {
    const county = await layout("jurisdictions", KITSAP.id, [NONE, { body: [KITSAP] }]);
    assert.equal(county.answer, "the page");
    assert.equal(county.reads.length, 2);
    const state = await layout("jurisdictions", WA.id, [{ body: [{ jurisdiction_id: WA.id, payload: { jurisdiction: WA } }] }]);
    assert.equal(state.answer, "the page");
    assert.equal(state.reads.length, 1);
  });

  it("a read that timed out decides nothing: no redirect and no 404", async () => {
    const { answer } = await layout("jurisdictions", WA6.id, [NONE, TIMED_OUT]);
    assert.equal(answer, "the page", "the page's assertRenderNotDegraded() ends this render");
  });

  it("the degraded check comes before the redirect, and the page's before its 404", () => {
    const l = code("jurisdictions/[id]/layout.tsx");
    assert.ok(l.indexOf("assertRenderNotDegraded();") < l.indexOf("permanentRedirect(jurisdictionHref"), "the layout");
    const p = code("jurisdictions/[id]/page.tsx");
    assert.match(p, /await loadJurisdiction\(id\);\s*assertRenderNotDegraded\(\);\s*if \(!jurisdiction\) notFound\(\);/);
    assert.match(code("jurisdictions/[id]/load.ts"), /if \(error\) recordDegradedRead\("jurisdiction:base-fallback"/);
  });

  it("generateMetadata does not redirect or throw", () => {
    const p = code("jurisdictions/[id]/page.tsx");
    const meta = p.slice(p.indexOf("export async function generateMetadata"), p.indexOf("export default async function"));
    assert.doesNotMatch(meta, /edirect\(|notFound\(|throw /);
  });
});

describe("B — /districts/<id> of something else", () => {
  it("a state's id and a county's go to their pages, by one read made after the district read", async () => {
    for (const row of [WA, KITSAP]) {
      const { answer, reads } = await layout("districts", row.id, [NONE, { body: [{ id: row.id, type: row.type }] }]);
      assert.ok(answer.startsWith("NEXT_REDIRECT;") && answer.includes(`;/jurisdictions/${row.id};307;`), answer);
      assert.equal(reads.length, 2);
      assert.equal(reads[0]!.searchParams.get("type"), "eq.district");
      assert.equal(reads[1]!.searchParams.get("type"), "neq.district", "so the answer never points back here");
    }
  });

  it("an id nothing has is a 404", async () => {
    const { answer } = await layout("districts", NOBODY, [NONE, NONE]);
    assert.match(answer, /NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK;404/);
    const bad = await layout("districts", "not-a-uuid", []);
    assert.match(bad.answer, /NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK;404/);
  });

  it("a district renders its page and makes no second look", async () => {
    const row = { ...WA6, short_name: "WA-06", parent_id: null, census_geoid: "5306", metadata: { chamber: "upper", state_abbr: "WA", district_id: "026" } };
    const { answer, reads } = await layout("districts", WA6.id, [{ body: [row] }, { body: [] }]);
    assert.equal(answer, "the page");
    assert.deepEqual(reads.map((r) => r.pathname.split("/").pop()), ["jurisdictions", "officials"]);
  });

  it("neither read, timed out, becomes a redirect or a 404", async () => {
    const first = await layout("districts", WA.id, [TIMED_OUT]);
    assert.equal(first.answer, "the page");
    assert.equal(first.reads.length, 1, "nothing was found out, so nothing is looked up");
    const second = await layout("districts", WA.id, [NONE, TIMED_OUT]);
    assert.equal(second.answer, "the page");
    const l = code("districts/[id]/layout.tsx");
    assert.ok(l.indexOf("assertRenderNotDegraded();") < l.indexOf("notFound();"), "the layout checks its own read");
  });
});

describe("C — one function says where a jurisdiction's page is", () => {
  it("a district's is under /districts, every other type's under /jurisdictions", () => {
    assert.equal(jurisdictionHref(WA6), `/districts/${WA6.id}`);
    for (const type of ["state", "county", "city", "federal_district", "country", null]) {
      assert.equal(jurisdictionHref({ id: WA.id, type }), `/jurisdictions/${WA.id}`);
    }
    assert.equal(userJurisdictionHref, jurisdictionHref, "the Desk's old name is the same function");
  });

  // [file, the row's name in the expression, how many links, the row as that site holds it]
  type Row = { id: string; type: string };
  const SITES: Array<[string, string, number, (r: Row) => unknown]> = [
    ["components/cards/JurisdictionCard.tsx", "jurisdiction", 1, (r) => r],
    ["jurisdictions/[id]/components/Sections.tsx", "c", 1, (r) => r],
    ["search/components/explorer/DiscoveryTrees.tsx", "node", 1, (r) => r],
    ["components/GlobalSearch.tsx", "j", 1, (r) => ({ id: r.id, jurisdiction_type: r.type })],
    ["components/GlobalSearch.tsx", "r", 1, (r) => ({ data: { id: r.id, jurisdiction_type: r.type } })],
  ];
  for (const [file, name, count, shape] of SITES) {
    it(`${file} links ${name}: a district to /districts, a county to /jurisdictions`, () => {
      const src = code(file);
      assert.doesNotMatch(src, /`\/jurisdictions\/\$\{/, "no hand-written jurisdiction link is left");
      const calls = [...src.matchAll(/jurisdictionHref\(((?:[^()]|\([^()]*\))*)\)/g)].map((m) => m[1]!)
        .filter((arg) => new RegExp(`(^|[^\\w.])${name}\\b`).test(arg.replace(/\b(id|type):/g, "")));
      assert.equal(calls.length, count, calls.join(" | "));
      const href = new Function("jurisdictionHref", name, `return jurisdictionHref(${calls[0]});`);
      assert.equal(href(jurisdictionHref, shape(WA6)), `/districts/${WA6.id}`);
      assert.equal(href(jurisdictionHref, shape(KITSAP)), `/jurisdictions/${KITSAP.id}`);
    });
  }

  it("api/search/entity hands out the same address", () => {
    const src = code("api/search/entity/route.ts");
    assert.doesNotMatch(src, /`\/jurisdictions\/\$\{/);
    assert.match(src, /select\("id, name, short_name, type, population"\)/);
    const arg = /profile_url: jurisdictionHref\((\{ id, type: data\.type \})\)/.exec(src)![1];
    const href = new Function("jurisdictionHref", "id", "data", `return jurisdictionHref(${arg});`);
    assert.equal(href(jurisdictionHref, WA6.id, WA6), `/districts/${WA6.id}`);
    assert.equal(href(jurisdictionHref, KITSAP.id, KITSAP), `/jurisdictions/${KITSAP.id}`);
  });
});

describe("D — the district page keeps what its twin showed", () => {
  /** A component's props as written, with the page's own name for the id and the name folded to one word each. */
  function props(src: string, tag: string): string[] {
    const m = new RegExp(`<${tag}\\b([\\s\\S]*?)/>`).exec(src);
    assert.ok(m, `<${tag}> is rendered`);
    return m[1]!.replace(/jurisdiction\.short_name \?\? jurisdiction\.name/, "name").trim().split(/\s*\n\s*|\s+(?=\w+=)/).sort();
  }

  it("the three sections, with the jurisdiction page's own props", () => {
    const twin = code("jurisdictions/[id]/page.tsx");
    const here = code("districts/components/DistrictCommunity.tsx");
    for (const tag of ["VerifyConstituentSection", "QASection", "EntityComments"]) {
      assert.deepEqual(props(here, tag), props(twin, tag), tag);
    }
    assert.ok(props(here, "QASection").includes('entityType="jurisdiction"'));
    assert.ok(props(here, "EntityComments").includes("entityId={id}"));
  });

  it("under the representatives, keyed by the district's id, and loaded after the page's own content", () => {
    const page = code("districts/[id]/page.tsx");
    const at = page.indexOf("<DistrictCommunity");
    assert.ok(at > page.indexOf("Representatives{"), "below the representatives");
    assert.match(page.slice(at), /^<DistrictCommunity key=\{[^}]*\}`\} id=\{district\.id\} name=\{district\.short_name \?\? district\.name/);
    const here = code("districts/components/DistrictCommunity.tsx");
    assert.doesNotMatch(here, /^import .*(QASection|EntityComments|VerifyConstituentSection)/m, "no static import of a section");
    assert.equal((here.match(/\bimport\("/g) ?? []).length, 3);
  });
});

describe("cc-472 C — the district page's header has the twin's view count and Follow button", () => {
  const page = code("districts/[id]/page.tsx");
  const twin = code("jurisdictions/[id]/components/JurisdictionHeader.tsx");
  const leaf = code("districts/components/DistrictFollow.tsx");

  it("the tracker, under the twin's key: jurisdiction and the district's id", () => {
    assert.match(twin, /<PageViewTracker entityType="jurisdiction" entityId=\{jurisdiction\.id\} \/>/);
    assert.match(page, /<PageViewTracker entityType="jurisdiction" entityId=\{district\.id\} \/>/);
  });

  it("the button in the header, under the same key, with the district's name", () => {
    const header = page.slice(page.indexOf("<header"), page.indexOf("</header>"));
    assert.match(header, /<DistrictFollow key=\{`follow:\$\{district\.id\}`\} id=\{district\.id\} name=\{district\.name\} \/>/);
    assert.match(twin, /<FollowButton\s+entityType="jurisdiction"\s+entityId=\{jurisdiction\.id\}\s+entityLabel=\{jurisdiction\.name\}\s+\/>/);
    assert.match(leaf, /<part\.FollowButton entityType="jurisdiction" entityId=\{id\} entityLabel=\{name \?\? undefined\} \/>/);
  });

  it("the button's code is loaded after the page's own content", () => {
    assert.doesNotMatch(page, /FollowButton/);
    assert.doesNotMatch(leaf, /^import (?!type).*FollowButton/m, "a type import only");
    assert.match(leaf, /useEffect\(\(\) => \{[\s\S]*?import\("\.\.\/\.\.\/components\/FollowButton"\)/);
  });
});

describe("cc-472 D — a jurisdiction type's plural is a word", () => {
  it("Counties, Cities, Territories and Countries; a regular one keeps its s", () => {
    assert.equal(jurisdictionTypePlural("county", "County"), "Counties");
    assert.equal(jurisdictionTypePlural("city", "City"), "Cities");
    assert.equal(jurisdictionTypePlural("unincorporated_territory", "Territory"), "Territories");
    assert.equal(jurisdictionTypePlural("country", "Country"), "Countries");
    assert.equal(jurisdictionTypePlural("state", "State"), "States");
    assert.equal(jurisdictionTypePlural("federal_district", "Federal District"), "Federal Districts");
    assert.equal(jurisdictionTypePlural("district", "District"), "Districts");
  });

  it("a type with no entry keeps the appended s", () => {
    assert.equal(jurisdictionTypePlural("precinct", "Precinct"), "Precincts");
  });

  it("the child list reads it for more than one, and the label alone for one", () => {
    const src = code("jurisdictions/[id]/components/Sections.tsx");
    assert.match(src, /items\.length === 1 \? label : jurisdictionTypePlural\(type, label\)/);
    assert.doesNotMatch(src, /\$\{label\}\$\{/, "no s put on a label");
  });
});

describe("E — the nav holds the map", () => {
  const src = code("components/NavBar.tsx");
  it("in the first group, after Jurisdictions", () => {
    const groups = src.slice(src.indexOf("const NAV_GROUPS"), src.indexOf("];\n", src.indexOf("const NAV_GROUPS")));
    const first = groups.slice(0, groups.indexOf('label: "Civic"'));
    const items = [...first.matchAll(/label: "([^"]+)",\s*href: "([^"]+)",\s*note: "([^"]+)"/g)].map((m) => m.slice(1));
    assert.deepEqual(items.map((i) => i[0]), ["Officials", "Proposals", "Jurisdictions", "Districts", "Institutions", "Donors"]);
    assert.deepEqual(items[3], ["Districts", "/districts", "map · who holds each seat"]);
  });
  it("the desktop menu and the mobile one both draw NAV_GROUPS' items", () => {
    const [desktop, mobile] = [src.indexOf('aria-label="Main"'), src.indexOf('aria-label="Mobile"')];
    assert.ok(desktop > 0 && mobile > desktop);
    for (const menu of [src.slice(desktop, mobile), src.slice(mobile)]) {
      assert.match(menu, /NAV_GROUPS\.map\(\(group\)/);
      assert.match(menu, /group\.items\.map\(\(item\)[\s\S]*?href=\{item\.href\}/);
    }
  });
});

describe("F — the jurisdictions pages link to the map", () => {
  it("a state's, DC's and a territory's page, by its code", () => {
    const at = (type: string, short_name: string | null) => jurisdictionMapHref({ type, short_name, fips_code: null });
    assert.equal(at("state", "WA"), "/districts?state=wa");
    assert.equal(at("federal_district", "DC"), "/districts?state=dc");
    assert.equal(at("unincorporated_territory", "PR"), "/districts?state=pr");
  });

  it("a county's page, with the county selected in its state's view", () => {
    const href = jurisdictionMapHref({ type: "county", short_name: "Kitsap", fips_code: "53035" })!;
    assert.equal(href, "/districts?state=wa&layer=counties&d=53035");
    assert.deepEqual(parseView(href.slice(href.indexOf("?"))), { state: "wa", layer: "counties", d: "53035", county: null });
  });

  it("no link for a place the bake does not know, or for another type", () => {
    assert.equal(jurisdictionMapHref({ type: "state", short_name: "FR", fips_code: null }), null, "the State of Franklin");
    assert.equal(jurisdictionMapHref({ type: "state", short_name: null, fips_code: null }), null);
    assert.equal(jurisdictionMapHref({ type: "county", short_name: "X", fips_code: "99001" }), null);
    assert.equal(jurisdictionMapHref({ type: "county", short_name: "X", fips_code: null }), null);
    for (const type of ["country", "city", "district"]) {
      assert.equal(jurisdictionMapHref({ type, short_name: "WA", fips_code: "53" }), null, type);
    }
  });

  it("every baked county's GEOID opens the state its file is", () => {
    const dir = join(APP, "..", "public", "maps", String(MAP_YEAR));
    const places = Object.keys(LAYER_COUNTS_2024);
    assert.equal(Object.keys(PLACE_BY_FIPS).length, places.length);
    let n = 0;
    for (const st of places) {
      const file = join(dir, `${st}-counties.json`);
      assert.ok(existsSync(file), file);
      const topo = JSON.parse(readFileSync(file, "utf8")) as { objects: { counties: { geometries: Array<{ properties: { g: string } }> } } };
      for (const g of topo.objects.counties.geometries) {
        n++;
        assert.equal(PLACE_BY_FIPS[g.properties.g.slice(0, 2)], st, `${g.properties.g} is in ${st}`);
      }
    }
    assert.equal(n, 3235);
  });

  it("the page draws the link when there is one; the index's header has its own; neither reads for it", () => {
    const page = code("jurisdictions/[id]/page.tsx");
    assert.match(page, /const mapHref = jurisdictionMapHref\(jurisdiction\);/);
    assert.match(page, /\{mapHref && \([\s\S]*?href=\{mapHref\}[\s\S]*?Districts and counties on the map/);
    const index = code("jurisdictions/page.tsx");
    const header = index.slice(index.indexOf("<header"), index.indexOf("</header>"));
    assert.match(header, /href="\/districts"[\s\S]*?Find a district on the map/);
    assert.equal((index.match(/\.from\("jurisdictions"\)/g) ?? []).length, 2, "the list and the featured places, each with its parent's name (cc-513), and none for the map");
  });
});
