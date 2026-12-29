#!/usr/bin/env node
// scripts/check-held-pages.mjs — FIX-1583
//
// A page the edge holds is rendered as nobody. Vercel's cache does not vary by
// cookie, so what a signed-in reader is shown on such a page is what everyone who
// asks for the same address is shown next: a creator's own archived case file, for
// five minutes (cc-519; FIX-786, FIX-795 before it). The comment over `publicPages`
// in next.config.mjs always said no page there reads the viewer. This checks it.
//
// It fails a held page that calls cookies() or headers() (next/headers), or builds
// a cookie client (createServerClient), itself or through a module it imports,
// however far. A page's layouts, templates, loading and not-found files up to app/
// are part of it, and so are the images and route files under a held address.
// Which addresses are held is asked of next.config.mjs, not of a second list here.
//
// The answer is createPublicClient() in the page, or the page in `userScopedPages`.
// A held page that loses its last cookies() call must also say that its reads are
// not kept, `export const fetchCache = "force-no-store"`: that call was what told
// Next, and without it a force-dynamic page's reads are cached for a year.
//
// Not followed: `import type`, a "use client" module (it cannot read the request),
// and a package, whose modules know nothing of Next. A function that only stands in
// the same module counts, so one that reads as nobody has a module of its own.
//
// Opt-out: `// viewer-read-ok: <reason>` on the line of the call or the one above.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { edgeRules, routeOf, stripComments } from "./check-render-timeouts.mjs";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const APP_DIR = join(ROOT, "apps", "civitics");

/** What reads the viewer, and the module it comes from. */
const VIEWER = { cookies: /^next\/headers$/, headers: /^next\/headers$/, createServerClient: /^@civitics\/db$|^@supabase\/ssr$/ };
const ENTRY = /^(page|route|opengraph-image|twitter-image)\.(tsx?|jsx?)$/;
const AROUND = /^(layout|template|loading|not-found|default)\.(tsx?|jsx?)$/;

/** The imports of a module that are there when it runs: [name, what is written between `import` and `from`]. */
export function importsOf(code) {
  const out = [];
  for (const [, clause, name] of code.matchAll(/\b(?:import|export)\s+([\w$*\s{},]*?)\s*from\s*["']([^"']+)["']/g)) {
    if (/^type\s+[\w$*{]/.test(clause)) continue;
    const named = /^\{([^}]*)\}$/.exec(clause.trim())?.[1].split(",").map((s) => s.trim()).filter(Boolean);
    if (named?.length && named.every((s) => /^type\s/.test(s))) continue;
    out.push([name, clause]);
  }
  for (const [, name] of code.matchAll(/\bimport\s*\(?\s*["']([^"']+)["']/g)) out.push([name, "*"]);
  return out;
}

/** Each line of a module that reads the viewer and does not say why it may: [{ line, what }]. */
export function viewerReads(raw) {
  const code = stripComments(raw), lines = raw.split("\n"), found = [];
  const at = (offset, what) => {
    const line = code.slice(0, offset).split("\n").length;
    const says = (l) => /\/\/[ \t]*viewer-read-ok:[ \t]*\S/.test(lines[l - 1] ?? "");
    if (!says(line) && !says(line - 1)) found.push({ line, what });
  };
  for (const [name, clause] of importsOf(code)) {
    for (const [what, from] of Object.entries(VIEWER)) {
      if (!from.test(name)) continue;
      // By whatever name the module gave it.
      const named = new RegExp(`\\b${what}\\b(?:\\s+as\\s+([\\w$]+))?`).exec(clause);
      const whole = /\*\s*(?:as\s+([\w$]+))?/.exec(clause);
      if (!named && !whole) continue;
      const called = named ? `(?<![\\w$.])${(named[1] ?? what).replace(/\$/g, "\\$")}` : `\\b${what}`;
      for (const m of code.matchAll(new RegExp(`${called}\\s*(?:<[^()]*>)?\\s*\\(`, "g"))) {
        if (!/\bfunction\s+$/.test(code.slice(0, m.index))) at(m.index, `${what}()`);
      }
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

function resolveImport(name, from) {
  const at = name.startsWith("@/") ? join(APP_DIR, "src", name.slice(2)) : name.startsWith(".") ? resolve(dirname(from), name) : null;
  if (at === null) return null;
  const tries = [at, ...["ts", "tsx", "js", "jsx", "mjs"].flatMap((x) => [`${at}.${x}`, join(at, `index.${x}`)])];
  return tries.find((p) => /\.(?:tsx?|m?jsx?)$/.test(p) && existsSync(p) && statSync(p).isFile()) ?? null;
}

/** The files a page is made of: itself, and what stands around it up to app/. */
export function partsOf(page) {
  const top = join(APP_DIR, "app"), parts = [page];
  for (let dir = dirname(page); ; dir = dirname(dir)) {
    parts.push(...readdirSync(dir).filter((n) => AROUND.test(n)).map((n) => join(dir, n)));
    if (relative(top, dir) === "" || relative(top, dir).startsWith("..")) return parts;
  }
}

const short = (file) => relative(APP_DIR, file).replaceAll("\\", "/");

/**
 * What reads the viewer in a page, each with the way to it. `read` gives a file's
 * source, for the tests, which plant one.
 */
export function pageReads(page, read = (f) => readFileSync(f, "utf8")) {
  const seen = new Set(), found = [];
  const queue = partsOf(page).map((file) => ({ file, way: file === page ? [] : [short(file)] }));
  while (queue.length > 0) {
    const { file, way } = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const raw = read(file);
    if (/^\s*["']use client["']/m.test(raw)) continue;
    for (const { line, what } of viewerReads(raw)) found.push({ file: short(file), line, what, way });
    for (const [name] of importsOf(stripComments(raw))) {
      const next = resolveImport(name, file);
      if (next) queue.push({ file: next, way: [...way, short(next)] });
    }
  }
  return found;
}

/** Every page, image and route file whose answer the edge holds. */
export async function heldPages() {
  const held = await edgeRules(), pages = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { if (name !== "api" && name !== "node_modules") walk(p); }
      else if (ENTRY.test(name)) {
        const image = /^(opengraph|twitter)-image/.exec(name)?.[0];
        const route = image ? `${routeOf(p).replace(/\/$/, "")}/${image}` : routeOf(p);
        if (held(route)) pages.push({ page: p, route });
      }
    }
  };
  walk(join(APP_DIR, "app"));
  return pages;
}

const IS_MAIN = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (IS_MAIN) await main();

async function main() {
  const pages = await heldPages();
  if (pages.length === 0) throw new Error("no held page was found: next.config.mjs or app/ was not read");
  const bad = pages.map((p) => ({ ...p, reads: pageReads(p.page) })).filter((p) => p.reads.length > 0);
  if (bad.length === 0) {
    console.log(`check:held-pages — OK (${pages.length} held pages, none reads its viewer)`);
    return;
  }
  console.error(`check:held-pages — ${bad.length} of ${pages.length} held page(s) read who is asking, and the edge gives the answer to everyone:\n`);
  for (const { route, page, reads } of bad) {
    console.error(`  ${route}  (${basename(page)})`);
    for (const r of reads) console.error(`      ${r.file}:${r.line}  ${r.what}${r.way.length > 1 ? `  by ${r.way.join(" → ")}` : ""}`);
  }
  console.error(
    [
      "",
      "Read with createPublicClient(), and say `export const fetchCache = \"force-no-store\"`",
      "in a page that has no other cookies() call; or move the page from `publicPages` to",
      "`userScopedPages` in apps/civitics/next.config.mjs. If what is read cannot reach",
      "the answer, put `// viewer-read-ok: <reason>` beside the call. Why: this file's header.",
    ].join("\n"),
  );
  process.exitCode = 1;
}
