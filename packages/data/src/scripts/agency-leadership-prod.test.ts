/** FIX-1527 (cc-466) — which claim agency-leadership's hand run on prod is under, and what it accepts. */

import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs, underGatesClaim } from "./agency-leadership-prod";

test("the gate's claim is ours only when the held session's reason is the one the gate named", () => {
  assert.equal(underGatesClaim({ held: true, reason: "cc-466" }, "cc-466"), true);
  assert.equal(underGatesClaim({ held: true, reason: "someone else" }, "cc-466"), false);
  assert.equal(underGatesClaim({ held: false, reason: "cc-466" }, "cc-466"), false, "a stale label holds nothing");
  assert.equal(underGatesClaim(null, "cc-466"), false, "an unreadable state is not a claim");
  assert.equal(underGatesClaim({ held: true, reason: null }, undefined), false);
  assert.equal(underGatesClaim({ held: true, reason: "" }, ""), false);
});

test("the arguments: --dry-run and --plan, the key's --allow-prod, pnpm's bare --, and nothing else", () => {
  assert.deepEqual(parseArgs(["--allow-prod", "--", "--dry-run", "--plan", "p.json"]), { dryRun: true, planFile: "p.json" });
  assert.deepEqual(parseArgs([]), { dryRun: false, planFile: undefined });
  assert.deepEqual(parseArgs(["--plan"]), { error: "--plan needs a file" });
  assert.deepEqual(parseArgs(["--plan", "--dry-run"]), { error: "--plan needs a file" });
  assert.deepEqual(parseArgs(["--dryrun"]), { error: "unknown argument --dryrun" });
});
