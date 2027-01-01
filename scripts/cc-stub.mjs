#!/usr/bin/env node
// scripts/cc-stub.mjs — `pnpm cc:stub fix <FIX-id> [--desk <desk>]` (cc-530, plan
// step s3). Tags one open FIX for a direct run. For Craig: docs/OPERATIONS.md
// §Tagging a FIX.
//
// It writes a stub, cc-prompt-<n>-fix<id>-direct.md, in the prompts folder: front
// matter, then the bullet's title, "the bullet is the spec", and the contract
// (docs/cc/DIRECT_FIX.md). It prints the path it wrote and nothing else.
//
// It refuses (exit 1) a FIX that is closed or has no bullet, that has no lane, that
// is not size S, or that a prompt's `fix:` already names. Whether a FIX is FIT for a
// direct run is the tagger's judgment: nothing later in the chain asks again.
//
// The FIX is read from this checkout, and the stub goes to the one prompts folder.

import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readPrompt } from "./cc-prompt.mjs";
import { listPromptFiles, loadCcConfig } from "./lib/cc-config.mjs";
import { laneProblem } from "./lib/cc-front-matter.mjs";
import { deriveStatus, parseDoneLog } from "./lib/fix-status.mjs";
import { indexBulletFacts, titleOf, walkFixBullets } from "./lib/fixes-md.mjs";

const USAGE = "usage: pnpm cc:stub fix <FIX-id> [--desk <desk>]";
const STEP_NOT_BUILT = "cc:stub step is not built: it is step s10 of docs/cc/projects/cc-runner.md";
const MAX_TRIES = 100;

export function stubText({ n, id, title, lane, desk }) {
  return `---
cc: ${n}
kind: fix
fix: ${id}
lane: ${lane}
when: any
attended: unattended-ok
posture: code-only
${desk ? `desk: ${desk}\n` : ""}---

# cc-${n} — ${id}: ${title}

The bullet is the spec: \`pnpm fixes:status ${id}\`, then its line in \`docs/FIXES.md\`.

The contract is \`docs/cc/DIRECT_FIX.md\`.
`;
}

/** Why this FIX gets no stub, or null. */
function stubProblem({ id, desk, cfg, fact, status }) {
  if (status?.status === "closed") return `${id} is closed (done.log: ${status.lastRow.date} ${status.lastRow.sha})`;
  if (!fact) return `${id} has no bullet in docs/FIXES.md`;
  const lane = laneProblem(fact.lane, cfg.lanes);
  if (lane) return `${id} has no lane: ${lane}`;
  if (fact.size !== "S") return `${id} is size ${fact.size ?? "unknown"}; only an S runs from its bullet`;
  if (desk !== undefined && !cfg.desks.includes(desk)) return `--desk must be one of ${cfg.desks.join(", ")} (got "${desk}")`;
  const named = listPromptFiles(cfg).find((p) => readPrompt(readFileSync(p.path, "utf8")).front_matter?.fix === id);
  return named ? `cc-${named.n} already names ${id}: ${named.name}` : null;
}

/**
 * Write a stub under the next free cc number; returns its path.
 *
 * The file's own name cannot reserve the number, because it carries the FIX id too:
 * two stubs for two FIXes would each create theirs. So cc-<n>.claim is created
 * exclusively first, and the folder is read again under it, since a stubber that had
 * the number may have finished in between. The claim goes when the stub is there. One
 * that a crash leaves behind costs a number and nothing else.
 */
export function writeStub({ promptsDir, from, name, text }) {
  const numbers = () => listPromptFiles({ promptsDir }).map((p) => p.n);
  const first = from ?? Math.max(0, ...numbers()) + 1;
  for (let n = first; ; n++) {
    const claim = join(promptsDir, `cc-${n}.claim`);
    try {
      writeFileSync(claim, "", { flag: "wx" });
    } catch (e) {
      // Taken. (Windows says EPERM, not EEXIST, while a deleted claim goes away.) An
      // error that is not about the number comes back on every try, and is thrown.
      if (n - first >= MAX_TRIES) throw e;
      continue;
    }
    try {
      if (numbers().includes(n)) continue;
      const file = join(promptsDir, name(n));
      writeFileSync(file, text(n), { encoding: "utf8", flag: "wx" });
      return file;
    } finally {
      try {
        unlinkSync(claim);
      } catch {
        // held open by something else: it stays, and the number is skipped
      }
    }
  }
}

/** { path } of the stub written, or { problem }. */
export function stubFix({ id, desk, cfg, fixesText, doneText }) {
  const fact = indexBulletFacts({ fixesText, sectionLanes: cfg.sectionLanes }).get(id);
  const problem = stubProblem({ id, desk, cfg, fact, status: deriveStatus(parseDoneLog(doneText)).get(id) });
  if (problem) return { problem };
  const title = titleOf(walkFixBullets(fixesText).find((b) => b.id === id).rest);
  const path = writeStub({
    promptsDir: cfg.promptsDir,
    name: (n) => `cc-prompt-${n}-fix${id.slice(4)}-direct.md`,
    text: (n) => stubText({ n, id, title, lane: fact.lane, desk }),
  });
  return { path };
}

function main([what, ref, ...rest]) {
  if (what === "step") return { problem: STEP_NOT_BUILT };
  const number = /^(?:FIX-)?(\d+)$/i.exec(ref ?? "")?.[1];
  const flags = rest.length === 0 || (rest.length === 2 && rest[0] === "--desk");
  if (what !== "fix" || !number || !flags) return { problem: USAGE };
  const cfg = loadCcConfig();
  const read = (rel) => {
    const file = resolve(cfg.repoRoot, rel);
    return existsSync(file) ? readFileSync(file, "utf8") : "";
  };
  return stubFix({ id: `FIX-${number.padStart(3, "0")}`, desk: rest[1], cfg, fixesText: read("docs/FIXES.md"), doneText: read("docs/done.log") });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { path, problem } = main(process.argv.slice(2));
  if (path) console.log(path);
  else {
    process.stderr.write(`cc:stub — ${problem}\n`);
    process.exitCode = 1;
  }
}
