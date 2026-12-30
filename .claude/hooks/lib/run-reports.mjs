// .claude/hooks/lib/run-reports.mjs — which CC reports a Stop hook re-verifies
// (FIX-1592). Pure: text in, a plan out. cc-stop-hook.mjs runs the git commands
// and scripts/test-cc-stop-hook.mjs pins the rule.
//
// A report is THIS run's when git says this checkout changed it: untracked,
// modified, or added on the branch since its merge-base with origin/main. The
// old rule was a file time under 12 hours, and a fresh worktree stamps every
// report with the time it was made: all 397 were picked, and the hook ran until
// it was cut off at ten minutes (cc-525).

export const MAX_REPORTS = 5;
export const BUDGET_MS = 60_000;

const REPORT_RE = /^docs\/cc\/reports\/cc-(\d+)\.md$/;

/**
 * @param {{status?: string, branch?: string}} git
 *   status — `git status --porcelain --no-renames -uall -- docs/cc/reports`
 *   branch — `git diff --name-status --no-renames <merge-base> HEAD -- docs/cc/reports`
 * @returns {{check: number[], left: number}} the reports to verify, newest
 *   number first, and how many more qualified but are past the cap.
 */
export function pickRunReports({ status = "", branch = "" } = {}, { max = MAX_REPORTS } = {}) {
  const gone = new Set();
  const picked = new Set();
  const note = (path, deleted) => {
    const m = REPORT_RE.exec(path.trim());
    if (!m) return;
    (deleted ? gone : picked).add(Number(m[1]));
  };
  for (const line of String(status ?? "").split(/\r?\n/)) {
    // "XY path": X is the index, Y the working tree, "??" is untracked.
    const m = /^(..) (.+)$/.exec(line);
    if (m) note(m[2], m[1].includes("D"));
  }
  for (const line of String(branch ?? "").split(/\r?\n/)) {
    const m = /^([A-Z])\d*\t(.+)$/.exec(line);
    // Added only. A report an older run wrote and this branch edited is that
    // run's claim, and an uncommitted edit of it is in `status` already.
    if (m && m[1] === "A") note(m[2], false);
  }
  const all = [...picked].filter((n) => !gone.has(n)).sort((a, b) => b - a);
  return { check: all.slice(0, max), left: Math.max(0, all.length - max) };
}

/** The one line that says what was not checked; null when nothing was left. */
export function leftLine(left) {
  if (!left) return null;
  return `${left} more report(s) this checkout changed were left unchecked (at most ${MAX_REPORTS}, ${BUDGET_MS / 1000} s in all): run \`pnpm cc:verify <n>\` on them.`;
}
