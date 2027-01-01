// scripts/lib/cc-runner.mjs — the parts of the CC runner that decide something
// about a session: its profile, its reading, its start (cc-526, cc-527 and cc-529,
// plan steps s2 and s2a). Pure except where a caller hands in `exec` and `append`.
// The CLI is scripts/cc-runner.mjs; scripts/test-cc-runner.mjs pins this file.
// Which item starts, and when, is scripts/lib/cc-queue.mjs.

/** The unattended profile's guard, relative to the primary checkout. */
export const GUARD_PATH = ".claude/hooks/unattended-guard-hook.mjs";
const PROBE_PREFIX = "cc-probe-";
/** Hook matchers that mean every tool. */
const EVERY_TOOL = [undefined, "", "*"];
/**
 * An unattended session starts with no MCP server (cc-527): these two flags drop
 * the configured ones and the browser, and the profile's disableArtifact the one
 * Claude Code builds in.
 */
export const NO_MCP_FLAGS = ["--strict-mcp-config", "--no-chrome"];

// ── the profile ─────────────────────────────────────────────────────────────

/**
 * The settings an unattended session starts with. `ask` is the tree's own ask
 * list, read at build time so the two cannot drift: at an ask rule a background
 * session sits until somebody answers, at a deny it carries on (cc-525).
 * `denyInsteadOfPrompting` does the same for a prompt no ask rule foresaw: with
 * it, a session met an ask rule and carried on (cc-526's probe f). Both stay,
 * because the deny rules do not depend on one Claude Code setting.
 * The guard is registered for EVERY tool, not for Bash alone (cc-527).
 * `mcp__*` is a deny rule beside it: a built-in MCP server's tool ran in cc-527's
 * probe g, although the guard denies that same call when it is asked.
 * `onFailure` blocks the call when the guard fails (it does not start, crashes or
 * times out). Without it Claude Code lets such a call through (cc-529).
 * The guard adds each denial to `logFile`.
 * Nothing here may depend on a shell variable: one set at launch never reached
 * the hook (cc-525).
 *
 * With `review`, the prompts folder a review may write in, it is the review profile
 * (cc-535): the guard is told its mode and that folder. The same folder is in `env`,
 * which the session hands to its commands, so that cc:prompt and cc:stub use it too.
 */
export function buildProfile({ ask = [], guardFile, logFile, review = null, boardDir = null }) {
  const slashed = (file) => file.replace(/\\/g, "/");
  const quoted = (file) => `"${slashed(file)}"`;
  const command = `node ${quoted(guardFile)}${review ? ` --review ${quoted(review)}` : ""} --log ${quoted(logFile)}`;
  return {
    ...(review ? { env: { CIVITICS_CC_PROMPTS_DIR: slashed(review), ...(boardDir ? { CIVITICS_CC_BOARD_DIR: slashed(boardDir) } : {}) } } : {}),
    permissions: {
      defaultMode: "auto",
      deny: [...new Set([...ask, "mcp__*"])],
      denyInsteadOfPrompting: true,
    },
    disableArtifact: true,
    // The run makes its own worktree (/cc Step 2), so the session stays put.
    worktree: { bgIsolation: "none" },
    hooks: {
      PreToolUse: [
        { matcher: "*", hooks: [{ type: "command", command, onFailure: "block" }] },
      ],
    },
  };
}

/**
 * Why a profile must not be launched with, or null. A session without the guard on
 * every tool is not unattended-safe, nor is one whose guard may fail unnoticed.
 */
export function profileProblem(profile, guardFile) {
  const want = guardFile.replace(/\\/g, "/");
  const pre = profile?.hooks?.PreToolUse;
  const guards = (Array.isArray(pre) ? pre : [])
    .filter((m) => m && EVERY_TOOL.includes(m.matcher) && Array.isArray(m.hooks))
    .flatMap((m) => m.hooks.filter((h) => String(h?.command).includes(want)));
  if (!guards.length) return `the profile does not register the guard hook ${want} for every tool`;
  if (!guards.some((h) => h.onFailure === "block")) return 'the profile lets a call through when the guard hook fails: its entry has no "onFailure": "block"';
  return null;
}

// ── sessions ────────────────────────────────────────────────────────────────

/**
 * What one object of `claude agents --json --all` means to the runner. From
 * cc-525's table: a waiting session carries `waitingFor`; a finished one is
 * `done`; `idle` with `working` is a session nobody is working in, for good.
 * A run is OVER when its report is on main and its marker is gone, never by
 * this reading: a finished session reads `working` while its Stop hook runs.
 * Interactive sessions carry no `state`, so they are `unknown`.
 */
export function readSession(s) {
  if (!s || typeof s !== "object" || Array.isArray(s)) return "unknown";
  if (s.waitingFor !== undefined && s.waitingFor !== null && s.waitingFor !== "") return "needs input";
  if (s.state === "done") return "done"; // with no `status` once its process is gone (cc-535)
  if (typeof s.status !== "string" || typeof s.state !== "string") return "unknown";
  if (s.state !== "working") return "unknown";
  if (s.status === "idle") return "stopped · not working";
  return ["busy", "waiting"].includes(s.status) ? "working" : "unknown";
}

/** `claude agents --json --all`'s text → one line a session. Never throws. */
export function sessionLines(text) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) return ["(the session list is a shape this reader does not know)  unknown"];
  if (!list.length) return ["(no sessions)"];
  const rows = list.map((s) => [String(s?.name ?? "(no name)"), String(s?.id ?? s?.sessionId ?? "(no id)").slice(0, 8), readSession(s)]);
  const wide = Math.max(...rows.map((r) => r[0].length));
  return rows.map(([name, id, reading]) => `${name.padEnd(wide)}  ${id.padEnd(8)}  ${reading}`);
}

// ── launch --probe ──────────────────────────────────────────────────────────

/** Why this probe may not be launched, or null. A probe is never a work item. */
export function probeProblem({ name, prompt }) {
  if (typeof prompt !== "string" || !prompt.trim()) return "--probe needs a prompt";
  if (typeof name !== "string" || !name.startsWith(PROBE_PREFIX) || !/^[a-z0-9-]+$/.test(name) || name === PROBE_PREFIX) {
    return `--name must be ${PROBE_PREFIX}<something>, lower case; got: ${name ?? "(none)"}`;
  }
  if (/^\s*\//.test(prompt) || /(^|\s)\/cc\b/.test(prompt)) return "a probe may not run a slash command: a work item starts with `launch <n>`";
  return null;
}

/** The short id in `backgrounded · 92d4a35f · cc-probe-a`, or null. */
export function launchedId(out) {
  return /backgrounded\W+([0-9a-f]{6,})\b/i.exec(String(out ?? ""))?.[1] ?? null;
}

/** Claude Code's version, or null. It updates itself, so every launch notes it. */
export function claudeVersion(exec, primary) {
  const res = exec(["--version"], { cwd: primary });
  return res.ok ? res.out.trim() : null;
}

/**
 * Start one background session in the primary checkout, with the profile and no
 * MCP server. `exec(args, {cwd})` runs claude and returns {ok, out}. A session may
 * have started although `ok` is false: its id could not be read.
 */
export function startSession({ name, prompt, profileFile, primary, exec }) {
  const res = exec(["--bg", prompt, "--name", name, "--settings", profileFile, ...NO_MCP_FLAGS], { cwd: primary });
  const session = launchedId(res.out);
  if (!res.ok || !session) return { ok: false, session, problem: `claude --bg did not report a session: ${String(res.out ?? "").trim().slice(0, 400)}` };
  return { ok: true, session, out: res.out.trim() };
}

/** Start one probe. `append(line)` adds to runner.log, whatever happened. */
export function launchProbe({ name, prompt, profileFile, primary, exec, append, now = () => new Date() }) {
  const problem = probeProblem({ name, prompt });
  if (problem) return { ok: false, problem };
  const claude_version = claudeVersion(exec, primary);
  const at = now().toISOString();
  const res = startSession({ name, prompt, profileFile, primary, exec });
  append(`${JSON.stringify({ at, event: "launch", name, session: res.session, claude_version })}\n`);
  return res;
}
