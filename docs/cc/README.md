# docs/cc — the CC loop

Cowork writes a numbered prompt, Claude Code runs it, and a report lands in the
repo, where anyone can check its claims. Nobody has to carry text between the
two. (FIX-1175, FIX-1242, FIX-1243.)

## The files

| what | where | run it with |
|---|---|---|
| Prompt template and standing rules | [PROMPT_TEMPLATE.md](PROMPT_TEMPLATE.md) | read by every run |
| The run command | `.claude/commands/cc.md` | `/cc <n>` in Claude Code |
| Prompts, written by Cowork | `../Claude/civitics/cc-prompt-<n>-*.md`, outside the repo | `pnpm cc:prompt <n> [--start\|--done]` · `--claim` takes the next number above every prompt, every `cc-<n>.*` file and every report on `origin/main` · `--stamp <n>` and `--stamp --file <path>` put the clock's time for each `{{now}}`; a prompt that holds one does not start |
| A direct FIX run: a stub (`kind: fix`) whose spec is the FIX's own bullet | the stub is `../Claude/civitics/cc-prompt-<n>-fix<id>-direct.md`; its contract is [DIRECT_FIX.md](DIRECT_FIX.md); how to tag and untag one is in [OPERATIONS.md](../OPERATIONS.md) §The CC runner | `pnpm cc:stub fix <FIX-id> [--desk <desk>]` · `pnpm cc:stub:test` |
| A review of a desk's reports: the contract a review session follows | [REVIEW.md](REVIEW.md); the command is `.claude/commands/cc-review.md`; how the runner starts one is in [OPERATIONS.md](../OPERATIONS.md) §The CC runner | `/cc-review <desk>` in Claude Code · `pnpm cc:runner review <desk>` |
| The desks' record: handoffs, a copy of Cowork's memory, lessons | `../Claude/civitics/desk/`; its `README.md` says who writes what | read and written by a review |
| Reports, written by `/cc` | `docs/cc/reports/cc-<n>.md` + `.json` | `pnpm cc:verify <n>` · `pnpm cc:json <n>` |
| Where prompts and reports resolve | [cc.config.json](cc.config.json) (`.claude/cc.config.json` overrides) | — |
| Lanes: ops · fec · app · hygiene · design | `cc.config.json` `lanes` | a prompt's `lane:` |
| Desks: ops · app · runner (the desk that reviews a report; `runner` is for work on the CC runner) | `cc.config.json` `desks` | a prompt's optional `desk:` |
| FIX lanes | a `<!--lane:X-->` marker on the bullet, else `cc.config.json` `sectionLanes` | `pnpm fix:add --lane <lane>` |
| Projects (multi-prompt plans) | [projects/](projects/) — one plan file each, with an optional `goal: "P<N> · <group>"` | a prompt's `project:` |
| Lanes for cc-162…170, which predate `lane:` | [lanes-backfill.json](lanes-backfill.json) | read by the board |
| The board | `../Claude/civitics/board/` (`index.html` + `board.json`), never committed | `pnpm board [--projects all]` |
| Supervised windows (local, untracked) | `.claude/board.local.json`, in the shape of [board.local.example.json](board.local.example.json) | read by the board |
| In-flight marker | `../Claude/civitics/cc-<n>.running` | `cc:prompt --start` / `--done` |
| Worktrees finished runs left behind | `../civitics-worktrees/`; classed by `scripts/session-worktree-sweep.mjs` | `pnpm session:worktree:sweep [--apply]` (`/cc` runs it before it makes its own) |
| The CC runner: which prompt may start, every prompt's state, the starts and stops, and the reviews (dry until it is switched on) | `scripts/cc-runner.mjs`, its rules in `scripts/lib/cc-queue.mjs` and, for reviews and a day's limits, `scripts/lib/cc-reviews.mjs`; manual in [OPERATIONS.md](../OPERATIONS.md) §The CC runner; plan in [projects/cc-runner.md](projects/cc-runner.md) | `pnpm cc:runner watch [--dry-run] \| status \| pause \| resume \| hold <n> \| release <n> \| stop <n> \| launch <n> \| review <desk>` · `status --all` · `pnpm cc:runner:test` |
| The runner's marks on a prompt (local, untracked) | `../Claude/civitics/cc-<n>.launch`, `.hold`, `.stopped`, and `.landed`, what a landing found; `.reviewed` is the review's | `pnpm cc:runner status` |
| The guard, a hook on every tool that only denies; it has a mode for runs and one for reviews | `.claude/hooks/unattended-guard-hook.mjs`, with `lib/guard-review.mjs` for reviews; named by the profiles and by no settings file | `pnpm hook:guard:test` |
| The runner's own files (local, untracked): the profile, the log, the pause and live switches, the config, the lock, kept verify results; `status.json`, what the last tick saw; `seen.json`, since when each session has waited; `review.claim`, which a review writes when it begins and the runner only reads; `review.launch`, the last review it started; `guard.log`, one JSON line for each command or tool the guard denied | `../Claude/civitics/runner/` | `pnpm cc:runner profile` · `sessions` |
| Doc links | every `.md` link and backtick `docs/…` path must resolve | `pnpm check:doc-links` |

**What an unattended run cannot do** (one the runner starts with its profile):
no prod write path, no untimed prod read, no `:prod` package script, no MCP tool,
no workflow but `tests.yml`, no tool that starts a session or a schedule, no
`claude` but its version and help, no `cc:runner` but `status` and `sessions`,
and no `cc:stub`. A subagent is allowed. The full list is in
[PROMPT_TEMPLATE.md](PROMPT_TEMPLATE.md), section 10.

**A prompt that builds or probes the runner is started by hand** (cc-533). The
guard denies its commands in a run the runner starts. A `cc-<n>.hold` file beside
the prompt keeps the runner off it; `/cc` by hand does not read that file.

**Rules of the runner's queue** (cc-529, cc-534, cc-535, cc-551):
- A session the runner started that has ended with no report on `main` is marked
  `stopped` after 30 minutes, and the next prompt may start.
- A review is owed from `minCc` up. Under it, or with none set, a run with a
  report reads `landed`, and `status` only counts it.
- The runner says which desk has a review due, and why. It starts that review for the
  desks in `reviewDesks`, one at a time, and never the same batch twice.
- A desk that has only drained is reviewed no sooner than `minReviewGapMinutes` after its
  last review began: 120 if not set, 0 for off. A stopped run, a verify FAIL, a report four
  hours old and `review <desk>` by hand do not wait (cc-551).
- It starts at most `maxStartsPerDay` runs and `maxReviewsPerDay` reviews a day.

The board reads only the tree:
- reports and prompts;
- plan files and PHASE_GOALS.md;
- FIXES.md with done.log;
- the newest 14 `docs/receipts/*.json`;
- the CC runner's `status.json`, with its `.launch` and `.landed` files, if it has run.

It never opens a database connection. The same tree and the same `--now`
always give the same bytes.

## How a week runs

1. Cowork writes the prompts. Each one's front matter names its lane, its
   project and a `when:` (`any`, a date, `after cc-<n>[, …]`, `after <ISO>`,
   or `<ISO>..<ISO>`). A `when:` is a condition, never an estimate: a prompt
   that follows another names it (`after cc-317`) and is ready the moment that
   report lands; an instant is for a timed receipt or a span to avoid
   (FIX-1451). The board lays out the week from those, from what reports still
   owe, and from pg_cron and the nightly.
2. Claude Code runs `/cc <n>` in a worktree, lands its commits on `main`,
   writes the report and runs `pnpm cc:verify <n>`. Only then does it commit
   the report. Its teardown deletes the remote branch too when every commit on
   it is on `main`.
3. `pnpm board` re-renders the page. A review reads each report's `.json` claims
   and `.md` prose, and writes the next prompt against what the tree now says. It is
   a local session ([REVIEW.md](REVIEW.md)) or a Cowork desk.
