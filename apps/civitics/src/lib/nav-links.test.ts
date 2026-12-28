/**
 * FIX-1576 (cc-513): every link of the nav opens a page. FIX-1119 took one out
 * that did not, and the next was Donors. The nav itself, compiled and drawn
 * (render-tsx.ts); an address is a page of app/ or a redirect of next.config.mjs.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveBrowseParams } from "./browse/legacy";
import { compileScope } from "./browse/scope-tree";
import { loadTsx } from "./render-tsx";

const APP = resolve(__dirname, "..", "..");
const nothing = () => null;

/** What the nav's items open, by their label. */
function navLinks(): Map<string, string> {
  const links = new Map<string, string>();
  const { NavBar } = loadTsx("components/NavBar.tsx", {
    "next/navigation": { usePathname: () => "/" },
    "./GlobalSearch": { GlobalSearch: nothing }, "./AuthButton": { AuthButton: nothing }, "./NotificationsBell": { NotificationsBell: nothing },
    "./PendingLink": { PendingLink: (p: { href: string; children: (busy: boolean) => { props: { children: unknown[] } } }) => { links.set(String(p.children(false).props.children[0]), p.href); return null; } },
  });
  renderToStaticMarkup(createElement(NavBar));
  return links;
}

async function redirects(): Promise<string[]> {
  const config = (await import(pathToFileURL(join(APP, "next.config.mjs")).href)).default;
  return (await config.redirects()).map((r: { source: string }) => r.source);
}

const opens = (href: string, redirected: readonly string[]): boolean => {
  const { pathname } = new URL(href, "http://x");
  return existsSync(join(APP, "app", pathname, "page.tsx")) || redirected.includes(pathname);
};

test("every link of the nav has a page or a redirect", async () => {
  const links = navLinks(), redirected = await redirects();
  assert.ok(links.size >= 14, `found ${links.size}`);
  for (const [label, href] of links) assert.ok(opens(href, redirected), `${label} opens ${href}, which is no page`);
  assert.equal(opens("/donors", redirected), false, "the check sees the link this was filed for");
});

test("Donors opens the search on the donors, as /search reads its address", () => {
  const href = navLinks().get("Donors")!;
  const { state, dropped } = resolveBrowseParams(new URL(href, "http://x").searchParams);
  assert.deepEqual([dropped, compileScope(state.scope).kind, state.q, state.facets], [[], "financial", "", {}]);
});
