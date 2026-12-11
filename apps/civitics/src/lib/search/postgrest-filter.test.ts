// FIX-1488 (cc-393, D2) — the typeahead's two-column officials match quotes
// the user's text, so a comma, a parenthesis or a quote cannot break the or().

import { test } from "node:test";
import assert from "node:assert/strict";
import { quotedFilterValue } from "./postgrest-filter";

/** PostgREST's quoted value: `"` … `"`, a backslash makes the next char literal. */
function unquote(v: string): string {
  assert.ok(v.startsWith('"') && v.endsWith('"') && v.length >= 2, `quoted: ${v}`);
  let out = "";
  for (let i = 1; i < v.length - 1; i++) {
    const c = v[i]!;
    if (c === "\\") {
      i++;
      out += v[i] ?? "";
    } else {
      assert.notEqual(c, '"', `an unescaped quote inside ${v}`);
      out += c;
    }
  }
  return out;
}

/** Split an or() body at its top-level commas (outside quotes), as PostgREST does. */
function conditions(body: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (inQuote && c === "\\") {
      cur += c + (body[++i] ?? "");
      continue;
    }
    if (c === '"') inQuote = !inQuote;
    if (c === "," && !inQuote) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur);
  return out;
}

const CASES = ["o'brien", "smith, john", "a(b)", 'say "hi"', "back\\slash", "50%_off", "schiff"];

for (const q of CASES) {
  test(`quotedFilterValue round-trips ${JSON.stringify(q)} and keeps the or() at two conditions`, () => {
    const like = `%${q}%`;
    const v = quotedFilterValue(like);
    assert.equal(unquote(v), like);
    const parts = conditions(`display_name.ilike.${v},alt_names.ilike.${v}`);
    assert.equal(parts.length, 2);
    assert.equal(parts[0], `display_name.ilike.${v}`);
  });
}

test("quotedFilterValue escapes only \" and \\, and leaves % and _ as the wildcards they are", () => {
  assert.equal(quotedFilterValue("%o'brien%"), `"%o'brien%"`);
  assert.equal(quotedFilterValue("%smith, john%"), `"%smith, john%"`);
  assert.equal(quotedFilterValue("%a(b)%"), `"%a(b)%"`);
  assert.equal(quotedFilterValue('%say "hi"%'), `"%say \\"hi\\"%"`);
  assert.equal(quotedFilterValue("%back\\slash%"), `"%back\\\\slash%"`);
  assert.equal(quotedFilterValue("%50%_off%"), `"%50%_off%"`);
});
