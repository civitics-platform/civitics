// .claude/hooks/lib/guard-review.mjs — the review mode of unattended-guard-hook.mjs
// (cc-535): where a review may write, and which git commands only read. The contract
// it backs is docs/cc/REVIEW.md. The guard parses the command; this file judges what
// it finds. Cases: ../tests/guard-review-cases.mjs.
//
// A review reads the repo and the prompts folder, and writes in the prompts folder
// only. Two rules are its own:
//
//   file  a tool or a command that writes, moves, copies or deletes anywhere but
//         - in the prompts folder: cc-prompt-*.md, cc-<n>.hold / .claim / .reviewed,
//           runner/review.claim, desk/lessons.md, and under desk/handoffs/<desk>/
//           (not from-project/, which the desk sync owns)
//         - the system's temp folder. A prompts folder that is itself in there is
//           held to the list above
//         A delete passes in the temp folder alone. So does a write whose path the
//         command does not show: it is denied, because nobody can tell where it goes.
//   git   any git command but the reads in GIT_READS
//
// It reads the command, not what a script does once it runs.

import { realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const WIN = process.platform === "win32";
const base = (w) => w.replace(/^.*[\\/]/, "").replace(/\.(exe|cmd)$/i, "");
const slashed = (p) => p.replace(/\\/g, "/");

// ── where a path is ─────────────────────────────────────────────────────────

/** A path as a tool or a shell wrote it, made absolute. */
function absolute(text, cwd) {
  let t = slashed(text);
  if (/^~(\/|$)/.test(t)) t = homedir() + t.slice(1);
  if (WIN) {
    const drive = /^\/(?:cygdrive\/)?([A-Za-z])(?=\/|$)/.exec(t); // Git Bash's /c/Users
    if (drive) t = `${drive[1]}:${t.slice(drive[0].length) || "/"}`;
    else if (/^\/tmp(\/|$)/.test(t)) t = tmpdir() + t.slice(4); // and its /tmp
  }
  return resolve(cwd, t);
}

/** With the links and short names of whatever part of it exists resolved, in one spelling. */
function real(path) {
  let head = path;
  let tail = "";
  for (;;) {
    try {
      head = realpathSync.native(head);
      break;
    } catch {
      const up = dirname(head);
      if (up === head) break;
      tail = join(basename(head), tail);
      head = up;
    }
  }
  const all = slashed(tail ? join(head, tail) : head).replace(/\/+$/, "");
  return WIN ? all.toLowerCase() : all;
}

const isDir = (path) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** What a review may write in the prompts folder. */
const LISTED = [
  /^cc-prompt-[^/]*\.md$/,
  /^cc-\d+\.(hold|claim|reviewed)$/,
  /^runner\/review\.claim$/,
  /^desk\/lessons\.md$/,
  /^desk\/handoffs\/(?!from-project\/)[^/]+\/.+$/,
];
const MAY =
  "a review writes only cc-prompt-*.md, cc-<n>.hold, .claim and .reviewed, runner/review.claim, desk/lessons.md and " +
  "desk/handoffs/<desk>/ in the prompts folder, and the temp folder";

// ── what a command writes ───────────────────────────────────────────────────
// A target is { path, how }: `how` is write, dir (a folder is made, or filled) or
// delete. null for a command that writes no file.

/** The args that are no flag, nor the value of a flag `takes` matches. */
function plain(args, takes = /^$/) {
  const out = [];
  let flags = true;
  for (let j = 0; j < args.length; j++) {
    if (flags && args[j] === "--") flags = false;
    else if (flags && /^-./.test(args[j])) {
      if (takes.test(args[j])) j++;
    } else out.push(args[j]);
  }
  return out;
}

/** The value of a flag: `-o x`, `-sSo x`, `--output x`, `--output=x`. */
function valueOf(args, short, long) {
  for (const [j, a] of args.entries()) {
    if (a === `--${long}` || (short && new RegExp(`^-[A-Za-z]*${short}$`).test(a))) return args[j + 1] ?? "";
    if (a.startsWith(`--${long}=`)) return a.slice(long.length + 3);
  }
  return undefined;
}

const all = (how, takes) => (args) => plain(args, takes).map((path) => ({ path, how }));

/** cp and its like: into `dst`, or under the folder it is. */
function copied(sources, dst, folder, at) {
  if (dst === undefined) return [];
  const into = folder || sources.length > 1 || /[\\/]$/.test(dst) || isDir(at(dst));
  return (into ? sources.map((s) => `${dst}/${base(slashed(s).replace(/\/+$/, ""))}`) : [dst]).map((path) => ({ path, how: "write" }));
}
function copies(args, at) {
  const folder = valueOf(args, "t", "target-directory");
  const names = plain(args, /^(-[A-Za-z]*[tSmog]|--(target-directory|suffix|mode|owner|group))$/);
  const dst = folder ?? names.pop();
  return { names, targets: copied(names, dst, folder !== undefined, at) };
}
const moves = (args, at) => {
  const { names, targets } = copies(args, at);
  return [...targets, ...names.map((path) => ({ path, how: "write" }))];
};
/** sed -i, perl -i: the files after the script. */
function inPlace(args, flag, script) {
  if (!args.some((a) => flag.test(a))) return null;
  const names = plain(args, script);
  return (args.some((a) => script.test(a)) ? names : names.slice(1)).map((path) => ({ path, how: "write" }));
}

const WRITERS = {
  tee: all("write"),
  touch: all("write", /^(-[drt]|--(date|reference|time))$/),
  truncate: all("write", /^(-[sr]|--(size|reference))$/),
  mkdir: all("dir", /^(-m|--mode)$/),
  rm: all("delete"),
  rmdir: all("delete"),
  unlink: all("delete"),
  shred: all("delete", /^-[ns]$/),
  gzip: all("write"),
  gunzip: all("write"),
  cp: (args, at) => copies(args, at).targets,
  install: (args, at) => copies(args, at).targets,
  ln: (args, at) => copies(args, at).targets,
  rsync: (args, at) => copies(args, at).targets,
  mv: moves,
  sed: (args) => inPlace(args, /^(-[nErsuz]*i|--in-place)/, /^(-[A-Za-z]*[ef]|--(expression|file))$/),
  perl: (args) => inPlace(args, /^-[pnlaw0]*i/, /^-[A-Za-z]*[eE]$/),
  dd: (args) => args.filter((a) => a.startsWith("of=")).map((a) => ({ path: a.slice(3), how: "write" })),
  sort: (args) => [valueOf(args, "o", "output")].filter((v) => v !== undefined).map((path) => ({ path, how: "write" })),
  curl: (args) => {
    const file = valueOf(args, "o", "output");
    if (file !== undefined) return [{ path: file, how: "write" }];
    return args.some((a) => /^(-[A-Za-z]*O[A-Za-z]*|--remote-name(-all)?)$/.test(a)) ? [{ path: valueOf(args, null, "output-dir") ?? ".", how: "dir" }] : null;
  },
  wget: (args) => {
    const file = valueOf(args, "O", "output-document");
    return [file === undefined ? { path: valueOf(args, "P", "directory-prefix") ?? ".", how: "dir" } : { path: file, how: "write" }];
  },
  tar: (args) => {
    const mode = args.find((a) => !a.startsWith("--")) ?? "";
    if (/x/.test(mode) || args.includes("--extract")) return [{ path: valueOf(args, "C", "directory") ?? ".", how: "dir" }];
    return /[cru]/.test(mode) || args.includes("--create") ? [{ path: valueOf(args, "f", "file") ?? "-", how: "write" }] : null;
  },
  unzip: (args) => (args.some((a) => /^-[A-Za-z]*[lptvz]/.test(a)) ? null : [{ path: valueOf(args, "d", "d") ?? ".", how: "dir" }]),
  patch: () => [{ path: ".", how: "dir" }],
};

// PowerShell's, by a named parameter or by place.
const named = (args, re) => {
  const j = args.findIndex((a) => re.test(a));
  return j === -1 ? undefined : (args[j + 1] ?? "");
};
const PS_PLAIN = /^-(?!(force|recurse|append|passthru|nonewline|noclobber|whatif|confirm|verbose)$)/i;
const psPath = (args) => named(args, /^-(path|literalpath|filepath|lp)$/i) ?? plain(args, PS_PLAIN)[0] ?? "";
function psCopy(args, at) {
  const places = plain(args, PS_PLAIN);
  const from = named(args, /^-(path|literalpath)$/i) ?? places.shift() ?? "";
  return { from, targets: copied([from], named(args, /^-destination$/i) ?? places.shift() ?? ".", false, at) };
}
const one = (how) => (args) => [{ path: psPath(args), how }];
const CMDLETS = {
  "set-content": one("write"),
  "add-content": one("write"),
  "clear-content": one("write"),
  "out-file": one("write"),
  "tee-object": one("write"),
  "export-csv": one("write"),
  "remove-item": one("delete"),
  del: one("delete"),
  erase: one("delete"),
  "rename-item": one("write"),
  "new-item": (args) => {
    const name = named(args, /^-name$/i);
    return [{ path: name === undefined ? psPath(args) : `${named(args, /^-path$/i) ?? "."}/${name}`, how: /^dir/i.test(named(args, /^-itemtype$/i) ?? "") ? "dir" : "write" }];
  },
  "copy-item": (args, at) => psCopy(args, at).targets,
  copy: (args, at) => psCopy(args, at).targets,
  "move-item": (args, at) => [...psCopy(args, at).targets, { path: psCopy(args, at).from, how: "write" }],
  move: (args, at) => [...psCopy(args, at).targets, { path: psCopy(args, at).from, how: "write" }],
};

/** What `prog args` writes, or null. `at(path)` makes a path absolute where the command stands. */
function targetsOf(prog, args, at) {
  const own = Object.hasOwn(WRITERS, prog) ? WRITERS[prog] : Object.hasOwn(CMDLETS, prog.toLowerCase()) ? CMDLETS[prog.toLowerCase()] : null;
  return own ? own(args, at) : null;
}

/** The program find or xargs starts, and its words; null when there is none. */
function startedBy(prog, args) {
  if (prog === "find") {
    const j = args.findIndex((a) => /^-(exec|execdir|ok|okdir)$/.test(a));
    return j === -1 ? null : args.slice(j + 1);
  }
  if (prog !== "xargs") return null;
  let j = 0;
  while (args[j]?.startsWith("-")) j += /^-[InPdLsaE]$/.test(args[j]) ? 2 : 1;
  return args.slice(j);
}

// ── git ─────────────────────────────────────────────────────────────────────

/**
 * The git verbs a review needs, and each only reads. From a census on 2027-01-01
 * (cc-535's report): what cc:verify and the scripts it loads run, what the desks'
 * handoffs name, and what the last 25 sessions in this checkout ran. A verb that is
 * not here is denied, so a new one is a decision. `fetch` is not here: it moves refs,
 * and cc:verify does its own.
 */
const GIT_READS = new Set(["log", "diff", "show", "grep", "rev-parse", "rev-list", "ls-files", "ls-tree", "merge-base", "cat-file"]);
const GIT_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
/** Verbs that tell a git command from a word that happens to be `git`, behind another program. */
const GIT_WRITES =
  /^(add|am|apply|archive|bisect|branch|checkout|cherry-pick|clean|clone|commit|config|fetch|gc|init|merge|mv|notes|pull|push|rebase|reflog|remote|replace|reset|restore|revert|rm|stash|status|submodule|switch|symbolic-ref|tag|update-index|update-ref|worktree|write-tree)$/;

// ── what a program's text writes ────────────────────────────────────────────

/** The string literal that is the whole argument at i, and where the next one starts; null when it is anything else. */
function literalAt(code, i) {
  const m = /^\s*(?:[rbu]{0,2})(["'`])((?:\\.|(?!\1)[^\\\n])*)\1\s*([,)])/.exec(code.slice(i));
  if (!m || (m[1] === "`" && m[2].includes("${"))) return null;
  return { value: m[2].replace(/\\(.)/g, "$1"), next: m[3] === "," ? i + m[0].length : null };
}

const CODE_CALLS = [
  [/\b(?:writeFile|appendFile|truncate)(?:Sync)?\s*\(|\bcreateWriteStream\s*\(/g, [["write", 0]]],
  [/\b(?:mkdir|mkdtemp)(?:Sync)?\s*\(|\bos\.makedirs\s*\(/g, [["dir", 0]]],
  [/\b(?:unlink|rmdir|rm)(?:Sync)?\s*\(|\bos\.remove\s*\(|\bshutil\.rmtree\s*\(/g, [["delete", 0]]],
  [/\b(?:copyFile|cp)(?:Sync)?\s*\(|\bshutil\.copy\w*\s*\(/g, [["write", 1]]],
  [/\brename(?:Sync)?\s*\(|\bos\.replace\s*\(|\bshutil\.move\s*\(/g, [["write", 0], ["write", 1]]],
];
/** A file opened to write: the mode is in the call, in node and in Python. */
const OPENED = /\bopen(?:Sync)?\s*\(([^()\n]*)\)/g;
const TO_WRITE = /,\s*(?:mode\s*=\s*)?["'](?=[^"']*[wax+])[rwaxbt+]+["']/;
const PY_PATH = /(?:\bPath\(\s*([rbu]{0,2}(["'])(?:\\.|(?!\2).)*\2)\s*\))?\.(?:write_text|write_bytes|touch)\s*\(/g;

// ── the mode ────────────────────────────────────────────────────────────────

/** The review mode for one prompts folder. `deny(rule, why)` throws the guard's own refusal. */
export function reviewMode(folder, deny) {
  if (!folder || !isDir(folder)) throw new Error(`--review names no folder that is there: ${folder ?? "(none)"}`);
  const home = real(resolve(folder));
  const temp = real(tmpdir());
  const within = (path, top) => path === top || path.startsWith(`${top}/`);

  /** Deny a write at `text`, unless it is one of the places. `shown` is how the command spells it. */
  function place(text, how, cwd, shown = text) {
    if (/^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/.test(text) || text === "-" || text === "$null") return;
    const cannot = (why) => deny("file", `it writes to ${shown || "a path that is not there"}, ${why}; ${MAY}`);
    if (!text || /[$`]/.test(text)) cannot("and the guard cannot read where that is: write the path out");
    if (cwd === null && !/^([A-Za-z]:)?[\\/]|^~/.test(text)) cannot("and the guard cannot tell which folder that is in");
    const made = absolute(text, cwd ?? "/");
    if (how === "dir" && isDir(made) && !/[\\/]?\.$/.test(text)) return; // mkdir -p on what is there
    const path = real(made);
    const mine = within(path, home);
    if (how === "delete") {
      if (!mine && within(path, temp) && path !== temp) return;
      deny("file", `it deletes ${shown}, and a review deletes nothing outside the temp folder`);
    }
    const rest = `${path.slice(home.length + 1)}${how === "dir" ? "/x" : ""}`;
    if (mine ? LISTED.some((re) => re.test(rest)) : within(path, temp)) return;
    cannot("which is not one of its places");
  }

  /** git, by its words after `git`. */
  function git(args, cwd) {
    let j = 0;
    while (args[j]?.startsWith("-")) j += GIT_VALUE.has(args[j]) ? 2 : 1;
    const verb = args[j];
    if (verb === undefined) return; // git --version
    const rest = args.slice(j + 1);
    const reads =
      GIT_READS.has(verb) ||
      (verb === "worktree" && rest[0] === "list") ||
      (verb === "branch" && rest.join(" ") === "--show-current") ||
      (verb === "status" && args.slice(0, j).includes("--no-optional-locks"));
    if (!reads) {
      const how = verb === "status" ? "git status, which may write the index; `git --no-optional-locks status` reads" : `git ${verb}, which is not one of the git reads a review may make`;
      deny("git", `it runs ${how}`);
    }
    const file = valueOf(rest, null, "output");
    if (file !== undefined) place(file, "write", cwd);
  }

  return {
    /** The folder a cc:stub or a cc:prompt --claim would write in has to be this one. */
    sameFolder(what, dir, cwd) {
      const fix = `put CIVITICS_CC_PROMPTS_DIR="${slashed(resolve(folder))}" in front of the command`;
      if (!dir) deny("file", `${what} writes in the configured prompts folder, and the guard cannot see that it is this review's: ${fix}`);
      if (/[$`]/.test(dir) || real(absolute(dir, cwd ?? "/")) !== home) deny("file", `${what} would write in ${dir}, which is not this review's prompts folder: ${fix}`);
    },

    /** A tool by its name and input. A tool that only reads may name any path. */
    tool(name, input, cwd) {
      if (name === "EnterWorktree" || input?.isolation === "worktree") deny("git", `${name} makes a git worktree, and a review writes nothing in the repo`);
      if (/^(Read|Grep|Glob|LS|LSP|NotebookRead)$/.test(name)) return;
      const keys = Object.keys(input ?? {}).filter((k) => /(^|_)path$|Path$|^(file|destination)$/.test(k));
      if (!keys.length && /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) deny("file", `${name} names no file; ${MAY}`);
      for (const k of keys) place(typeof input[k] === "string" ? input[k] : "", "write", cwd);
    },

    /** One simple command: its redirects, and the program with its args. `files` are its redirect words, each with its `op`. */
    segment({ prog, args, files, cwd, runs }) {
      for (const { text, op } of files) {
        if (!op.includes(">") || (op.endsWith("&") && /^(\d+-?|-)$/.test(text))) continue; // 2>&1
        place(text, "write", cwd);
      }
      const at = (p) => absolute(p, cwd ?? "/");
      const check = (found) => found?.forEach((t) => place(t.path, t.how, cwd));
      if (prog === "git") return git(args, cwd);
      check(targetsOf(prog, args, at));
      if (prog === "find") {
        const first = args.findIndex((a) => /^[-(!]/.test(a));
        const roots = first === -1 ? args : args.slice(0, first);
        if (args.includes("-delete")) check((roots.length ? roots : ["."]).map((path) => ({ path, how: "delete" })));
        for (const [j, a] of args.entries()) if (/^-(fprint0?|fprintf|fls)$/.test(a)) place(args[j + 1] ?? "", "write", cwd);
      }
      const started = startedBy(prog, args);
      if (started?.length) {
        const [name, more] = [base(started[0]), started.slice(1)];
        if (name === "git") git(more, cwd);
        else if (targetsOf(name, more, at) !== null) deny("file", `it has ${prog} start ${name}, and the guard cannot read which files that writes; ${MAY}`);
      } else if (runs) {
        const k = args.findIndex((a, j) => base(a) === "git" && GIT_WRITES.test(args[j + 1] ?? ""));
        if (k !== -1) git(args.slice(k + 1), cwd);
      }
      return undefined;
    },

    git,

    /** A program's source text (node -e, a heredoc to node or python). */
    code(code, cwd) {
      for (const [re, wanted] of CODE_CALLS) {
        for (const m of code.matchAll(re)) {
          const first = literalAt(code, m.index + m[0].length);
          const args = [first, first?.next ? literalAt(code, first.next) : null];
          for (const [how, j] of wanted) {
            if (args[j]) place(args[j].value, how, cwd);
            else deny("file", `its code calls ${m[0].replace(/\s*\($/, "")}, and the guard cannot read which path it writes; ${MAY}`);
          }
        }
      }
      for (const m of code.matchAll(OPENED)) {
        if (TO_WRITE.test(m[1])) place(literalAt(m[1], 0)?.value ?? "", "write", cwd, literalAt(m[1], 0)?.value ?? "what its code opens");
      }
      for (const m of code.matchAll(PY_PATH)) {
        const text = m[1] ? literalAt(`${m[1]})`, 0)?.value : undefined;
        place(text ?? "", "write", cwd, text ?? "a path its code holds in a variable");
      }
    },

    /** Where a `cd` leads, or null when the guard cannot tell. */
    cd(args, cwd) {
      const [to] = plain(args);
      if (to === undefined) return homedir();
      return to === "-" || /[$`]/.test(to) || (cwd === null && !/^([A-Za-z]:)?[\\/]|^~/.test(to)) ? null : absolute(to, cwd ?? "/");
    },

    /** Names a shell has of itself, for a command that uses them in a path. */
    vars: [["HOME", homedir()], ["USERPROFILE", homedir()], ["TEMP", tmpdir()], ["TMP", tmpdir()], ["TMPDIR", tmpdir()]],
  };
}
