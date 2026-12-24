// cc-458 L2 — the district page's read of who holds the seat: bounded, and a
// read that failed or timed out is a degraded render, never an empty list.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createDegradedSink } from "@/lib/degraded-render";
import { readHoldersForRender, type HolderSourceRow } from "./read-holders";

const row = (chamber: string): HolderSourceRow => ({
  id: "d5cad923-7ef7-4014-853d-0c0b189b9ebb", type: "district", short_name: "WA-6", census_geoid: "5306", parent_id: null,
  metadata: { chamber, state_abbr: "WA", district_id: "06" },
});

type Answer = { data: unknown; error: { message: string } | null };

/** A PostgREST client whose every read settles with `answer`; it counts them. */
function client(answer: Promise<Answer>) {
  const from: string[] = [];
  const builder: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "not", "filter", "order"]) builder[m] = () => builder;
  builder["then"] = (...a: Parameters<Promise<Answer>["then"]>) => answer.then(...a);
  return { from, db: { from: (t: string) => { from.push(t); return builder; } } };
}

const randall = { id: "a", full_name: "Emily Randall", role_title: "Representative", party: "democrat", district_name: "District 6" };
const quiet = async <T>(run: () => Promise<T>): Promise<T> => {
  const real = console.error;
  console.error = () => undefined;
  try {
    return await run();
  } finally {
    console.error = real;
  }
};

describe("readHoldersForRender", () => {
  it("one read a district, the holders with their stored district name", async () => {
    for (const chamber of ["congressional", "upper", "lower"]) {
      const { db, from } = client(Promise.resolve({ data: [randall], error: null }));
      const sink = createDegradedSink();
      assert.deepEqual(await readHoldersForRender(db, row(chamber), "t", { sink }), [randall]);
      assert.deepEqual(from, ["officials"]);
      assert.deepEqual(sink.reads, []);
    }
  });

  it("nobody on record is an empty list and a healthy render", async () => {
    const sink = createDegradedSink();
    const { db } = client(Promise.resolve({ data: [], error: null }));
    assert.deepEqual(await readHoldersForRender(db, row("congressional"), "t", { sink }), []);
    assert.deepEqual(sink.reads, []);
  });

  it("a failed read is null and degraded", async () => {
    for (const [chamber, what] of [["congressional", "the representatives"], ["upper", "the officials"]] as const) {
      const sink = createDegradedSink();
      const { db } = client(Promise.resolve({ data: null, error: { message: "boom" } }));
      assert.equal(await quiet(() => readHoldersForRender(db, row(chamber), "t", { sink })), null);
      assert.deepEqual(sink.reads, [{ label: "t", reason: `failed to read ${what}` }]);
    }
  });

  it("a read that runs out of time is null and degraded, once", async () => {
    const sink = createDegradedSink();
    const { db } = client(new Promise(() => undefined));
    assert.equal(await quiet(() => readHoldersForRender(db, row("congressional"), "t", { sink, ms: 20 })), null);
    assert.equal(sink.reads.length, 1);
    assert.match(sink.reads[0]!.reason, /timed out after 20ms/);
  });
});

describe("the district page", () => {
  // cc-465: the read is in load.ts, which the page and its layout share.
  const [page, load] = ["page.tsx", "load.ts"].map((f) =>
    readFileSync(join(__dirname, "..", "..", "..", "app", "districts", "[id]", f), "utf8").replace(/^\s*\/\/.*$/gm, ""),
  ) as [string, string];

  it("lists what the shared reader names and reads no officials itself", () => {
    assert.match(load, /readHoldersForRender\(supabase, district, "district:holders"\)/);
    for (const src of [page, load]) assert.doesNotMatch(src, /from\("officials"\)|district_jurisdiction_id/);
  });

  it("checks for a degraded render after the reads and before it draws", () => {
    const at = (s: string) => page.indexOf(s);
    assert.ok(at("await loadDistrict(id)") > 0);
    assert.ok(at("await loadDistrict(id)") < at("assertRenderNotDegraded();"));
    assert.ok(at("assertRenderNotDegraded();") < at("<main"));
  });
});
