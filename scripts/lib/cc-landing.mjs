// scripts/lib/cc-landing.mjs — what the CC runner does once a run it started is
// over (cc-533, plan step s4): its report is on origin/main and its .running file
// is gone. Every command is handed in, so nothing here runs git, gh or a script.
// scripts/cc-runner.mjs hands in the real ones; scripts/test-cc-landing.mjs, stand-ins.

/** A `running` answer about CI is read again on later ticks for this long, then left as `unknown`. */
export const CI_WAIT_MS = 30 * 60_000;
const RED = new Set(["failure", "timed_out", "startup_failure", "action_required"]);

/** A run's commits, newest first: its head_after, then its `commits` from the last to the first. */
export function runShas({ head_after, commits = [] }) {
  const all = [head_after, ...[...commits].reverse()].map((sha) => String(sha ?? "").toLowerCase());
  return [...new Set(all.filter((sha) => /^[0-9a-f]{7,40}$/.test(sha)))];
}

/**
 * How CI stands for the first of `shas` that tests.yml ran: { ci, ci_sha }. tests.yml
 * skips a docs-only commit, and a FIX run ends with one (cc-534). `runs` is
 * `gh run list --json headSha,status,conclusion,databaseId`, newest first. `ci` is
 * `green`, `red <run id>` or `running`; a run that ended any other way is named as gh
 * names it (`cancelled <run id>`), being neither.
 */
export function ciFor(shas, runs) {
  if (!shas.length) throw new Error("the report names no commit");
  if (!Array.isArray(runs) || runs.some((r) => typeof r?.headSha !== "string")) throw new Error("gh's answer has no headSha");
  for (const ci_sha of shas) {
    const run = runs.find((r) => r.headSha.startsWith(ci_sha));
    if (!run) continue;
    if (run.status !== "completed") return { ci: "running", ci_sha };
    if (run.conclusion === "success") return { ci: "green", ci_sha };
    return { ci: `${RED.has(run.conclusion) ? "red" : run.conclusion} ${run.databaseId}`, ci_sha };
  }
  return { ci: "no run for any commit of this run", ci_sha: null };
}

/** The CI step's result, in words: `green (64f04076)`, or why there is none. */
export const ciText = (v) => (typeof v === "string" ? v : `${v.ci}${v.ci_sha ? ` (${v.ci_sha})` : ""}`);

/** What `session:worktree:sweep --apply` did: its own count line, and each tree it had to leave. */
export function sweepText({ out = "", err = "" }) {
  const counts = /^removing: .*$/m.exec(out)?.[0];
  const left = [...`${out}\n${err}`.matchAll(/^worktree LEFT: (\S+)/gm)].map((m) => m[1]);
  if (!counts) throw new Error(err.trim().split("\n").at(-1) || "it printed no count");
  return [counts, ...(left.length ? [`LEFT: ${left.join(", ")}`] : [])].join(" · ");
}

/** A .landed file's `verify`, in words: the three counts, or why there are none. */
export const verifyText = (v) => (v && typeof v === "object" ? `${v.pass} pass · ${v.fail} fail · ${v.unchecked} unchecked` : String(v ?? "not read"));

/** The steps in words, for a dry run: each goes behind `would land cc-<n>: `. */
export const landingPlan = ({ n, openBefore, report }) => [
  "git pull --ff-only in the primary checkout",
  `cc:verify ${n}`,
  `count the open FIXes (${openBefore ?? "not counted"} when it started)`,
  `read CI for ${runShas(report).join(", else ") || "no commit: the report names none"}`,
  "session:worktree:sweep --apply",
  `write cc-${n}.landed`,
  "pnpm board",
];

/**
 * The steps, in order, each once. One that throws gives `failed — <why>` (CI:
 * `unreadable — <why>`) in its place, and the next one still runs.
 *
 *   report    { head_after, commits, stopped_items }, from the report on main
 *   commands  { pull, verify, openCount, ciRuns, sweep, write, board }; each returns
 *             what it found, or throws
 *   note      called with (step, result, ms) after each
 *   now       the clock, for the milliseconds
 *
 * Returns what was written to cc-<n>.landed. That file is written before the board
 * is rendered, because the board reads it.
 */
export function land({ n, openBefore, report, commands, at, note, now }) {
  const step = (name, run, word = "failed") => {
    const from = now();
    let result;
    try {
      result = run();
    } catch (e) {
      result = `${word} — ${String(e.message).split("\n")[0]}`;
    }
    note(name, result, now() - from);
    return result;
  };
  const pulled = step("pull", commands.pull);
  const verify = step("verify", () => {
    const { pass, fail, unchecked } = commands.verify(n) ?? {};
    if (pass === undefined) throw new Error("there is no report on main");
    return { pass, fail, unchecked };
  });
  const open_after = step("open count", commands.openCount);
  const read = step("ci", () => ciFor(runShas(report), commands.ciRuns()), "unreadable");
  const { ci, ci_sha } = typeof read === "string" ? { ci: read, ci_sha: null } : read;
  const swept = step("sweep", commands.sweep);
  const body = { cc: n, landed_at: at, verify, open_before: openBefore ?? null, open_after, ci, ci_sha, stopped_items: report.stopped_items, pulled, swept };
  step("record", () => commands.write(body));
  step("board", commands.board);
  return body;
}
