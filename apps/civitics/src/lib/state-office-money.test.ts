/**
 * cc-496 (FIX-1561) — a governor's and a state legislator's page says that
 * state campaign money is not loaded yet, and a governor's page can be indexed.
 *
 * The six rows are the clone's shapes (2026-12-26). The clone holds no
 * legislator with federal money on the same row, so that case is the
 * legislator's row with a list. This runner does not render JSX, so DonorWords
 * is compiled here (as governor.test.ts does), and the wiring of the page, the
 * card and the reads is read as source.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";
import ts from "typescript";
import { GOVERNORS_SOURCE as READERS_SOURCE } from "./governor";
import { pageIndexed } from "./official-page-outcome";
import { personFromRow } from "./person-records";
import * as money from "./state-office-money";
import { GOVERNORS_SOURCE, ILLINOIS_MONEY_USE_LINE, illinoisMoneySourceLine, isGovernorRow, isStateOfficeRow, moneyCell, nothingHeldLine, type RowSource } from "./state-office-money";

const APP = join(__dirname, "..", "..", "app");
const code = (rel: string) =>
  readFileSync(join(APP, rel), "utf8").replace(/\r\n/g, "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const none = { record_source: null, openstates_id: null, congress_gov: null };
const ROWS = {
  governor: { ...none, record_source: "wikidata_governors" }, // JB Pritzker
  legislator: { ...none, openstates_id: "ocd-person/0b4a1f0e-0000-0000-0000-000000000000" }, // Anna Moeller
  council: { ...none }, // Kshama Sawant: {"legistar:seattle": "186"}
  member: { ...none, congress_gov: "D000563" },
  candidate: { ...none }, // {"fec_candidate_id": "H2WY00166"}
} satisfies Record<string, RowSource>;

/** DonorWords.tsx, compiled and rendered, its classes dropped. */
function words(row: RowSource, listed: boolean): string {
  const source = readFileSync(join(APP, "officials/components/DonorWords.tsx"), "utf8");
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText;
  const stand: Record<string, unknown> = { "react/jsx-runtime": jsxRuntime, "@/lib/state-office-money": money };
  const exports: { DonorWords?: (p: { stateOffice: boolean; listed: boolean }) => ReactNode } = {};
  new Function("require", "exports", js)((name: string) => stand[name] ?? assert.fail(`imports ${name}`), exports);
  return renderToStaticMarkup(createElement(exports.DonorWords as never, { stateOffice: isStateOfficeRow(row), listed } as never))
    .replace(/ class="[^"]*"/g, "").replace(/&#x27;/g, "'");
}

const NOT_LOADED =
  "<div><p>State campaign money isn't loaded yet</p>" +
  "<p>The donations on Civitics come from the Federal Election Commission, which covers federal races only. " +
  "Money raised for state office is reported to each state, and we haven't loaded those records.</p></div>";
const NO_DATA = "<div><p>No donor data available</p></div>";

// ── A: who ──────────────────────────────────────────────────────────────────

test("A: a governor's row and a legislator's are state offices; a council member's, a member's and a candidate's are not", () => {
  assert.deepEqual(
    Object.entries(ROWS).map(([k, r]) => [k, isStateOfficeRow(r), isGovernorRow(r)]),
    [["governor", true, true], ["legislator", true, false], ["council", false, false], ["member", false, false], ["candidate", false, false]],
  );
});

test("A: by the row's source, never its title; a member of Congress who was a legislator keeps the usual words", () => {
  assert.equal(isStateOfficeRow({ ...none, role_title: "Governor" } as RowSource), false, "a Postal Service governor");
  assert.equal(isStateOfficeRow({ ...ROWS.legislator, congress_gov: "D000563" }), false);
  assert.equal(isStateOfficeRow({ ...none, openstates_id: " " }), false);
  assert.equal(isStateOfficeRow({}), false);
});

test("A: one constant names the pass's source, for the reader and for the words", () => {
  assert.equal(READERS_SOURCE, GOVERNORS_SOURCE);
});

// ── B and C: the donor list's words ─────────────────────────────────────────

test("B: with no donors, a governor's and a legislator's say it is not loaded; the other three keep today's words", () => {
  assert.equal(words(ROWS.governor, false), NOT_LOADED);
  assert.equal(words(ROWS.legislator, false), NOT_LOADED);
  assert.equal(words(ROWS.council, false), NO_DATA);
  assert.equal(words(ROWS.member, false), NO_DATA);
  assert.equal(words(ROWS.candidate, false), NO_DATA);
});

test("C: a legislator with federal money keeps the list, with one line under it; nobody else gets a line", () => {
  assert.equal(words(ROWS.legislator, true), "<p>Federal races only. Money raised for state office isn't loaded yet.</p>");
  for (const r of [ROWS.council, ROWS.member, ROWS.candidate]) assert.equal(words(r, true), "");
  const page = code("officials/[id]/page.tsx");
  assert.match(page, /<DonorWords stateOffice=\{stateOffice\} listed=\{topDonors\.length > 0\} \/>/);
  assert.doesNotMatch(page, /No donor data available/);
});

// ── D: the figures ──────────────────────────────────────────────────────────

test("D: a zero on a state office's row prints a dash that says why; every other row, and every figure, as before", () => {
  const why = { value: "—", note: "State campaign money isn't loaded yet" };
  for (const r of [ROWS.governor, ROWS.legislator]) assert.deepEqual(moneyCell(isStateOfficeRow(r), 0, "$0"), why);
  for (const r of [ROWS.council, ROWS.member, ROWS.candidate]) {
    assert.deepEqual(moneyCell(isStateOfficeRow(r), 0, "$0"), { value: "$0", note: "FEC sync weekly" });
  }
  for (const state of [true, false]) assert.deepEqual(moneyCell(state, 1_250_000, "$13K"), { value: "$13K" });
});

test("D: the page's two cells and the card's two are moneyCell's, and the directory's read marks the row", () => {
  const page = code("officials/[id]/page.tsx"), card = code("officials/components/OfficialCard.tsx"), list = code("../src/lib/officials-directory-read.ts");
  assert.match(page, /moneyCell\(stateOffice, donorCount, donorCount\.toLocaleString\(\)\)/);
  assert.match(page, /moneyCell\(stateOffice, totalDonations, formatMoney\(totalDonations\)\)/);
  assert.match(card, /moneyCell\(stateOffice, donorCount, donorCount\.toLocaleString\(\)\)/);
  assert.match(card, /moneyCell\(stateOffice, totalDonations, formatMoney\(totalDonations\)\)/);
  for (const [name, src] of [["page", page], ["card", card]] as const) assert.doesNotMatch(src, /FEC sync weekly/, name);
  assert.match(list, /record_source:metadata->>source/);
  assert.match(list, /const source = \{ record_source: o\.record_source, \.\.\.o\.source_ids \};/);
  assert.match(list, /state_office: isStateOfficeRow\(source\)/);
});

test("D: a linked state legislator's record that holds nothing does not say it holds no donations", () => {
  const link = (id: string, over: Record<string, unknown>) => ({
    evidence_kind: "reviewed", evidence_ref: "r", linked_at: null,
    officials: { id, role_title: "Representative", tier: "elected", is_active: true, jurisdictions: null, governing_bodies: null, ...over },
  });
  const p = personFromRow({
    person_id: "p",
    people: { id: "p", display_name: "X", primary_official_id: "a", official_person_links: [link("a", ROWS.member), link("b", ROWS.legislator)] },
  })!;
  assert.deepEqual(p.records.map((r) => [r.officialId, r.stateOffice]).sort(), [["a", false], ["b", true]]);
  assert.equal(nothingHeldLine(true), "This record holds no votes of its own. State campaign money isn't loaded yet.");
  assert.equal(nothingHeldLine(false), "This record holds no votes or donations of its own.");
  assert.match(code("officials/components/PersonRecords.tsx"), /if \(holdsNothing\(f\)\) return nothingHeldLine\(stateOffice\);/);
});

test("the three reads carry the columns the rule needs", () => {
  for (const rel of ["officials/_lib/get-official.ts", "officials/_lib/get-official-person.ts"]) {
    for (const col of ["record_source:metadata->>source", "openstates_id:source_ids->>openstates_id", "congress_gov:source_ids->>congress_gov"]) {
      assert.ok(code(rel).includes(col), `${rel}: ${col}`);
    }
  }
});

// ── E: indexing ─────────────────────────────────────────────────────────────

test("E: a governor's empty page is indexed, sitting or former; another empty row's and any failed one are not", () => {
  assert.equal(pageIndexed("skipped", isGovernorRow(ROWS.governor)), true);
  for (const r of [ROWS.legislator, ROWS.council, ROWS.member, ROWS.candidate]) assert.equal(pageIndexed("skipped", isGovernorRow(r)), false);
  for (const g of [true, false]) {
    assert.equal(pageIndexed("ok", g), true);
    assert.equal(pageIndexed("failed", g), false);
  }
  const page = code("officials/[id]/page.tsx");
  assert.match(page, /\.\.\.\(pageIndexed\(outcome, holdsIndexedOffice\(data\)\) \? \{\} : \{ robots: \{ index: false, follow: false \} \}\)/);
});

test("E: the tag alone: what the page reads for an empty row is still decided by the row's record", () => {
  const page = code("officials/[id]/page.tsx");
  assert.equal((page.match(/holdsIndexedOffice\(/g) ?? []).length, 1, "asked for the tag and nowhere else");
  assert.match(page, /contentBearing \? getCachedOfficialPage\(params\.id\) : Promise\.resolve\(\{ data: null \}\)/);
  assert.match(page, /contentBearing \? await getCachedOfficialPage\(params\.id\) : null/);
});

// ── cc-517: Illinois's words, written ahead of the page ─────────────────────

test("cc-517: Illinois's source line names the Board and the files' own day; the statute's two bars are said", () => {
  assert.equal(illinoisMoneySourceLine("2026-12-28"), "Source: Illinois State Board of Elections, files of December 28, 2026.");
  assert.equal(illinoisMoneySourceLine("2027-01-01"), "Source: Illinois State Board of Elections, files of January 1, 2027.");
  assert.match(ILLINOIS_MONEY_USE_LINE, /solicit contributions or for business solicitation \(10 ILCS 5\/9-17\)\.$/);
});
