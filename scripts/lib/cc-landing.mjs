// scripts/lib/cc-landing.mjs — what the CC runner does once a run it started is
// over (cc-533, plan step s4): its report is on origin/main and its .running file
// is gone. Every command is handed in, so nothing here runs git, gh or a script.
// scripts/cc-runner.mjs hands in the real ones; scripts/test-cc-landing.mjs, stand-ins.

/** A `running` answer about CI is read again on later ticks for this long, then left as `unknown`. */
export const CI_WAIT_MS = 30 * 60_000;
const RED = new Set(["failure", "timed_out", "startup_failure", "action_required"]);

/**
 * How CI stands for one commit, from `gh run list --json headSha,status,conclusion,databaseId`
 * (newest first): `green`, `red <run id>`, `running` or `no run for this sha`. The
 * last is what a docs-only commit gives: tests.yml ignores those. A run that ended
 * any other way is named as gh names it (`cancelled <run id>`), being neither.
 */
export function ciFor(sha, runs) {
  const want = String(sha ?? "").toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(want)) throw new Error("the report names no head_after");
  if (!Array.isArray(runs) || runs.some((r) => typeof r?.headSha !== "string")) throw new Error("gh's answer has no headSha");
  const run = runs.find((r) => r.headSha.startsWith(want));
  if (!run) return "no run for this sha";
  if (run.status !== "completed") return "running";
  if (run.conclusion === "success") return "green";
  return `${RED.has(run.conclusion) ? "red" : run.conclusion} ${run.databaseId}`;
}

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
export const landingPlan = ({ n, openBefore, headAfter }) => [
  "git pull --ff-only in the primary checkout",
  `cc:verify ${n}`,
  `count the open FIXes (${openBefore ?? "not counted"} when it started)`,
  `read CI for ${headAfter ?? "its head_after"}`,
  "session:worktree:sweep --apply",
  `write cc-${n}.landed`,
  "pnpm board",
];

/**
 * The steps, in order, each once. One that throws gives `failed — <why>` (CI:
 * `unreadable — <why>`) in its place, and the next one still runs.
 *
 *   report    { head_after, stopped_items }, from the report on main
 *   commands  { pull, verify, openCount, ciRuns, sweep, write, board }; each returns
 *             what it found, or throws
 *   note      called with (step, result) after each
 *
 * Returns what was written to cc-<n>.landed. That file is written before the board
 * is rendered, because the board reads it.
 */
export function land({ n, openBefore, report, commands, at, note }) {
  const step = (name, run, word = "failed") => {
    let result;
    try {
      result = run();
    } catch (e) {
      result = `${word} — ${String(e.message).split("\n")[0]}`;
    }
    note(name, result);
    return result;
  };
  const pulled = step("pull", commands.pull);
  const verify = step("verify", () => {
    const { pass, fail, unchecked } = commands.verify(n) ?? {};
    if (pass === undefined) throw new Error("there is no report on main");
    return { pass, fail, unchecked };
  });
  const open_after = step("open count", commands.openCount);
  const ci = step("ci", () => ciFor(report.head_after, commands.ciRuns()), "unreadable");
  const swept = step("sweep", commands.sweep);
  const body = { cc: n, landed_at: at, verify, open_before: openBefore ?? null, open_after, ci, stopped_items: report.stopped_items, pulled, swept };
  step("record", () => commands.write(body));
  step("board", commands.board);
  return body;
}
