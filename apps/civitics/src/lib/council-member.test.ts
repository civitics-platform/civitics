/** FIX-1574 (cc-508 Item 3): a row marked as nobody who sat on a council answers as a missing one, in each read of the page's own row. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { COUNCIL_MEMBER_COLUMN, shownOfficial } from "./council-member";

test("a marked row is not shown; any other is, and a missing one stays missing", () => {
  assert.equal(shownOfficial({ id: "a", council_member: "false" }), null);
  for (const council_member of [null, undefined, "true", ""]) {
    const row = { id: "a", council_member };
    assert.equal(shownOfficial(row), row);
  }
  assert.deepEqual([shownOfficial(null), shownOfficial(undefined)], [null, null]);
  assert.equal(COUNCIL_MEMBER_COLUMN, "council_member:metadata->>council_member");
});

test("the page's row and its share image each ask for the mark, and take the row through it", () => {
  const app = path.join(__dirname, "..", "..", "app", "officials");
  for (const file of ["_lib/get-official.ts", "[id]/opengraph-image.tsx"]) {
    const source = readFileSync(path.join(app, file), "utf8");
    assert.match(source, /\.select\(\s*`[^`]*\$\{COUNCIL_MEMBER_COLUMN\}/, file);
    assert.match(source, /shownOfficial\(/, file);
  }
});
