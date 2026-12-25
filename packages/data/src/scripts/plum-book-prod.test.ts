/** FIX-1549 (cc-476 G) — what the PLUM Book import's hand run on prod accepts, and whose claim it is under. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parseArgs } from "./plum-book-prod";

const SRC = readFileSync(join(__dirname, "plum-book-prod.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "");

test("the arguments: --force, --dry-run and --plan, the key's --allow-prod, pnpm's bare --, and nothing else", () => {
  assert.deepEqual(parseArgs(["--allow-prod", "--", "--force", "--dry-run", "--plan", "p.json"]), { force: true, dryRun: true, planFile: "p.json" });
  assert.deepEqual(parseArgs([]), { force: false, dryRun: false, planFile: undefined });
  assert.deepEqual(parseArgs(["--plan", "--force"]), { error: "--plan needs a file" });
  assert.deepEqual(parseArgs(["--dryrun"]), { error: "unknown argument --dryrun" });
});

test("only a dry run is without a claim: the gate's when it holds it, else its own, and --force does not claim over live writers", () => {
  const main = SRC.slice(SRC.indexOf("async function main()"));
  const at = (s: string) => { assert.equal(main.split(s).length, 2, s); return main.indexOf(s); };
  assert.ok(at("if (args.dryRun) return run();") < at("if (underGatesClaim(state, claimant))"));
  assert.ok(at("if (underGatesClaim(state, claimant))") < at('runUnderProdSession({ script: "plum-book-prod", expectedMinutes: 10, force: false }, run)'));
  assert.equal(main.match(/\brun\(\)/g)?.length, 2, "no other way in");
});

test("it ends by draining, so a finished run is not read as failed on Windows", () => {
  const tail = SRC.slice(SRC.indexOf("if (require.main === module)"));
  assert.match(tail, /main\(\)\.catch\([\s\S]*process\.exitCode = 1;/);
  assert.doesNotMatch(tail, /process\.exit\(/);
});

test("the package key runs this file on prod's env with --allow-prod", () => {
  const { scripts } = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8")) as { scripts: Record<string, string> };
  assert.equal(scripts["data:plum-book:prod"], "tsx --env-file=../../.env.local.prod src/scripts/plum-book-prod.ts --allow-prod");
});
