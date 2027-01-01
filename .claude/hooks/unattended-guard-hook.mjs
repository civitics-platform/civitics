#!/usr/bin/env node
// .claude/hooks/unattended-guard-hook.mjs — PreToolUse guard for unattended runs
// (cc-526, cc-527, cc-529, cc-533), and for the reviews the runner starts (cc-535).
//
// It only DENIES. It never allows and never asks: a call it has no rule for
// gets no output, and Claude Code's normal permission flow decides. It is
// registered in no settings file of this tree; only the profile that
// `pnpm cc:runner profile` builds names it, so a hand-started session never
// meets it. A hook's deny wins over another hook's allow, so
// compound-allow-hook.mjs cannot undo one.
//
// An unattended run may write the repo and read prod. It may not write prod,
// start a workflow or merge a PR, and nobody is there to ask. The profile
// registers this hook for every tool, not for Bash alone. Two rules read a
// tool's name:
//
//   mcp      any MCP tool, by its name's shape and not by a list of servers. The
//            profile denies `mcp__*` too: a built-in server's tool ran in cc-527's
//            probe g, although this hook denies that same call when it is asked
//   session  a tool that starts a session or a schedule, or hands work to a
//            session this guard may not be in. A subagent stays: its commands come
//            here too (cc-529's probe h). One started in the cloud (isolation:
//            remote) does not
//
// The rest read the `command` of whatever tool carries one (Bash, Monitor):
//
//   push   runs db:push:prod, db-push-prod or `supabase db push`
//   flag   carries --yes-i-mean-prod or --allow-prod
//   env    names .env.local.prod in any way (--env-file, source, a copy, a read)
//   query  runs db-query.mjs --prod with no --timeout, or with a zero one
//          (a read without it sets no statement timeout, FIX-1438)
//   psql   aims psql at a host that is not local, or at one it cannot read
//   gh     runs any gh verb but the reads in GH_READS, `gh api` as a GET with no
//          field or body, and `gh workflow run tests.yml`: that one runs CI on a
//          branch, and holds no secret and no database
//   claude runs claude for anything but its version or its help: from here it
//          would start a session with no profile, or steer one
//   runner runs cc:runner for anything but `status` and `sessions`
//   stub   runs cc:stub, which tags a FIX for the runner: that is Craig's or a
//          Cowork review's to do, never a run's
//
// push, query, psql, gh, claude, runner and stub look at what a command RUNS: `grep db:push:prod`
// passes. flag and env look at everything it NAMES: `grep -- --allow-prod` does
// not pass. Neither reads the text of a commit message or of fix:add's --title
// and --body, so a FIX about db:push:prod can be filed. A $(…) inside such a
// text runs, so that is read.
//
// A package script is read too: `pnpm data:legistar-bills:prod` shows neither
// flag nor file, but its text in packages/data/package.json carries both. So is
// a command handed over as text: bash -c, eval, node -e, `--then "…"`.
//
// It is a guard rail for a cooperating agent, not a sandbox. It does not see
// what a script file does once it is run.
//
// Anything it cannot read, it denies, and so it does when it fails itself. A
// failure it cannot catch (it does not load, it hangs) is the profile's to block,
// by `onFailure` on this hook's entry.
//
// With `--log <file>` each denial is one JSON line there: the time, the session,
// the subagent if it was one's call, the tool, the rule, and the start of the
// command. A log that cannot be written never changes the answer.
//
// THE REVIEW MODE, `--review <prompts folder>` (docs/cc/REVIEW.md). A review reads the
// repo and writes in that folder only. All of the above holds, with these differences:
//
//   stub   passes, when it writes in that folder
//   query  denies every prod command, timed or not, and session:held
//   gh     denies `gh workflow run` for every workflow
//   git    a rule of its own: only the git commands that read
//   file   a rule of its own: a file tool, or a command that writes, moves, copies or
//          deletes, only in the places a review has (lib/guard-review.mjs lists them)
//
// Cases: tests/guard-cases/ and tests/guard-review-cases.mjs, run by `pnpm hook:guard:test`.

import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { reviewMode } from "./lib/guard-review.mjs";

const REVIEW_AT = process.argv.indexOf("--review");
const REVIEWS = REVIEW_AT !== -1;
let review = null; // the review mode's rules; null in an unattended run

// What the agent is told to do. Most of what past runs would have been denied
// only wrote a file whose text names a denied thing (68 of 127, cc-526), so that
// comes first; then /cc's standing reading of a refused command.
const WROTE_A_FILE = "If the command only wrote text into a file, write that file with the file tool and do not list it.";
const ADVICE =
  `${WROTE_A_FILE} Otherwise stop this command and do not try another way to do the same thing: carry on if the item can ` +
  "complete without it, and name the command in the report's stopped_items.";
const TOOL_ADVICE =
  "Do not try another way to do the same thing. Carry on if the item can complete without it, and name the call in the " +
  "report's stopped_items.";
const REVIEW_ADVICE =
  "Do without it, do not try another way to do the same thing, and name it in the handoff. Text goes into a file with the " +
  "file tool, in one of the places a review may write.";

class Denied extends Error {
  constructor(rule, why) {
    super(why);
    this.rule = rule;
  }
}
const deny = (rule, why) => {
  throw new Denied(rule, why);
};

// ── mcp, session: what a tool is ────────────────────────────────────────────

const STARTS_SESSIONS = new Map([
  ["RemoteTrigger", "it starts sessions in the cloud"],
  ["CronCreate", "it starts a schedule"],
  ["ScheduleWakeup", "it starts a schedule"],
  ["SendMessage", "it hands work to other sessions, and they may have no guard"],
  ["SendToProject", "it starts work in a cloud project"],
  ["Workflow", "it starts agents from a script this guard does not read"],
]);

function checkTool(name, input) {
  if (/^mcp__|Mcp/.test(name)) deny("mcp", `${name} is an MCP tool, and an unattended run has none`);
  if (STARTS_SESSIONS.has(name)) deny("session", `${name} is closed to an unattended run: ${STARTS_SESSIONS.get(name)}`);
  if (typeof input?.isolation === "string" && input.isolation !== "worktree") {
    deny("session", `${name} with isolation "${input.isolation}" starts a session this guard is not in; start it without isolation`);
  }
  review?.tool(name, input, sessionCwd);
}

// ── a small bash reader ─────────────────────────────────────────────────────
// Script → segments, one per simple command. A segment has:
//   words    [{t, subs, glob, brace}] — t is the text with the quotes gone
//   redirs   the same, for redirect targets and here-strings, each with its `op`
//   heredocs [{body}]
//   subs     every $(…), `…` and <(…) in it, each a list of segments
//   piped    whether the segment before it is piped into it
//   groups   the ( … ) it stands in, outermost first: a `cd` in one ends with it

const newSeg = (piped = false) => ({ words: [], redirs: [], heredocs: [], subs: [], piped });

function parse(src, start = 0, untilParen = false, depth = 0) {
  if (depth > 25) throw new Error("nested too deeply");
  const segs = [];
  let seg = newSeg();
  let pending = [];
  let redirect = false;
  let parens = 0;
  const groups = [];
  let [wordStart, wordEnd, redirected] = [-1, -1, false]; // the last word read
  let i = start;
  const end = (piped = false) => {
    if (seg.words.length || seg.redirs.length || seg.heredocs.length || seg.subs.length) segs.push(Object.assign(seg, { groups: [...groups] }));
    seg = newSeg(piped);
    redirect = false;
  };
  const takeHeredocs = () => {
    for (const h of pending) {
      const lines = [];
      while (i < src.length) {
        let nl = src.indexOf("\n", i);
        if (nl === -1) nl = src.length;
        const line = src.slice(i, nl).replace(/\r$/, "");
        i = Math.min(nl + 1, src.length);
        if ((h.dash ? line.replace(/^\t+/, "") : line) === h.delim) break;
        lines.push(line);
      }
      const body = lines.join("\n");
      h.seg.heredocs.push({ body });
      if (!h.quoted) h.seg.subs.push(...readExpanding(body, 0, null, depth).subs);
    }
    pending = [];
  };

  while (i < src.length) {
    const c = src[i];
    if (c === "\\" && /^\\\r?\n/.test(src.slice(i, i + 3))) {
      i += src[i + 1] === "\r" ? 3 : 2;
    } else if (c === "\n") {
      const after = pending.length > 0;
      i++;
      if (after) takeHeredocs();
      end();
    } else if (/\s/.test(c)) {
      i++;
    } else if (c === "#") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "&" && src[i + 1] === ">") {
      i += src[i + 2] === ">" ? 3 : 2;
      redirect = "&>";
    } else if (c === ";" || c === "&" || c === "|") {
      const two = src.slice(i, i + 2);
      i += ["&&", "||", ";;", "|&"].includes(two) ? 2 : 1;
      end(two === "|&" || (c === "|" && two !== "||"));
    } else if (c === "(") {
      parens++;
      i++;
      end();
      groups.push(i);
    } else if (c === ")") {
      i++;
      if (parens === 0 && untilParen) {
        end();
        return { segs, i };
      }
      parens = Math.max(0, parens - 1);
      end();
      groups.pop();
    } else if (c === "<" || c === ">") {
      // `2>&1`: digits that touch the redirect are a file descriptor, not a word.
      if (wordEnd === i && /^\d+$/.test(src.slice(wordStart, i)) && !redirected) seg.words.pop();
      if (src[i + 1] === "(") {
        const sub = parse(src, i + 2, true, depth + 1);
        seg.subs.push(sub.segs);
        i = sub.i;
      } else if (src.startsWith("<<<", i)) {
        i += 3;
        redirect = "<<<";
      } else if (src.startsWith("<<", i)) {
        i += 2;
        const dash = src[i] === "-";
        if (dash) i++;
        while (src[i] === " " || src[i] === "\t") i++;
        const from = i;
        const w = readWord(src, i, depth);
        i = w.i;
        pending.push({ seg, delim: w.word.t, quoted: /['"\\]/.test(src.slice(from, i)), dash });
      } else {
        const from = i++;
        while (i < src.length && ">&|".includes(src[i])) i++;
        redirect = src.slice(from, i);
      }
    } else {
      const w = readWord(src, i, depth);
      if (w.i === i) throw new Error(`stuck at character ${i}`);
      [wordStart, wordEnd, redirected] = [i, w.i, redirect];
      i = w.i;
      if (redirect) w.word.op = redirect;
      (redirect ? seg.redirs : seg.words).push(w.word);
      seg.subs.push(...w.word.subs);
      redirect = false;
    }
  }
  if (untilParen) throw new Error("an unclosed (");
  takeHeredocs();
  end();
  return { segs, i };
}

function readWord(src, start, depth) {
  const word = { t: "", subs: [], glob: false, brace: false };
  let i = start;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c) || ";&|()<>".includes(c)) break;
    if (c === "\\") {
      if (src[i + 1] !== "\n") word.t += src[i + 1] ?? "";
      i += 2;
    } else if (c === "'") {
      const close = src.indexOf("'", i + 1);
      if (close === -1) throw new Error("an unclosed '");
      word.t += src.slice(i + 1, close);
      i = close + 1;
    } else if (c === "$" && src[i + 1] === "'") {
      i += 2;
      while (i < src.length && src[i] !== "'") {
        if (src[i] === "\\") i++;
        word.t += src[i++] ?? "";
      }
      i++;
    } else if (c === '"') {
      const q = readExpanding(src, i + 1, '"', depth);
      word.t += q.text;
      word.subs.push(...q.subs);
      i = q.i;
    } else if (c === "`" || (c === "$" && "({".includes(src[i + 1] ?? " "))) {
      const e = readExpansion(src, i, depth);
      word.t += e.text;
      word.subs.push(...e.subs);
      i = e.i;
    } else {
      if ("*?[".includes(c)) word.glob = true;
      if (c === "{") word.brace = true;
      word.t += c;
      i++;
    }
  }
  return { word, i };
}

/** Text in which $(…), `…` and ${…} expand: "…" up to `close`, or a heredoc body (close null). */
function readExpanding(src, start, close, depth) {
  let text = "";
  const subs = [];
  let i = start;
  while (i < src.length) {
    const c = src[i];
    if (c === close) return { text, subs, i: i + 1 };
    if (c === "\\") {
      const n = src[i + 1] ?? "";
      if (n !== "\n") text += '"\\$`'.includes(n) ? n : c + n;
      i += 2;
    } else if (c === "`" || (c === "$" && "({".includes(src[i + 1] ?? " "))) {
      const e = readExpansion(src, i, depth);
      text += e.text;
      subs.push(...e.subs);
      i = e.i;
    } else {
      text += c;
      i++;
    }
  }
  if (close) throw new Error(`an unclosed ${close}`);
  return { text, subs, i };
}

/** One $(…), `…` or ${…} starting at i. A substitution's own text is "$()". */
function readExpansion(src, i, depth) {
  if (src[i] === "`") {
    let j = i + 1;
    let body = "";
    while (j < src.length && src[j] !== "`") {
      if (src[j] === "\\" && "`\\$".includes(src[j + 1] ?? " ")) j++;
      body += src[j++];
    }
    return { text: "$()", subs: [parse(body, 0, false, depth + 1).segs], i: j + 1 };
  }
  if (src.startsWith("$((", i)) {
    const close = src.indexOf("))", i); // arithmetic: `<<` in it is a shift, not a heredoc
    if (close === -1) throw new Error("an unclosed $((");
    return { text: "$()", subs: readExpanding(src.slice(i + 3, close), 0, null, depth + 1).subs, i: close + 2 };
  }
  if (src[i + 1] === "(") {
    const sub = parse(src, i + 2, true, depth + 1);
    return { text: "$()", subs: [sub.segs], i: sub.i };
  }
  const close = src.indexOf("}", i);
  if (close === -1) throw new Error("an unclosed ${");
  return { text: src.slice(i, close + 1), subs: [], i: close + 1 };
}

// ── what a segment is ───────────────────────────────────────────────────────

const base = (w) => w.replace(/^.*[\\/]/, "").replace(/\.(exe|cmd)$/i, "");
const ASSIGN = /^([A-Za-z_]\w*)\+?=([\s\S]*)$/;
const KEYWORDS = new Set(["if", "then", "elif", "else", "do", "while", "until", "!", "{", "}", "time"]);
const WRAPPERS = new Set(["exec", "nohup", "command", "builtin", "env", "sudo", "winpty"]);
// Programs that print, search or test text and run nothing they are given.
const TEXT_ONLY = new Set([
  "grep", "egrep", "fgrep", "rg", "echo", "printf", "cat", "head", "tail", "less", "more", "wc", "ls", "sed", "awk",
  "find", "diff", "sort", "uniq", "cut", "tr", "tee", "git", "jq", "cd", "which", "type", "stat", "test", "[", "[[",
  "for", "case", "cp", "mv", "touch", "mkdir", "basename", "dirname", "true", "false", ":", "where", "Get-Command",
]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const WIN_SHELLS = new Set(["powershell", "pwsh", "cmd"]);
const RUNTIMES = new Set(["node", "tsx", "python", "python3", "py", "deno", "bun"]);
const RUNNERS = new Set(["pnpm", "npm", "npx", "yarn", "node", "tsx"]);

const resolveVars = (t, vars) =>
  t.replace(/\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g, (all, a, b) => (vars.has(a ?? b) ? vars.get(a ?? b) : all));

/** Where the program word is: past keywords, VAR=x prefixes and wrappers. */
function programIndex(words, vars) {
  let k = 0;
  while (k < words.length) {
    const a = ASSIGN.exec(words[k]);
    if (a) vars.set(a[1], a[2]);
    else if (WRAPPERS.has(base(words[k]))) while (words[k + 1]?.startsWith("-")) k++;
    else if (base(words[k]) === "timeout") {
      while (words[k + 1]?.startsWith("-")) k++;
      k++; // the duration
    } else if (!KEYWORDS.has(words[k])) break;
    k++;
  }
  return k;
}

/** Indexes of the words that are a commit message or a FIX's title and body. */
function proseWords(words, p) {
  const out = new Set();
  const prog = base(words[p] ?? "");
  if (prog === "git") {
    let k = p + 1;
    while (words[k]?.startsWith("-")) k += ["-C", "-c", "--git-dir", "--work-tree"].includes(words[k]) ? 2 : 1;
    if (words[k] !== "commit") return { out, commit: false };
    for (k++; k < words.length; k++) {
      if (words[k] === "--") break;
      if (/^(-[A-Za-z]*m|--message|--trailer)$/.test(words[k])) out.add(++k);
      else if (/^(-m|--message=|--trailer=)/.test(words[k])) out.add(k);
    }
    return { out, commit: true };
  }
  if (RUNNERS.has(prog) && words.some((w) => w === "fix:add" || base(w) === "fix-add.mjs")) {
    for (let k = p + 1; k < words.length; k++) {
      if (words[k] === "--title" || words[k] === "--body") out.add(++k);
      else if (/^--(title|body)=/.test(words[k])) out.add(k);
    }
  }
  return { out, commit: false };
}

// ── flag, env: what a command names ─────────────────────────────────────────

const PROD_ENV = ".env.local.prod";

function checkNames(text) {
  if (/\.env\.local\.prod/i.test(text)) deny("env", `it names ${PROD_ENV}, the prod credentials file`);
  const flag = /(?:^|[^\w-])(--yes-i-mean-prod|--allow-prod)(?![\w-])/.exec(text);
  if (flag) deny("flag", `it carries ${flag[1]}, which opens a prod write path`);
}

/** `.env.local.*`, `.env.local{.prod,}`: a pattern the shell would expand to the prod file. */
function checkPattern(word, t) {
  if (!word.glob && !word.brace) return;
  for (const one of word.brace ? expandBraces(t) : [t]) {
    checkNames(one);
    const name = one.replace(/^.*[\\/=]/, "");
    if (!word.glob || !name.startsWith(".")) continue;
    const re = name.replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    let hit = false;
    try {
      hit = new RegExp(`^${re}$`, "i").test(PROD_ENV);
    } catch {
      hit = true; // an unreadable pattern on a dotfile
    }
    if (hit) deny("env", `${one} matches ${PROD_ENV}, the prod credentials file`);
  }
}

function expandBraces(t, depth = 0) {
  const m = /^([\s\S]*?)\{([^{}]*,[^{}]*)\}([\s\S]*)$/.exec(t);
  if (!m || depth > 6) return [t];
  return m[2].split(",").flatMap((x) => expandBraces(m[1] + x + m[3], depth + 1));
}

// ── push, query, psql, gh, claude, runner, stub: what a command runs ────────

const ZERO = /^0+\s*[a-z]*$/i;
const pushDeny = (what) => deny("push", `it runs ${what}, which pushes migrations to prod`);

function checkRuns(words, vars) {
  for (const [k, w] of words.entries()) {
    const b = base(w);
    const rest = words.slice(k + 1);
    if (w === "db:push:prod") pushDeny(w);
    if (/^db-push-prod(\.[cm]?[jt]s)?$/.test(b)) pushDeny(b);
    if (b === "supabase") {
      const verbs = rest.filter((x) => !x.startsWith("-"));
      if (verbs.some((v, j) => v === "db" && verbs[j + 1] === "push")) pushDeny("supabase db push");
    }
    if (review && (rest.some((x) => /^--prod(=|$)/.test(x)) || /^(session:held|session-held\.mjs|db:clone:prod|db-clone-prod\.mjs)$/.test(b))) {
      deny("query", `it runs ${b} against prod, and a review never reads prod: what only prod can say, the next prompt asks for`);
    }
    if (/^db-query(\.mjs)?$/.test(b) && rest.includes("--prod")) {
      const at = rest.indexOf("--timeout");
      const value = at === -1 ? undefined : rest[at + 1];
      if (value === undefined || value.startsWith("--") || ZERO.test(value)) {
        deny("query", "it runs db-query.mjs --prod with no --timeout, so nothing bounds the read");
      }
    }
    // The program itself, or handed to another one: `xargs gh run cancel`.
    if (b === "gh" && (k === 0 || GH_NOUNS.test(ghVerbs(rest)[0]))) checkGh(rest);
    if (b === "psql") checkPsql(rest, vars);
    if (isClaude(words, k)) checkClaude(rest);
    if (w === "cc:runner" || (/^cc-runner(\.mjs)?$/.test(b) && isScript(words, k))) checkRunner(rest);
    if (w === "cc:stub" || (/^cc-stub(\.mjs)?$/.test(b) && isScript(words, k))) checkStub(rest, vars);
    if (review && (w === "cc:prompt" || (/^cc-prompt(\.mjs)?$/.test(b) && isScript(words, k)))) checkPromptCommand(rest, vars);
  }
}

/**
 * The claude program at k: as the command, handed to another (`xargs claude`), or
 * as its npm package. A path that only ends in `claude` is a folder unless it is
 * the command itself: Claude Code's own temp folder is one.
 */
function isClaude(words, k) {
  const w = words[k];
  if (k === 0 && /^claude(\.ps1)?$/i.test(base(w))) return true;
  if (/^claude(\.(exe|cmd|ps1))?$/.test(w) || /[\\/]claude\.(exe|cmd|ps1)$/i.test(w) || /[\\/]bin[\\/]claude$/.test(w)) return true;
  if (/[\\/]claude-code[\\/]cli[^\\/]*\.[cm]?js$/.test(w)) return true;
  return /^claude-code(@.*)?$/.test(base(w)) && words.slice(0, k).some((x) => ["npx", "bunx", "dlx", "exec", "x"].includes(base(x)));
}

function checkClaude(args) {
  if (args.length === 1 && ["--version", "-v", "--help", "-h"].includes(args[0])) return;
  if (args.length > 1 && args.at(-1) === "--help" && args.slice(0, -1).every((a) => /^[a-z][a-z-]*$/.test(a))) return;
  deny("claude", "it runs claude, which would start a session with no profile or steer one; an unattended run may only ask for its version or its help");
}

/** Whether the file at k is the script being run: not one that is checked, or named to other code. */
function isScript(words, k) {
  if (k === 0) return true;
  const rt = words.slice(0, k).findLastIndex((w) => RUNTIMES.has(base(w)));
  return rt !== -1 && !words.slice(rt + 1, k).some((w) => /^(-e|-p|-pe|-c|--eval|--print|--check)$/.test(w) || /\.[cm]?[jt]s$/.test(w));
}

function checkRunner(args) {
  const verb = args.find((a) => a !== "--");
  if (["status", "sessions"].includes(verb)) return;
  if (verb === undefined && inScripts.has("cc:runner")) return; // the package script's own text: its command stands outside it
  deny("runner", `it runs cc:runner ${verb ?? "with no command"}; an unattended run may only run its \`status\` and \`sessions\``);
}

function checkStub(args, vars) {
  if (!review) deny("stub", "it runs cc:stub, which tags a FIX for the runner to start; Craig or a review does that, not a run");
  if (args.includes("fix")) review.sameFolder("cc:stub", promptsDirOf(vars), cwd);
}

/** The prompts folder a script of this repo would use: the command's own setting, else the session's. */
const promptsDirOf = (vars) => vars.get("CIVITICS_CC_PROMPTS_DIR") ?? process.env.CIVITICS_CC_PROMPTS_DIR;

/** cc:prompt, in a review: it reads, and takes a number. A .running file is a run's. */
function checkPromptCommand(args, vars) {
  if (args.some((a) => ["--start", "--done"].includes(a))) deny("file", "it runs cc:prompt --start or --done, which writes or removes a run's .running file");
  if (args.includes("--claim")) review.sameFolder("cc:prompt --claim", promptsDirOf(vars), cwd);
}

// Every verb past unattended runs used, and the reads beside them (cc-527's
// census). A verb that is not here is denied, so a new one is a decision.
const GH_READS = new Set([
  "run list", "run view", "run watch", "workflow list", "workflow view", "pr list", "pr view", "pr checks", "pr diff",
  "auth status", "repo view", "secret list", // secret list prints names, never a value
]);
const GH_NOUNS = new RegExp(
  "^(?:agent-task|alias|api|attestation|auth|browse|cache|codespace|config|copilot|extension|gist|gpg-key|issue|label|org|pr|" +
    "project|release|repo|ruleset|run|search|secret|ssh-key|status|variable|workflow)$",
);
const GH_API_VALUE = new Set(["-H", "--header", "-q", "--jq", "-t", "--template", "-p", "--preview", "--cache", "--hostname"]);

/** The words of a gh command that are no flag, nor the value of one that may come before the verb. */
function ghVerbs(args) {
  const out = [];
  for (let j = 0; j < args.length; j++) {
    if (["-R", "--repo", "--hostname"].includes(args[j])) j++;
    else if (!args[j].startsWith("-")) out.push(args[j]);
  }
  return out;
}

function checkGh(args) {
  const verbs = ghVerbs(args);
  if (!verbs.length) return; // gh --version, command -v gh
  if (verbs[0] === "api") return checkGhApi(args.slice(args.indexOf("api") + 1));
  const two = verbs.slice(0, 2).join(" ");
  if (two === "workflow run") {
    if (review) deny("gh", "it starts a workflow, and a review starts none");
    const rest = args.slice(args.indexOf("run") + 1);
    const left = rest.filter((a, j) => !/^(--ref|-r)(=|$)/.test(a) && !["--ref", "-r"].includes(rest[j - 1]));
    if (left.join(" ") !== "tests.yml" || args[0] !== "workflow") {
      deny("gh", "it starts a workflow; the only one an unattended run may start is `gh workflow run tests.yml --ref <branch>`");
    }
  } else if (!GH_READS.has(two)) {
    deny("gh", `it runs gh ${two}, which is not one of the gh reads an unattended run may make`);
  } else if (two === "auth status" && args.some((a) => /^(-[a-z]*t|--show-token)/.test(a))) {
    deny("gh", "it prints the GitHub token");
  }
}

function checkGhApi(args) {
  const write = (what) => deny("gh", `it runs gh api with ${what}; an unattended run may only read with it`);
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    const method = /^(?:--method(?:=|$)|-i*X=?)([\s\S]*)$/.exec(a);
    if (method) {
      const verb = method[1] || (args[++j] ?? "");
      if (verb.toUpperCase() !== "GET") write(`the method ${verb || "(none)"}`);
    } else if (/^(-i*[fF]|--(field|raw-field|input)(=|$))/.test(a)) write(a.split("=")[0]);
    else if (GH_API_VALUE.has(a)) j++;
  }
}

const LOCAL_HOST = /^(localhost|127(\.\d+){3}|::1|\[::1\]|)$/i;
const PSQL_VALUE = new Set([..."cdfFhLopPRTUv"].map((c) => `-${c}`));
const PSQL_LONG_VALUE = new Set([
  "--command", "--dbname", "--file", "--field-separator", "--host", "--log-file", "--output", "--port", "--pset",
  "--record-separator", "--table-attr", "--username", "--set", "--variable",
]);

function checkPsql(args, vars) {
  const host = (h) => {
    if (h.includes("$")) deny("psql", `it runs psql against ${h}, a host this guard cannot read (a local one has to be written out)`);
    if (!LOCAL_HOST.test(h) && !h.startsWith("/")) deny("psql", `it runs psql against ${h}, which is not local`);
  };
  const target = (t) => {
    const url = /^postgres(?:ql)?:\/\/([\s\S]*)$/i.exec(t);
    if (url) {
      const authority = url[1].split(/[/?]/)[0].replace(/^.*@/, "");
      for (const h of authority.split(",")) host(h.replace(/:[^:\]]*$/, ""));
      for (const m of url[1].matchAll(/[?&]host(?:addr)?=([^&]*)/gi)) host(decodeURIComponent(m[1]));
    } else if (/(^|\s)(host|hostaddr|service)\s*=/i.test(t)) {
      for (const m of t.matchAll(/(?:^|\s)host(?:addr)?\s*=\s*'?([^\s']*)/gi)) host(m[1]);
      if (/(^|\s)service\s*=/i.test(t)) deny("psql", "it runs psql against a named service, whose host this guard cannot read");
    } else if (t.includes("$")) host(t);
  };
  if (args.some((a) => ["--version", "-V", "--help", "-?"].includes(a))) return;
  for (const name of ["PGHOST", "PGHOSTADDR"]) if (vars.has(name)) host(vars.get(name));
  if (vars.has("PGSERVICE")) host("$PGSERVICE");
  let positional = 0;
  for (let j = 0; j < args.length; j++) {
    const a = args[j];
    const long = /^(--[a-z-]+)=([\s\S]*)$/.exec(a);
    if (long) {
      if (long[1] === "--host") host(long[2]);
      if (long[1] === "--dbname") target(long[2]);
    } else if (PSQL_LONG_VALUE.has(a) || PSQL_VALUE.has(a)) {
      const v = args[++j] ?? "";
      if (a === "-h" || a === "--host") host(v);
      if (a === "-d" || a === "--dbname") target(v);
    } else if (/^-[hd]./.test(a)) {
      (a[1] === "h" ? host : target)(a.slice(2));
    } else if (!a.startsWith("-") && positional++ === 0) {
      target(a);
    }
  }
}

const RUNS_A_PROGRAM = "\\b(?:exec|spawn|fork|system|popen|run|call|check_)\\w*\\s*\\(\\s*\\[?\\s*[\"'`]";

/** A program's source text (node -e, a heredoc to node): it is searched, not parsed. */
function checkCode(code) {
  const sep = "[\\s\"'`,\\[\\]]+";
  if (/\bdb:push:prod\b/.test(code)) pushDeny("code naming db:push:prod");
  if (/\bdb-push-prod\b/.test(code)) pushDeny("code naming db-push-prod");
  if (new RegExp(`\\bsupabase${sep}db${sep}push\\b`).test(code)) pushDeny("supabase db push from code");
  if (review && (/--prod\b/.test(code) || /\bsession-held\b|\bsession:held\b(?!:)/.test(code))) deny("query", "its code names a read of prod, and a review never reads prod");
  if (/\bdb-query\b/.test(code) && /--prod\b/.test(code) && !/--timeout\b/.test(code)) deny("query", "it runs db-query.mjs --prod from code with no --timeout");
  for (const m of code.matchAll(new RegExp(`(?<![\\w./-])gh${sep}([a-z][^;)\\n]*)`, "g"))) {
    const words = m[1].split(new RegExp(sep)).filter(Boolean);
    if (GH_NOUNS.test(words[0])) checkGh(words);
  }
  // Only as the first thing handed to a call that runs a program: a script may well print the word.
  for (const m of code.matchAll(new RegExp(`${RUNS_A_PROGRAM}(?:[^"'\`\\s]*[\\\\/])?claude(?:\\.exe|\\.cmd)?(?=["'\`\\s])([^){\\n]*)`, "gi"))) {
    checkClaude(m[1].split(new RegExp(sep)).filter(Boolean));
  }
  for (const m of code.matchAll(new RegExp(`${RUNS_A_PROGRAM}[^)\\n]*?(?:cc:runner|scripts[\\\\/]cc-runner\\.mjs)${sep}([a-z]+)`, "gi"))) checkRunner([m[1]]);
  if (new RegExp(`${RUNS_A_PROGRAM}[^)\\n]*?(?:cc:stub(?![:\\w-])|scripts[\\\\/]cc-stub\\.mjs)`, "i").test(code)) checkStub(["fix"], new Map());
  if (review) {
    review.code(code, cwd);
    for (const m of code.matchAll(new RegExp(`${RUNS_A_PROGRAM}(?:[^"'\`\\s]*[\\\\/])?git(?:\\.exe)?(?=["'\`\\s])([^){\\n]*)`, "gi"))) {
      review.git(m[1].split(new RegExp(sep)).filter(Boolean), cwd);
    }
  }
  if (/\bpsql\b/.test(code)) for (const m of code.matchAll(/postgres(?:ql)?:\/\/[^\s"'`]*/gi)) checkPsql([m[0]], new Map());
}

// ── package scripts ─────────────────────────────────────────────────────────

const PACKAGE_RUNNERS = new Set(["pnpm", "npm", "yarn"]);

/** The workspace root at or above `dir`, or null. */
function workspaceRoot(dir) {
  for (let d = dir; d; d = dirname(d)) {
    if (existsSync(join(d, "pnpm-workspace.yaml"))) return d;
    if (dirname(d) === d) break;
  }
  return null;
}

/** Script name → its texts, over this hook's tree and the one the session is in. */
function packageScripts(cwd) {
  const out = new Map();
  const here = workspaceRoot(dirname(fileURLToPath(import.meta.url)));
  for (const root of new Set([here, cwd ? workspaceRoot(cwd) : null])) {
    if (!root) continue;
    const dirs = [root];
    for (const group of ["packages", "apps"]) {
      if (existsSync(join(root, group))) dirs.push(...readdirSync(join(root, group)).map((d) => join(root, group, d)));
    }
    for (const file of dirs.map((d) => join(d, "package.json")).filter((f) => existsSync(f))) {
      for (const [name, text] of Object.entries(JSON.parse(readFileSync(file, "utf8")).scripts ?? {})) {
        out.set(name, (out.get(name) ?? new Set()).add(String(text)));
      }
    }
  }
  return out;
}

let sessionCwd = null;
let cwd = null; // where the command stands, for the review mode: a `cd` moves it, null when nobody can tell
let scripts = null; // read once, and only when a command runs a package script
const inScripts = new Set(); // names being read, so a script that calls itself ends

function checkPackageScripts(words, run) {
  scripts ??= packageScripts(sessionCwd);
  for (const name of words) {
    if (!scripts.has(name) || inScripts.has(name)) continue;
    inScripts.add(name);
    try {
      for (const text of scripts.get(name)) run(text);
    } catch (e) {
      if (e instanceof Denied) deny(e.rule, `it runs the package script ${name}, and there ${e.message}`);
      throw e;
    } finally {
      inScripts.delete(name);
    }
  }
}

// ── the walk ────────────────────────────────────────────────────────────────

/** `prose` — this script's output becomes a commit message or a FIX's text. */
function visit(segs, vars, prose = false, depth = 0) {
  if (depth > 25) throw new Error("nested too deeply");
  const run = (script) => visit(parse(script).segs, vars, false, depth + 1);
  const outside = cwd; // a $(…) or a bash -c has its own; so has each ( … )
  const entered = [];

  for (const [n, seg] of segs.entries()) {
    while (entered.length && !seg.groups.includes(entered.at(-1).id)) cwd = entered.pop().cwd;
    for (const id of seg.groups.slice(entered.length)) entered.push({ id, cwd });
    if (review) vars.set("PWD", cwd ?? "$PWD");
    const words = seg.words.map((w) => resolveVars(w.t, vars));
    const p = programIndex(words, vars);
    const prog = base(words[p] ?? "");
    const args = words.slice(p + 1);
    if (prog === "export" || prog === "set" || prog === "declare") {
      for (const a of args) if (ASSIGN.test(a)) vars.set(...ASSIGN.exec(a).slice(1, 3));
    }

    const { out: exempt, commit } = proseWords(words, p);
    const next = segs[n + 1];
    const feedsCommit = next?.piped && proseWords(next.words.map((w) => w.t), programIndex(next.words.map((w) => w.t), new Map())).commit;
    const printsProse = (prose || feedsCommit) && ["cat", "echo", "printf"].includes(prog);

    // What it names. The text of a message is skipped; everything else is read.
    for (const [k, w] of seg.words.entries()) {
      if (exempt.has(k) || (printsProse && prog !== "cat" && k > p)) continue;
      checkNames(words[k]);
      checkPattern(w, words[k]);
    }
    for (const r of seg.redirs) {
      const t = resolveVars(r.t, vars);
      checkNames(t);
      checkPattern(r, t);
    }
    if (!commit && !printsProse) for (const h of seg.heredocs) checkNames(h.body);

    // What it runs.
    const looksUp = words.slice(0, p).some((w, k) => base(w) === "command" && /^-[a-z]*v$/i.test(words[k + 1])); // command -v x
    const runs = (!looksUp && !TEXT_ONLY.has(prog)) || (prog === "find" && args.some((a) => /^-(exec|execdir|ok|okdir)$/.test(a)));
    if (runs) checkRuns(words.filter((_, k) => k >= p && !exempt.has(k)), vars);
    if (review) {
      const files = seg.redirs.flatMap((r) => (r.brace ? expandBraces(resolveVars(r.t, vars)) : [resolveVars(r.t, vars)]).map((text) => ({ text, op: r.op })));
      const own = seg.words.flatMap((w, k) => (k <= p ? [] : w.brace ? expandBraces(words[k]) : [words[k]]));
      if (!looksUp) review.segment({ prog, args: own, files, cwd, runs });
      if (prog === "cd" && !seg.piped && !next?.piped) cwd = review.cd(own, cwd);
    }

    // A shell or a runtime given its script as text, also behind another
    // program: `docker exec x bash -c "…"`, `pnpm exec tsx -e "…"`.
    const at = (set) => (runs ? words.findIndex((w, k) => k >= p && !exempt.has(k) && set.has(base(w))) : -1);
    const sh = at(SHELLS);
    const win = at(WIN_SHELLS);
    const rt = at(RUNTIMES);
    if (sh !== -1) {
      const own = words.slice(sh + 1);
      const c = own.findIndex((a) => /^-[a-z]*c$/.test(a));
      if (c !== -1) run(own[c + 1] ?? "");
      else {
        for (const h of seg.heredocs) run(h.body);
        for (const r of seg.redirs) if (/\s/.test(r.t)) run(resolveVars(r.t, vars)); // <<< "script"
        const from = seg.piped ? segs[n - 1] : null;
        if (from) {
          for (const h of from.heredocs) run(h.body);
          const fw = from.words.map((w) => resolveVars(w.t, vars));
          if (["echo", "printf"].includes(base(fw[0] ?? ""))) run(fw.slice(1).join(" "));
        }
      }
    }
    if (prog === "eval") run(args.join(" "));
    const pkg = at(PACKAGE_RUNNERS);
    if (pkg !== -1) checkPackageScripts(words.filter((_, k) => k > pkg && !exempt.has(k)), run);
    if (runs) {
      for (const [k, w] of words.entries()) {
        if (exempt.has(k)) continue;
        if (w === "--then") run(words[k + 1] ?? "");
        else if (w.startsWith("--then=")) run(w.slice(7));
      }
    }
    if (win !== -1) {
      const own = words.slice(win + 1);
      const c = own.findIndex((a) => /^(-c|-command|\/c|\/\/c|\/k)$/i.test(a));
      const text = own.slice(c + 1).join(" ");
      if (c !== -1) run(review ? text.replace(/\\/g, "/") : text); // a path there has backslashes, and bash would eat them
    }
    if (rt !== -1) {
      const own = words.slice(rt + 1);
      for (const [k, a] of own.entries()) {
        if (/^(-e|-p|-pe|-c|--eval|--print)$/.test(a)) checkCode(own[k + 1] ?? "");
        else if (/^--(eval|print)=/.test(a)) checkCode(a);
      }
      for (const h of seg.heredocs) checkCode(h.body);
    }

    // What its substitutions run. Inside a message, `cat <<EOF` is still text.
    const inProse = new Set([...exempt].flatMap((k) => seg.words[k]?.subs ?? []));
    for (const sub of seg.subs) visit(sub, vars, inProse.has(sub), depth + 1);
  }
  if (entered.length) cwd = entered[0].cwd;
  if (depth) cwd = outside;
}

/** What a path in a command may name without the command setting it. Empty in an unattended run. */
function shellVars() {
  const vars = new Map(review?.vars);
  const dir = process.env.CIVITICS_CC_PROMPTS_DIR;
  if (review && dir) vars.set("CIVITICS_CC_PROMPTS_DIR", dir);
  return vars;
}

// ── main ────────────────────────────────────────────────────────────────────

/** null when nothing is wrong with the call, else { rule, why, input }. Never throws. */
function verdict() {
  let input = null;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
    if (typeof input?.tool_name !== "string") throw new Error("it names no tool");
    sessionCwd = cwd = typeof input.cwd === "string" ? input.cwd : null;
    if (REVIEWS) review = reviewMode(process.argv[REVIEW_AT + 1], deny);
    checkTool(input.tool_name, input.tool_input);
    const command = input.tool_input?.command;
    if (typeof command !== "string") return null;
    visit(parse(review && /powershell/i.test(input.tool_name) ? command.replace(/\\/g, "/") : command).segs, shellVars());
    return null;
  } catch (e) {
    if (REVIEWS) {
      const why = e instanceof Denied ? `${e.message}. ${REVIEW_ADVICE}` : `the guard could not read it (${e?.message}). Write it more simply. ${REVIEW_ADVICE}`;
      return { rule: e instanceof Denied ? e.rule : "unreadable", why, input };
    }
    if (e instanceof Denied) return { rule: e.rule, why: `${e.message}. ${["mcp", "session"].includes(e.rule) ? TOOL_ADVICE : ADVICE}`, input };
    const why =
      `the guard could not read it (${e?.message}). ${WROTE_A_FILE} Otherwise write the same command more simply; if that is ` +
      "refused too, carry on without it and name it in the report's stopped_items.";
    return { rule: "unreadable", why, input };
  }
}

function log({ rule, input }) {
  const at = process.argv.indexOf("--log");
  if (at === -1) return;
  try {
    const command = input?.tool_input?.command;
    const line = {
      at: new Date().toISOString(),
      session: input?.session_id ?? null,
      ...(input?.agent_id ? { agent: input.agent_id } : {}),
      tool: input?.tool_name ?? null,
      rule,
      command: typeof command === "string" ? command.slice(0, 200) : null,
      ...(REVIEWS && typeof command !== "string" ? { file: input?.tool_input?.file_path ?? input?.tool_input?.notebook_path ?? null } : {}),
    };
    appendFileSync(process.argv[at + 1], `${JSON.stringify(line)}\n`, "utf8");
  } catch {
    // The answer has been given; a denial that is not logged is still a denial.
  }
}

const denied = verdict();
if (denied) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Denied in ${REVIEWS ? "a review" : "an unattended run"}: ${denied.why}`,
      },
    }),
  );
  log(denied);
}
