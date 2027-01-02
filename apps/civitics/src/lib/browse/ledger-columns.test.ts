/**
 * cc-544: the explorer's SOURCE column holds the name of a city's site, which the
 * search names once FIX-1589's function is on prod, and the cell says it whole.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { loadTsx } from "../render-tsx";

const { ledgerColumnDefs } = loadTsx("search/components/explorer/ledger-columns.tsx");
const source = ledgerColumnDefs("proposal").find((c: { id: string }) => c.id === "source");
const cell = (primary_source: string | null): string => renderToStaticMarkup(createElement("td", null, source.render({ primary_source })));

test("the SOURCE cell is wide enough for the longest site, in letters of its own type, and carries the whole name", () => {
  const html = cell("austintexas.legistar.com");
  assert.match(html, /^<td><span class="[^"]*\bfont-mono\b[^"]*" title="austintexas\.legistar\.com">austintexas\.legistar\.com<\/span><\/td>$/);
  const letters = Number(/\bmax-w-\[(\d+)ch\]/.exec(html)?.[1]);
  // the sites cc-543's file names, the longest first
  for (const site of ["austintexas.legistar.com", "seattle.legistar.com", "sfgov.legistar.com", "courtlistener.com", "regulations.gov", "openstates.org", "congress.gov"]) {
    assert.ok(site.length <= letters, `${site} has ${site.length} letters, the column ${letters}`);
    assert.ok(cell(site).includes(`title="${site}"`), site);
  }
});

test("a row with no source prints a dash and no title", () => {
  assert.match(cell(null), /^<td><span class="[^"]*">—<\/span><\/td>$/);
});
