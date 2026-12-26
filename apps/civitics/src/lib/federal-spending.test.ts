/**
 * cc-498 (FIX-1560) — a page that prints a federal contract or grant amount says
 * it is one payment and not the award's total, the org chart counts every
 * contract, and four untrue labels are gone.
 *
 * This runner does not render JSX, so the note is compiled here (as
 * state-office-money.test.ts does) and the wiring of each place is read as
 * source.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { loadAgencyHierarchy, type HierarchyNode } from "./agency-hierarchy";
import { AGENCY_PAGE_AWARDS, agencySpendingBox, awardHref } from "./federal-spending";

const APP = join(__dirname, "..", "..");
const GRAPH = join(APP, "..", "..", "packages", "graph", "src");
const NOTE_FILE = join(GRAPH, "components", "PartialAwardsNote.tsx");

const strip = (s: string) =>
  s.replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const app = (rel: string) => strip(readFileSync(join(APP, "app", rel), "utf8"));
const graph = (rel: string) => strip(readFileSync(join(GRAPH, rel), "utf8"));

// ── The note ────────────────────────────────────────────────────────────────

type Note = {
  PartialAwardsNote: (p: { className?: string }) => ReactNode;
  partialAwardsCellNote: (usual?: string) => string | undefined;
};

/** The note's file, compiled, with its switch as it stands or turned off. */
function note(on: boolean): Note {
  const source = readFileSync(NOTE_FILE, "utf8");
  const line = "export const AWARD_AMOUNTS_PARTIAL: boolean = true;";
  assert.equal(source.split(line).length, 2, "the switch is one line, and it is on");
  const js = ts.transpileModule(on ? source : source.replace(line, line.replace("true", "false")), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  const exports = {} as Note;
  new Function("require", "exports", js)(
    (name: string) => (name === "react/jsx-runtime" ? jsxRuntime : assert.fail(`imports ${name}`)),
    exports,
  );
  return exports;
}
const html = (n: Note) => renderToStaticMarkup(createElement(n.PartialAwardsNote as never, {} as never));

test("A1: the note says the three facts and links to usaspending.gov", () => {
  const out = html(note(true));
  assert.match(out, /These amounts are incomplete\. For most awards we hold one payment, not the total, so a large award can read far too low\. Last loaded October 2026\./);
  assert.match(out, /<a href="https:\/\/www\.usaspending\.gov\/" target="_blank" rel="noopener noreferrer"/);
  assert.equal(note(true).partialAwardsCellNote("contracts + grants"), "Partial: one payment for most awards.");
});

test("A4: the one switch turns the note and the short form off", () => {
  const off = note(false);
  assert.equal(html(off), "");
  assert.equal(off.partialAwardsCellNote("contracts + grants"), "contracts + grants");
  assert.equal(off.partialAwardsCellNote(), undefined);
});

test("A1: 'most awards', not 'each' — some rows do hold a total", () => {
  assert.doesNotMatch(html(note(true)), /each award|per award/);
});

/** Every .ts/.tsx the site is built from, tests apart. */
function sources(): Array<[string, string]> {
  return [join(APP, "app"), join(APP, "src"), GRAPH].flatMap((dir) =>
    (readdirSync(dir, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .map((f): [string, string] => [join(dir, f), strip(readFileSync(join(dir, f), "utf8"))]),
  );
}

test("A4: the words are written in one file, so the switch reaches every place", () => {
  const holders = sources().filter(([, s]) => /one payment (for (each|most)|per) award|amounts are incomplete/i.test(s)).map(([f]) => f);
  assert.deepEqual(holders, [NOTE_FILE]);
});

// ── Where it shows, and when ────────────────────────────────────────────────

test("A2: the donor page's section, only with awards; its box, only with an amount", () => {
  const page = app("donors/[id]/page.tsx");
  const section = page.indexOf("{spendingRows.length > 0 && (");
  assert.ok(section > 0 && page.indexOf("<PartialAwardsNote") > section, "inside the section's own condition");
  assert.equal(page.split("<PartialAwardsNote").length, 2);
  assert.match(page, /note=\{totalSpendingCents > 0 \? partialAwardsCellNote\("contracts \+ grants"\) : undefined\}/);
});

test("A2: the agency page's section and box, and the jurisdiction page's section, only with rows", () => {
  const agency = app("institutions/[id]/page.tsx");
  assert.match(agency, /\{spendingGroups\.length > 0 && <PartialAwardsNote className="mb-3" \/>\}/);
  assert.match(agency, /note=\{spendingBox\.cents > 0 \? partialAwardsCellNote\(\) : undefined\}/);
  assert.match(app("jurisdictions/[id]/page.tsx"), /\{spendingGroups\.length > 0 && \(\s*<Section [^>]*>\s*<PartialAwardsNote className="mb-3" \/>\s*<SpendingSection /);
});

test("A2: the graph's three views, only with an amount; /agencies draws the Hierarchy's own", () => {
  assert.match(graph("SpendingGraph.tsx"), /\{hasData && <PartialAwardsNote /);
  const sankey = graph("SankeyGraph.tsx");
  assert.ok(sankey.indexOf("<PartialAwardsNote") > sankey.indexOf("No contract flows match"), "after the empty state's return");
  const chart = graph("HierarchyGraph.tsx");
  assert.match(chart, /\{showsAmount && \(\s*<div data-theme="terminal"[^>]*>\s*<PartialAwardsNote \/>/);
  assert.match(chart, /const showsAmount = \(nodeSizeBy === "budget" \|\| \(!compact && tree\.id === "root"\)\) && holdsAmount\(tree\);/);
  assert.match(app("agencies/components/HierarchyEmbed.tsx"), /<HierarchyGraph[\s\S]*nodeSizeBy: "budget"/);
});

test("B3: the four labels are gone from every page", () => {
  const untrue = /current FY|FY contract budget|syncs weekly from USASpending/;
  assert.deepEqual(sources().filter(([, s]) => untrue.test(s)).map(([f]) => f), []);
  for (const table of ["institutions/[id]/page.tsx", "jurisdictions/[id]/components/Sections.tsx"]) {
    // Not "Payment year": the old loader's rows, the largest, are dated the day it ran.
    assert.match(app(table), /Year recorded\s*<\/th>/);
    assert.doesNotMatch(app(table), />\s*Year\s*<\/th>/);
  }
});

// ── The agency page's box ───────────────────────────────────────────────────

test("B2: at the page's limit the box is the ten rows listed, and says so", () => {
  const awards = Array.from({ length: AGENCY_PAGE_AWARDS }, () => ({ amount_cents: 5 }));
  const listed = Array.from({ length: 10 }, () => ({ totalCents: 20 }));
  assert.deepEqual(agencySpendingBox(awards, listed), { cents: 200, label: "Ten largest recipients, by type and year" });
  assert.equal(agencySpendingBox(awards, listed.slice(0, 4)).label, "Largest recipients, by type and year");
});

test("B2: under the limit the page has every award, so the box is their total and keeps its label", () => {
  const awards = Array.from({ length: 40 }, () => ({ amount_cents: 5 }));
  const listed = Array.from({ length: 10 }, () => ({ totalCents: 5 }));
  assert.deepEqual(agencySpendingBox(awards, listed), { cents: 200, label: "Spending on record" });
  assert.deepEqual(agencySpendingBox([], []), { cents: 0, label: "Spending on record" });
});

test("A2: an award links to its own USASpending page only by its full key", () => {
  for (const key of ["CONT_AWD_HT940216C0001_9700_-NONE-_-NONE-", "ASST_NON_2237795_049"]) {
    assert.equal(awardHref(`https://www.usaspending.gov/award/${key}/`), `https://www.usaspending.gov/award/${key}/`);
  }
  assert.equal(awardHref("https://www.usaspending.gov/award/HT940216C0001/"), null, "a bare contract number opens nothing");
  assert.equal(awardHref("https://example.com/award/CONT_AWD_1/"), null);
  assert.equal(awardHref(null), null);
  assert.equal(awardHref(undefined), null);
});

// ── The org chart ───────────────────────────────────────────────────────────

const ROW_CAP = 1000; // PostgREST's max_rows
const REFRESHED = "2026-12-24T14:00:00+00:00";

const agency = (id: string, name: string, parent: string | null = null) =>
  ({ id, parent_agency_id: parent, name, short_name: null, acronym: null, agency_type: "federal", is_active: true });

const AGENCIES = [
  agency("army", "Department of the Army", "dod"),
  agency("dod", "Department of Defense"),
  agency("nrc", "Nuclear Regulatory Commission"),
  ...Array.from({ length: 60 }, (_, i) => agency(`small-${i}`, `Small agency ${String(i).padStart(2, "0")}`)),
];

/** The contract rows: 60 small agencies first, then 1,200 for Defense and 30 for the Army. */
const CONTRACTS = [
  ...Array.from({ length: 60 * 20 }, (_, i) => ({ agency_id: `small-${i % 60}`, sector: `s${i % 20}-${i}`, amount_cents: 1 })),
  ...Array.from({ length: 1200 }, (_, i) => ({ agency_id: "dod", sector: `s${i % 20}`, amount_cents: 1_000 + i })),
  ...Array.from({ length: 30 }, () => ({ agency_id: "army", sector: "s0", amount_cents: 7 })),
];
const DEFENSE_CENTS = 1200 * 1_000 + (1199 * 1200) / 2;

/** The rollup of those rows: over 1,000 rows of its own, Defense's last. */
const ROLLUP = [...CONTRACTS.reduce((m, c) => {
  const key = `${c.agency_id}|${c.sector}`;
  const cur = m.get(key) ?? { agency_id: c.agency_id, sector: c.sector, total_cents: 0, award_count: 0, updated_at: REFRESHED };
  cur.total_cents += c.amount_cents;
  cur.award_count += 1;
  return m.set(key, cur);
}, new Map<string, { agency_id: string; sector: string; total_cents: number; award_count: number; updated_at: string }>()).values()];

/** A client whose table reads stop at 1,000 rows and whose function returns one jsonb. */
function client({ rpcError = false }: { rpcError?: boolean } = {}) {
  const tables: Record<string, Array<Record<string, unknown>>> = {
    agencies: AGENCIES, financial_relationships: CONTRACTS, contract_agency_sector_rollup: ROLLUP,
  };
  const read: string[] = [];
  return {
    read,
    from(table: string) {
      read.push(table);
      let rows = tables[table] ?? assert.fail(`reads ${table}`);
      const q = {
        select: () => q,
        order: () => q,
        eq: (col: string, v: unknown) => { rows = rows.filter((r) => r[col] === v); return q; },
        limit: (n: number) => { rows = rows.slice(0, n); return q; },
        maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
        then: (done: (r: unknown) => unknown) => Promise.resolve({ data: rows.slice(0, ROW_CAP), error: null }).then(done),
      };
      return q;
    },
    rpc(name: string) {
      read.push(`${name}()`);
      return Promise.resolve(rpcError ? { data: null, error: { message: "timeout" } } : { data: ROLLUP, error: null });
    },
  };
}

const find = (n: HierarchyNode | null, id: string): HierarchyNode | undefined =>
  !n ? undefined : n.id === id ? n : n.children.map((c) => find(c, id)).find(Boolean);

test("B1: the fixture cuts a plain read of the rows and of the rollup, and loses Defense both ways", async () => {
  for (const table of ["financial_relationships", "contract_agency_sector_rollup"]) {
    const { data } = (await client().from(table).select()) as unknown as { data: Array<{ agency_id: string }> };
    assert.equal(data.length, ROW_CAP);
    assert.ok(!data.some((r) => r.agency_id === "dod"), table);
  }
});

test("B1: the org chart counts every contract of an agency that has more than 1,000", async () => {
  const db = client();
  const res = await loadAgencyHierarchy(db, { agencyType: "federal", root: null });
  assert.ok(res.ok && res.amounts);
  const dod = find(res.body.tree, "dod")!;
  assert.deepEqual([dod.budget_cents, dod.award_count], [DEFENSE_CENTS, 1200], "itself alone, not its sub-agency");
  assert.deepEqual(dod.children.map((c) => [c.id, c.budget_cents, c.award_count]), [["army", 210, 30]]);
  assert.equal(res.body.total_budget_cents, CONTRACTS.reduce((s, c) => s + c.amount_cents, 0));
  assert.equal(res.body.spending_refreshed_at, REFRESHED);
  assert.equal(res.body.tree!.children[0]!.id, "dod", "largest first");
  assert.equal(find(res.body.tree, "nrc")!.budget_cents, 0);
  assert.deepEqual(db.read.sort(), ["agencies", "chord_contract_flows()", "contract_agency_sector_rollup"]);
});

test("B1: rooted at one agency, and at one that is not there", async () => {
  const one = await loadAgencyHierarchy(client(), { agencyType: "federal", root: "dod" });
  assert.ok(one.ok);
  assert.deepEqual([one.body.tree?.id, one.body.tree?.children.length], ["dod", 1]);
  const none = await loadAgencyHierarchy(client(), { agencyType: "federal", root: "gone" });
  assert.ok(none.ok);
  assert.deepEqual([none.body.tree, none.body.total_budget_cents], [null, 0]);
});

test("B1: when the money read fails the chart keeps its shape, with no amount, and is not cached", async () => {
  const res = await loadAgencyHierarchy(client({ rpcError: true }), { agencyType: "federal", root: null });
  assert.ok(res.ok && !res.amounts);
  assert.equal(find(res.body.tree, "army")!.budget_cents, 0);
  assert.deepEqual([res.body.total_budget_cents, res.body.spending_refreshed_at], [0, null]);
  const route = app("api/graph/hierarchy/route.ts");
  assert.match(route, /if \(!result\.amounts\) \{\s*return NextResponse\.json\(result\.body, \{ headers: \{ "Cache-Control": "no-store" \} \}\);/);
  assert.doesNotMatch(route, /financial_relationships/);
});
