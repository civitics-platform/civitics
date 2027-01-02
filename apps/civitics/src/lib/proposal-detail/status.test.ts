/**
 * cc-542 (FIX-1600): a city's bill prints its clerk's own word in our colour, every
 * other proposal our word, and no page prints a state as the database spells it.
 *
 * The surfaces themselves, compiled and drawn (render-tsx.ts) over a stubbed API
 * under the real client: the bill's page with its related list, head and
 * structured data, its share image, the card, a council's two lists, and the
 * legislation linked to an initiative. The rows are the clone's (2027-01-02).
 */

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsx, settle } from "../render-tsx";
import { enumValues } from "./enums.test-helper";
import { clerksWord, PROPOSAL_STATUS_BADGES, proposalStatusBadge, statusLabel } from "./status";

process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";

const realFetch = globalThis.fetch, realError = console.error;
afterEach(() => { globalThis.fetch = realFetch; console.error = realError; });

// ── The rows ────────────────────────────────────────────────────────────────

const ID = "8c706577-d1b7-4535-a445-b51885dfe5bd";
type Row = { id: string; title: string; type: string; status: string; metadata: Record<string, unknown>; is_synthetic: boolean };
const row = (over: Partial<Row>): Row => ({ id: ID, title: "A title", type: "bill", status: "introduced", metadata: {}, is_synthetic: false, ...over });
const city = (client: string, word: unknown, status: string, type = "ordinance") => row({ type, status, metadata: { legistar_client: client, legistar_status: word, legistar_matter_type: "Minutes (Min)" } });

const LONGEST = "30 Day Rule Pending Approval As To Form";
/** Each row, what every surface calls it, and whose colour it has. */
const ROWS: Array<[name: string, row: Row, says: string]> = [
  ["adopted", city("seattle", "Adopted", "enacted", "other"), "Adopted"],
  ["confirmed", city("seattle", "Confirmed", "enacted", "appointment"), "Confirmed"],
  ["agenda ready", city("austintexas", "Agenda Ready", "introduced"), "Agenda Ready"],
  ["the longest word", city("sfgov", LONGEST, "introduced"), LONGEST],
  ["a city's with no word", city("sfgov", null, "enacted"), "Enacted"],
  ["a city's with a blank word", city("sfgov", "  ", "failed"), "Failed"],
  ["a federal bill", row({ status: "enacted", metadata: { latest_action: "Became Public Law" } }), "Enacted"],
  ["a state's bill", row({ status: "passed_chamber", metadata: { source: "openstates" } }), "Passed Chamber"],
  ["a synthetic one", row({ status: "failed", is_synthetic: true }), "Failed"],
  ["a word with no city", row({ status: "failed", metadata: { legistar_status: "Adopted" } }), "Failed"],
  ["vetoed", row({ status: "vetoed" }), "Vetoed"],
  ["tabled", row({ status: "tabled" }), "Tabled"],
];

// ── The function ────────────────────────────────────────────────────────────

test("every state has a label and a colour; one that is not in the table reads as words", () => {
  const states = enumValues("proposal_status");
  assert.deepEqual(Object.keys(PROPOSAL_STATUS_BADGES).sort(), [...states].sort(), "a new state needs a label here");
  for (const s of states) assert.doesNotMatch(statusLabel(s), /_|^[a-z]/, s);
  assert.deepEqual(proposalStatusBadge({ status: "sent_to_mayor" }), { label: "Sent to mayor", color: PROPOSAL_STATUS_BADGES["tabled"]!.color });
});

test("the word is the clerk's as written, trimmed and nothing else; the colour is always our state's", () => {
  for (const [name, r, says] of ROWS) assert.deepEqual(proposalStatusBadge(r), { label: says, color: PROPOSAL_STATUS_BADGES[r.status]!.color }, name);
  assert.equal(clerksWord({ legistar_client: "seattle", legistar_status: " Full Council  Agenda Ready " }), "Full Council  Agenda Ready");
  for (const m of [null, undefined, {}, { legistar_client: "seattle" }, { legistar_client: "seattle", legistar_status: 7 }, { legistar_client: "", legistar_status: "Adopted" }]) assert.equal(clerksWord(m), null);
});

test("a list with words of its own keeps them for our states, and takes ours for a state it lacks", () => {
  const own = { introduced: { label: "Proposed", color: "its-own" } };
  assert.deepEqual(proposalStatusBadge(row({}), own), { label: "Proposed", color: "its-own" });
  assert.deepEqual(proposalStatusBadge(city("austintexas", "Agenda Ready", "introduced"), own), { label: "Agenda Ready", color: "its-own" });
  assert.deepEqual(proposalStatusBadge(row({ status: "vetoed" }), own), PROPOSAL_STATUS_BADGES["vetoed"]);
});

// ── The surfaces ────────────────────────────────────────────────────────────

const nothing = () => null;
const blank = new Proxy({}, { get: (_, k) => (k === "__esModule" ? true : nothing) });
/** Every component of app/ stands aside, but the ones named. */
const only = (real: readonly string[], given: Record<string, unknown> = {}): Record<string, unknown> => new Proxy(given, {
  has: (t, n) => n in t || (typeof n === "string" && n.startsWith(".") && !real.includes(n)),
  get: (t, n) => t[n as string] ?? blank,
});
const SHELL = {
  "next/navigation": { notFound: () => assert.fail("not found"), permanentRedirect: () => assert.fail("redirected") },
  "next/dynamic": { __esModule: true, default: () => nothing },
  "next/link": { __esModule: true, default: nothing },
  "@civitics/graph": { Icon: nothing },
  "@/lib/slow-mode": { getSlowMode: async () => null },
};

/** Answers each table's read, and [] for the rest. */
function api(tables: Record<string, unknown>) {
  console.error = nothing;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    return new Response(JSON.stringify(tables[url.pathname.split("/").pop()!] ?? []), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const draw = async (node: unknown) => renderToStaticMarkup(createElement("div", null, await settle(node, true))).replace(/<!-- -->/g, "");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
/** The words inside the spans that carry a state's colour. */
const badges = (html: string, colour: string) => [...html.matchAll(/<span class="([^"]*)">(.*?)<\/span>/g)].filter((m) => m[1]!.includes(colour)).map((m) => text(m[2]!));
const colourOf = (r: Row) => PROPOSAL_STATUS_BADGES[r.status]!.color;

test("the bill's page: the badge, the Details row, the related list, the head's description and the structured data", async () => {
  for (const [name, r, says] of ROWS) {
    api({ proposals: [{ ...r, id: "r", title: "Another" }] });
    const page = loadTsx("proposals/[id]/page.tsx", only([], {
      ...SHELL,
      "../_lib/get-proposal": {
        getCachedCongressRefs: async () => null,
        getCachedProposal: async () => ({ ...r, summary_plain: null, introduced_at: null, last_action_at: null, external_url: null, primary_source: null, bill_details: null, attribution: null }),
      },
      "../components/agencyNames": { AGENCY_FULL_NAMES: {} },
    }));
    const html = await draw(await page["default"]({ params: { id: ID } }));
    assert.deepEqual(badges(html, colourOf(r)), [says, says], `${name}: the badge and the related list`);
    assert.match(text(html), new RegExp(`Details .* Status ${says}`), name);
    assert.match(html, new RegExp(`"description":"[^"]* · ${says}"`), name);
    assert.equal((await page["generateMetadata"]({ params: { id: ID } })).description, `${r.type} · ${says}`, name);
  }
});

test("the card, from the row the lists read: cards.ts sends the word with it", async () => {
  const { ProposalCard } = loadTsx("proposals/components/ProposalCard.tsx", only([], SHELL));
  const { withSummaries } = loadTsx("proposals/_lib/cards.ts", only([], { "../components/agencyNames": { AGENCY_FULL_NAMES: {} } }));
  const none = { from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: [] }) }) }) }) };
  for (const [name, r, says] of ROWS) {
    const [card] = await withSummaries(none, [{ ...r, summary_plain: null, summary_model: null, introduced_at: null }]);
    assert.deepEqual(badges(await draw(createElement(ProposalCard, { proposal: card })), colourOf(r)), [says], name);
  }
});

test("the share image", async () => {
  for (const [name, r, says] of ROWS) {
    api({ proposals: r });
    let drawn: ReactElement | null = null;
    const image = loadTsx("proposals/[id]/opengraph-image.tsx", {
      "next/og": { ImageResponse: class { constructor(el: ReactElement) { drawn = el; } } },
      "../../_og/fonts": { loadOgFonts: async () => [] },
    });
    await image["default"]({ params: { id: ID } });
    assert.ok(text(renderToStaticMarkup(drawn!)).includes(`· ${says.toUpperCase()} `), `${name}: ${text(renderToStaticMarkup(drawn!))}`);
  }
});

test("a council's two lists: the clerk's word; for a row that is no city's, the page's own words, and ours for a state it has none for", async () => {
  const own: Record<string, string> = { introduced: "Proposed", in_committee: "In Review" };
  const rows = [...ROWS.map(([name, r, says]) => [name, r, clerksWord(r.metadata) ?? own[r.status] ?? says] as const), ["in committee", row({ status: "in_committee" }), "In Review"] as const];
  api({
    institutions: { id: ID, type: "municipal_council", name: "City Council", source_table: "governing_body", is_active: true, metadata: {}, is_synthetic: false },
    get_gb_page: { active_proposals: rows.map(([, r], i) => ({ ...r, id: `a${i}` })), recent_proposals: rows.map(([, r], i) => ({ ...r, id: `r${i}` })) },
  });
  const page = loadTsx("institutions/[id]/page.tsx", only([], { ...SHELL, "@civitics/graph/partial-awards-note": blank }));
  const html = await draw(await page["default"]({ params: Promise.resolve({ id: ID }) }));
  const printed = [...html.matchAll(/<span class="(?:shrink-0 )?rounded px-2\.5 py-0\.5 text-xs font-medium [^"]*">([^<]*)<\/span>/g)].map((m) => m[1]);
  const wanted = rows.map(([, , says]) => says);
  assert.deepEqual(printed, [...wanted, ...wanted]);
});

test("an initiative's linked legislation prints the clerk's word as written, and any other row's state as it did", () => {
  const page = readFileSync(join(__dirname, "..", "..", "..", "app", "initiatives", "[id]", "page.tsx"), "utf8").replace(/\r\n/g, "\n");
  assert.match(page, /clerks_word: +clerksWord\(meta\),/);
  assert.match(page, /\$\{p\.clerks_word \? "" : "capitalize"\}`\}>\s*\{p\.clerks_word \?\? p\.status\?\.replace\(\/_\/g, " "\)\}/);
});
