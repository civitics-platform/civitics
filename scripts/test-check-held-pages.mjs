#!/usr/bin/env node
// test-check-held-pages.mjs — FIX-1583
//
// Fixture suite for check-held-pages.mjs: what counts as reading the viewer, how far
// a page's imports are followed, and that the live tree's held pages read as nobody.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { edgeRules } from "./check-render-timeouts.mjs";
import { heldPages, importsOf, pageReads, partsOf, viewerReads } from "./check-held-pages.mjs";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..", "apps", "civitics");
const at = (...p) => join(APP, "app", ...p);

let pass = 0, fail = 0;
function check(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name}${detail ? `\n      ${detail}` : ""}`); }
}
const what = (src) => viewerReads(src).map((r) => `${r.line} ${r.what}`).join();

console.log("check:held-pages — what reads the viewer");
{
  const NEXT = `import { cookies } from "next/headers";\n`, DB = `import { createServerClient } from "@civitics/db";\n`;
  check("cookies()", what(NEXT + "const jar = await cookies();\n") === "2 cookies()");
  check("headers()", what(`import { headers } from "next/headers";\nconst h = headers();\n`) === "2 headers()");
  check("a cookie client", what(DB + "const sb = createServerClient(jar);\n") === "2 createServerClient()");
  check("…from @supabase/ssr, with its types", what(`import { createServerClient } from "@supabase/ssr";\ncreateServerClient<Database>(url, key, o);\n`) === "2 createServerClient()");
  check("by another name", what(`import { cookies as jar } from "next/headers";\nawait jar();\n`) === "2 cookies()");
  check("by the whole module", what(`import * as req from "next/headers";\nreq.cookies();\n`) === "2 cookies()");
  check("by an import() of it", what(`const { cookies } = await import("next/headers");\ncookies();\n`) === "2 cookies()");
  check("the public client and the admin one do not", what(`import { createPublicClient, createAdminClient } from "@civitics/db";\ncreatePublicClient(); createAdminClient();\n`) === "");
  check("nor a comment, a string or a method of that name", what(`// cookies()\nconst s = "cookies()";\nresponse.headers();\n`) === "");
  check("nor another module's headers()", what(`import { headers } from "./table";\nheaders();\n`) === "");
  const line = NEXT + "// viewer-read-ok: read to be counted, never printed\ncookies();\n";
  check("a line that says why PASSES, above the call or beside it", what(line) === "" && what(NEXT + "cookies(); // viewer-read-ok: x\n") === "");
  check("…with no reason, or two lines away, it FAILS", what(line.replace(/: .*/, ":")) !== "" && what(line.replace("\ncookies()", "\n\ncookies()")) !== "");
}

console.log("check:held-pages — what is followed");
{
  const names = (src) => importsOf(src).map(([n]) => n).join();
  check("an import, over several lines, a re-export, a bare one and an import()",
    names(`import {\n  a,\n  type B,\n} from "./a";\nexport { c } from "./c";\nexport * from "./d";\nimport "./e";\nawait import("./f");\n`) === "./a,./c,./d,./e,./f");
  check("types are not there when it runs", names(`import type { A } from "./a";\nimport type B from "./b";\nimport { type C, type D } from "./c";\nexport type { E } from "./e";\n`) === "");

  // Planted: the live file's source, or this one.
  const planting = (over) => (f) => over[f] ?? readFileSync(f, "utf8");
  const page = at("about", "sources", "page.tsx"), READS = `import { cookies } from "next/headers";\nexport const who = () => cookies();\n`;
  const ways = (over) => pageReads(page, planting(over)).map((r) => [r.file, ...r.way].join(" < "));
  check("the page as it is reads nobody", ways({}).length === 0, ways({}).join());
  check("a planted page that reads its viewer FAILS", ways({ [page]: READS }).join() === "app/about/sources/page.tsx");
  check("…through a module, and through a module's module",
    ways({ [page]: `import { x } from "@/lib/entity-labels";\n`, [join(APP, "src", "lib", "entity-labels.ts")]: `import { y } from "./council-member";\n`, [join(APP, "src", "lib", "council-member.ts")]: READS }).join()
      === "src/lib/council-member.ts < src/lib/entity-labels.ts < src/lib/council-member.ts");
  check("…by a layout above it", ways({ [at("layout.tsx")]: READS }).join().startsWith("app/layout.tsx"));
  check("…and not through a module of the browser's",
    ways({ [page]: `import { x } from "@/lib/entity-labels";\n`, [join(APP, "src", "lib", "entity-labels.ts")]: `"use client";\n${READS}` }).length === 0);
  check("a page's parts are its own and those above it", partsOf(at("districts", "[id]", "page.tsx")).map((p) => p.slice(at().length + 1).replaceAll("\\", "/")).join()
    === "districts/[id]/page.tsx,districts/[id]/layout.tsx,districts/[id]/loading.tsx,layout.tsx,not-found.tsx", partsOf(at("districts", "[id]", "page.tsx")).join());
}

console.log("check:held-pages — the live tree");
{
  const pages = await heldPages(), routes = pages.map((p) => p.route);
  check("the held pages are next.config.mjs's", ["/", "/agencies", "/agencies/[slug]", "/commons", "/dashboard", "/officials/[id]", "/officials/[id]/opengraph-image", "/graph/[code]"].every((r) => routes.includes(r)), routes.join());
  check("…and none is one it keeps from the edge", !routes.some((r) => /^\/(investigations|initiatives|desk|admin|profile|auth|dashboard\/notifications)/.test(r)), routes.join());
  const bad = pages.filter((p) => pageReads(p.page).length > 0).map((p) => p.route);
  check("none reads its viewer", bad.length === 0, bad.join());
  // The rule is not passing by accident: the pages that do are seen the moment they are held.
  for (const p of [["investigations", "page.tsx"], ["investigations", "[id]", "page.tsx"], ["desk", "page.tsx"], ["initiatives", "[id]", "page.tsx"]]) {
    check(`/${p.slice(0, -1).join("/")} would FAIL if it were held`, pageReads(at(...p)).length > 0);
  }
  const held = await edgeRules();
  check("a case file is not held, nor its index", !held("/investigations") && !held("/investigations/[id]"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
