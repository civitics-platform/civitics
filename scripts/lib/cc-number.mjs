// scripts/lib/cc-number.mjs — how a prompt's cc number is taken (cc-530's stub, and
// cc-535's `pnpm cc:prompt --claim`). One way for both, so a stub and a prompt that
// are written at the same moment cannot get the same number.

import { execFileSync } from "node:child_process";
import { readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { listPromptFiles } from "./cc-config.mjs";

const MAX_TRIES = 100;

/** The numbers of the marker files in `promptsDir`: cc-<n>.launch, .landed, .hold, .claim and the rest. */
const markerNumbers = (promptsDir) => readdirSync(promptsDir).map((f) => Number(/^cc-0*(\d+)\./i.exec(f)?.[1])).filter(Boolean);

/** The numbers of the reports on origin/main as this clone last fetched it; none where there is no such ref. */
export function trunkReportNumbers({ repoRoot }) {
  let names;
  try {
    names = execFileSync("git", ["ls-tree", "--name-only", "origin/main", "docs/cc/reports/"], { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return [];
  }
  return [...names.matchAll(/\/cc-0*(\d+)\.md$/gm)].map((m) => Number(m[1]));
}

/**
 * Take the next free cc number in `promptsDir`, by making cc-<n>.claim exclusively.
 * Returns { n, claim }, the number and the claim file's path.
 *
 * The next one is above everything that carries a number (cc-536): the prompts and
 * the marker files in the folder, and `reports`, the numbers trunkReportNumbers()
 * gives. A folder can lack a prompt whose report is on main.
 *
 * A prompt's own file name cannot reserve its number, because it carries words too:
 * two writers would each create theirs. So the claim comes first, and the folder is
 * read again under it, since a writer that had the number may have finished in
 * between. A claim that is there already is somebody's, however old it is: one that
 * a crash leaves behind costs a number and nothing else.
 */
export function claimNumber({ promptsDir, reports = [], from, body = () => "" }) {
  const numbers = () => listPromptFiles({ promptsDir }).map((p) => p.n);
  const first = from ?? Math.max(0, ...numbers(), ...markerNumbers(promptsDir), ...reports) + 1;
  for (let n = first; ; n++) {
    const claim = join(promptsDir, `cc-${n}.claim`);
    try {
      writeFileSync(claim, body(n), { encoding: "utf8", flag: "wx" });
    } catch (e) {
      // Taken. (Windows says EPERM, not EEXIST, while a deleted claim goes away.) An
      // error that is not about the number comes back on every try, and is thrown.
      if (n - first >= MAX_TRIES) throw e;
      continue;
    }
    if (!numbers().includes(n)) return { n, claim };
    dropClaim(claim);
  }
}

/** Remove a claim. One that something else holds open stays, and its number is skipped. */
export function dropClaim(claim) {
  try {
    unlinkSync(claim);
  } catch {
    // see above
  }
}
