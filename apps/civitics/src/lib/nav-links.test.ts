/**
 * FIX-1576 (cc-513): every link of the nav opens a page. FIX-1119 took one out
 * that did not, and the next was Donors. The nav itself, compiled and drawn
 * (render-tsx.ts); an address is a page of app/ or a redirect of next.config.mjs.
 * So is every page the sitemap lists by name (cc-519): it still had /donors, and /about.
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

test("every page the sitemap lists by name is a page or a redirect", async () => {
  process.env["NEXT_PUBLIC_SUPABASE_URL"] = "http://127.0.0.1:1";
  process.env["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] = "test-key";
  const realFetch = globalThis.fetch, realError = console.error;
  // Nothing is read, so what is left is the list written in the file.
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: "down" }), { status: 503 })) as typeof fetch;
  console.error = nothing;
  try {
    const listed: { url: string }[] = await loadTsx("sitemap.ts")["default"](), redirected = await redirects();
    const paths = listed.map((e) => new URL(e.url).pathname);
    assert.ok(paths.length >= 10 && paths.includes("/") && paths.includes("/officials"), paths.join());
    for (const path of paths) assert.ok(opens(path, redirected), `the sitemap lists ${path}, which is no page`);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
  }
});

test("Donors opens the search on the donors, as /search reads its address", () => {
  const href = navLinks().get("Donors")!;
  const { state, dropped } = resolveBrowseParams(new URL(href, "http://x").searchParams);
  assert.deepEqual([dropped, compileScope(state.scope).kind, state.q, state.facets], [[], "financial", "", {}]);
});
