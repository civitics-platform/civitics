#!/usr/bin/env node
// test-check-render-timeouts.mjs — FIX-1227
//
// Fixture suite for check-render-timeouts.mjs's second rule: a `revalidate`
// page that reads through withDbTimeout must call assertRenderNotDegraded(), and
// its third (FIX-1570): one that reads searchParams calls assertListLoaded(). Its
// fourth (FIX-1575): so does any held index with a list, however it came to be
// rendered per request.
// Dependency-free, same shape as the other scripts/test-*.mjs suites. The
// wrong-but-green shapes (rule 105) are the ones a lexical check could be
// fooled by: the helper named only in a comment, `revalidate` only in a
// comment, an opt-out with no reason.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { degradedHelperOffence, edgeRules, importedSources, ownListOffence, pageOffence, routeOf } from "./check-render-timeouts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

let pass = 0;
let fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name}${detail ? `\n      ${detail}` : ""}`); }
}

const READ = `const { data } = await withDbTimeout(sb.from("t").select("x"), 3000, "p:t");\n`;
const HEADER = `export const revalidate = 300;\n`;

console.log("check:render-timeouts rule 2 — fixtures");

check("a revalidate page that reads and never calls the helper FAILS",
  degradedHelperOffence(HEADER + READ) !== null);
check("…the generic-typed call form counts as a read",
  degradedHelperOffence(HEADER + `await withDbTimeout<{ data: X }>(q, 3000, "p");\n`) !== null);
check("…and so does withDbTimeoutValue",
  degradedHelperOffence(HEADER + `await withDbTimeoutValue(p, 2000, "p");\n`) !== null);
check("calling the helper PASSES",
  degradedHelperOffence(HEADER + READ + `assertRenderNotDegraded();\n`) === null);
check("the helper named only in a comment still FAILS",
  degradedHelperOffence(HEADER + READ + `// TODO: assertRenderNotDegraded();\n`) !== null);
check("`revalidate` only in a comment is not a revalidate page",
  degradedHelperOffence(`// export const revalidate = 300;\n` + READ) === null);
check("a force-dynamic page (no revalidate) is out of scope",
  degradedHelperOffence(`export const dynamic = "force-dynamic";\n` + READ) === null);
check("a revalidate page with no withDbTimeout read is out of scope",
  degradedHelperOffence(HEADER + `export default function P() { return null; }\n`) === null);
check("`// degraded-ok: <reason>` PASSES",
  degradedHelperOffence(HEADER + READ + `// degraded-ok: static reference data, a stale empty list is fine\n`) === null);
check("`// degraded-ok:` with no reason still FAILS",
  degradedHelperOffence(HEADER + READ + `// degraded-ok:\nconst x = 1;\n`) !== null);

console.log("check:render-timeouts rule 3 — a page rendered per request (FIX-1570)");
{
  const PER_REQUEST = HEADER + `export default async function P({ searchParams }) {\n` + READ;
  const planted = PER_REQUEST + `assertRenderNotDegraded();\n`;
  check("a planted page that reads searchParams and calls the old helper FAILS",
    /rendered per request/.test(degradedHelperOffence(planted) ?? ""));
  check("…with `degraded-ok` too", degradedHelperOffence(planted + `// degraded-ok: x\n`) !== null);
  check("…and with no `revalidate`", degradedHelperOffence(planted.replace(HEADER, "")) !== null);
  check("…and calling neither FAILS", /assertListLoaded/.test(degradedHelperOffence(PER_REQUEST) ?? ""));
  check("calling assertListLoaded PASSES", degradedHelperOffence(PER_REQUEST + `assertListLoaded(lost);\n`) === null);
  check("…but not under a loading.tsx",
    /loading\.tsx/.test(degradedHelperOffence(PER_REQUEST + `assertListLoaded(lost);\n`, { hasLoading: true }) ?? ""));
  check("a revalidate page with no searchParams must still call the old one",
    /assertRenderNotDegraded/.test(degradedHelperOffence(HEADER + READ + `assertListLoaded(lost);\n`) ?? ""));
  check("`searchParams` only in a comment is not a per-request page",
    degradedHelperOffence(HEADER + READ + `// no searchParams here\nassertRenderNotDegraded();\n`) === null);
}

console.log("check:render-timeouts rule 4 — a held index with a list, rendered per request (FIX-1575)");
{
  const LIST = `const { data } = await withDbTimeout(sb.from("t").select("x").order("name").limit(200), 3000, "p:t");\n`;
  const page = (top, body = LIST) => `${top}\nexport default async function P() {\n${body}}\n`;
  const WAYS = {
    "force-dynamic": page(`export const dynamic = "force-dynamic";`),
    "revalidate = 0": page(`export const revalidate = 0;`),
    "cookies()": page("", `const jar = await cookies();\n${LIST}`),
    "headers()": page("", `const h = headers();\n${LIST}`),
    "noStore()": page("", `noStore();\n${LIST}`),
    "searchParams": `export default async function P({ searchParams }) {\n${LIST}}\n`,
  };
  for (const [way, src] of Object.entries(WAYS)) {
    check(`a planted page, per request by ${way}, FAILS`, /assertListLoaded/.test(ownListOffence(src) ?? ""));
    check("…and PASSES once it calls the helper", ownListOffence(src + "assertListLoaded(lost);\n") === null);
  }
  const planted = WAYS["force-dynamic"];
  check("…the helper named only in a comment still FAILS", ownListOffence(planted + "// assertListLoaded(lost);\n") !== null);
  check("…`degraded-ok` with a reason PASSES, and without one FAILS",
    ownListOffence(planted + "// degraded-ok: x\n") === null && ownListOffence(planted + "// degraded-ok:\n") !== null);
  const bare = page(`export const dynamic = "force-dynamic";`, `const rows = await load();\n`);
  check("a list read by a module the page imports is the page's", ownListOffence(bare, { imported: [LIST] }) !== null);
  check("…and so is the request it reads there", ownListOffence(page("", LIST), { imported: ["const jar = await cookies();\n"] }) !== null);
  check("a page not rendered per request is rule 2's", ownListOffence(page("", LIST)) === null);
  check("one the edge does not hold, and a record's own page, are out of scope",
    ownListOffence(planted, { held: false }) === null && ownListOffence(planted, { index: false }) === null);
  check("a read of one row is no list", ownListOffence(planted.replace('.order("name").limit(200)', ".limit(1).maybeSingle()")) === null);

  const held = await edgeRules();
  const is = (want, routes) => routes.every((r) => held(r) === want);
  check("held is what next.config.mjs says", is(true, ["/", "/agencies", "/commons", "/officials/x", "/dashboard"])
    && is(false, ["/desk", "/initiatives", "/investigations", "/dashboard/notifications", "/admin/grants", "/privacy", "/agenciesx"]));
}

console.log("check:render-timeouts rules 2, 3 and 4 — the live tree");
{
  const APP = join(HERE, "..", "apps", "civitics", "app");
  const pages = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) { if (n !== "api" && n !== "node_modules") walk(p); }
      else if (n === "page.tsx") pages.push(p);
    }
  };
  walk(APP);
  const scoped = pages.filter((p) => /\bexport\s+const\s+revalidate\s*=\s*\d+/.test(readFileSync(p, "utf8")));
  check("the 12 revalidate pages are found", scoped.length >= 12, `found ${scoped.length}`);
  const held = await edgeRules();
  const bad = pages.filter((p) => pageOffence(p, held) !== null);
  check("…and every page calls the helper it should", bad.length === 0, bad.join(", "));
  const listed = pages.filter((p) => /\bassertListLoaded\s*\(/.test(readFileSync(p, "utf8"))).map((p) => basename(dirname(p))).sort();
  check("the seven list pages call assertListLoaded",
    listed.join() === "agencies,commons,institutions,investigations,jurisdictions,officials,proposals", listed.join());
  const without = (p) => readFileSync(p, "utf8").replace(/\bassertListLoaded\s*\([^)]*\)\s*;?/g, "");
  const seen = pages.filter((p) => listed.includes(routeOf(p).slice(1)))
    .filter((p) => ownListOffence(without(p), { imported: importedSources(p), held: held(routeOf(p)) }) !== null);
  // /investigations calls it too, but is not held since FIX-1583: rule 4 asks nothing of it.
  check("…and rule 4 sees each held one without it", seen.length === 6 && !seen.some((p) => routeOf(p) === "/investigations"), seen.map(routeOf).join());
  // Each one would fail without it — the rule is not passing by accident.
  const bites = scoped.filter((p) => {
    const stripped = readFileSync(p, "utf8").replace(/\b(?:assertRenderNotDegraded|assertListLoaded)\s*\([^)]*\)\s*;?/g, "");
    return degradedHelperOffence(stripped) !== null;
  });
  check("…and each FAILS with the helper removed", bites.length === scoped.length, `${bites.length}/${scoped.length}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
