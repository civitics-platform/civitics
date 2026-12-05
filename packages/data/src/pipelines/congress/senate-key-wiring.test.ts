/**
 * FIX-948 (cc-367 Item 2) — the nightly's Senate write reads the one key, read
 * from its source as votes-short-roll.test.ts reads the floor check.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

function pipelineBody(): string {
  const src = readFileSync(join(__dirname, "votes.ts"), "utf8");
  const start = src.indexOf("export async function runVotesPipeline(");
  const end = src.indexOf("// Standalone entry point");
  assert.ok(start > 0 && end > start);
  return src.slice(start, end);
}

test("the nightly resolves every Senate member through resolveSenateMember, its key loaded after the map floor", () => {
  const body = pipelineBody();
  assert.ok(!body.includes("senatorByNameState.get("), "no lookup by name outside the resolver");
  assert.ok(body.includes("resolveSenateMember(fields, senateKey.key, senatorByNameState)"));
  const floor = body.indexOf("assertMemberMapFloor(");
  const load = body.indexOf("loadSenateKey(");
  const awaited = body.indexOf("await senateKeyRun");
  const write = body.indexOf('console.info("  Writing Senate vote records...")');
  assert.ok(floor > 0 && load > floor && awaited > load && write > awaited, "floor → load → await → the Senate write");
  assert.ok(body.includes("...senateKeyMetadata(senateTally)"), "the sync row carries the key");
});
